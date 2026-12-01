/**
 * Calling a model endpoint in its own API format, with one request and result shape for the checks:
 *   openai     — OpenAI Chat Completions (/v1/chat/completions): OpenAI, and nearly every relay,
 *                gateway and vendor "OpenAI-compatible" endpoint (DeepSeek, Qwen, Kimi, GLM, Grok…)
 *   responses  — OpenAI Responses (/v1/responses)
 *   anthropic  — Anthropic Messages (/v1/messages)
 *   gemini     — Google Gemini (/v1beta/models/{model}:generateContent)
 * No dependencies. Never throws: errors come back in `error`.
 */
export type ApiFormat = "openai" | "responses" | "anthropic" | "gemini";
/** Public mode does not follow redirects: a public host could point the server at a private one (guard.ts). */
const noRedirects = (): RequestRedirect => (process.env.MODELCHECK_PUBLIC === "1" ? "error" : "follow");
export type Endpoint = { name: string; baseUrl: string; apiKey: string; model: string; api?: ApiFormat; headers?: Record<string, string> };

export type ChatRequest = {
  messages: { role: "system" | "user" | "assistant"; content: unknown }[];
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  seed?: number;
  logprobs?: boolean;
  top_logprobs?: number;
  tools?: unknown[];
  tool_choice?: unknown;
  response_format?: unknown;
};

export type ChatResult = {
  ok: boolean;
  status: number;
  text: string;
  model?: string;
  systemFingerprint?: string;
  finishReason?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
  toolCalls?: unknown[];
  logprobs?: { token: string; logprob: number; top_logprobs?: { token: string; logprob: number }[] }[];
  /** The model thought before answering (thinking blocks, reasoning tokens). */
  thinking?: boolean;
  /** Thinking used up the output limit and left no answer; asked again with a larger limit. */
  cut?: boolean;
  error?: string;
  ms: number;
};

export type Caller = (ep: Endpoint, req: ChatRequest) => Promise<ChatResult>;

export const API_FORMATS: { id: ApiFormat; label: string }[] = [
  { id: "openai", label: "OpenAI 兼容（Chat Completions，大多数中转站）" },
  { id: "anthropic", label: "Anthropic（Messages）" },
  { id: "gemini", label: "Google Gemini（generateContent）" },
  { id: "responses", label: "OpenAI Responses" },
];

/** The format to use when none is set: the vendor's own host tells; anything else is OpenAI-compatible. */
export function guessFormat(baseUrl: string): ApiFormat {
  const host = (() => {
    try {
      return new URL(baseUrl).host;
    } catch {
      return "";
    }
  })();
  if (/(^|\.)anthropic\.com$/.test(host)) return "anthropic";
  if (/generativelanguage\.googleapis\.com$/.test(host)) return "gemini";
  return "openai";
}

/** base + path, adding /v1 (or /v1beta) unless the base already ends with a version. */
function join(base: string, version: string, path: string) {
  const b = base.replace(/\/+$/, "");
  return /\/v\d+(beta\d*|alpha\d*)?$/.test(b) ? `${b}${path}` : `${b}/${version}${path}`;
}

type Wire = { url: string; headers: Record<string, string>; body: unknown };
type Parsed = Omit<ChatResult, "ok" | "status" | "ms">;
const texts = (content: unknown): { type: "text" | "image"; text?: string; url?: string }[] =>
  typeof content === "string"
    ? [{ type: "text", text: content }]
    : Array.isArray(content)
      ? content.map((p: any) => (p?.type === "image_url" ? { type: "image" as const, url: p.image_url?.url } : { type: "text" as const, text: String(p?.text ?? "") }))
      : [{ type: "text", text: String(content ?? "") }];
const dataUrl = (u?: string) => /^data:([^;]+);base64,(.*)$/.exec(u ?? "");
const fn = (t: any) => t?.function ?? t;

const FORMATS: Record<ApiFormat, { build: (ep: Endpoint, req: ChatRequest) => Wire; parse: (j: any) => Parsed }> = {
  openai: {
    build: (ep, req) => ({ url: join(ep.baseUrl, "v1", "/chat/completions"), headers: { Authorization: `Bearer ${ep.apiKey}` }, body: { model: ep.model, stream: false, ...req } }),
    parse: (j) => {
      const c = j.choices?.[0] ?? {};
      const content = c.message?.content;
      return {
        text: typeof content === "string" ? content : Array.isArray(content) ? content.map((p: any) => p?.text ?? "").join("") : "",
        model: j.model,
        systemFingerprint: j.system_fingerprint ?? undefined,
        finishReason: c.finish_reason,
        usage: j.usage,
        thinking: (j.usage?.completion_tokens_details?.reasoning_tokens ?? 0) > 0 || !!c.message?.reasoning_content,
        toolCalls: c.message?.tool_calls,
        logprobs: c.logprobs?.content ?? undefined,
      };
    },
  },
  responses: {
    build: (ep, req) => ({
      url: join(ep.baseUrl, "v1", "/responses"),
      headers: { Authorization: `Bearer ${ep.apiKey}` },
      body: {
        model: ep.model,
        input: req.messages.map((m) => ({ role: m.role, content: texts(m.content).map((p) => (p.type === "image" ? { type: "input_image", image_url: p.url } : { type: "input_text", text: p.text })) })),
        max_output_tokens: Math.max(16, req.max_tokens ?? 256),
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        ...(req.tools ? { tools: req.tools.map((t) => ({ type: "function", name: fn(t).name, description: fn(t).description, parameters: fn(t).parameters })) } : {}),
        ...(req.response_format ? { text: { format: { type: "json_object" } } } : {}),
        store: false,
      },
    }),
    parse: (j) => {
      const out: any[] = j.output ?? [];
      return {
        text: out.flatMap((o) => (o.type === "message" ? (o.content ?? []).filter((c: any) => c.type === "output_text").map((c: any) => c.text) : [])).join(""),
        model: j.model,
        finishReason: j.status,
        usage: { prompt_tokens: j.usage?.input_tokens, completion_tokens: j.usage?.output_tokens, completion_tokens_details: { reasoning_tokens: j.usage?.output_tokens_details?.reasoning_tokens } },
        thinking: (j.usage?.output_tokens_details?.reasoning_tokens ?? 0) > 0 || out.some((o) => o.type === "reasoning"),
        toolCalls: out.filter((o) => o.type === "function_call").map((o) => ({ type: "function", function: { name: o.name, arguments: o.arguments } })),
      };
    },
  },
  anthropic: {
    build: (ep, req) => ({
      url: join(ep.baseUrl, "v1", "/messages"),
      // Both headers: the vendor wants x-api-key, many relays of this format want a Bearer token.
      headers: { "x-api-key": ep.apiKey, Authorization: `Bearer ${ep.apiKey}`, "anthropic-version": "2023-06-01" },
      body: {
        model: ep.model,
        max_tokens: Math.max(1, req.max_tokens ?? 256),
        messages: req.messages
          .filter((m) => m.role !== "system")
          .map((m) => ({
            role: m.role,
            content: texts(m.content).map((p) => {
              const d = p.type === "image" ? dataUrl(p.url) : null;
              return d ? { type: "image", source: { type: "base64", media_type: d[1], data: d[2] } } : { type: "text", text: p.text ?? "" };
            }),
          })),
        ...(req.temperature !== undefined ? { temperature: Math.min(1, req.temperature) } : {}),
        ...(req.tools ? { tools: req.tools.map((t) => ({ name: fn(t).name, description: fn(t).description, input_schema: fn(t).parameters })) } : {}),
      },
    }),
    parse: (j) => {
      const blocks: any[] = j.content ?? [];
      return {
        text: blocks.filter((b) => b.type === "text").map((b) => b.text).join(""),
        model: j.model,
        finishReason: j.stop_reason,
        usage: { prompt_tokens: j.usage?.input_tokens, completion_tokens: j.usage?.output_tokens },
        thinking: blocks.some((b) => b.type === "thinking" || b.type === "redacted_thinking"),
        toolCalls: blocks.filter((b) => b.type === "tool_use").map((b) => ({ type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } })),
      };
    },
  },
  gemini: {
    build: (ep, req) => ({
      url: join(ep.baseUrl, "v1beta", `/models/${encodeURIComponent(ep.model)}:generateContent`),
      headers: { "x-goog-api-key": ep.apiKey, Authorization: `Bearer ${ep.apiKey}` },
      body: {
        contents: req.messages
          .filter((m) => m.role !== "system")
          .map((m) => ({
            role: m.role === "assistant" ? "model" : "user",
            parts: texts(m.content).map((p) => {
              const d = p.type === "image" ? dataUrl(p.url) : null;
              return d ? { inline_data: { mime_type: d[1], data: d[2] } } : { text: p.text ?? "" };
            }),
          })),
        generationConfig: {
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          maxOutputTokens: Math.max(1, req.max_tokens ?? 256),
          ...(req.response_format ? { responseMimeType: "application/json" } : {}),
        },
        ...(req.tools ? { tools: [{ functionDeclarations: req.tools.map((t) => ({ name: fn(t).name, description: fn(t).description, parameters: fn(t).parameters })) }] } : {}),
      },
    }),
    parse: (j) => {
      const parts: any[] = j.candidates?.[0]?.content?.parts ?? [];
      const u = j.usageMetadata ?? {};
      return {
        text: parts.filter((p) => typeof p.text === "string" && !p.thought).map((p) => p.text).join(""),
        model: j.modelVersion,
        finishReason: j.candidates?.[0]?.finishReason,
        usage: { prompt_tokens: u.promptTokenCount, completion_tokens: u.candidatesTokenCount, completion_tokens_details: { reasoning_tokens: u.thoughtsTokenCount } },
        thinking: (u.thoughtsTokenCount ?? 0) > 0 || parts.some((p) => p.thought),
        toolCalls: parts.filter((p) => p.functionCall).map((p) => ({ type: "function", function: { name: p.functionCall.name, arguments: JSON.stringify(p.functionCall.args ?? {}) } })),
      };
    },
  },
};

/**
 * One call. Retries 429 / 5xx a few times; when a model refuses a parameter it does not take
 * (reasoning models: temperature, max_tokens → max_completion_tokens), asks again without it. When
 * the model's thinking used up the whole output limit and left no answer (a relay that turns thinking
 * on: InterviewCoder's Claude, docs; Azure's reasoning models), asks once more with room to answer,
 * so an empty reply is not counted as an answer.
 */
export const chat: Caller = async (ep, req0) => {
  const t0 = Date.now();
  const format = FORMATS[ep.api ?? guessFormat(ep.baseUrl)];
  let req: ChatRequest & { max_completion_tokens?: number } = { ...req0 };
  let cut = false;
  for (let attempt = 0; ; attempt++) {
    try {
      const w = format.build(ep, req);
      const r = await fetch(w.url, { method: "POST", headers: { "Content-Type": "application/json", ...w.headers, ...ep.headers }, body: JSON.stringify(w.body), signal: AbortSignal.timeout(120_000), redirect: noRedirects() });
      const raw = await r.text();
      if ((r.status === 429 || r.status >= 500) && attempt < 3) {
        await new Promise((res) => setTimeout(res, 2000 * (attempt + 1)));
        continue;
      }
      let j: any = {};
      try {
        j = JSON.parse(raw);
      } catch {
        return { ok: false, status: r.status, text: "", error: raw.slice(0, 300), ms: Date.now() - t0 };
      }
      if (!r.ok) {
        const msg = String(j.error?.message ?? j.message ?? j.error ?? raw).slice(0, 300);
        if (r.status === 400 && attempt < 4) {
          if (/temperature/i.test(msg) && req.temperature !== undefined) {
            req = { ...req, temperature: undefined };
            continue;
          }
          if (/max_tokens/i.test(msg) && /max_completion_tokens/i.test(msg) && req.max_tokens !== undefined) {
            req = { ...req, max_completion_tokens: req.max_tokens, max_tokens: undefined };
            continue;
          }
        }
        return { ok: false, status: r.status, text: "", error: msg, ms: Date.now() - t0 };
      }
      const parsed = format.parse(j);
      const limit = req.max_tokens ?? req.max_completion_tokens ?? 256;
      if (!cut && !parsed.text && !parsed.toolCalls?.length && parsed.thinking && /^(max_tokens|length|MAX_TOKENS|incomplete)$/.test(String(parsed.finishReason)) && limit > 1) {
        cut = true;
        req = req.max_completion_tokens !== undefined ? { ...req, max_completion_tokens: Math.max(4096, limit * 8) } : { ...req, max_tokens: Math.max(4096, limit * 8) };
        continue;
      }
      return { ok: true, status: r.status, ...parsed, ...(cut ? { cut: true } : {}), ms: Date.now() - t0 };
    } catch (e) {
      if (attempt < 2) continue;
      return { ok: false, status: 0, text: "", error: (e as Error).message, ms: Date.now() - t0 };
    }
  }
};

/** The models an endpoint lists (its /models), for the page's drop-down. */
export async function listModels(ep: Omit<Endpoint, "model">): Promise<string[]> {
  const api = ep.api ?? guessFormat(ep.baseUrl);
  const url = api === "gemini" ? join(ep.baseUrl, "v1beta", "/models") : join(ep.baseUrl, "v1", "/models");
  const headers: Record<string, string> = api === "anthropic" ? { "x-api-key": ep.apiKey, Authorization: `Bearer ${ep.apiKey}`, "anthropic-version": "2023-06-01" } : api === "gemini" ? { "x-goog-api-key": ep.apiKey } : { Authorization: `Bearer ${ep.apiKey}` };
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(20_000), redirect: noRedirects() });
  if (!r.ok) throw new Error(`读取模型列表失败（${r.status}）`);
  const j: any = await r.json();
  const list: any[] = j.data ?? j.models ?? [];
  return [...new Set(list.map((m) => String(m.id ?? m.name ?? "").replace(/^models\//, "")).filter(Boolean))].sort().slice(0, 500);
}

/** Runs tasks at most `n` at a time (relays rate-limit; so do we). */
export async function pool<T, R>(items: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i], i);
    }),
  );
  return out;
}

/** One model, written differently by different relays: dots or dashes (claude-sonnet-5.5 / -5-5), a date suffix. */
export function sameModel(a: string, b: string) {
  const norm = (s: string) => s.trim().toLowerCase().replace(/[._\s]+/g, "-").replace(/-(\d{8}|latest)$/, "");
  return norm(a) === norm(b);
}

/**
 * One small call before a run. A wrong model name otherwise means hundreds of failed calls (each retried)
 * and an empty report. When the call fails and the endpoint lists the same model under another spelling,
 * the run uses that name; when nothing works, it stops here with the endpoint's error.
 */
export async function preflight(ep: Endpoint, lang: "zh" | "en" = "zh", caller: Caller = chat, lister: (ep: Omit<Endpoint, "model">) => Promise<string[]> = listModels): Promise<{ model: string; note?: string }> {
  const zh = lang === "zh";
  const req: ChatRequest = { messages: [{ role: "user", content: "Say ok." }], max_tokens: 16 };
  const r = await caller(ep, req);
  if (r.ok) return { model: ep.model };
  let listed: string[] = [];
  try {
    listed = await lister(ep);
  } catch {
    // no model list: report the call's own error
  }
  const alt = listed.find((m) => m !== ep.model && sameModel(m, ep.model));
  if (alt && (await caller({ ...ep, model: alt }, req)).ok) {
    return { model: alt, note: zh ? `这个接口里的模型名是 ${alt}（填的是 ${ep.model}），已按 ${alt} 检测。` : `The endpoint names this model ${alt} (you entered ${ep.model}); checked as ${alt}.` };
  }
  const why = `${r.status || ""} ${r.error ?? ""}`.trim();
  const missing = listed.length && !listed.includes(ep.model);
  throw new Error(
    zh
      ? `接口调不通（${why}）。${missing ? `这个接口的模型列表里没有 ${ep.model}：点「从接口读取」，从列表里选。` : "请检查接口地址、key、接口格式和模型名。"}`
      : `The endpoint does not answer (${why}). ${missing ? `Its model list has no ${ep.model}: use "read from endpoint" and pick from the list.` : "Check the address, key, API format and model name."}`,
  );
}

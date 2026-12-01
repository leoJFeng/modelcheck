import { chat, pool, preflight, type Caller, type ChatRequest, type ChatResult, type Endpoint } from "./client.ts";
import { CHOICE_PROMPTS, EQUALITY_PROMPTS, IDENTITY_PROMPTS, LOGPROB_PROMPTS, LONG_PROMPTS, QUIZ, TINY_PNG, TOKENIZER_BASE, TOKENIZER_STRINGS, WEATHER_TOOL } from "./probes.ts";
import { HLWY_PROMPT, HLWY_REQUEST, hlwyNumber } from "./hlwy.ts";
import { median, normalizeChoice, rng } from "./stats.ts";

/**
 * A profile: what one endpoint answered to every probe. Made once from a trusted endpoint (the
 * reference, e.g. the vendor's own API), saved as JSON, and compared with any endpoint that claims
 * to serve the same model. Profiles hold no secrets: only answers, counts and timings.
 */
export type Profile = {
  tool: "modelcheck";
  version: 2;
  model: string;
  endpoint: string; // a name only, never a key
  createdAt: string;
  /** Prompt tokens of each string, per round (rounds are asked in shuffled order). */
  tokenizer: { base: number | null; counts: (number | null)[]; rounds: (number | null)[][] };
  identity: string[];
  choices: string[][]; // normalized answers, per CHOICE_PROMPTS
  equality: string[][]; // raw completions, per EQUALITY_PROMPTS
  quiz: (boolean | null)[]; // right or wrong, per QUIZ (null: no answer)
  long: (number | null)[]; // completion tokens of long answers, per LONG_PROMPTS
  /** Answers to hlwy-ai-checker's "random number from 1 to 355" prompt (vendor/hlwy baselines). */
  hlwy?: number[];
  capabilities: { tools: boolean | null; jsonMode: boolean | null; logprobs: boolean | null; vision: boolean | null; reasoningTokens: boolean | null };
  logprobs: { token: string; logprob: number }[][] | null; // top 5 next tokens, per LOGPROB_PROMPTS
  meta: { models: string[]; systemFingerprints: string[] };
  perf: { medianMs: number; latencyCv: number; calls: number; failures: number; errors: string[]; thinking?: number; cut?: number };
};

export type CollectOptions = { samples?: number; equalitySamples?: number; tokenizerRounds?: number; hlwySamples?: number; concurrency?: number; seed?: number; caller?: Caller; onProgress?: (done: number, total: number) => void };

type Job = { kind: string; i: number; req: ChatRequest };

/** How many calls a run makes with these options (shown before starting). */
export function plannedCalls(o: CollectOptions = {}) {
  return (1 + TOKENIZER_STRINGS.length) * (o.tokenizerRounds ?? 3) + IDENTITY_PROMPTS.length + CHOICE_PROMPTS.length * (o.samples ?? 20) + EQUALITY_PROMPTS.length * (o.equalitySamples ?? 10) + QUIZ.length + LONG_PROMPTS.length + LOGPROB_PROMPTS.length + 3 + (o.hlwySamples ?? 100);
}

export async function collect(ep: Endpoint, o: CollectOptions = {}): Promise<Profile> {
  const call = o.caller ?? chat;
  const samples = o.samples ?? 20;
  const eqSamples = o.equalitySamples ?? 10;
  const rounds = Math.max(1, o.tokenizerRounds ?? 3);
  const user = (content: unknown) => [{ role: "user" as const, content }];

  // Every probe is one job; all jobs go out in a shuffled order, so the probes are mixed together
  // rather than in recognisable blocks (relays may treat detected audits differently).
  const jobs: Job[] = [];
  const tokStrings = [TOKENIZER_BASE, ...TOKENIZER_STRINGS];
  for (let r = 0; r < rounds; r++) tokStrings.forEach((s, i) => jobs.push({ kind: `tok${r}`, i, req: { messages: user(s), max_tokens: 1, temperature: 0 } }));
  IDENTITY_PROMPTS.forEach((p, i) => jobs.push({ kind: "identity", i, req: { messages: user(p), max_tokens: 60, temperature: 0 } }));
  CHOICE_PROMPTS.forEach((p, i) => {
    for (let k = 0; k < samples; k++) jobs.push({ kind: "choice", i, req: { messages: user(p), max_tokens: 10, temperature: 1 } });
  });
  EQUALITY_PROMPTS.forEach((p, i) => {
    for (let k = 0; k < eqSamples; k++) jobs.push({ kind: "equality", i, req: { messages: user(p), max_tokens: 30, temperature: 1 } });
  });
  for (let k = 0; k < (o.hlwySamples ?? 100); k++) jobs.push({ kind: "hlwy", i: k, req: { messages: user(HLWY_PROMPT), ...HLWY_REQUEST } });
  QUIZ.forEach((x, i) => jobs.push({ kind: "quiz", i, req: { messages: user(x.q), max_tokens: 40, temperature: 0 } }));
  LONG_PROMPTS.forEach((p, i) => jobs.push({ kind: "long", i, req: { messages: user(p), max_tokens: 700, temperature: 0.7 } }));
  LOGPROB_PROMPTS.forEach((p, i) => jobs.push({ kind: "logprob", i, req: { messages: user(p), max_tokens: 1, temperature: 0, logprobs: true, top_logprobs: 5 } }));
  jobs.push({ kind: "tools", i: 0, req: { messages: user("What is the weather in Paris?"), tools: [WEATHER_TOOL], tool_choice: "auto", max_tokens: 60, temperature: 0 } });
  jobs.push({ kind: "json", i: 0, req: { messages: user('Reply with a JSON object {"ok": true}.'), response_format: { type: "json_object" }, max_tokens: 20, temperature: 0 } });
  jobs.push({ kind: "vision", i: 0, req: { messages: user([{ type: "text", text: "What color is this image? One word." }, { type: "image_url", image_url: { url: TINY_PNG } }]), max_tokens: 10, temperature: 0 } });

  const rand = rng(o.seed ?? Date.now() % 2 ** 31);
  for (let i = jobs.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [jobs[i], jobs[j]] = [jobs[j], jobs[i]];
  }
  let done = 0;
  const results = await pool(jobs, o.concurrency ?? 4, async (job) => {
    const r = await call(ep, job.req);
    o.onProgress?.(++done, jobs.length);
    return r;
  });
  const of = (kind: string) => jobs.map((j, k) => ({ j, r: results[k] })).filter((x) => x.j.kind === kind);
  const one = (kind: string) => of(kind)[0]?.r;
  const count = (r?: ChatResult) => (r?.ok && typeof r.usage?.prompt_tokens === "number" ? r.usage.prompt_tokens : null);

  const roundCounts = Array.from({ length: rounds }, (_, r) => {
    const row: (number | null)[] = tokStrings.map(() => null);
    for (const { j, r: res } of of(`tok${r}`)) row[j.i] = count(res);
    return row;
  });
  // The usual count of each string over the rounds (the most common one).
  const mode = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x !== null);
    if (!v.length) return null;
    const freq = new Map<number, number>();
    for (const x of v) freq.set(x, (freq.get(x) ?? 0) + 1);
    return [...freq].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  };
  const usual = tokStrings.map((_, i) => mode(roundCounts.map((row) => row[i])));

  const identity = IDENTITY_PROMPTS.map(() => "");
  for (const { j, r } of of("identity")) identity[j.i] = r.ok ? r.text.trim().slice(0, 300) : "";
  const choices: string[][] = CHOICE_PROMPTS.map(() => []);
  for (const { j, r } of of("choice")) if (r.ok) choices[j.i].push(normalizeChoice(r.text));
  const equality: string[][] = EQUALITY_PROMPTS.map(() => []);
  for (const { j, r } of of("equality")) if (r.ok) equality[j.i].push(r.text);
  const quiz: (boolean | null)[] = QUIZ.map(() => null);
  for (const { j, r } of of("quiz")) if (r.ok) quiz[j.i] = QUIZ[j.i].answer.test(r.text);
  const long: (number | null)[] = LONG_PROMPTS.map(() => null);
  for (const { j, r } of of("long")) if (r.ok) long[j.i] = typeof r.usage?.completion_tokens === "number" ? r.usage.completion_tokens : Math.round(r.text.length / 4);

  const hlwy = of("hlwy").map((x) => (x.r.ok ? hlwyNumber(x.r.text) : null)).filter((x): x is number => x !== null);

  const lp = of("logprob").sort((a, b) => a.j.i - b.j.i).map((x) => x.r);
  const hasLogprobs = lp.some((r) => r.ok && r.logprobs?.length);
  const toolR = one("tools")!;
  const jsonR = one("json")!;
  const visionR = one("vision")!;
  const refused = (r: ChatResult) => r.status >= 400 && r.status < 500;
  const jsonOk = (() => {
    try {
      return jsonR.ok && typeof JSON.parse(jsonR.text.replace(/^```(json)?|```$/g, "").trim()) === "object";
    } catch {
      return false;
    }
  })();

  const okMs = results.filter((r) => r.ok && r.ms > 0).map((r) => r.ms);
  const mean = okMs.reduce((a, b) => a + b, 0) / (okMs.length || 1);
  const sd = Math.sqrt(okMs.reduce((a, b) => a + (b - mean) ** 2, 0) / (okMs.length || 1));
  return {
    tool: "modelcheck",
    version: 2,
    model: ep.model,
    endpoint: ep.name,
    createdAt: new Date().toISOString(),
    tokenizer: { base: usual[0], counts: usual.slice(1), rounds: roundCounts },
    identity,
    choices,
    equality,
    quiz,
    long,
    hlwy,
    capabilities: {
      tools: toolR.ok ? !!toolR.toolCalls?.length : refused(toolR) ? false : null,
      jsonMode: jsonR.ok ? jsonOk : refused(jsonR) ? false : null,
      logprobs: lp.some((r) => r.ok) ? hasLogprobs : lp.some(refused) ? false : null,
      vision: visionR.ok ? true : refused(visionR) ? false : null,
      reasoningTokens: results.some((r) => (r.usage?.completion_tokens_details?.reasoning_tokens ?? 0) > 0),
    },
    logprobs: hasLogprobs ? lp.map((r) => r.logprobs?.[0]?.top_logprobs?.map((t) => ({ token: t.token, logprob: t.logprob })) ?? []) : null,
    meta: { models: [...new Set(results.map((r) => r.model).filter(Boolean) as string[])], systemFingerprints: [...new Set(results.map((r) => r.systemFingerprint).filter(Boolean) as string[])].slice(0, 10) },
    perf: {
      medianMs: median(okMs),
      latencyCv: mean > 0 ? sd / mean : NaN,
      calls: results.length,
      failures: results.filter((r) => !r.ok).length,
      errors: [...new Set(results.filter((r) => !r.ok).map((r) => `${r.status} ${r.error ?? ""}`.slice(0, 160)))].slice(0, 5),
      // Calls that thought before answering, and those whose thinking left no room for an answer.
      thinking: results.filter((r) => r.thinking).length,
      cut: results.filter((r) => r.cut).length,
    },
  };
}

/**
 * A run as the page and the command line make it: the preflight call (fixes a differently spelled model
 * name, or stops at once), the probes, then a stop when most calls failed: a report built on no answers
 * would read "no obvious problem" (an empty token count equals another empty one).
 */
export async function probe(ep: Endpoint, o: CollectOptions & { lang?: "zh" | "en" } = {}): Promise<{ profile: Profile; note?: string }> {
  const zh = (o.lang ?? "zh") === "zh";
  const { model, note } = await preflight(ep, o.lang, o.caller);
  const profile = await collect({ ...ep, model }, o);
  const { calls, failures, errors } = profile.perf;
  if (calls && failures > calls / 2) {
    throw new Error(zh ? `检测失败：${calls} 次调用里 ${failures} 次失败，结果不能用（${errors[0] ?? ""}）。` : `Check failed: ${failures} of ${calls} calls failed, no usable result (${errors[0] ?? ""}).`);
  }
  return { profile, note };
}

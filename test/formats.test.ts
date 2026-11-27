// The four API formats against a local server that answers like each vendor's native API.
import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import { chat, guessFormat, listModels, type ApiFormat } from "../src/client.ts";
import { TINY_PNG, WEATHER_TOOL } from "../src/probes.ts";

const seen: { url: string; headers: http.IncomingHttpHeaders; body: any }[] = [];
const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {};
  seen.push({ url: req.url!, headers: req.headers, body });
  const json = (j: unknown, status = 200) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(j));
  const u = req.url!;
  if (u === "/v1/messages") {
    if (body.tools) return json({ model: body.model, content: [{ type: "tool_use", name: "get_weather", input: { city: "Paris" } }], usage: { input_tokens: 40, output_tokens: 9 }, stop_reason: "tool_use" });
    return json({ model: body.model, content: [{ type: "text", text: "Hello from Claude" }], usage: { input_tokens: 12, output_tokens: 4 }, stop_reason: "end_turn" });
  }
  if (u.startsWith("/v1beta/models/") && u.endsWith(":generateContent")) {
    if (body.tools) return json({ modelVersion: "gemini-x", candidates: [{ content: { parts: [{ functionCall: { name: "get_weather", args: { city: "Paris" } } }] } }], usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 5 } });
    return json({ modelVersion: "gemini-x", candidates: [{ content: { parts: [{ text: "thinking…", thought: true }, { text: "Hello from Gemini" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 3, thoughtsTokenCount: 20 } });
  }
  if (u === "/v1/responses") return json({ model: body.model, status: "completed", output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: "Hello from Responses" }] }], usage: { input_tokens: 10, output_tokens: 30, output_tokens_details: { reasoning_tokens: 25 } } });
  if (u === "/v1/chat/completions") {
    if (body.model === "o-reasoner" && body.temperature !== undefined) return json({ error: { message: "Unsupported parameter: 'temperature' is not supported with this model." } }, 400);
    if (body.model === "o-reasoner" && body.max_tokens !== undefined) return json({ error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." } }, 400);
    return json({ model: body.model, choices: [{ message: { content: "Hello from OpenAI" }, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: 3 } });
  }
  if (u === "/v1/models") return json({ data: [{ id: "b-model" }, { id: "a-model" }] });
  if (u === "/v1beta/models") return json({ models: [{ name: "models/gemini-3.1-pro" }] });
  json({ error: { message: "not found" } }, 404);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => server.close());
const ep = (api: ApiFormat, model = "m") => ({ name: "x", baseUrl: base, apiKey: "sk-k", model, api });

test("the format follows the vendor's host; anything else is OpenAI-compatible", () => {
  assert.equal(guessFormat("https://api.anthropic.com"), "anthropic");
  assert.equal(guessFormat("https://generativelanguage.googleapis.com/v1beta"), "gemini");
  assert.equal(guessFormat("https://relay.example.com/v1"), "openai");
});

test("Anthropic Messages: x-api-key, images as base64 blocks, tools, usage", async () => {
  const r = await chat(ep("anthropic", "claude-x"), { messages: [{ role: "user", content: [{ type: "text", text: "hi" }, { type: "image_url", image_url: { url: TINY_PNG } }] }], max_tokens: 5, temperature: 1 });
  assert.equal(r.text, "Hello from Claude");
  assert.equal(r.usage?.prompt_tokens, 12);
  const s = seen.at(-1)!;
  assert.equal(s.headers["x-api-key"], "sk-k");
  assert.equal(s.headers["anthropic-version"], "2023-06-01");
  assert.equal(s.body.messages[0].content[1].type, "image");
  assert.equal(s.body.messages[0].content[1].source.media_type, "image/png");
  const t = await chat(ep("anthropic"), { messages: [{ role: "user", content: "weather?" }], tools: [WEATHER_TOOL] });
  assert.equal((t.toolCalls as any[])[0].function.name, "get_weather");
  assert.equal(seen.at(-1)!.body.tools[0].input_schema.type, "object");
});

test("Gemini: model in the path, thoughts kept out of the text, thought tokens counted", async () => {
  const r = await chat(ep("gemini", "gemini-3.1-pro"), { messages: [{ role: "user", content: "hi" }], max_tokens: 5, temperature: 1, response_format: { type: "json_object" } });
  assert.equal(r.text, "Hello from Gemini");
  assert.equal(r.usage?.prompt_tokens, 11);
  assert.equal(r.usage?.completion_tokens_details?.reasoning_tokens, 20);
  assert.match(seen.at(-1)!.url, /\/v1beta\/models\/gemini-3\.1-pro:generateContent/);
  assert.equal(seen.at(-1)!.body.generationConfig.responseMimeType, "application/json");
  const t = await chat(ep("gemini"), { messages: [{ role: "user", content: "weather?" }], tools: [WEATHER_TOOL] });
  assert.equal((t.toolCalls as any[])[0].function.name, "get_weather");
});

test("OpenAI Responses: input items, reasoning tokens, text from message items only", async () => {
  const r = await chat(ep("responses"), { messages: [{ role: "user", content: "hi" }], max_tokens: 5 });
  assert.equal(r.text, "Hello from Responses");
  assert.equal(r.usage?.completion_tokens_details?.reasoning_tokens, 25);
  assert.equal(seen.at(-1)!.body.input[0].content[0].type, "input_text");
  assert.ok(seen.at(-1)!.body.max_output_tokens >= 16);
});

test("a reasoning model that refuses temperature and max_tokens: asked again without them", async () => {
  const r = await chat(ep("openai", "o-reasoner"), { messages: [{ role: "user", content: "hi" }], max_tokens: 5, temperature: 1 });
  assert.ok(r.ok, r.error);
  const last = seen.at(-1)!.body;
  assert.equal(last.temperature, undefined);
  assert.equal(last.max_tokens, undefined);
  assert.equal(last.max_completion_tokens, 5);
});

test("model lists from /models (OpenAI-style and Gemini-style)", async () => {
  assert.deepEqual(await listModels({ name: "x", baseUrl: base, apiKey: "k", api: "openai" }), ["a-model", "b-model"]);
  assert.deepEqual(await listModels({ name: "x", baseUrl: base + "/v1beta", apiKey: "k", api: "gemini" }), ["gemini-3.1-pro"]);
});

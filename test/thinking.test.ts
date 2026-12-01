import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { chat } from "../src/client.ts";

// A relay that turns thinking on: with a small output limit the thinking uses it all and no answer
// comes back (seen on a Claude Code-backed gateway, and on reasoning models). Asked once more, with room.
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
function stub(replies: unknown[]) {
  const bodies: any[] = [];
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify(replies[Math.min(bodies.length - 1, replies.length - 1)]), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return bodies;
}
const req = { messages: [{ role: "user" as const, content: "Pick a random letter. Reply with the letter only." }], max_tokens: 10 };

test("Anthropic format: a thinking block and no text at the limit → asked again with room to answer", async () => {
  const bodies = stub([
    { type: "message", model: "m", content: [{ type: "thinking", thinking: "", signature: "x" }], stop_reason: "max_tokens", usage: { input_tokens: 520, output_tokens: 10 } },
    { type: "message", model: "m", content: [{ type: "thinking", thinking: "", signature: "x" }, { type: "text", text: "Q" }], stop_reason: "end_turn", usage: { input_tokens: 520, output_tokens: 14 } },
  ]);
  const r = await chat({ name: "relay", baseUrl: "https://relay.example", apiKey: "k", model: "m", api: "anthropic" }, req);
  assert.equal(r.text, "Q");
  assert.equal(r.thinking, true);
  assert.equal(r.cut, true);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].max_tokens, 4096);
});

test("OpenAI format: reasoning tokens used the limit, empty content → asked again; once only", async () => {
  const empty = { choices: [{ message: { content: "" }, finish_reason: "length" }], usage: { completion_tokens: 10, completion_tokens_details: { reasoning_tokens: 10 } } };
  const bodies = stub([empty, empty]);
  const r = await chat({ name: "relay", baseUrl: "https://relay.example", apiKey: "k", model: "m" }, req);
  assert.equal(r.text, "");
  assert.equal(r.cut, true);
  assert.equal(bodies.length, 2, "never more than one extra call");
});

test("no thinking, or a normal answer: one call, nothing marked", async () => {
  const bodies = stub([{ choices: [{ message: { content: "K" }, finish_reason: "stop" }], usage: { completion_tokens: 2 } }]);
  const r = await chat({ name: "relay", baseUrl: "https://relay.example", apiKey: "k", model: "m" }, req);
  assert.equal(r.text, "K");
  assert.ok(!r.thinking && !r.cut);
  assert.equal(bodies.length, 1);
  // A token-count probe (max_tokens 1) is never asked again: it only needs the prompt count.
  const b2 = stub([{ type: "message", content: [{ type: "thinking", thinking: "" }], stop_reason: "max_tokens", usage: { input_tokens: 9, output_tokens: 1 } }]);
  await chat({ name: "relay", baseUrl: "https://relay.example", apiKey: "k", model: "m", api: "anthropic" }, { ...req, max_tokens: 1 });
  assert.equal(b2.length, 1);
});

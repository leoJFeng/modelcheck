import assert from "node:assert/strict";
import { test } from "node:test";
import { preflight, sameModel, type Caller } from "../src/client.ts";
import { probe } from "../src/collect.ts";

const ep = { name: "relay", baseUrl: "http://fake", apiKey: "x", model: "claude-sonnet-5.5" };
// A relay that only knows the dashed spelling (as www.interviewcoder.ai: claude-sonnet-5-5).
const dashed: Caller = async (e) =>
  e.model === "claude-sonnet-5-5" ? { ok: true, status: 200, text: "ok", ms: 1, usage: { prompt_tokens: 10, completion_tokens: 1 } } : { ok: false, status: 503, text: "", error: "No available accounts", ms: 1 };
const lister = async () => ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-4-5-20251001"];

test("model spellings: dots, dashes, date suffix", () => {
  assert.ok(sameModel("claude-sonnet-5.5", "claude-sonnet-5-5"));
  assert.ok(sameModel("claude-haiku-4.5", "claude-haiku-4-5-20251001"));
  assert.ok(!sameModel("claude-sonnet-5.5", "claude-sonnet-5"));
  assert.ok(!sameModel("claude-opus-5.5", "claude-sonnet-5-5"));
});

test("preflight: a differently spelled name is corrected to the endpoint's own", async () => {
  const r = await preflight(ep, "zh", dashed, lister);
  assert.equal(r.model, "claude-sonnet-5-5");
  assert.match(r.note!, /claude-sonnet-5-5/);
  assert.deepEqual(await preflight({ ...ep, model: "claude-sonnet-5-5" }, "zh", dashed, lister), { model: "claude-sonnet-5-5" });
});

test("preflight: nothing works → stops at once with the error and a hint", async () => {
  await assert.rejects(preflight({ ...ep, model: "gpt-9" }, "zh", dashed, lister), /503 No available accounts.*模型列表里没有 gpt-9/);
  await assert.rejects(preflight(ep, "en", dashed, async () => { throw new Error("401"); }), /does not answer \(503/);
});

test("probe: most calls failing is a failed check, not 'no obvious problem'", async () => {
  let n = 0;
  // Answers the preflight, then fails everything (an upstream that ran out of accounts mid-run).
  const flaky: Caller = async () => (n++ === 0 ? { ok: true, status: 200, text: "ok", ms: 1 } : { ok: false, status: 503, text: "", error: "No available accounts", ms: 1 });
  await assert.rejects(probe(ep, { caller: flaky, samples: 2, equalitySamples: 1, hlwySamples: 2, tokenizerRounds: 1 }), /检测失败.*No available accounts/);
});

// Checking without a reference: only what the endpoint shows by itself.
import assert from "node:assert/strict";
import { test } from "node:test";
import { assess } from "../src/assess.ts";
import { collect } from "../src/collect.ts";
import { expectations } from "../src/expect.ts";
import { assessmentMarkdown } from "../src/report.ts";
import { fakeCaller, modelA, modelB, type FakeModel } from "./fake.ts";

const run = (m: FakeModel, claimed: string, seed = 3) => collect({ name: "relay", baseUrl: "http://fake", apiKey: "x", model: claimed }, { caller: fakeCaller(m, seed), samples: 5, equalitySamples: 3, concurrency: 8, seed });

test("expectations from the claimed name are conservative", () => {
  assert.deepEqual(expectations("gpt-5"), { vendor: "OpenAI", tools: true, vision: true, reasoning: undefined, quizMin: 11, tier: "large" });
  assert.equal(expectations("gpt-4o-mini").tier, "small");
  assert.equal(expectations("claude-sonnet-4.5").vendor, "Anthropic");
  assert.equal(expectations("deepseek-reasoner").reasoning, true);
  assert.equal(expectations("deepseek-v4-flash").vision, undefined, "no vision rule where not every model has it");
  assert.equal(expectations("my-private-model").vendor, undefined);
});

test("the real thing claiming its own name: no obvious problem (and never 'consistent')", async () => {
  const a = assess(await run(modelA, "gpt-5"));
  assert.equal(a.verdict, "no-issue", JSON.stringify(a.evidence.map((e) => [e.id, e.outcome, e.detail])));
  assert.match(a.evidence.find((e) => e.id === "note")!.detail, /同家族降级/);
});

test("another vendor's model behind a GPT name: likely a problem (identity, missing tools and images)", async () => {
  const a = assess(await run(modelB, "gpt-5"));
  assert.equal(a.verdict, "likely-fake");
  assert.equal(a.evidence.find((e) => e.id === "identity")!.outcome, "mismatch");
  assert.equal(a.evidence.find((e) => e.id === "capabilities")!.outcome, "mismatch");
});

test("mixed routing, a weak quiz and cut-short answers show without a reference", async () => {
  assert.equal(assess(await run({ ...modelA, mix: { other: modelB, share: 0.3 } }, "gpt-5")).verdict, "likely-fake");
  const weak = assess(await run({ ...modelA, smart: 0.6, longTokens: 90 }, "gpt-5"));
  assert.equal(weak.evidence.find((e) => e.id === "quiz")!.outcome, "mismatch");
  assert.equal(weak.evidence.find((e) => e.id === "long")!.outcome, "mismatch");
  assert.equal(weak.verdict, "likely-fake");
  assert.match(assessmentMarkdown(await run(modelA, "gpt-5"), assess(await run(modelA, "gpt-5")), "zh"), /粗判报告（无参照）/);
});

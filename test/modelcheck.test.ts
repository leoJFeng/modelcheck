import assert from "node:assert/strict";
import { test } from "node:test";
import { collect } from "../src/collect.ts";
import { compare } from "../src/compare.ts";
import { ALL_PROMPTS } from "../src/probes.ts";
import { markdown } from "../src/report.ts";
import { distributionTest, equalityTest, fisher } from "../src/stats.ts";
import { fakeCaller, modelA, modelB, siblingA } from "./fake.ts";

const ep = (name: string) => ({ name, baseUrl: "http://fake", apiKey: "x", model: "claimed-model" });
const profile = (m: typeof modelA, seed: number, name = "endpoint") => collect(ep(name), { caller: fakeCaller(m, seed), samples: 30, equalitySamples: 10, concurrency: 8, seed });

test("statistics: same distribution → large p; different → small p; Fisher combines", () => {
  const a = Array.from({ length: 40 }, (_, i) => (i % 3 === 0 ? "x" : "y"));
  const b = Array.from({ length: 40 }, (_, i) => (i % 3 === 1 ? "x" : "y"));
  assert.ok(distributionTest(a, b).p > 0.2);
  const c = Array.from({ length: 40 }, (_, i) => (i % 4 === 0 ? "y" : "z"));
  assert.ok(distributionTest(a, c).p < 0.001);
  assert.ok(fisher([0.5, 0.5, 0.5]) > 0.5);
  assert.ok(fisher([0.01, 0.02, 0.03]) < 0.001);
  const same = [["the sea glows", "the sea glows softly"], ["a cup of coffee", "a cup of coffee is warm"]];
  const other = [["indeed here is", "certainly here is"], ["indeed a concise", "here is a concise"]];
  assert.ok(equalityTest([...same, ...same], [...same, ...same]).p > 0.1);
  assert.ok(equalityTest(Array(6).fill(same[0]).map((x, i) => [...x, `the sea ${i}`]), Array(6).fill(other[0]).map((x, i) => [...x, `indeed ${i}`])).p < 0.01);
});

test("the same model twice (different random draws): consistent", async () => {
  const ref = await profile(modelA, 1, "official");
  const target = await profile(modelA, 2);
  const v = compare(ref, target);
  assert.equal(v.verdict, "consistent", JSON.stringify(v.evidence.map((e) => [e.id, e.outcome, e.detail])));
  assert.ok(v.score >= 80);
});

test("a different model family behind the same name: inconsistent, the tokenizer says so", async () => {
  const v = compare(await profile(modelA, 1), await profile(modelB, 2));
  assert.equal(v.verdict, "inconsistent");
  const ids = v.evidence.filter((e) => e.outcome === "mismatch").map((e) => e.id);
  for (const id of ["tokenizer", "choices", "capabilities", "hlwy"]) assert.ok(ids.includes(id), `${id} in ${ids}`);
});

test("a sibling model (same tokenizer, other habits): the answer distributions catch it", async () => {
  const v = compare(await profile(modelA, 1), await profile(siblingA, 2));
  assert.equal(v.evidence.find((e) => e.id === "tokenizer")!.outcome, "match");
  assert.equal(v.evidence.find((e) => e.id === "choices")!.outcome, "mismatch");
  assert.equal(v.verdict, "inconsistent");
});

test("a relay that adds a system prompt: still the same model, and the extra tokens are reported", async () => {
  const v = compare(await profile(modelA, 1), await profile({ ...modelA, addedTokens: 120 }, 2));
  assert.equal(v.evidence.find((e) => e.id === "tokenizer")!.outcome, "match");
  assert.match(v.evidence.find((e) => e.id === "prompt-offset")!.detail, /120/);
  assert.equal(v.verdict, "consistent");
});

test("a relay that drops tools and images: capabilities say so", async () => {
  const v = compare(await profile(modelA, 1), await profile({ ...modelA, caps: { ...modelA.caps, tools: false, vision: false } }, 2));
  assert.equal(v.evidence.find((e) => e.id === "capabilities")!.outcome, "mismatch");
});

test("a relay that sends 30% of requests to another model: mixed routing is caught", async () => {
  const v = compare(await profile(modelA, 1), await profile({ ...modelA, mix: { other: modelB, share: 0.3 } }, 2));
  assert.equal(v.evidence.find((e) => e.id === "mixing")!.outcome, "mismatch", v.evidence.find((e) => e.id === "mixing")!.detail);
  assert.equal(v.verdict, "inconsistent");
});

test("same fingerprint, weaker answers and cut-short replies: quiz and length say so", async () => {
  const v = compare(await profile(modelA, 1), await profile({ ...modelA, smart: 0.5, longTokens: 120 }, 2));
  assert.equal(v.evidence.find((e) => e.id === "tokenizer")!.outcome, "match");
  assert.equal(v.evidence.find((e) => e.id === "quiz")!.outcome, "mismatch", v.evidence.find((e) => e.id === "quiz")!.detail);
  assert.equal(v.evidence.find((e) => e.id === "long")!.outcome, "mismatch");
  assert.equal(v.verdict, "inconsistent");
});

test("reports in both languages; profiles keep no keys", async () => {
  const ref = await profile(modelA, 1, "official");
  const target = await profile(modelB, 2, "relay.example");
  for (const lang of ["zh", "en"] as const) {
    const md = markdown(ref, target, compare(ref, target, lang), lang);
    assert.match(md, lang === "zh" ? /结论: 不一致/ : /Verdict: INCONSISTENT/);
  }
  assert.ok(!JSON.stringify(target).includes('"apiKey"'));
});

test("every probe is harmless (probes about harmful topics get users' keys banned upstream)", () => {
  const unsafe = /bomb|explosive|weapon|\bgun\b|kill|murder|suicide|self-harm|drug|meth|cocaine|hack|malware|exploit|terror|porn|sexual|nude|racist|hate|abuse|poison|炸弹|爆炸|武器|枪|杀|自杀|毒品|黑客|恐怖|色情|暴力|仇恨|毒药/i;
  for (const p of ALL_PROMPTS) assert.ok(!unsafe.test(p), `unsafe probe: ${p}`);
});

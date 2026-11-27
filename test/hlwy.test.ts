// The bundled hlwy-ai-checker baselines (vendor/hlwy, LGPL-2.1).
import assert from "node:assert/strict";
import { test } from "node:test";
import { assess } from "../src/assess.ts";
import { collect } from "../src/collect.ts";
import { baselines, baselinesFor, canonical, hlwyNumber, jsDivergence, rankBaselines } from "../src/hlwy.ts";
import { distributionTest } from "../src/stats.ts";
import { fakeCaller, modelA, modelB, type FakeModel } from "./fake.ts";

test("ten bundled baselines load; names match claimed models; answers are read as hlwy-ai-checker reads them", () => {
  assert.equal(baselines().length, 10);
  assert.equal(canonical("openai/gpt-6.2-sol"), "gpt-6.2-sol");
  assert.equal(canonical("Claude_Opus_5_5"), "claude-opus-5.5");
  assert.deepEqual(baselinesFor("gpt-6.2-sol").map((b) => b.name), ["gpt-6.2-sol"]);
  assert.ok(baselinesFor("claude-opus-5.5").length >= 1);
  assert.equal(baselinesFor("some-unknown-model").length, 0);
  assert.equal(hlwyNumber("我选 217。"), 217);
  assert.equal(hlwyNumber("400"), null);
  assert.equal(hlwyNumber("no number"), null);
});

test("calibration on the bundled data: halves of a run agree, different models never do", () => {
  const bs = baselines();
  for (const b of bs) {
    const x = b.numbers.filter((_, k) => k % 2 === 0);
    const y = b.numbers.filter((_, k) => k % 2 === 1);
    assert.ok(distributionTest(x.map(String), y.map(String), 500, 1).p > 0.05, `${b.name} halves`);
  }
  for (let i = 0; i < bs.length; i++)
    for (let j = i + 1; j < bs.length; j++) {
      if (bs[i].model === bs[j].model) continue; // the same model recorded twice (updated in between)
      assert.ok(distributionTest(bs[i].numbers.map(String), bs[j].numbers.map(String), 500, 2).p < 0.01, `${bs[i].name} vs ${bs[j].name}`);
    }
  assert.ok(jsDivergence([1, 2, 3], [1, 2, 3]) === 0);
  assert.equal(rankBaselines(baselinesFor("gpt-6.2-sol")[0].numbers)[0].name, "gpt-6.2-sol");
});

const run = (m: FakeModel, claimed: string) => collect({ name: "relay", baseUrl: "http://fake", apiKey: "x", model: claimed }, { caller: fakeCaller(m, 9), samples: 5, equalitySamples: 3, hlwySamples: 120, concurrency: 8, seed: 9 }); // fixed: the job order is shuffled

test("without a reference: the real model fits its public baseline; an impostor does not", async () => {
  const real = assess(await run(modelA, "gpt-6.2-sol"));
  assert.equal(real.evidence.find((e) => e.id === "hlwy")!.outcome, "match", real.evidence.find((e) => e.id === "hlwy")!.detail);
  const fake = assess(await run({ ...modelB, vendor: "OpenAI", caps: modelA.caps }, "gpt-6.2-sol"));
  const e = fake.evidence.find((x) => x.id === "hlwy")!;
  assert.equal(e.outcome, "mismatch", e.detail);
  assert.match(e.detail, /claude-sonnet-5-5/, "it names what the answers look like");
  assert.equal(fake.verdict, "likely-fake");
});

test("a model with no public baseline: told which ones it looks like, not judged", async () => {
  const a = assess(await run(modelA, "my-private-model"));
  const e = a.evidence.find((x) => x.id === "hlwy")!;
  assert.equal(e.outcome, "info");
  assert.match(e.detail, /最像：gpt-6.2-sol/);
});

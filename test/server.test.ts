// The web page's API end to end: a fake OpenAI-compatible upstream ("real" and "fake" models), a
// check started like the page does, polled to the end. Keys must never come back from the API.
import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import { fakeCaller, modelA, modelB } from "./fake.ts";
import { mp4, seedanceC2pa } from "./mp4fixture.ts";

const real = fakeCaller(modelA, 1);
const fake = fakeCaller(modelB, 2);
const upstream = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const j = JSON.parse(body || "{}");
  if (req.headers.authorization !== "Bearer sk-test-secret") return res.writeHead(401).end('{"error":{"message":"bad key"}}');
  const r = await (j.model === "real" ? real : fake)({ name: "x", baseUrl: "", apiKey: "", model: j.model }, j);
  if (!r.ok) return res.writeHead(r.status, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: r.error } }));
  res.writeHead(200, { "Content-Type": "application/json" }).end(
    JSON.stringify({
      model: j.model,
      usage: r.usage,
      choices: [{ finish_reason: "stop", message: { content: r.text, tool_calls: r.toolCalls }, logprobs: r.logprobs ? { content: r.logprobs } : undefined }],
    }),
  );
});
await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
const up = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/v1`;

const { server } = await import("../src/server.ts");
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => {
  server.close();
  upstream.close();
});

const post = (body: unknown, origin = base) => fetch(`${base}/api/jobs`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, j: await r.json() }));

test("a check from the page: reference and endpoint probed, verdict back, keys never returned", { timeout: 120_000 }, async () => {
  const body = {
    mode: "compare",
    depth: "quick",
    lang: "zh",
    saveRef: false,
    target: { base: up, model: "fake", key: "sk-test-secret", name: "relay" },
    ref: { kind: "endpoint", base: up, model: "real", key: "sk-test-secret", name: "official" },
  };
  const start = await post(body);
  assert.equal(start.status, 200, JSON.stringify(start.j));
  // One run at a time.
  assert.match((await post(body)).j.error, /已经有一个检测在运行/);
  let j: Record<string, any> = start.j;
  for (let i = 0; i < 200 && j.status === "running"; i++) {
    await new Promise((r) => setTimeout(r, 200));
    j = await fetch(`${base}/api/jobs/${start.j.id}`).then((r) => r.json());
  }
  assert.equal(j.status, "done", j.error);
  assert.equal(j.verdict.verdict, "inconsistent");
  assert.ok(j.done === j.total && j.total > 100);
  assert.ok(!JSON.stringify(j).includes("sk-test-secret"), "the key never comes back");
  assert.match(j.report, /结论: 不一致/);
});

test("other websites cannot start a run; bad input is refused plainly", async () => {
  assert.equal((await post({ mode: "compare" }, "https://evil.example")).status, 403);
  assert.match((await post({ mode: "compare", target: { base: "ftp://x", model: "m", key: "k" }, ref: { kind: "profile", profile: "none.json" } })).j.error, /http/);
  assert.match((await post({ mode: "compare", target: { base: up, model: "m", key: "k" }, ref: { kind: "profile", profile: "../../etc/passwd" } })).j.error, /参照档案/);
  const page = await fetch(base + "/").then((r) => r.text());
  assert.match(page, /只用测试 key，用完马上删除/);
});

test("no reference at hand: the page runs a rough check of the endpoint alone", { timeout: 120_000 }, async () => {
  const start = await post({ mode: "compare", depth: "quick", target: { base: up, model: "fake", key: "sk-test-secret" }, ref: { kind: "none" } });
  assert.equal(start.status, 200, JSON.stringify(start.j));
  let j: Record<string, any> = start.j;
  for (let i = 0; i < 200 && j.status === "running"; i++) {
    await new Promise((r) => setTimeout(r, 200));
    j = await fetch(`${base}/api/jobs/${start.j.id}`).then((r) => r.json());
  }
  assert.equal(j.status, "done", j.error);
  assert.ok(j.assessment && !j.verdict && !j.refProfile);
  assert.match(j.report, /粗判报告/);
  assert.ok(!JSON.stringify(j).includes("sk-test-secret"));
});

test("a video file from the page: checked locally, no key", async () => {
  const file = mp4({ w: 854, h: 480, seconds: 5, audio: true, c2pa: seedanceC2pa() });
  const q = new URLSearchParams({ provider: "seedance", model: "doubao-seedance-2-0", name: "relay.mp4" });
  const r = await fetch(`${base}/api/video?${q}`, { method: "POST", headers: { Origin: base }, body: file }).then((x) => x.json());
  assert.equal(r.verdict, "likely-fake", JSON.stringify(r));
  assert.match(r.report, /视频检测报告/);
  assert.match(r.report, /doubao-seedance-2-5/);
  const bad = await fetch(`${base}/api/video`, { method: "POST", headers: { Origin: "https://evil.example" }, body: file });
  assert.equal(bad.status, 403);
  const junk = await fetch(`${base}/api/video`, { method: "POST", headers: { Origin: base }, body: "not a video" }).then((x) => x.json());
  assert.match(junk.error, /MP4/);
});

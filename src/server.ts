#!/usr/bin/env node
/**
 * The web page: node src/server.ts, then open http://127.0.0.1:8787
 *
 * Runs on your own computer and listens on 127.0.0.1 only. Keys typed into the page stay in this
 * process's memory for the run and are dropped when it ends: never written to disk or logged.
 * One check at a time (relays rate-limit, and so should we). Finished runs are forgotten after 30 min.
 *
 * Public mode (MODELCHECK_PUBLIC=1, docs/deploy.md), for a site open to anyone behind a proxy:
 * endpoints must be public hosts (guard.ts), a few checks at once with limits per visitor, reference
 * profiles are offered for download and never saved, videos up to 100 MB. MODELCHECK_ORIGIN is the
 * site's origin; MODELCHECK_SOCKET a unix socket to listen on instead of a port.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { plannedCalls, probe, type CollectOptions, type Profile } from "./collect.ts";
import { assess, type Assessment } from "./assess.ts";
import { catalogView } from "./catalog.ts";
import { API_FORMATS, guessFormat, listModels, type ApiFormat } from "./client.ts";
import { compare, type Lang, type Verdict } from "./compare.ts";
import { assessmentMarkdown, markdown, videoMarkdown } from "./report.ts";
import { checkVideoBytes, type VideoClaim } from "./video/check.ts";
import { assertPublicUrl, isPublicMode, Limits } from "./guard.ts";

const PUBLIC = isPublicMode();
const MAX_VIDEO = (PUBLIC ? 100 : 300) * 1024 * 1024;
const ORIGIN = process.env.MODELCHECK_ORIGIN?.replace(/\/+$/, "");
const limits = new Limits(Number(process.env.MODELCHECK_MAX_JOBS) || 4, 1, Number(process.env.MODELCHECK_PER_HOUR) || 10);
/** The visitor: behind the proxy, the address it puts first in X-Forwarded-For (public mode only). */
const clientOf = (req: http.IncomingMessage) => (PUBLIC ? String(req.headers["x-forwarded-for"] ?? "").split(",")[0]!.trim() : "") || req.socket.remoteAddress || "?";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROFILES = path.join(ROOT, "profiles");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";

type EndpointIn = { base: string; model: string; key: string; name?: string; api: ApiFormat };
type Job = {
  id: string;
  status: "running" | "done" | "failed";
  phase: string;
  done: number;
  total: number;
  startedAt: number;
  error?: string;
  verdict?: Verdict;
  assessment?: Assessment;
  report?: string;
  refProfile?: Profile;
  targetProfile?: Profile;
  savedAs?: string;
  /** The model name was corrected to the endpoint's own spelling. */
  notes?: string[];
};
const jobs = new Map<string, Job>();
let busy = false;

const PRESETS: Record<string, CollectOptions> = {
  quick: { samples: 10, equalitySamples: 5, tokenizerRounds: 2, hlwySamples: 60 },
  standard: { samples: 20, equalitySamples: 10, tokenizerRounds: 3, hlwySamples: 100 },
  thorough: { samples: 40, equalitySamples: 20, tokenizerRounds: 4, hlwySamples: 200 },
};

function checkEndpoint(e: unknown, label: string): EndpointIn {
  const x = (e ?? {}) as Record<string, unknown>;
  const base = String(x.base ?? "").trim();
  const model = String(x.model ?? "").trim();
  const key = String(x.key ?? "").trim();
  if (!/^https?:\/\/[^\s]+$/i.test(base)) throw new Error(`${label}：接口地址要以 http:// 或 https:// 开头`);
  if (!model || model.length > 200) throw new Error(`${label}：请填写模型名`);
  if (!key || key.length > 500) throw new Error(`${label}：请填写 key`);
  let name = String(x.name ?? "").trim().slice(0, 80);
  if (!name) name = new URL(base).host;
  const api = API_FORMATS.some((f) => f.id === x.api) ? (x.api as ApiFormat) : guessFormat(base);
  return { base, model, key, name, api };
}

const asEndpoint = (e: EndpointIn) => ({ name: e.name!, baseUrl: e.base, apiKey: e.key, model: e.model, api: e.api });
const safeName = (s: string) => s.replace(/[^\w.-]+/g, "_").slice(0, 80);

function listProfiles() {
  if (!fs.existsSync(PROFILES)) return [];
  return fs
    .readdirSync(PROFILES)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      try {
        const p = JSON.parse(fs.readFileSync(path.join(PROFILES, f), "utf8")) as Profile;
        return p.tool === "modelcheck" ? { file: f, model: p.model, endpoint: p.endpoint, createdAt: p.createdAt } : null;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

async function start(body: Record<string, unknown>, client: string): Promise<Job> {
  if (!PUBLIC && busy) throw new Error("已经有一个检测在运行，请等它结束");
  const preset = PRESETS[String(body.depth)] ?? PRESETS.standard;
  const lang: Lang = body.lang === "en" ? "en" : "zh";
  const mode = body.mode === "profile" ? "profile" : "compare";
  // The keys live only in these local variables (and the calls made with them).
  let target: EndpointIn | null = mode === "compare" ? checkEndpoint(body.target, "被测接口") : null;
  let refEndpoint: EndpointIn | null = null;
  let refProfile: Profile | null = null;
  const ref = (body.ref ?? {}) as Record<string, unknown>;
  const rough = mode === "compare" && ref.kind === "none";
  if (mode === "profile" || ref.kind === "endpoint") refEndpoint = checkEndpoint(ref, "参照接口");
  else if (!rough) {
    const file = path.basename(String(ref.profile ?? ""));
    if (!file || !fs.existsSync(path.join(PROFILES, file))) throw new Error("请选择一份参照档案");
    refProfile = JSON.parse(fs.readFileSync(path.join(PROFILES, file), "utf8")) as Profile;
  }
  if (PUBLIC) {
    for (const e of [refEndpoint, target]) if (e) await assertPublicUrl(e.base, `${e === target ? "被测" : "参照"}接口地址`);
    const why = limits.take(client);
    if (why) throw new Error(why);
  }
  const perEndpoint = plannedCalls(preset);
  const job: Job = { id: crypto.randomBytes(8).toString("hex"), status: "running", phase: "", done: 0, total: perEndpoint * ((refEndpoint ? 1 : 0) + (target ? 1 : 0)), startedAt: Date.now() };
  jobs.set(job.id, job);
  busy = true;
  void (async () => {
    let offset = 0;
    const progress = (phase: string) => (d: number) => {
      job.phase = phase;
      job.done = offset + d;
    };
    try {
      if (refEndpoint) {
        const r = await probe(asEndpoint(refEndpoint), { ...preset, lang, concurrency: 4, onProgress: progress("reference") });
        refProfile = r.profile;
        if (r.note) (job.notes ??= []).push(r.note);
        offset += perEndpoint;
        if (body.saveRef !== false && !PUBLIC) {
          fs.mkdirSync(PROFILES, { recursive: true });
          job.savedAs = `${safeName(refProfile.model)}-${safeName(refProfile.endpoint)}-${refProfile.createdAt.slice(0, 10)}.json`;
          fs.writeFileSync(path.join(PROFILES, job.savedAs), JSON.stringify(refProfile, null, 1));
        }
        refEndpoint = null; // drop the key
      }
      if (refProfile) job.refProfile = refProfile;
      if (target) {
        const { profile: tp, note } = await probe(asEndpoint(target), { ...preset, lang, concurrency: 4, onProgress: progress("target") });
        if (note) (job.notes ??= []).push(note);
        target = null; // drop the key
        job.targetProfile = tp;
        if (refProfile) {
          job.verdict = compare(refProfile, tp, lang);
          job.report = markdown(refProfile, tp, job.verdict, lang);
        } else {
          job.assessment = assess(tp, lang);
          job.report = assessmentMarkdown(tp, job.assessment, lang);
        }
        if (job.notes) job.report = job.notes.map((n) => `> ${n}

`).join("") + job.report;
      }
      job.status = "done";
    } catch (e) {
      job.status = "failed";
      job.error = (e as Error).message;
    } finally {
      refEndpoint = null;
      target = null;
      busy = false;
      if (PUBLIC) limits.release(client);
      job.done = job.total;
    }
  })();
  return job;
}

const view = (j: Job) => ({ id: j.id, status: j.status, phase: j.phase, done: j.done, total: j.total, error: j.error, verdict: j.verdict, assessment: j.assessment, report: j.report, savedAs: j.savedAs, notes: j.notes, refProfile: j.refProfile, targetProfile: j.targetProfile });

function send(res: http.ServerResponse, status: number, body: unknown, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let n = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    n += c.length;
    if (n > 64 * 1024) throw new Error("请求太大");
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

export const server = http.createServer(async (req, res) => {
  try {
    // Only pages served by this tool may call it (no other site in the browser can start a run).
    const origin = req.headers.origin;
    const allowed = PUBLIC ? origin === ORIGIN : /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin ?? "");
    if (req.method === "POST" && (PUBLIC ? !allowed : origin && !allowed)) return send(res, 403, { error: "forbidden" });
    const url = new URL(req.url ?? "/", "http://local");
    if (req.method === "GET" && url.pathname === "/") return send(res, 200, fs.readFileSync(path.join(ROOT, "web", "index.html"), "utf8"), "text/html; charset=utf-8");
    if (req.method === "GET" && url.pathname === "/api/profiles") return send(res, 200, { public: PUBLIC, source: /^https:\/\//.test(process.env.MODELCHECK_SOURCE_URL ?? "") ? process.env.MODELCHECK_SOURCE_URL : undefined, maxVideoMb: MAX_VIDEO / 1024 / 1024, profiles: listProfiles(), presets: Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [k, plannedCalls(v)])), catalog: catalogView(), formats: API_FORMATS });
    // The endpoint's own model list (the key is used for this one request and dropped).
    if (req.method === "POST" && url.pathname === "/api/models") {
      const b = await readJson(req);
      const e = checkEndpoint({ ...b, model: "-" }, "接口");
      if (PUBLIC) await assertPublicUrl(e.base);
      if (PUBLIC && !limits.ping(clientOf(req))) return send(res, 429, { error: "请求太频繁，请稍后再试" });
      return send(res, 200, { models: await listModels({ name: e.name!, baseUrl: e.base, apiKey: e.key, api: e.api }) });
    }
    if (req.method === "POST" && url.pathname === "/api/jobs") return send(res, 200, view(await start(await readJson(req), clientOf(req))));
    // A video file to check (the bytes are read here and dropped; nothing is sent anywhere).
    if (req.method === "POST" && url.pathname === "/api/video") {
      const chunks: Buffer[] = [];
      let n = 0;
      for await (const c of req) {
        n += c.length;
        if (n > MAX_VIDEO) return send(res, 413, { error: `文件太大（最大 ${MAX_VIDEO / 1024 / 1024} MB）` });
        chunks.push(c);
      }
      if (PUBLIC && !limits.ping(clientOf(req))) return send(res, 429, { error: "请求太频繁，请稍后再试" });
      const q = url.searchParams;
      const p = q.get("provider");
      const claim: VideoClaim = {
        provider: p === "seedance" || p === "minimax" ? p : "auto",
        model: q.get("model") || undefined,
        resolution: q.get("resolution") || undefined,
        seconds: q.get("seconds") ? Number(q.get("seconds")) : undefined,
        audio: q.get("audio") === "yes" ? true : q.get("audio") === "no" ? false : undefined,
      };
      const lang: Lang = q.get("lang") === "en" ? "en" : "zh";
      const v = checkVideoBytes(new Uint8Array(Buffer.concat(chunks)), claim, lang);
      return send(res, 200, { verdict: v.verdict, score: v.score, summary: v.summary, evidence: v.evidence, facts: { ...v.facts, c2pa: v.facts.c2pa && { ...v.facts.c2pa, assertions: Object.keys(v.facts.c2pa.assertions) } }, report: videoMarkdown(q.get("name") || "video.mp4", claim, v, lang) });
    }
    const m = /^\/api\/jobs\/([a-f0-9]{16})$/.exec(url.pathname);
    if (req.method === "GET" && m) {
      const j = jobs.get(m[1]);
      return j ? send(res, 200, view(j)) : send(res, 404, { error: "not found" });
    }
    send(res, 404, { error: "not found" });
  } catch (e) {
    send(res, 400, { error: (e as Error).message });
  }
});

// Forget finished runs after 30 minutes.
setInterval(() => {
  for (const [id, j] of jobs) if (j.status !== "running" && Date.now() - j.startedAt > 30 * 60_000) jobs.delete(id);
}, 60_000).unref();

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sock = process.env.MODELCHECK_SOCKET;
  if (PUBLIC && !ORIGIN) throw new Error("MODELCHECK_PUBLIC=1 needs MODELCHECK_ORIGIN (e.g. https://check.example.com)");
  if (sock) {
    fs.rmSync(sock, { force: true });
    server.listen(sock, () => {
      // The site is public anyway: any local user (the proxy) may connect.
      fs.chmodSync(sock, 0o666);
      console.log(`ModelCheck${PUBLIC ? " (public)" : ""}: ${sock}`);
    });
  } else server.listen(PORT, HOST, () => console.log(`ModelCheck${PUBLIC ? " (public)" : ""}: http://${HOST}:${PORT}  (Ctrl+C to stop)`));
}

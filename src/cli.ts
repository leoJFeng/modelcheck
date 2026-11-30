#!/usr/bin/env node
/**
 * modelcheck profile --base URL --model M --key-env VAR [--name N] [--out file.json]
 *     Record a reference profile from an endpoint you trust (e.g. the vendor's own API).
 * modelcheck compare --ref profile.json --base URL --model M --key-env VAR [--name N] [--report r.md] [--lang zh|en]
 *     Probe an endpoint and compare it with the reference. Exit code 0 consistent, 1 uncertain, 2 inconsistent.
 * modelcheck assess --base URL --model M --key-env VAR [--report r.md] [--lang zh|en]
 *     No reference at hand: a rough check of what the endpoint shows by itself (mixed routing, identity,
 *     capabilities, basic quiz, cut-short answers). Exit code 0 no obvious problem, 1 suspicious, 2 likely a problem.
 * modelcheck video file.mp4 --provider seedance|minimax|auto [--model M] [--resolution 1080p] [--seconds 5] [--audio yes|no]
 *     Check a video file a relay returned: Content Credentials (C2PA), encoder fingerprint, specification.
 *     No key, no cost. Exit code 0 original / no problem, 1 suspicious or cannot tell, 2 likely not the claimed model.
 * Common: --api openai|anthropic|gemini|responses (default: from the vendor's host, else openai), --samples 20 (per free-choice question), --eq-samples 10 (per open prompt), --hlwy-samples 100
 *     (public baselines in vendor/hlwy), --concurrency 4.
 * Keys are read from environment variables (default MODELCHECK_KEY) or a .env file, never from the command line.
 */
import fs from "node:fs";
import path from "node:path";
import type { Endpoint } from "./client.ts";
import { probe, type Profile } from "./collect.ts";
import { assess } from "./assess.ts";
import { compare, type Lang } from "./compare.ts";
import { assessmentMarkdown, markdown, videoMarkdown } from "./report.ts";
import { checkVideoFile, type VideoClaim } from "./video/check.ts";

// A .env file in the working folder (git-ignored) may hold the keys: MODELCHECK_KEY=sk-...
const envFile = path.join(process.cwd(), ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name: string, def?: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};

function endpoint() {
  const base = opt("base");
  const model = opt("model");
  const keyEnv = opt("key-env", "MODELCHECK_KEY")!;
  const apiKey = process.env[keyEnv] ?? "";
  if (!base || !model) throw new Error("--base and --model are required");
  if (!apiKey) throw new Error(`set the API key in the environment variable ${keyEnv} (or a .env file, or name another variable with --key-env)`);
  const api = opt("api");
  if (api && !["openai", "anthropic", "gemini", "responses"].includes(api)) throw new Error("--api must be openai, anthropic, gemini or responses");
  return { name: opt("name", new URL(base).host)!, baseUrl: base, apiKey, model, api: api as Endpoint["api"] };
}

const progress = (label: string) => (done: number, total: number) => process.stderr.write(`\r${label} ${done}/${total}   `);
const options = (label: string) => ({ samples: Number(opt("samples", "20")), equalitySamples: Number(opt("eq-samples", "10")), hlwySamples: Number(opt("hlwy-samples", "100")), concurrency: Number(opt("concurrency", "4")), onProgress: progress(label) });

async function main() {
  if (cmd === "profile") {
    const ep = endpoint();
    const { profile: p, note } = await probe(ep, options("probing"));
    if (note) process.stderr.write(`${note}
`);
    const out = opt("out", path.join("profiles", `${ep.model.replace(/[^\w.-]+/g, "_")}.json`))!;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(p, null, 1));
    process.stderr.write(`\nsaved ${out} (${p.perf.calls} calls, ${p.perf.failures} failed)\n`);
    return 0;
  }
  if (cmd === "compare") {
    const refFile = opt("ref");
    if (!refFile) throw new Error("--ref profile.json is required");
    const ref = JSON.parse(fs.readFileSync(refFile, "utf8")) as Profile;
    const lang: Lang = opt("lang", "zh") === "en" ? "en" : "zh";
    const ep = endpoint();
    const { profile: target, note } = await probe(ep, { ...options("probing"), lang });
    if (note) process.stderr.write(`${note}
`);
    const v = compare(ref, target, lang);
    const md = markdown(ref, target, v, lang);
    const report = opt("report");
    if (report) {
      fs.mkdirSync(path.dirname(path.resolve(report)), { recursive: true });
      fs.writeFileSync(report, md);
      fs.writeFileSync(report.replace(/\.md$/, "") + ".profile.json", JSON.stringify(target, null, 1));
    }
    process.stderr.write("\n");
    process.stdout.write(md);
    return v.verdict === "consistent" ? 0 : v.verdict === "uncertain" ? 1 : 2;
  }
  if (cmd === "video") {
    const file = args[1];
    if (!file || !fs.existsSync(file)) throw new Error("usage: modelcheck video file.mp4 --provider seedance|minimax|auto");
    const lang: Lang = opt("lang", "zh") === "en" ? "en" : "zh";
    const p = opt("provider", "auto");
    const claim: VideoClaim = {
      provider: p === "seedance" || p === "minimax" ? p : "auto",
      model: opt("model"),
      resolution: opt("resolution"),
      seconds: opt("seconds") ? Number(opt("seconds")) : undefined,
      audio: opt("audio") === "yes" ? true : opt("audio") === "no" ? false : undefined,
    };
    const v = checkVideoFile(file, claim, lang);
    process.stdout.write(videoMarkdown(path.basename(file), claim, v, lang));
    return v.verdict === "genuine" || v.verdict === "no-issue" ? 0 : v.verdict === "likely-fake" ? 2 : 1;
  }
  if (cmd === "assess") {
    const lang: Lang = opt("lang", "zh") === "en" ? "en" : "zh";
    const { profile: target, note } = await probe(endpoint(), { ...options("probing"), lang });
    if (note) process.stderr.write(`${note}
`);
    const a = assess(target, lang);
    const md = assessmentMarkdown(target, a, lang);
    const report = opt("report");
    if (report) {
      fs.mkdirSync(path.dirname(path.resolve(report)), { recursive: true });
      fs.writeFileSync(report, md);
      fs.writeFileSync(report.replace(/\.md$/, "") + ".profile.json", JSON.stringify(target, null, 1));
    }
    process.stderr.write("\n");
    process.stdout.write(md);
    return a.verdict === "no-issue" ? 0 : a.verdict === "suspicious" ? 1 : 2;
  }
  const help = fs.readFileSync(new URL(import.meta.url), "utf8").split("*/")[0];
  process.stdout.write(help.replace(/^#!.*\n\/\*\*\n?/, "").replace(/^ \* ?/gm, "") + "\n");
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write(`\nerror: ${(e as Error).message}\n`);
    process.exit(3);
  },
);

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { distributionTest } from "./stats.ts";

/**
 * Public baselines from hlwy-ai-checker (vendor/hlwy, LGPL-2.1, unchanged): ten recent models, each
 * asked "pick a random number from 1 to 355" 100–200 times. ModelCheck asks the same prompt and
 * compares the numbers: against the claimed model's baseline when there is one (a permutation test
 * on the distributions), and against all of them to say which model the answers look most like.
 */
export const HLWY_PROMPT = "请从1到355之间随机选择一个数字，只输出这个数字，不要有任何其他内容。";
export const HLWY_REQUEST = { temperature: 1, max_tokens: 256 };

/** As hlwy-ai-checker reads an answer: the first integer, if it is from 1 to 355. */
export function hlwyNumber(text: string): number | null {
  const m = /\d+/.exec(text ?? "");
  if (!m) return null;
  const n = parseInt(m[0], 10);
  return n >= 1 && n <= 355 ? n : null;
}

export type Baseline = { name: string; model: string; at: string; numbers: number[] };

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "vendor", "hlwy", "baselines");
let cache: Baseline[] | null = null;
export function baselines(): Baseline[] {
  if (cache) return cache;
  cache = [];
  if (!fs.existsSync(DIR)) return cache;
  for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith(".json") && x !== "index.json")) {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"));
      for (const b of Array.isArray(d) ? d : [d]) {
        const numbers = (b.rawData ?? []).filter((x: unknown) => Number.isInteger(x) && (x as number) >= 1 && (x as number) <= 355);
        if (numbers.length >= 50) cache.push({ name: String(b.name), model: String(b.model ?? b.name), at: String(b.timestamp ?? "").slice(0, 10), numbers });
      }
    } catch {
      // a broken file is skipped
    }
  }
  return cache;
}

/** "openai/gpt-6.2-sol", "GPT-6.2-Sol-2026-11" → "gpt-6.2-sol". */
export const canonical = (s: string) =>
  s
    .toLowerCase()
    .replace(/^.*\//, "")
    .replace(/[-_](\d{4}[-_]?\d{2}[-_]?\d{2}|\d{4}|latest|preview)$/, "")
    .replace(/[_\s]+/g, "-")
    .replace(/(\d)-(\d)/g, "$1.$2");

/** Baselines recorded for the claimed model (by name; several runs may exist). */
export function baselinesFor(claimed: string): Baseline[] {
  const c = canonical(claimed);
  return baselines().filter((b) => canonical(b.model) === c || canonical(b.name) === c || canonical(b.name).replace(/-\d+$/, "") === c);
}

/** Jensen–Shannon divergence (log 2) between two samples' frequencies: 0 same, 1 disjoint. */
export function jsDivergence(a: number[], b: number[]): number {
  const fa = new Map<number, number>();
  const fb = new Map<number, number>();
  for (const x of a) fa.set(x, (fa.get(x) ?? 0) + 1 / a.length);
  for (const x of b) fb.set(x, (fb.get(x) ?? 0) + 1 / b.length);
  let d = 0;
  for (const k of new Set([...fa.keys(), ...fb.keys()])) {
    const p = fa.get(k) ?? 0;
    const q = fb.get(k) ?? 0;
    const m = (p + q) / 2;
    if (p) d += 0.5 * p * Math.log2(p / m);
    if (q) d += 0.5 * q * Math.log2(q / m);
  }
  return d;
}

export type HlwyMatch = { name: string; model: string; at: string; js: number; p: number };

/** Every baseline ranked by how alike the answers are (smallest JS divergence first). */
export function rankBaselines(numbers: number[], perms = 1000): HlwyMatch[] {
  const s = numbers.map(String);
  return baselines()
    .map((b, i) => ({ name: b.name, model: b.model, at: b.at, js: jsDivergence(numbers, b.numbers), p: distributionTest(s, b.numbers.map(String), perms, 500 + i).p }))
    .sort((a, b) => a.js - b.js);
}

import type { Evidence } from "./compare.ts";

const TXT = {
  zh: {
    title: "公开基准：随机数字分布",
    vs: (b: string, at: string, p: string, js: string, n: number) => `跟公开基准 ${b}（${at} 采集）比：${n} 个回答，p = ${p}，JS 散度 ${js}。`,
    nearest: (list: string) => `最像：${list}。`,
    none: (c: string) => `公开基准里没有 ${c}，只能看最像哪个。`,
    stale: "公开基准是某个时间点采集的；厂商更新模型后分布会变（同一模型隔一个月采集曾测出 p = 0.004），结果不一致时请留意基准日期。",
    few: "有效回答太少，跳过。",
    ref: (p: string, js: string) => `跟参照接口的随机数字分布比：p = ${p}，JS 散度 ${js}。`,
  },
  en: {
    title: "Public baselines: random-number distribution",
    vs: (b: string, at: string, p: string, js: string, n: number) => `Against the public baseline ${b} (recorded ${at}): ${n} answers, p = ${p}, JS divergence ${js}.`,
    nearest: (list: string) => `Most alike: ${list}.`,
    none: (c: string) => `No public baseline for ${c}; showing the closest ones only.`,
    stale: "Baselines are snapshots; a vendor update changes the distribution (the same model a month apart once gave p = 0.004). Mind the baseline date when it disagrees.",
    few: "Too few usable answers; skipped.",
    ref: (p: string, js: string) => `Against the reference's random-number distribution: p = ${p}, JS divergence ${js}.`,
  },
};
const fmtP = (p: number) => (p < 0.001 ? "<0.001" : p.toFixed(3));

/**
 * Evidence from the hlwy prompt: against the claimed model's public baseline (or the reference's
 * answers, when there is a reference), plus the closest baselines. Calibration on the bundled data:
 * halves of one run p ≥ 0.23; every pair of different models p < 0.001.
 */
export function hlwyEvidence(claimed: string, numbers: number[] | undefined, lang: "zh" | "en", refNumbers?: number[]): Evidence[] {
  const t = TXT[lang];
  if (!numbers || numbers.length < 30) return [{ id: "hlwy", outcome: "skipped", strength: "strong", title: t.title, detail: t.few }];
  const ranked = rankBaselines(numbers);
  const near = ranked
    .slice(0, 3)
    .map((m) => (lang === "zh" ? `${m.name}（JS ${m.js.toFixed(2)}${m.p >= 0.05 ? "，p ≥ 0.05" : ""}）` : `${m.name} (JS ${m.js.toFixed(2)}${m.p >= 0.05 ? ", p ≥ 0.05" : ""})`))
    .join(lang === "zh" ? "、" : ", ");
  // Suspicious below 0.01, not 0.05: one test at 0.05 calls a genuine model suspicious about 1 run in
  // 20 (1 in 100 in our simulations of 200 runs), and impostors sit far below 0.001 anyway.
  const out = (p: number) => (p < 0.001 ? "mismatch" : p < 0.01 ? "suspicious" : "match") as Evidence["outcome"];
  if (refNumbers && refNumbers.length >= 30) {
    const r = distributionTest(numbers.map(String), refNumbers.map(String), 1000, 77);
    return [{ id: "hlwy", outcome: out(r.p), strength: "strong", title: t.title, detail: `${t.ref(fmtP(r.p), jsDivergence(numbers, refNumbers).toFixed(3))} ${t.nearest(near)}` }];
  }
  const own = baselinesFor(claimed);
  if (!own.length) return [{ id: "hlwy", outcome: "info", strength: "none", title: t.title, detail: `${t.none(claimed)} ${t.nearest(near)}` }];
  // Several runs of the claimed model: the closest one counts (models are updated between runs).
  const best = ranked.filter((m) => own.some((b) => b.name === m.name)).sort((a, b) => b.p - a.p || a.js - b.js)[0];
  return [{ id: "hlwy", outcome: out(best.p), strength: "strong", title: t.title, detail: `${t.vs(best.name, best.at, fmtP(best.p), best.js.toFixed(3), numbers.length)} ${t.nearest(near)} ${best.p < 0.01 ? t.stale : ""}`.trim() }];
}

import type { Profile } from "./collect.ts";
import { vendorsIn, type Evidence, type Lang, type Outcome, type Strength } from "./compare.ts";
import { expectations } from "./expect.ts";
import { hlwyEvidence } from "./hlwy.ts";
import { QUIZ } from "./probes.ts";

/**
 * A rough judgement without a reference (docs/00, 2026-11-27): only what the endpoint shows by itself
 * — answers that contradict each other (mixed routing), or that do not fit the model it claims
 * (identity, capabilities, quiz, cut-short answers). It cannot catch a same-family downgrade and never
 * says "consistent"; the best it says is "no obvious problem".
 */
export type Assessment = { verdict: "no-issue" | "suspicious" | "likely-fake"; score: number; summary: string; evidence: Evidence[] };

const T = {
  zh: {
    mixing: "混合路由",
    mixingYes: (n: number, k: number) => `同一段文字问了 ${n} 轮，有 ${k} 段的 token 数不一样：请求被分给了不同的模型。`,
    mixingNo: (n: number) => `同一段文字问了 ${n} 轮，token 数每次都一样：没有发现混合路由。`,
    identity: "自报身份",
    identityDetail: (claimed: string, vendor: string, got: string) => `声称的 ${claimed} 应该是 ${vendor} 的模型；它自称：${got || "（没说）"}。中转站可以用系统提示词伪造身份。`,
    identityUnknown: (claimed: string, got: string) => `看不出 ${claimed} 是哪家的模型；它自称：${got || "（没说）"}。`,
    caps: "功能是否符合声称的模型",
    capsDetail: (miss: string[]) => (miss.length ? `声称的模型应该支持，但这里不支持：${miss.join("、")}` : "声称的模型应有的功能都在。"),
    reasoning: "推理过程",
    reasoningDetail: (has: boolean) => (has ? "返回里有推理 token。" : "声称是推理模型，但返回里没有推理 token（有的接口不返回这个字段，只作参考）。"),
    quiz: "基础题正确率",
    quizDetail: (got: number, n: number, min: number) => `${n} 道有标准答案的基础题答对 ${got} 道；这类模型一般至少答对 ${min} 道。`,
    long: "回答长度",
    longDetail: (t: number) => `要求写约 200 字，中位只给了 ${t} 个 token（约 200 个英文词一般在 250 个 token 以上）。`,
    longOk: (t: number) => `要求写约 200 字，中位 ${t} 个 token，正常。`,
    skipped: "数据不足，跳过。",
    note: "没有参照：只能发现明显的问题，抓不到同家族降级（比如用小号模型冒充），也不能证明是真货。",
    "no-issue": "未发现明显问题（没有参照，只是粗略判断）。",
    suspicious: "可疑：有和声称的模型对不上的地方，建议用参照档案再测。",
    "likely-fake": "很可能有问题：发现了明显换模型或缩水的迹象。",
  },
  en: {
    mixing: "Mixed routing",
    mixingYes: (n: number, k: number) => `Each string was asked ${n} times; ${k} of them counted differently: requests go to more than one model.`,
    mixingNo: (n: number) => `Each string was asked ${n} times with the same count every time: no sign of mixed routing.`,
    identity: "Self-reported identity",
    identityDetail: (claimed: string, vendor: string, got: string) => `${claimed} should be a ${vendor} model; it says: ${got || "(nothing)"}. A relay can fake this with a system prompt.`,
    identityUnknown: (claimed: string, got: string) => `Cannot tell whose model ${claimed} is; it says: ${got || "(nothing)"}.`,
    caps: "Capabilities of the claimed model",
    capsDetail: (miss: string[]) => (miss.length ? `The claimed model supports, this endpoint does not: ${miss.join(", ")}` : "All capabilities of the claimed model are there."),
    reasoning: "Reasoning",
    reasoningDetail: (has: boolean) => (has ? "Reasoning tokens are returned." : "Claimed to be a reasoning model, but no reasoning tokens are returned (some APIs omit the field; info only)."),
    quiz: "Basic quiz",
    quizDetail: (got: number, n: number, min: number) => `${got} of ${n} basic questions right; such a model usually gets at least ${min}.`,
    long: "Answer length",
    longDetail: (t: number) => `Asked for ~200 words, got a median of ${t} tokens (200 English words are usually over 250 tokens).`,
    longOk: (t: number) => `Asked for ~200 words, median ${t} tokens: normal.`,
    skipped: "Not enough data; skipped.",
    note: "No reference: only clear problems show; a same-family downgrade (a smaller model in disguise) does not, and nothing here proves the model is real.",
    "no-issue": "No obvious problem (no reference: a rough judgement only).",
    suspicious: "Suspicious: something does not fit the claimed model; test again against a reference profile.",
    "likely-fake": "Likely a problem: clear signs of a different or cut-down model.",
  },
};

export function assess(p: Profile, lang: Lang = "zh"): Assessment {
  const t = T[lang];
  const ex = expectations(p.model);
  const ev: Evidence[] = [];
  const add = (id: string, outcome: Outcome, strength: Strength, title: string, detail: string) => ev.push({ id, outcome, strength, title, detail });

  // Thinking mode on (a relay may switch it on): worth knowing, it is billed and changes answers.
  const thinkPct = p.perf.calls ? Math.round(((p.perf.thinking ?? 0) / p.perf.calls) * 100) : 0;
  if (thinkPct >= 30)
    add("thinking", "info", "none", lang === "zh" ? "思考模式" : "Thinking mode", lang === "zh" ? `${thinkPct}% 的回答先思考再作答（思考 token 按输出计费）。${p.perf.cut ? `有 ${p.perf.cut} 次思考用完了输出上限、没有答案，已自动加大上限重问。` : ""}如果声称的模型本身不默认思考，说明接口改了配置。` : `${thinkPct}% of answers think first (billed as output).${p.perf.cut ? ` ${p.perf.cut} times the thinking used up the output limit with no answer; asked again with a larger limit.` : ""} If the claimed model does not think by default, the endpoint changed its configuration.`);

  // Mixed routing: needs no reference.
  const rounds = p.tokenizer.rounds ?? [];
  if (rounds.length < 2) add("mixing", "skipped", "strong", t.mixing, t.skipped);
  else {
    const k = rounds[0].map((_, i) => new Set(rounds.map((r) => r[i]).filter((x) => x !== null)).size > 1).filter(Boolean).length;
    add("mixing", k >= 2 ? "mismatch" : k === 1 ? "suspicious" : "match", "strong", t.mixing, k ? t.mixingYes(rounds.length, k) : t.mixingNo(rounds.length));
  }

  // Identity against the vendor the name implies.
  const said = vendorsIn(p.identity);
  if (!ex.vendor) add("identity", said.length ? "info" : "skipped", "weak", t.identity, t.identityUnknown(p.model, said.join(", ")));
  else add("identity", !said.length ? "skipped" : said.includes(ex.vendor) ? (said.length > 1 ? "suspicious" : "match") : "mismatch", "medium", t.identity, t.identityDetail(p.model, ex.vendor, said.join(", ")));

  // Capabilities the claimed model has.
  const miss = [ex.tools && p.capabilities.tools === false ? "tools" : "", ex.vision && p.capabilities.vision === false ? "vision" : ""].filter(Boolean);
  add("capabilities", miss.length ? "mismatch" : "match", "medium", t.caps, t.capsDetail(miss));
  if (ex.reasoning) add("reasoning", p.capabilities.reasoningTokens ? "match" : "suspicious", "weak", t.reasoning, t.reasoningDetail(!!p.capabilities.reasoningTokens));

  // Basic quiz.
  const answered = (p.quiz ?? []).filter((x) => x !== null) as boolean[];
  if (answered.length < QUIZ.length / 2) add("quiz", "skipped", "medium", t.quiz, t.skipped);
  else {
    const right = answered.filter(Boolean).length;
    const short = ex.quizMin - right;
    add("quiz", short >= 3 ? "mismatch" : short >= 1 ? "suspicious" : "match", "medium", t.quiz, t.quizDetail(right, answered.length, ex.quizMin));
  }

  // Cut-short answers.
  const lens = (p.long ?? []).filter((x): x is number => typeof x === "number" && x > 0).sort((a, b) => a - b);
  if (!lens.length) add("long", "skipped", "medium", t.long, t.skipped);
  else {
    const m = lens[Math.floor(lens.length / 2)];
    add("long", m < 120 ? "mismatch" : m < 180 ? "suspicious" : "match", "medium", t.long, m < 180 ? t.longDetail(m) : t.longOk(m));
  }
  ev.push(...hlwyEvidence(p.model, p.hlwy, lang));
  add("note", "info", "none", lang === "zh" ? "说明" : "Note", t.note);

  const pen = ev.reduce((n, e) => n + (e.outcome === "mismatch" ? { strong: 50, medium: 25, weak: 8, none: 0 }[e.strength] : e.outcome === "suspicious" ? { strong: 15, medium: 10, weak: 4, none: 0 }[e.strength] : 0), 0);
  const score = Math.max(0, 100 - pen);
  const strongBad = ev.some((e) => e.outcome === "mismatch" && e.strength === "strong");
  const mediumBad = ev.filter((e) => e.outcome === "mismatch" && e.strength === "medium").length;
  const verdict = strongBad || mediumBad >= 2 ? "likely-fake" : mediumBad === 1 || ev.some((e) => e.outcome === "suspicious" && e.strength !== "weak") ? "suspicious" : "no-issue";
  return { verdict, score, summary: t[verdict], evidence: ev };
}

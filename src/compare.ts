import type { Profile } from "./collect.ts";
import { CHOICE_PROMPTS } from "./probes.ts";
import { hlwyEvidence } from "./hlwy.ts";
import { distributionTest, equalityTest, fisher } from "./stats.ts";

export type Lang = "zh" | "en";
export type Outcome = "match" | "mismatch" | "suspicious" | "skipped" | "info";
/** strong: hard to fake and decisive; medium: telling but explainable; weak: easy to fake. */
export type Strength = "strong" | "medium" | "weak" | "none";
export type Evidence = { id: string; outcome: Outcome; strength: Strength; title: string; detail: string; data?: Record<string, unknown> };
export type Verdict = { verdict: "consistent" | "inconsistent" | "uncertain"; score: number; summary: string; evidence: Evidence[] };

const T = {
  zh: {
    tokenizer: "分词器指纹",
    tokSame: (n: number) => `${n} 段测试文字的 token 数差值全部相同：同一种分词器。`,
    tokDiff: (n: number, k: number) => `${k}/${n} 段测试文字的 token 数不同：分词器不同，基本可以确定不是同一个模型（家族）。`,
    tokFew: "token 数只有个别不同，可能是版本差异或服务端改写，存疑。",
    tokNone: "接口没有返回 token 用量，无法比较。",
    offset: (n: number) => `被测接口每次请求比参照多 ${n} 个输入 token：可能被加了系统提示词（会多计费，也可能改变回答）。`,
    thinking: "思考模式",
    thinkingDiff: (who: string, a: number, b: number, cut: number) =>
      `${who}打开了思考（${who === "被测接口" ? a : b}% 的回答先思考），另一边${who === "被测接口" ? `只有 ${b}%` : `只有 ${a}%`}：配置不同。思考会改变答案分布、开放题措辞和回答长度，上面这几项的差异可能来自配置而不是换了模型；思考 token 按输出计费。${cut ? `有 ${cut} 次思考用完了输出上限、没有答案，已自动加大上限重问。` : ""}`,
    choices: "自由选择题答案分布",
    choicesDetail: (p: string, worst: string) => `${CHOICE_PROMPTS.length} 道题合并 p = ${p}。差别最大的一题：${worst}`,
    equality: "模型等价性检验（MMD）",
    equalityDetail: (p: string, mmd: string) => `同样的开放题各采样多次，p = ${p}（MMD = ${mmd}）。p 越小，越不像同一个模型。`,
    identity: "自报身份",
    identityDetail: (r: string, t: string) => `参照提到：${r || "（无）"}；被测提到：${t || "（无）"}。注意：中转站可以用系统提示词伪造身份。`,
    caps: "功能支持",
    capsDetail: (lost: string[], gained: string[]) => [lost.length ? `参照支持但被测不支持：${lost.join("、")}` : "", gained.length ? `被测支持但参照不支持：${gained.join("、")}` : ""].filter(Boolean).join("；") || "支持的功能相同。",
    logprobs: "下一个词的概率",
    logprobsDetail: (same: number, n: number, d: string) => `${n} 题里最可能的下一个词有 ${same} 题相同；共同候选词的平均概率差 ${d}（自然对数）。`,
    meta: "接口自报的模型名",
    metaDetail: (claimed: string, got: string) => `请求的是 ${claimed}，返回里写的是 ${got || "（没写）"}。这个字段可以随便填，只作参考。`,
    perf: "速度",
    perfDetail: (r: string, t: string, cv: string) => `中位响应时间：参照 ${r} ms，被测 ${t} ms；被测响应时间的波动系数 ${cv}（研究里超过 0.15 视为不稳定，可能在换后端）。网络也有影响，只作参考。`,
    mixing: "混合路由",
    mixingYes: (n: number, k: number) => `同一段文字问了 ${n} 轮，有 ${k} 段的 token 数不一样：请求被分给了不同的模型（部分请求被换成别的模型）。`,
    mixingNo: (n: number) => `同一段文字问了 ${n} 轮，token 数每次都一样：没有发现混合路由。`,
    mixingRef: "参照接口自己的 token 数也有波动，这一项不作判断。",
    quiz: "答题正确率",
    quizDetail: (r: number, t: number, n: number) => `${n} 道有标准答案的题：参照答对 ${r} 道，被测答对 ${t} 道。身份对得上但正确率明显下降，可能是更弱的模型或被改了配置。`,
    long: "回答长度",
    longDetail: (r: number, t: number, x: string) => `要求写约 200 字的长回答：参照中位 ${r} 个 token，被测 ${t} 个（${x} 倍）。明显偏短可能被截断或换了小模型。`,
    skipped: "数据不足，跳过。",
    consistent: "与参照一致：没有发现换模型的迹象。",
    inconsistent: "与参照不一致：很可能不是同一个模型。",
    uncertain: "存疑：有可疑之处，但证据不够确定，建议加大采样再测。",
  },
  en: {
    tokenizer: "Tokenizer fingerprint",
    tokSame: (n: number) => `Token count differences match on all ${n} test strings: same tokenizer.`,
    tokDiff: (n: number, k: number) => `${k}/${n} test strings count differently: a different tokenizer, almost certainly a different model family.`,
    tokFew: "Only a few counts differ: maybe a version difference or server-side rewriting.",
    tokNone: "No token usage returned; cannot compare.",
    offset: (n: number) => `The endpoint counts ${n} more prompt tokens per request than the reference: probably an added system prompt (billed, and may change answers).`,
    thinking: "Thinking mode",
    thinkingDiff: (who: string, a: number, b: number, cut: number) =>
      `${who} has thinking on (${who === "The endpoint" ? a : b}% of answers think first; the other side ${who === "The endpoint" ? b : a}%): a different configuration. Thinking changes answer distributions, wording and length, so differences above may come from it rather than a different model; thinking tokens are billed as output.${cut ? ` ${cut} times the thinking used up the output limit with no answer; asked again with a larger limit.` : ""}`,
    choices: "Free-choice answer distributions",
    choicesDetail: (p: string, worst: string) => `${CHOICE_PROMPTS.length} questions combined: p = ${p}. Most different: ${worst}`,
    equality: "Model equality test (MMD)",
    equalityDetail: (p: string, mmd: string) => `Repeated samples of the same open prompts: p = ${p} (MMD = ${mmd}). The smaller p, the less likely the same model.`,
    identity: "Self-reported identity",
    identityDetail: (r: string, t: string) => `Reference mentions: ${r || "(none)"}; endpoint mentions: ${t || "(none)"}. A relay can fake this with a system prompt.`,
    caps: "Capabilities",
    capsDetail: (lost: string[], gained: string[]) => [lost.length ? `Reference supports, endpoint does not: ${lost.join(", ")}` : "", gained.length ? `Endpoint supports, reference does not: ${gained.join(", ")}` : ""].filter(Boolean).join("; ") || "Same capabilities.",
    logprobs: "Next-token probabilities",
    logprobsDetail: (same: number, n: number, d: string) => `Most likely next token matches on ${same}/${n} prompts; shared candidates differ by ${d} (natural log) on average.`,
    meta: "Model name in responses",
    metaDetail: (claimed: string, got: string) => `Asked for ${claimed}; responses say ${got || "(nothing)"}. Anyone can write this field.`,
    perf: "Speed",
    perfDetail: (r: string, t: string, cv: string) => `Median response time: reference ${r} ms, endpoint ${t} ms; the endpoint's coefficient of variation is ${cv} (above 0.15 is called unstable in the literature, a possible sign of switching backends). The network matters too.`,
    mixing: "Mixed routing",
    mixingYes: (n: number, k: number) => `Each string was asked ${n} times; ${k} of them counted differently between rounds: requests go to more than one model (some are substituted).`,
    mixingNo: (n: number) => `Each string was asked ${n} times with the same count every time: no sign of mixed routing.`,
    mixingRef: "The reference itself varies; not judged.",
    quiz: "Quiz accuracy",
    quizDetail: (r: number, t: number, n: number) => `${n} questions with one right answer: reference ${r} right, endpoint ${t} right. A matching identity with a clear drop can mean a weaker or misconfigured model.`,
    long: "Answer length",
    longDetail: (r: number, t: number, x: string) => `Asked for ~200 words: median ${r} tokens from the reference, ${t} from the endpoint (${x}×). Much shorter can mean truncation or a smaller model.`,
    skipped: "Not enough data; skipped.",
    consistent: "Consistent with the reference: no sign of a different model.",
    inconsistent: "Inconsistent with the reference: very likely a different model.",
    uncertain: "Uncertain: something looks off, but not conclusively; sample more and test again.",
  },
};

const VENDORS: [string, RegExp][] = [
  ["OpenAI", /openai|chatgpt|\bgpt[-\s]?\d|o\d-?(mini|pro)?\b/i],
  ["Anthropic", /anthropic|claude/i],
  ["Google", /google|gemini|bard|gemma/i],
  ["DeepSeek", /deepseek|深度求索/i],
  ["Alibaba", /alibaba|qwen|通义|阿里/i],
  ["Zhipu", /zhipu|chatglm|\bglm\b|智谱/i],
  ["Moonshot", /moonshot|kimi|月之暗面/i],
  ["xAI", /\bxai\b|x\.ai|grok/i],
  ["Meta", /\bmeta\b|llama/i],
  ["Mistral", /mistral|mixtral/i],
  ["ByteDance", /bytedance|doubao|豆包|字节/i],
  ["MiniMax", /minimax|abab/i],
  ["Baidu", /baidu|ernie|文心/i],
  ["Tencent", /tencent|hunyuan|混元|腾讯/i],
];
export const vendorsIn = (texts: string[]) => [...new Set(texts.flatMap((t) => VENDORS.filter(([, re]) => re.test(t)).map(([n]) => n)))];

const fmtP = (p: number) => (p < 0.001 ? "<0.001" : p.toFixed(3));

export function compare(ref: Profile, target: Profile, lang: Lang = "zh"): Verdict {
  const t = T[lang];
  const ev: Evidence[] = [];

  // Tokenizer: differences from the base string (a fixed added system prompt cancels out).
  {
    const ok = (p: Profile) => p.tokenizer.base !== null && p.tokenizer.counts.some((c) => c !== null);
    if (!ok(ref) || !ok(target)) ev.push({ id: "tokenizer", outcome: "skipped", strength: "strong", title: t.tokenizer, detail: t.tokNone });
    else {
      const pairs = ref.tokenizer.counts.map((c, i) => [c, target.tokenizer.counts[i]]).filter(([a, b]) => a !== null && b !== null) as [number, number][];
      const diff = pairs.filter(([a, b]) => a - ref.tokenizer.base! !== b - target.tokenizer.base!).length;
      const outcome: Outcome = diff === 0 ? "match" : diff >= 2 ? "mismatch" : "suspicious";
      ev.push({ id: "tokenizer", outcome, strength: "strong", title: t.tokenizer, detail: diff === 0 ? t.tokSame(pairs.length) : diff >= 2 ? t.tokDiff(pairs.length, diff) : t.tokFew, data: { ref: ref.tokenizer, target: target.tokenizer } });
      const offset = target.tokenizer.base! - ref.tokenizer.base!;
      if (offset > 2 && diff === 0) ev.push({ id: "prompt-offset", outcome: "info", strength: "none", title: t.tokenizer, detail: t.offset(offset), data: { offset } });
    }
  }

  // Thinking mode: a relay may turn it on (or the reference's vendor may); answers then differ in kind.
  {
    const share = (p: Profile) => (p.perf.calls ? Math.round(((p.perf.thinking ?? 0) / p.perf.calls) * 100) : 0);
    const [a, b] = [share(target), share(ref)];
    if (Math.abs(a - b) >= 30) ev.push({ id: "thinking", outcome: "info", strength: "none", title: t.thinking, detail: t.thinkingDiff(a > b ? (lang === "zh" ? "被测接口" : "The endpoint") : lang === "zh" ? "参照" : "The reference", a, b, (target.perf.cut ?? 0) + (ref.perf.cut ?? 0)), data: { target: a, ref: b } });
  }

  // Mixed routing: a string's prompt token count never changes on one model; if it does between
  // rounds, some requests went to another model (random substitution, Cai et al. 2025; Zhu et al. 2026).
  {
    const varying = (p: Profile) => (p.tokenizer.rounds ?? []).length < 2 ? -1 : p.tokenizer.counts.map((_, i) => i + 1).concat(0).filter((i) => new Set(p.tokenizer.rounds.map((row) => row[i]).filter((x) => x !== null)).size > 1).length;
    const vt = varying(target);
    const vr = varying(ref);
    const n = target.tokenizer.rounds?.length ?? 0;
    if (vt < 0) ev.push({ id: "mixing", outcome: "skipped", strength: "strong", title: t.mixing, detail: t.skipped });
    else if (vr > 0) ev.push({ id: "mixing", outcome: "skipped", strength: "strong", title: t.mixing, detail: t.mixingRef });
    else ev.push({ id: "mixing", outcome: vt >= 2 ? "mismatch" : vt === 1 ? "suspicious" : "match", strength: "strong", title: t.mixing, detail: vt > 0 ? t.mixingYes(n, vt) : t.mixingNo(n) });
  }

  // Free-choice distributions.
  {
    const tests = CHOICE_PROMPTS.map((q, i) => ({ q, a: ref.choices[i] ?? [], b: target.choices[i] ?? [] })).filter((x) => x.a.length >= 5 && x.b.length >= 5).map((x, i) => ({ ...x, ...distributionTest(x.a, x.b, 2000, 101 + i) }));
    if (tests.length < 3) ev.push({ id: "choices", outcome: "skipped", strength: "strong", title: t.choices, detail: t.skipped });
    else {
      const p = fisher(tests.map((x) => x.p));
      const worst = tests.reduce((a, b) => (b.p < a.p ? b : a));
      const top = (xs: string[]) => Object.entries(xs.reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {})).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k}×${n}`).join(" ");
      ev.push({
        id: "choices",
        outcome: p < 0.001 ? "mismatch" : p < 0.05 ? "suspicious" : "match",
        strength: "strong",
        title: t.choices,
        detail: t.choicesDetail(fmtP(p), `"${worst.q}" — ${top(worst.a)} | ${top(worst.b)}`),
        data: { p, perQuestion: tests.map((x) => ({ q: x.q, p: x.p, distance: x.distance })) },
      });
    }
  }

  // Model equality test.
  {
    const n = (p: Profile) => p.equality.reduce((k, l) => k + l.length, 0);
    if (n(ref) < 10 || n(target) < 10) ev.push({ id: "equality", outcome: "skipped", strength: "strong", title: t.equality, detail: t.skipped });
    else {
      const r = equalityTest(ref.equality, target.equality);
      ev.push({ id: "equality", outcome: r.p < 0.01 ? "mismatch" : r.p < 0.05 ? "suspicious" : "match", strength: "strong", title: t.equality, detail: t.equalityDetail(fmtP(r.p), r.mmd.toFixed(4)), data: r });
    }
  }

  // Capabilities the reference has and the endpoint lacks.
  {
    const names: Record<string, string> = { tools: "tools", jsonMode: "JSON", logprobs: "logprobs", vision: "vision", reasoningTokens: "reasoning tokens" };
    const keys = Object.keys(names) as (keyof Profile["capabilities"])[];
    const lost = keys.filter((k) => ref.capabilities[k] === true && target.capabilities[k] === false).map((k) => names[k]);
    const gained = keys.filter((k) => ref.capabilities[k] === false && target.capabilities[k] === true).map((k) => names[k]);
    const serious = lost.filter((k) => k !== "logprobs"); // relays often strip logprobs on purpose
    ev.push({ id: "capabilities", outcome: serious.length ? "mismatch" : lost.length || gained.length ? "suspicious" : "match", strength: "medium", title: t.caps, detail: t.capsDetail(lost, gained), data: { ref: ref.capabilities, target: target.capabilities } });
  }

  // Quiz accuracy and answer length: identity can match while quality drops (Zhang et al. 2026).
  {
    const both = (ref.quiz ?? []).map((a, i) => [a, target.quiz?.[i]]).filter(([a, b]) => a !== null && a !== undefined && b !== null && b !== undefined) as [boolean, boolean][];
    if (both.length < 6) ev.push({ id: "quiz", outcome: "skipped", strength: "medium", title: t.quiz, detail: t.skipped });
    else {
      const r = both.filter(([a]) => a).length;
      const g = both.filter(([, b]) => b).length;
      const drop = r - g;
      ev.push({ id: "quiz", outcome: drop >= 4 ? "mismatch" : drop >= 2 ? "suspicious" : "match", strength: "medium", title: t.quiz, detail: t.quizDetail(r, g, both.length) });
    }
    const med = (xs: (number | null)[] | undefined) => {
      const v = (xs ?? []).filter((x): x is number => typeof x === "number" && x > 0).sort((a, b) => a - b);
      return v.length ? v[Math.floor(v.length / 2)] : NaN;
    };
    const lr = med(ref.long);
    const lt = med(target.long);
    if (!Number.isFinite(lr) || !Number.isFinite(lt)) ev.push({ id: "long", outcome: "skipped", strength: "medium", title: t.long, detail: t.skipped });
    else {
      const x = lt / lr;
      ev.push({ id: "long", outcome: x < 0.6 ? "mismatch" : x < 0.8 ? "suspicious" : "match", strength: "medium", title: t.long, detail: t.longDetail(lr, lt, x.toFixed(2)) });
    }
  }

  // Next-token probabilities.
  if (ref.logprobs && target.logprobs) {
    let same = 0;
    const diffs: number[] = [];
    ref.logprobs.forEach((r, i) => {
      const g = target.logprobs![i] ?? [];
      if (r[0] && g[0] && r[0].token.trim() === g[0].token.trim()) same++;
      for (const a of r) {
        const b = g.find((x) => x.token === a.token);
        if (b) diffs.push(Math.abs(a.logprob - b.logprob));
      }
    });
    const n = ref.logprobs.length;
    const d = diffs.length ? diffs.reduce((a, b) => a + b, 0) / diffs.length : NaN;
    ev.push({ id: "logprobs", outcome: same <= n / 2 ? "mismatch" : d > 1 ? "suspicious" : "match", strength: "medium", title: t.logprobs, detail: t.logprobsDetail(same, n, Number.isFinite(d) ? d.toFixed(2) : "—") });
  }

  // hlwy-ai-checker's random-number prompt, against the reference's answers (and the public baselines).
  if (ref.hlwy?.length || target.hlwy?.length) ev.push(...hlwyEvidence(target.model, target.hlwy, lang, ref.hlwy));

  // Identity (weak) and the model field (info).
  {
    const r = vendorsIn(ref.identity);
    const g = vendorsIn(target.identity);
    const foreign = g.filter((v) => !r.includes(v));
    ev.push({ id: "identity", outcome: !r.length || !g.length ? "skipped" : foreign.length && !g.some((v) => r.includes(v)) ? "mismatch" : foreign.length ? "suspicious" : "match", strength: "weak", title: t.identity, detail: t.identityDetail(r.join(", "), g.join(", ")) });
    ev.push({ id: "meta", outcome: "info", strength: "none", title: t.meta, detail: t.metaDetail(target.model, target.meta.models.join(", ")) });
    if (Number.isFinite(ref.perf.medianMs) && Number.isFinite(target.perf.medianMs)) ev.push({ id: "perf", outcome: "info", strength: "none", title: t.perf, detail: t.perfDetail(String(Math.round(ref.perf.medianMs)), String(Math.round(target.perf.medianMs)), Number.isFinite(target.perf.latencyCv) ? target.perf.latencyCv.toFixed(2) : "—") });
  }

  // Verdict: a strong mismatch, or two medium ones, decide it; a match needs a strong check to agree.
  const count = (o: Outcome, s: Strength) => ev.filter((e) => e.outcome === o && e.strength === s).length;
  const penalty = ev.reduce((n, e) => n + (e.outcome === "mismatch" ? { strong: 45, medium: 20, weak: 8, none: 0 }[e.strength] : e.outcome === "suspicious" ? { strong: 15, medium: 8, weak: 3, none: 0 }[e.strength] : 0), 0);
  const score = Math.max(0, 100 - penalty);
  const verdict = count("mismatch", "strong") >= 1 || count("mismatch", "medium") >= 2 ? "inconsistent" : count("match", "strong") >= 2 && score >= 80 ? "consistent" : "uncertain";
  return { verdict, score, summary: t[verdict], evidence: ev };
}

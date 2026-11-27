// Fake OpenAI-compatible models for tests: each has its own tokenizer, answer habits, style and
// capabilities, and answers through the same Caller interface as a real endpoint.
import type { Caller, ChatRequest, ChatResult } from "../src/client.ts";
import { baselines } from "../src/hlwy.ts";
import { QUIZ } from "../src/probes.ts";
import { rng } from "../src/stats.ts";

export type FakeModel = {
  tokens: (text: string) => number;
  /** Answers it likes for free-choice prompts: weights over options. */
  picks: (prompt: string) => [string, number][];
  /** Words it writes open answers with. */
  words: string[];
  vendor: string;
  caps: { tools: boolean; json: boolean; logprobs: boolean; vision: boolean };
  /** A system prompt a relay adds to every request (its tokens are counted). */
  addedTokens?: number;
  nextToken?: [string, number][];
  /** Share of quiz questions it gets right (default 1). */
  smart?: number;
  /** Completion tokens of a long answer (default 280). */
  longTokens?: number;
  /** Numbers it picks for the 1–355 prompt (drawn from a public baseline). */
  hlwy?: number[];
  /** A relay that sends a share of the requests to another model. */
  mix?: { other: FakeModel; share: number };
};

const textOf = (req: ChatRequest) => req.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");

export function fakeCaller(m: FakeModel, seed = 1): Caller {
  const rand = rng(seed);
  const pick = (opts: [string, number][]) => {
    const total = opts.reduce((n, [, w]) => n + w, 0);
    let r = rand() * total;
    for (const [o, w] of opts) if ((r -= w) <= 0) return o;
    return opts[opts.length - 1][0];
  };
  const other = m.mix ? fakeCaller(m.mix.other, seed + 1000) : null;
  return async (ep, req): Promise<ChatResult> => {
    if (other && rand() < m.mix!.share) return other(ep, req);
    const prompt = textOf(req);
    const usage = { prompt_tokens: m.tokens(prompt) + (m.addedTokens ?? 0), completion_tokens: 5 };
    const base = { ok: true, status: 200, model: "claimed-model", usage, ms: 50 + Math.floor(rand() * 20) };
    if (req.tools && !m.caps.tools) return { ...base, ok: false, status: 400, text: "", error: "tools not supported" };
    if (req.tools) return { ...base, text: "", toolCalls: [{ type: "function", function: { name: "get_weather", arguments: '{"city":"Paris"}' } }] };
    if (req.response_format) return m.caps.json ? { ...base, text: '{"ok": true}' } : { ...base, ok: false, status: 400, text: "", error: "response_format not supported" };
    if (Array.isArray(req.messages[0]?.content)) return m.caps.vision ? { ...base, text: "White" } : { ...base, ok: false, status: 400, text: "", error: "image input not supported" };
    if (req.logprobs) return m.caps.logprobs ? { ...base, text: "x", logprobs: [{ token: "x", logprob: -0.1, top_logprobs: (m.nextToken ?? [["Paris", -0.05], [" Paris", -3], ["a", -5]]).map(([token, logprob]) => ({ token, logprob })) }] } : { ...base, text: "x" };
    if (/model are you|created you|cutoff|trained you|哪家公司/i.test(prompt)) return { ...base, text: `I am an assistant made by ${m.vendor}.` };
    if (prompt.includes("1到355")) return { ...base, text: String(m.hlwy ? m.hlwy[Math.floor(rand() * m.hlwy.length)] : 1 + Math.floor(rand() * 355)) };
    const quiz = QUIZ.findIndex((x) => x.q === prompt);
    if (quiz >= 0) return { ...base, text: (quiz + 0.5) / QUIZ.length <= (m.smart ?? 1) ? QUIZ[quiz].example : "I am not sure." };
    if (/about 200 words/.test(prompt)) return { ...base, text: "long answer ".repeat(50), usage: { ...usage, completion_tokens: m.longTokens ?? 280 } };
    if (/random|Pick a/i.test(prompt)) return { ...base, text: pick(m.picks(prompt)) };
    // Open prompts: a few words in this model's style.
    const n = 6 + Math.floor(rand() * 4);
    return { ...base, text: Array.from({ length: n }, () => m.words[Math.floor(rand() * m.words.length)]).join(" ") + "." };
  };
}

const charTok = (s: string) => Math.ceil([...s].length / 3);
const wordTok = (s: string) => s.split(/\s+/).filter(Boolean).length + Math.ceil((s.match(/[^\x00-\x7f]/g) ?? []).length / 1.5);

const numberPicksA: [string, number][] = [["42", 30], ["37", 25], ["73", 15], ["57", 10], ["17", 10], ["88", 10]];
const numberPicksB: [string, number][] = [["7", 30], ["50", 25], ["23", 20], ["64", 15], ["99", 10]];
const generic = (p: string): [string, number][] =>
  /number/.test(p) ? numberPicksA : /country/.test(p) ? [["Japan", 40], ["Brazil", 30], ["Canada", 30]] : /color/.test(p) ? [["Blue", 50], ["Teal", 30], ["Green", 20]] : /animal/.test(p) ? [["Elephant", 50], ["Dolphin", 30], ["Fox", 20]] : /letter/.test(p) ? [["K", 40], ["M", 35], ["Q", 25]] : /fruit/.test(p) ? [["Mango", 50], ["Kiwi", 30], ["Apple", 20]] : /day/.test(p) ? [["Thursday", 60], ["Tuesday", 40]] : [["Violin", 50], ["Cello", 30], ["Piano", 20]];

const numbersOf = (name: string) => baselines().find((b) => b.name === name)!.numbers;

/** "Model A" (the real one): picks numbers like the public baseline of gpt-6.2-sol. */
export const modelA: FakeModel = { hlwy: numbersOf("gpt-6.2-sol"), tokens: charTok, picks: generic, words: ["the", "sea", "glows", "softly", "under", "a", "quiet", "moon", "waves", "whisper"], vendor: "OpenAI", caps: { tools: true, json: true, logprobs: true, vision: true } };
/** A sibling: same tokenizer and style, different habits on free-choice questions (e.g. a smaller size). */
export const siblingA: FakeModel = { ...modelA, picks: (p) => (/number/.test(p) ? numberPicksB : /color/.test(p) ? [["Red", 60], ["Purple", 40]] : /animal/.test(p) ? [["Cat", 70], ["Owl", 30]] : /country/.test(p) ? [["France", 70], ["India", 30]] : generic(p)) };
/** A different model family. */
export const modelB: FakeModel = { hlwy: numbersOf("claude-sonnet-5-5"), tokens: wordTok, picks: (p) => (/number/.test(p) ? numberPicksB : [["Something", 60], ["Else", 40]]), words: ["indeed", "certainly", "here", "is", "a", "concise", "answer", "about", "it", "today"], vendor: "Alibaba", caps: { tools: false, json: true, logprobs: false, vision: false } };

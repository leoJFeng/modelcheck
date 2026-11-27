/**
 * What a model should be able to do, guessed from the name an endpoint claims. Used when there is no
 * reference to compare with (assess.ts). Kept conservative on purpose: a rule only says something
 * when it is true of every model it matches; otherwise it leaves the field undefined.
 */
export type Expectation = {
  vendor?: string;
  tools?: boolean;
  vision?: boolean;
  reasoning?: boolean;
  /** Fewest of the 12 quiz questions such a model gets right. */
  quizMin: number;
  /** "small" for mini / flash / haiku / lite… (allowed a few more misses). */
  tier: "small" | "large";
};

const VENDOR_BY_NAME: [string, RegExp][] = [
  ["OpenAI", /^(gpt|chatgpt|o\d)(\b|[-.])/i],
  ["Anthropic", /claude/i],
  ["Google", /gemini|gemma/i],
  ["DeepSeek", /deepseek/i],
  ["Alibaba", /qwen|qwq/i],
  ["Zhipu", /glm/i],
  ["Moonshot", /kimi|moonshot/i],
  ["xAI", /grok/i],
  ["Meta", /llama/i],
  ["Mistral", /mistral|mixtral|codestral/i],
  ["ByteDance", /doubao|seed-/i],
  ["MiniMax", /minimax|abab/i],
  ["Baidu", /ernie/i],
  ["Tencent", /hunyuan/i],
];

export function expectations(model: string): Expectation {
  const m = model.toLowerCase();
  const vendor = VENDOR_BY_NAME.find(([, re]) => re.test(m))?.[0];
  const small = /mini|nano|flash|haiku|lite|small|tiny|\b[1-9]b\b|-[1-9]b/.test(m);
  const reasoning = /^o[1-9]|reasoner|\br1\b|-r1|thinking|qwq/.test(m) || undefined;
  // Tools: every current flagship family from these vendors supports function calling.
  const tools = vendor && ["OpenAI", "Anthropic", "Google", "DeepSeek", "Alibaba", "Moonshot", "xAI", "Mistral", "Zhipu"].includes(vendor) && !/embed|tts|whisper|audio|image|dall-?e/.test(m) ? true : undefined;
  // Vision: only families where every model takes images.
  const vision = /gpt-4o|gpt-4\.1|gpt-5|claude-(3|sonnet|opus|haiku-4)|gemini/.test(m) && !/audio|search/.test(m) ? true : undefined;
  return { vendor, tools, vision, reasoning, quizMin: small ? 9 : 11, tier: small ? "small" : "large" };
}

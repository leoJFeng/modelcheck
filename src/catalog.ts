import type { ApiFormat } from "./client.ts";
import { baselinesFor } from "./hlwy.ts";

/**
 * Common model names, by vendor, for the page's drop-down (any other name can still be typed, or read
 * from the endpoint's own /models). `api` is the vendor's native format; relays usually take the
 * same names over the OpenAI-compatible format.
 */
export const CATALOG: { vendor: string; api: ApiFormat; models: string[] }[] = [
  { vendor: "OpenAI", api: "openai", models: ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-astra", "gpt-6-luna", "gpt-5.6", "gpt-5.5", "gpt-5.4", "gpt-5.4-mini", "gpt-5.3-codex", "gpt-5", "gpt-5-mini", "gpt-4.1", "gpt-4o", "gpt-4o-mini", "o3", "o4-mini"] },
  { vendor: "Anthropic", api: "anthropic", models: ["claude-opus-5.5", "claude-opus-5", "claude-sonnet-5.5", "claude-sonnet-5", "claude-fable-5.2", "claude-fable-5.1", "claude-haiku-5.5", "claude-opus-4.8", "claude-opus-4.7", "claude-sonnet-4.6", "claude-sonnet-4.5", "claude-haiku-4.5"] },
  { vendor: "Google", api: "gemini", models: ["gemini-3.1-pro", "gemini-3.1-flash", "gemini-2.5-pro", "gemini-2.5-flash"] },
  { vendor: "DeepSeek", api: "openai", models: ["deepseek-v4.1-flash", "deepseek-v4-pro", "deepseek-v4-flash", "deepseek-chat", "deepseek-reasoner"] },
  { vendor: "阿里 Qwen", api: "openai", models: ["qwen3-max", "qwen3-plus", "qwen3-coder-plus", "qwen-turbo"] },
  { vendor: "月之暗面 Kimi", api: "openai", models: ["kimi-k2.6", "kimi-k2"] },
  { vendor: "智谱 GLM", api: "openai", models: ["glm-5.2", "glm-5.1", "glm-5"] },
  { vendor: "xAI", api: "openai", models: ["grok-4.3", "grok-4"] },
  { vendor: "字节 豆包", api: "openai", models: ["doubao-seed-2.0-pro", "doubao-seed-2.0-lite"] },
  { vendor: "MiniMax", api: "openai", models: ["minimax-m2"] },
  { vendor: "Meta / Mistral（开源）", api: "openai", models: ["llama-4-maverick", "llama-3.3-70b-instruct", "mistral-large", "mistral-small"] },
];

/** The catalog with a mark on models that have a public baseline (checkable without a reference). */
export const catalogView = () => CATALOG.map((g) => ({ ...g, models: g.models.map((m) => ({ id: m, baseline: baselinesFor(m).length > 0 })) }));

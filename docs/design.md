# Design notes / 设计说明

## Goal / 目标
Tell whether an LLM endpoint — a relay, reseller or gateway — serves the model it claims. Three ways to check:

1. **Against a reference** (`compare`): probe a trusted endpoint (the vendor's own API) once, save its profile, compare any endpoint with it.
2. **Against public baselines**: ten recent models' answers to one random-number prompt (from hlwy-ai-checker, `vendor/hlwy`, LGPL-2.1).
3. **Without any reference** (`assess`): only what the endpoint shows by itself. Never says "consistent".

判断一个大模型接口（中转站、代理商、网关）是不是真的在用它声称的模型。三种方式：跟参照比、跟公开基准比、没有参照时粗判（只会说「未发现明显问题 / 可疑 / 很可能有问题」，永远不说「一致」）。

## Checks / 检查项
| Check | Strength | With reference | Without | Idea / source |
|---|---|---|---|---|
| Tokenizer fingerprint | strong | ✓ | — | Prompt token counts of 12 crafted strings; compared as differences so an added system prompt cancels out (and is reported) |
| Mixed routing | strong | ✓ | ✓ | The same strings in several shuffled rounds; a count that changes means some requests go to another model |
| Free-choice distributions | strong | ✓ | — | Answer-distribution fingerprints (idea: LLMprobe-engine); permutation test per question, Fisher's method |
| Model equality test | strong | ✓ | — | MMD with a Hamming kernel, permutation p-value (Gao et al. 2024, via llm-api-audit) |
| Public baselines | strong | ✓ | ✓ | hlwy-ai-checker's 1–355 prompt; permutation test + JS divergence; nearest models |
| Capabilities | medium | ✓ | ✓ (expected from the name) | Tools, JSON, logprobs, images, reasoning tokens |
| Quiz accuracy | medium | ✓ | ✓ (pass mark by size) | Identity can match while quality drops (Zhang et al. 2026) |
| Answer length | medium | ✓ | ✓ | Truncation or a smaller model (Zhang et al. 2026) |
| Next-token probabilities | medium | ✓ | — | Top-5 logprobs at temperature 0 |
| Self-reported identity | weak / medium | ✓ | ✓ | Easy to fake with a system prompt |
| Model field, speed | info | ✓ | — | Latency coefficient of variation > 0.15 flagged as unstable in the literature |

Verdict with a reference: any strong mismatch, or two medium ones → **inconsistent**; at least two strong matches and score ≥ 80 → **consistent**; otherwise **uncertain**.

## Calibration on the bundled baselines / 用打包的基准校准
- Two halves of one recorded run: p ≥ 0.23 for every model (no false alarm).
- Every pair of different models (45 pairs, including gpt-6.2-sol vs gpt-6.2-astra): p < 0.001.
- The same model recorded a month apart: p = 0.004 — baselines are snapshots; vendors update models.

## Safety and privacy / 安全与隐私
- Every probe is harmless; a test scans them (harmful probes get users' keys banned by some upstream providers).
- Keys come from environment variables, a `.env` file, or the local page; they stay in memory for one run and are never written, logged or returned. Profiles and reports hold no keys.
- The page listens on 127.0.0.1 only, accepts runs only from its own origin, and runs one check at a time.
- Probes are shuffled and interleaved, so they are harder to recognise as an audit (relays that detect audits can still answer them with the real model).

## API formats / 接口格式
OpenAI-compatible Chat Completions (default; most relays and many vendors), Anthropic Messages, Google Gemini, OpenAI Responses. Reasoning models that refuse `temperature` or `max_tokens` are asked again without them.

## Limits / 局限
Statistical judgement, not proof. Quantization, silent updates and added system prompts cause legitimate differences. Without a reference a same-family downgrade does not show. A relay that recognises probes can answer them honestly.

## Video files (Seedance, MiniMax) / 视频文件
Checks the file a relay returned. No key, no cost; the file is read locally.

| Check | Strength | What it reads |
|---|---|---|
| Content Credentials (C2PA) | strong | Who made it, which model, who signed. Volcengine Ark signs Seedance videos with `softwareAgent: Volcengine_Ark_CN` and `parameters.model_name` (e.g. `doubao-seedance-2-5`), certificate `certificate_center@volcengine.com` (GlobalSign). MiniMax H3 through fal.ai (Azure Foundry) is signed by `fal - Features & Labels Inc.` with a request id and no model name. A wrong model name or another maker is a strong mismatch; no credentials is suspicious (originals always carry them; a relay that re-encodes loses them). |
| Signature | strong (when checked) | `c2patool`, if installed (on PATH, or `MODELCHECK_C2PATOOL=path`), validates the signature and the media hash. Otherwise the manifest is read but not verified. Without a trust list configured, c2patool reports every signer as untrusted; the signer is then as named in its certificate. |
| Encoder fingerprint | medium | Settings that never vary in the originals (`profiles/video/*.json`), **per model** for Seedance: the fingerprint whose originals carry the file's model (from its credentials, else the claim); a model without originals of its own is skipped, never compared with another model's. Seedance 2.5 (43 originals) and 2.5 flash (10): crf 11, bframes 3, keyint 250, me hex, subme 2; 480p is 854×480. Seedance 2.0 (10), 2.0 fast (7), 2.0 mini (2): crf 20, me dia, subme 1, bframes 3, keyint 250; 480p is 864×496. All muxer Lavf58.76, 24 fps, with sound. 2.5 at 1080p is **10-bit HEVC** (about 12 Mbit/s), smaller sizes H.264: fingerprints keep the codec per size, x264 settings come from the H.264 originals only, and a size the originals sent as HEVC arriving as H.264 is re-encoded. MiniMax via fal (35 originals): crf 18, bframes 0, keyint 48, me dia, subme 0, 24 fps. Thread counts vary with hardware; encoder versions change over time (fal moved from x264 core 163 to 165) and say nothing about the model. A picture size never seen among a model's originals (8 or more of them) is noted for reference only. |
| Specification | strong if short | Picture size, length, sound against the order. Smaller or shorter than ordered is measured, so strong. |
| GB 45438 AIGC label | info | The Chinese metadata label; neither provider's originals carry one today (they use C2PA). |

Upscaling: an upscaled Seedance file is always re-encoded, so it loses its credentials (or fails the signature's hash) and its encoder settings stop matching: caught as "not an untouched original", though not named as upscaling. Samples (2026-12-01): through the aggregator gateway, which returns Ark's own signed files; untouched originals all pass, while re-compressed, 480p→720p upscaled, 1080p HEVC→H.264 and 2.0-sold-as-2.5 files are all flagged. Not done: upscaling detection from pixels alone. Round-trip PSNR and DCT spectrum tests (after resdet / video-fft) did not separate native from upscaled AI video on our samples — generated pictures are soft and compression removes high frequencies — so it is left out rather than risk false alarms. Generator attribution from pixels (SAGA, SWIFT) needs trained models or the generator's own VAE weights; not for closed models.

Fingerprints are rebuilt with `node src/video/fingerprint.ts <name> <folder-of-originals> --provider "<label>" --out profiles/video/<name>.json`; they hold statistics only, no media.

## Roadmap / 路线图
- Calibrate on more real endpoints; publish reference profiles for common models.
- Video: more providers' credentials and fingerprints (Kling, Veo, Sora…); MiniMax's own API (does it sign, and with a model name?); online checks with the user's own keys (capabilities only newer versions have, generation time).

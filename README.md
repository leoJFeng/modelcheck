# ModelCheck

**English** | [简体中文](README.zh-CN.md)

[![test](https://github.com/leoJFeng/modelcheck/actions/workflows/test.yml/badge.svg)](https://github.com/leoJFeng/modelcheck/actions/workflows/test.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node ≥ 22.18](https://img.shields.io/badge/node-%E2%89%A5%2022.18-brightgreen.svg)](https://nodejs.org/)
![zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)

**Is this API really serving the model it claims?** ModelCheck probes an LLM endpoint (a relay, reseller or gateway) and compares it with a trusted reference, or, without one, with public baselines and what the claimed model should be able to do. It also checks AI **video files** (Seedance, MiniMax) by their signed Content Credentials. Runs locally as a web page or a command line tool. No dependencies.

```text
$ node src/cli.ts compare --ref profiles/gpt-5.json --base https://relay.example.com/v1 --model gpt-5 --key-env RELAY_KEY --lang en

Verdict: INCONSISTENT (18/100)
  ❌ Tokenizer fingerprint   strong  7 of 12 probe strings have other token counts: another tokenizer
  ❌ Answer distributions    strong  p = 0.0003 (Fisher, 8 questions): answers like a different model
  ⚠️ Mixed routing           strong  token counts changed between rounds: some requests go elsewhere
  ✅ Capabilities            medium  tools, JSON mode, images as expected
  ⚠️ Quiz accuracy           medium  9 of 12 right; this model usually gets at least 11
  ℹ️ Self-reported identity  weak    says "gpt-5" (easy to fake with a system prompt)
Calls: 385 (0 failed) · report: reports/relay.md
```
<sub>Example output, shortened.</sub>

## Why
Relays resell access to frontier models at a discount. Several studies (see [References](#references)) found some of them quietly serve a cheaper model, mix models across requests, cut answers short, or alter requests, while the `model` field and self-reported identity still say what you paid for. Those two are easy to fake. Tokenizers, answer distributions and capabilities are much harder to fake.

## Features
- **Compare with a reference**: record a profile once from the vendor's own API, then test any endpoint against it. Profiles hold no keys and can be shared.
- **Rough check without a reference**: mixed routing, capabilities, a basic quiz, answer length, and the [hlwy](https://github.com/hanlinwenyuan/hlwy-ai-checker) public baselines (bundled) for recent models.
- **Ten checks**, each with a strength (strong / medium / weak), then one verdict and a Markdown report.
- **Four API formats**: OpenAI Chat Completions (most relays), Anthropic Messages, Google Gemini, OpenAI Responses. A list of 57 models to pick from.
- **Video files**: Content Credentials (C2PA): who made it, which model, who signed. Also the encoder fingerprint of the provider's originals, and size, length and sound against what was ordered. No key, no cost.
- **Harmless probes only**, enforced by a test (harmful probes get users' keys banned upstream).

## Quick start
Node.js 22.18 or newer (it runs the TypeScript directly).

```bash
git clone https://github.com/leoJFeng/modelcheck.git && cd modelcheck
node src/server.ts          # then open http://127.0.0.1:8787
```

> [!IMPORTANT]
> **Use a test key made for the check, with a low spending limit, and delete it right after.** The endpoint you test sees the key and every request. Some relays have been found to steal keys.

Command line (keys come from the environment or a `.env` file, never from the command line):

```bash
echo "OFFICIAL_KEY=sk-..." >> .env
echo "RELAY_KEY=sk-..." >> .env

# 1. a reference profile from the vendor's own API
node src/cli.ts profile --base https://api.openai.com/v1 --model gpt-5 --key-env OFFICIAL_KEY --out profiles/gpt-5.json
# 2. compare a relay with it
node src/cli.ts compare --ref profiles/gpt-5.json --base https://relay.example.com/v1 --model gpt-5 --key-env RELAY_KEY --report reports/relay.md --lang en
# no reference at hand: a rough check
node src/cli.ts assess --base https://relay.example.com/v1 --model gpt-5 --key-env RELAY_KEY --lang en
# a video a relay returned
node src/cli.ts video clip.mp4 --provider seedance --model doubao-seedance-2-5 --resolution 1080p --seconds 5
```

Exit codes: `0` consistent / no problem, `1` uncertain / suspicious, `2` inconsistent / likely a problem, `3` error. `--api anthropic|gemini|responses` picks the format (guessed from the vendor's host otherwise). A standard run makes about 250–400 short calls per endpoint; `--samples`, `--eq-samples` and `--hlwy-samples` change that.

## How it works
| Check | Strength | Idea |
|---|---|---|
| Tokenizer fingerprint | strong | Prompt token counts of 12 crafted strings (CJK, emoji, code, numbers…) depend on the tokenizer. Compared as differences, so an added system prompt cancels out (and is reported). |
| Mixed routing | strong | The tokenizer probes are asked in several shuffled rounds. On one model a string's count never changes; if it does, some requests go to another model. |
| Answer distributions | strong | "Pick a random number / country / color…", sampled many times. Sibling models (same family, other size or version) answer differently. A permutation test per question, combined with Fisher's method. |
| Model equality test | strong | Short completions to open prompts; MMD with a Hamming kernel and a permutation p-value (Gao et al.). |
| Public baselines | strong | hlwy's "random number from 1 to 355" answers of recent models, compared by Jensen–Shannon divergence. |
| Capabilities | medium | Tools, JSON mode, logprobs, images, reasoning tokens: what the claimed model must support. |
| Quiz accuracy | medium | 12 harmless questions with one right answer: identity can match while quality drops. |
| Answer length | medium | ~200-word answers; much shorter means truncation or a smaller model. |
| Next-token probabilities | medium | Top-5 logprobs at temperature 0, when both sides return them. |
| Self-reported identity | weak | "Which model are you / who made you": shown, weighted little. |

**Video files.** Seedance (Volcengine Ark) originals carry a C2PA manifest signed by Volcengine with the model name (e.g. `doubao-seedance-2-5`). MiniMax H3 via fal.ai is signed by fal, with no model name. A wrong model name or another maker is strong evidence. Missing credentials are suspicious: originals always carry them, and re-encoding drops them. Encoder settings that never vary across the provider's originals (75 videos, `profiles/video/`) show re-encoding. With [c2patool](https://github.com/contentauth/c2pa-rs/releases) installed, the signature and media hash are verified too. More in [docs/design.md](docs/design.md).

## Reading the results
> [!NOTE]
> This is a statistical judgement, not proof.
- **Inconsistent** with strong evidence (tokenizer, distributions, a signed model name) is hard to explain away.
- **Uncertain** often has a legitimate cause: quantized deployments, silent model updates, an added system prompt, regional variants. Run again with more samples.
- A relay that recognises probes can answer them with the real model. Weigh price, latency and the quality of your real tasks too.
- Without a reference the check is rough: it finds obvious problems, not a smaller model of the same family.
- Videos: credentials prove who signed a file, not that nothing was cut together. Upscaling is not detected; spectral methods did not separate native from upscaled AI video in our tests.

## Supported
| | |
|---|---|
| API formats | OpenAI Chat Completions, Anthropic Messages, Google Gemini, OpenAI Responses |
| Model list | 57 models from OpenAI, Anthropic, Google, DeepSeek, Qwen, Kimi, GLM, xAI, Doubao, MiniMax, Meta and Mistral (`src/catalog.ts`); any other name can be typed |
| Public baselines | 10 recent models (`vendor/hlwy/baselines`, collected 2026-11) |
| Video | Seedance (Volcengine Ark), MiniMax H3 via fal.ai; fingerprints built 2026-11 |

## Public site
To let other people use it from a web address, run it in public mode behind HTTPS. In public mode:
- endpoints must be public hosts, and the operating system also refuses private destinations;
- each visitor gets a limited number of checks;
- nothing is saved.

See [docs/deploy.md](docs/deploy.md).

## Contributing
Issues and pull requests are welcome, especially:
- reference profiles of official APIs (they hold no keys);
- video fingerprints of more providers (`node src/video/fingerprint.ts`; statistics only, no media);
- new harmless probes.

Run the tests with `npm test`.

## References
ModelCheck builds on these papers and projects. What was taken from each, and under which license, is listed in [NOTICE.md](NOTICE.md).
- Gao, Liang, Guestrin. *Model Equality Testing: Which Model Is This API Serving?* (2024)
- Cai et al. *Are You Getting What You Pay For? Auditing Model Substitution in LLM APIs.* arXiv:2504.04715
- Pasquini, Kornaropoulos, Ateniese. *LLMmap: Fingerprinting for Large Language Models.* USENIX Security 2025
- Zhu et al. *Auditing Black-Box LLM APIs with a Rank-Based Uniformity Test.* arXiv:2506.06975
- Zhang et al. *Real Money, Fake Models: Deceptive Model Claims in Shadow APIs.* arXiv:2603.01919
- Liu et al. *Your Agent Is Mine: Measuring Malicious Intermediary Attacks on the LLM Supply Chain.* arXiv:2604.08407
- [hlwy-ai-checker](https://github.com/hanlinwenyuan/hlwy-ai-checker) (public baselines, bundled under LGPL-2.1), [LLMprobe-engine](https://github.com/Bazaarlinkorg/LLMprobe-engine) (ideas), [C2PA](https://c2pa.org/)

## License
[MIT](LICENSE). The bundled `vendor/hlwy/` baselines stay under LGPL-2.1 (see the license there).

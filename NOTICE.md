# Credits / 致谢

ModelCheck builds on published research and open-source work. No code or data is copied from
projects under copyleft licenses; their ideas are credited here.

| Source | License | What ModelCheck uses |
|---|---|---|
| Gao, Liang, Guestrin — *Model Equality Testing: Which Model Is This API Serving?* (2024), as packaged in [sunblaze-ucb/llm-api-audit](https://github.com/sunblaze-ucb/llm-api-audit) | MIT | The equality test: MMD with a Hamming kernel over completions, permutation p-value (`src/stats.ts`, reimplemented in TypeScript). |
| Cai et al. — *Are You Getting What You Pay For? Auditing Model Substitution in LLM APIs* (arXiv 2504.04715), [sunblaze-ucb/llm-api-audit](https://github.com/sunblaze-ucb/llm-api-audit) | MIT | The overall approach (identity prompts, equality testing, logprob comparison) and its caveats. |
| Pasquini, Kornaropoulos, Ateniese — *LLMmap: Fingerprinting for Large Language Models* (USENIX Security 2025), [pasquini-dario/LLMmap](https://github.com/pasquini-dario/LLMmap) | MIT | The idea of a few banner-grabbing / identity / cutoff queries. Prompts rewritten; LLMmap's harmful query is not used. |
| Zhu et al. — *Auditing Black-Box LLM APIs with a Rank-Based Uniformity Test* (RUT, arXiv 2506.06975) | — | The randomized-substitution threat model and one-call-per-prompt, natural-prompt probing. The rank test itself needs an open-weight local reference and is not used. |
| Zhang et al. — *Real Money, Fake Models: Deceptive Model Claims in Shadow APIs* (arXiv 2603.01919) | — | The quiz-accuracy and answer-length checks (identity can match while quality drops; output volume cut), latency variation as a signal. |
| Liu et al. — *Your Agent Is Mine: Measuring Malicious Intermediary Attacks on the LLM Supply Chain* (arXiv 2604.08407) | — | Why the page insists on throwaway test keys: some relays steal keys or act only after a warm-up. |
| [Bazaarlinkorg/LLMprobe-engine](https://github.com/Bazaarlinkorg/LLMprobe-engine) | AGPL-3.0 | Ideas only: answer-distribution fingerprints from free-choice questions to separate sibling models, and the lesson that harmful probes get users' keys banned. No code or prompts copied. |
| [hanlinwenyuan/hlwy-ai-checker](https://github.com/hanlinwenyuan/hlwy-ai-checker) | LGPL-2.1 | Its public baselines are **bundled unchanged in `vendor/hlwy/`** and stay under LGPL-2.1 (license copy and source note there): ten recent models' answers to its "random number from 1 to 355" prompt. ModelCheck asks the same prompt and compares (`src/hlwy.ts`); no code copied. |
| [C2PA](https://c2pa.org/) / [contentauth/c2pa-rs](https://github.com/contentauth/c2pa-rs) (c2patool) | MIT / Apache-2.0 | The Content Credentials format ModelCheck reads (own minimal JUMBF and CBOR reader in `src/video/`); c2patool is used, when installed, to verify signatures. Not bundled. |
| [0x09/resdet](https://github.com/0x09/resdet), [slhck/video-fft](https://github.com/slhck/video-fft) | — | Spectral upscale detection was tried after their ideas; it did not separate native from upscaled AI video on our samples and is not used. |

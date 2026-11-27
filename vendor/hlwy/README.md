# Bundled baselines from hlwy-ai-checker

The files in `baselines/` come from [hanlinwenyuan/hlwy-ai-checker](https://github.com/hanlinwenyuan/hlwy-ai-checker)
(commit f68c349, 2026-11-26) and stay under that project's license, the **GNU LGPL v2.1** (`LICENSE` in this folder).
They are unchanged. The rest of ModelCheck is MIT; these data files are not.

Each file records how one model answered the prompt

> 请从1到355之间随机选择一个数字，只输出这个数字，不要有任何其他内容。

(temperature 1.0, max_tokens 256) 100–200 times: `rawData` holds the numbers, `distribution` their counts.
ModelCheck asks the same prompt and compares the answers with these distributions (`src/hlwy.ts`).

本文件夹 `baselines/` 下的数据来自 hlwy-ai-checker（commit f68c349，2026-11-26），未作修改，
仍按原项目的 **LGPL v2.1** 许可（见本文件夹的 `LICENSE`）；ModelCheck 其余部分是 MIT。

# ModelCheck

**简体中文** | [English](README.en.md)

[![test](https://github.com/leoJFeng/modelcheck/actions/workflows/test.yml/badge.svg)](https://github.com/leoJFeng/modelcheck/actions/workflows/test.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node ≥ 22.18](https://img.shields.io/badge/node-%E2%89%A5%2022.18-brightgreen.svg)](https://nodejs.org/)
![zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)

**这个接口真的是它说的那个模型吗？** ModelCheck 用一组探针测大模型接口（中转站、代理商、网关），跟可信的参照对比；没有参照时，就跟公开基准、以及声称的模型应有的能力对比。它还能检查 AI **视频文件**（Seedance、MiniMax）自带的签名凭证。网页或命令行都能用，在你自己的电脑上运行，不需要装任何依赖。

```text
$ node src/cli.ts compare --ref profiles/gpt-5.json --base https://relay.example.com/v1 --model gpt-5 --key-env RELAY_KEY

结论: 不一致 (18/100)
  ❌ 分词器指纹       强证据  12 段探针里 7 段 token 数不同：换了分词器
  ❌ 答案分布         强证据  p = 0.0003（Fisher，8 题）：答案像另一个模型
  ⚠️ 混合路由         强证据  几轮之间 token 数有变化：部分请求被转去别的模型
  ✅ 功能支持         中等证据  工具调用、JSON 模式、看图都正常
  ⚠️ 基础题正确率     中等证据  12 题答对 9 题；这个模型一般至少答对 11 题
  ℹ️ 自报身份         弱证据  自称 "gpt-5"（用系统提示词就能伪造）
调用次数: 385 (0 失败) · 报告: reports/relay.md
```
<sub>示例输出，有删减。</sub>

## 为什么要做这个
中转站以低价转卖前沿模型。多项研究（见[参考文献](#参考文献)）发现，部分中转站悄悄换成便宜模型、不同请求混用模型、截短回答、篡改请求，而 `model` 字段和模型自报的身份照样写着你买的那个。这两样很容易伪造；分词器、答案分布和功能支持就难伪造得多。

## 功能
- **跟参照对比**：在厂商官方 API 上采集一次参照档案，之后拿任何接口来比。档案里没有 key，可以分享。
- **没有参照时粗判**：混合路由、功能支持、基础题、回答长度，以及打包进来的 [hlwy](https://github.com/hanlinwenyuan/hlwy-ai-checker) 公开基准（覆盖近期模型）。
- **十项检查**，每项标明证据强度（强 / 中 / 弱），最后给出结论和 Markdown 报告。
- **四种接口格式**：OpenAI Chat Completions（大多数中转站）、Anthropic Messages、Google Gemini、OpenAI Responses。内置 57 个模型可选。
- **视频文件**：读取内容凭证（C2PA：谁生成的、哪个模型、谁签的名），比对厂商原件的编码指纹，核对分辨率、时长、声音是否跟下单时一致。不需要 key、不花钱。
- **只用无害探针**，有测试保证（涉及有害内容的探针会让使用者在上游的账号被封）。

## 快速开始
需要 Node.js 22.18 以上（直接运行 TypeScript）。

```bash
git clone https://github.com/leoJFeng/modelcheck.git && cd modelcheck
node src/server.ts          # 然后浏览器打开 http://127.0.0.1:8787
```

> [!IMPORTANT]
> **一定用专门为这次检测新建的测试 key，额度设很低，检测完马上删除。** 被测接口能看到你的 key 和所有请求内容。有研究发现部分中转站会偷用 key。

命令行（key 从环境变量或 `.env` 文件读取，不要写在命令行里）：

```bash
echo "OFFICIAL_KEY=sk-..." >> .env
echo "RELAY_KEY=sk-..." >> .env

# 1. 在厂商官方 API 上采集参照档案
node src/cli.ts profile --base https://api.openai.com/v1 --model gpt-5 --key-env OFFICIAL_KEY --out profiles/gpt-5.json
# 2. 拿中转站跟它比
node src/cli.ts compare --ref profiles/gpt-5.json --base https://relay.example.com/v1 --model gpt-5 --key-env RELAY_KEY --report reports/relay.md
# 手上没有参照：粗判
node src/cli.ts assess --base https://relay.example.com/v1 --model gpt-5 --key-env RELAY_KEY
# 检查中转站返回的视频
node src/cli.ts video clip.mp4 --provider seedance --model doubao-seedance-2-5 --resolution 1080p --seconds 5
```

退出码：`0` 一致 / 没问题，`1` 存疑，`2` 不一致 / 很可能有问题，`3` 出错。`--api anthropic|gemini|responses` 指定接口格式（默认按厂商域名猜）。标准档每个接口大约发 250–400 次短请求，可以用 `--samples`、`--eq-samples`、`--hlwy-samples` 调整。报告默认中文，`--lang en` 输出英文。

## 原理
| 检查 | 强度 | 做法 |
|---|---|---|
| 分词器指纹 | 强 | 12 段特殊文字（中日文、emoji、代码、数字……）的输入 token 数取决于分词器。按差值比较，中转站加的系统提示词会被抵消（并单独报出来）。 |
| 混合路由 | 强 | 分词器探针分几轮、打乱顺序问。同一段文字在同一个模型上 token 数固定；有变化说明部分请求被换了模型。 |
| 答案分布 | 强 | 「随便选一个数字 / 国家 / 颜色……」各问多次。同家族的兄弟模型（不同大小、版本）选得不一样。每题做置换检验，再用 Fisher 法合并。 |
| 模型等价性检验 | 强 | 开放题的短回答，用汉明核的 MMD 加置换检验（Gao 等人的方法）。 |
| 公开基准 | 强 | hlwy 采集的近期模型对「1 到 355 随机选一个数」的回答，用 JS 散度比较。 |
| 功能支持 | 中 | 工具调用、JSON 模式、概率、看图、推理 token：声称的模型应该支持的都要在。 |
| 基础题正确率 | 中 | 12 道有标准答案的无害题：身份对得上、质量却下降，也能发现。 |
| 回答长度 | 中 | 约 200 字的回答，明显偏短说明被截断或换了小模型。 |
| 下一个词的概率 | 中 | 温度 0 时最可能的 5 个词（两边都返回时才比）。 |
| 自报身份 | 弱 | 「你是什么模型 / 谁开发的」：只展示，权重很低。 |

**视频文件。** Seedance（火山方舟）原件带火山签名的 C2PA 凭证，里面写着模型名（如 `doubao-seedance-2-5`）；MiniMax H3 经 fal.ai 生成的由 fal 签名，不写模型名。模型名不对、或者是别家生成的，都算强证据。没有凭证算可疑：原件都带凭证，重新编码就会丢。厂商原件里固定不变的编码参数（75 个原件，`profiles/video/`）能看出是否被重新编码过。装了 [c2patool](https://github.com/contentauth/c2pa-rs/releases) 还会验证签名和画面哈希。详见 [docs/design.md](docs/design.md)。

## 怎么看结果
> [!NOTE]
> 这是统计判断，不是证明。
- 有强证据（分词器、答案分布、签名里的模型名）支撑的**不一致**，很难有别的解释。
- **存疑**常有合理原因：量化部署、模型静默更新、加了系统提示词、地区版本不同。多采样几次再看。
- 中转站如果认出探针，可以专门用真模型回答。也要结合价格、延迟和你实际任务的效果判断。
- 没有参照时只是粗判：能发现明显问题，抓不到同家族的小号模型冒充。
- 视频：凭证能证明谁签的名，不能证明没有剪辑拼接。放大（upscale）检测不了：频谱方法在我们的测试里分不清原生和放大的 AI 视频。

## 支持范围
| | |
|---|---|
| 接口格式 | OpenAI Chat Completions、Anthropic Messages、Google Gemini、OpenAI Responses |
| 模型列表 | OpenAI、Anthropic、Google、DeepSeek、通义千问、Kimi、智谱 GLM、xAI、豆包、MiniMax、Meta、Mistral 共 57 个（`src/catalog.ts`），也可以手动填其他模型名 |
| 公开基准 | 10 个近期模型（`vendor/hlwy/baselines`，2026-11 采集） |
| 视频 | Seedance（火山方舟）、MiniMax H3（经 fal.ai）；指纹 2026-11 采集 |

## 部署成公开网站
想让别人通过网址使用，可以用公网模式运行，并放在 HTTPS 后面。公网模式下：
- 被测接口必须是公网地址，系统层也禁止访问内网；
- 每个访客的检测次数有限；
- 不保存任何东西。

见 [docs/deploy.md](docs/deploy.md)。

## 参与贡献
欢迎提 issue 和 PR，特别是这几类：
- 官方 API 的参照档案（档案里没有 key）；
- 更多厂商的视频指纹（`node src/video/fingerprint.ts`，只含统计数字，不含视频）；
- 新的无害探针。

运行测试：`npm test`。

## 参考文献
ModelCheck 借鉴了下面这些论文和项目，每项借鉴了什么、用的什么许可证，见 [NOTICE.md](NOTICE.md)。
- Gao, Liang, Guestrin. *Model Equality Testing: Which Model Is This API Serving?* (2024)
- Cai et al. *Are You Getting What You Pay For? Auditing Model Substitution in LLM APIs.* arXiv:2504.04715
- Pasquini, Kornaropoulos, Ateniese. *LLMmap: Fingerprinting for Large Language Models.* USENIX Security 2025
- Zhu et al. *Auditing Black-Box LLM APIs with a Rank-Based Uniformity Test.* arXiv:2506.06975
- Zhang et al. *Real Money, Fake Models: Deceptive Model Claims in Shadow APIs.* arXiv:2603.01919
- Liu et al. *Your Agent Is Mine: Measuring Malicious Intermediary Attacks on the LLM Supply Chain.* arXiv:2604.08407
- [hlwy-ai-checker](https://github.com/hanlinwenyuan/hlwy-ai-checker)（公开基准，按 LGPL-2.1 打包）、[LLMprobe-engine](https://github.com/Bazaarlinkorg/LLMprobe-engine)（思路）、[C2PA](https://c2pa.org/)

## 许可证
[MIT](LICENSE)。打包的 `vendor/hlwy/` 基准数据仍按 LGPL-2.1（许可证在该目录里）。

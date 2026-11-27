import type { Profile } from "./collect.ts";
import type { Assessment } from "./assess.ts";
import type { Lang, Verdict } from "./compare.ts";
import type { VideoClaim, VideoVerdict } from "./video/check.ts";

const ICON = { match: "✅", mismatch: "❌", suspicious: "⚠️", skipped: "➖", info: "ℹ️" } as const;
const STRENGTH = {
  zh: { strong: "强证据", medium: "中等证据", weak: "弱证据", none: "参考" },
  en: { strong: "strong", medium: "medium", weak: "weak", none: "info" },
};
const VERDICT = {
  zh: { consistent: "一致", inconsistent: "不一致", uncertain: "存疑" },
  en: { consistent: "CONSISTENT", inconsistent: "INCONSISTENT", uncertain: "UNCERTAIN" },
};

const ASSESS = {
  zh: { "no-issue": "未发现明显问题", suspicious: "可疑", "likely-fake": "很可能有问题" },
  en: { "no-issue": "NO OBVIOUS PROBLEM", suspicious: "SUSPICIOUS", "likely-fake": "LIKELY A PROBLEM" },
};

/** The report of a check without a reference (assess.ts). */
export function assessmentMarkdown(target: Profile, a: Assessment, lang: Lang = "zh"): string {
  const zh = lang === "zh";
  return [
    `# ModelCheck ${zh ? "粗判报告（无参照）" : "rough check (no reference)"}`,
    "",
    `- ${zh ? "被测" : "Endpoint"}: **${target.endpoint}** · model \`${target.model}\` · ${target.createdAt}`,
    "",
    `## ${zh ? "结论" : "Verdict"}: ${ASSESS[lang][a.verdict]} (${a.score}/100)`,
    "",
    a.summary,
    "",
    `| | ${zh ? "检查" : "Check"} | ${zh ? "证据强度" : "Strength"} | ${zh ? "说明" : "Detail"} |`,
    "|---|---|---|---|",
    ...a.evidence.map((e) => `| ${ICON[e.outcome]} | ${e.title} | ${STRENGTH[lang][e.strength]} | ${e.detail.replace(/\|/g, "\\|").replace(/\n/g, " ")} |`),
    "",
    `${zh ? "调用次数" : "Calls"}: ${target.perf.calls} (${target.perf.failures} ${zh ? "失败" : "failed"})`,
    ...(target.perf.errors.length ? ["", `${zh ? "错误" : "Errors"}: ${target.perf.errors.join(" · ")}`] : []),
  ].join("\n") + "\n";
}

const VIDEO = {
  zh: { genuine: "官方原件", "no-issue": "未发现问题", suspicious: "可疑", "likely-fake": "很可能不是声称的模型", unknown: "无法判断" },
  en: { genuine: "ORIGINAL", "no-issue": "NO PROBLEM FOUND", suspicious: "SUSPICIOUS", "likely-fake": "LIKELY NOT THE CLAIMED MODEL", unknown: "CANNOT TELL" },
};

/** The report of a video file check (video/check.ts). */
export function videoMarkdown(name: string, claim: VideoClaim, v: VideoVerdict, lang: Lang = "zh"): string {
  const zh = lang === "zh";
  const f = v.facts;
  return [
    `# ModelCheck ${zh ? "视频检测报告" : "video report"}`,
    "",
    `- ${zh ? "文件" : "File"}: ${name} · ${(f.bytes / 1e6).toFixed(1)} MB${f.video ? ` · ${f.video.width}×${f.video.height} · ${f.video.fps ?? "?"} fps` : ""}${f.seconds ? ` · ${f.seconds.toFixed(2)} s` : ""}${f.audio ? (zh ? " · 有声音" : " · sound") : ""}`,
    `- ${zh ? "声称" : "Claimed"}: ${claim.provider}${claim.model ? ` · ${claim.model}` : ""}${claim.resolution ? ` · ${claim.resolution}` : ""}${claim.seconds ? ` · ${claim.seconds} s` : ""}`,
    "",
    `## ${zh ? "结论" : "Verdict"}: ${VIDEO[lang][v.verdict]} (${v.score}/100)`,
    "",
    v.summary,
    "",
    `| | ${zh ? "检查" : "Check"} | ${zh ? "证据强度" : "Strength"} | ${zh ? "说明" : "Detail"} |`,
    "|---|---|---|---|",
    ...v.evidence.map((e) => `| ${ICON[e.outcome]} | ${e.title} | ${STRENGTH[lang][e.strength]} | ${e.detail.replace(/\|/g, "\\|").replace(/\n/g, " ")} |`),
    "",
    zh
      ? "> 视频检测只读取文件本身（内容凭证、编码参数、规格），不需要 key、不花钱。凭证缺失不等于造假，但两家的官方原件都带凭证。"
      : "> The check reads the file only (credentials, encoder settings, specification): no key, no cost. Missing credentials do not prove a fake, but both providers' originals carry them.",
  ].join("\n") + "\n";
}

/** A Markdown report: verdict, then every piece of evidence with its strength. */
export function markdown(ref: Profile, target: Profile, v: Verdict, lang: Lang = "zh"): string {
  const zh = lang === "zh";
  const lines = [
    `# ModelCheck ${zh ? "检测报告" : "report"}`,
    "",
    `- ${zh ? "被测" : "Endpoint"}: **${target.endpoint}** · model \`${target.model}\` · ${target.createdAt}`,
    `- ${zh ? "参照" : "Reference"}: **${ref.endpoint}** · model \`${ref.model}\` · ${ref.createdAt}`,
    "",
    `## ${zh ? "结论" : "Verdict"}: ${VERDICT[lang][v.verdict]} (${v.score}/100)`,
    "",
    v.summary,
    "",
    `| | ${zh ? "检查" : "Check"} | ${zh ? "证据强度" : "Strength"} | ${zh ? "说明" : "Detail"} |`,
    "|---|---|---|---|",
    ...v.evidence.map((e) => `| ${ICON[e.outcome]} | ${e.title} | ${STRENGTH[lang][e.strength]} | ${e.detail.replace(/\|/g, "\\|").replace(/\n/g, " ")} |`),
    "",
    zh
      ? "> 说明：这是统计判断，不是证明。量化部署、模型静默更新、服务端加的系统提示词都会造成合理差异。结论为「不一致」时，建议加大采样复测，再结合价格、延迟等信息判断。"
      : "> This is a statistical judgement, not proof. Quantization, silent model updates and added system prompts all cause legitimate differences. On INCONSISTENT, sample more and test again, and weigh price and latency too.",
    "",
    `${zh ? "调用次数" : "Calls"}: ${zh ? "参照" : "reference"} ${ref.perf.calls} (${ref.perf.failures} ${zh ? "失败" : "failed"}), ${zh ? "被测" : "endpoint"} ${target.perf.calls} (${target.perf.failures} ${zh ? "失败" : "failed"})`,
    ...(target.perf.errors.length ? ["", `${zh ? "被测接口的错误" : "Endpoint errors"}: ${target.perf.errors.join(" · ")}`] : []),
  ];
  return lines.join("\n") + "\n";
}

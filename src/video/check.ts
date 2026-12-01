import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Evidence, Lang, Outcome, Strength } from "../compare.ts";
import { fingerprints, type Fingerprint } from "./fingerprint.ts";
import { inspect, type VideoFacts } from "./mp4.ts";

/**
 * Checking a video file a relay returned (no key, no cost): its Content Credentials (C2PA: who made
 * it, which model, signed by whom), its encoder fingerprint against the provider's original outputs,
 * and its size, length, frame rate and sound against what was ordered.
 *
 * Learned from real outputs (docs/design.md): Volcengine Ark signs Seedance videos with the model
 * name (doubao-seedance-2-5) in the manifest; MiniMax H3 through fal.ai (Azure Foundry) is signed by
 * fal.ai with a request id but no model name. A relay that re-encodes a video loses the manifest.
 */
export type VideoClaim = {
  provider: "seedance" | "minimax" | "auto";
  /** e.g. doubao-seedance-2-5, seedance-2.0, minimax-h3-max */
  model?: string;
  /** Ordered resolution: "480p" | "720p" | "768p" | "1080p" … (short side) */
  resolution?: string;
  seconds?: number;
  audio?: boolean;
};
export type VideoVerdict = { verdict: "genuine" | "no-issue" | "suspicious" | "likely-fake" | "unknown"; score: number; summary: string; evidence: Evidence[]; facts: VideoFacts; signature: SignatureCheck };
export type SignatureCheck = { state: "valid" | "invalid" | "not-checked"; detail?: string; untrusted?: boolean };

const PROVIDERS = {
  seedance: { agents: [/^Volcengine_Ark/i], signers: [/volcengine\.com|bytedance/i], fingerprint: "seedance-ark", label: { zh: "Seedance（火山方舟）", en: "Seedance (Volcengine Ark)" } },
  minimax: { agents: [/fal\.ai/i, /minimax|hailuo/i], signers: [/fal - Features|minimax|hailuo/i], fingerprint: "minimax-fal", label: { zh: "MiniMax（海螺）", en: "MiniMax (Hailuo)" } },
} as const;

/**
 * The fingerprint to compare with. Seedance originals differ per model (2.5: crf 11, me hex; 2.0 mini:
 * crf 20, me dia), so its fingerprints are per model ("seedance-ark" = 2.5, "seedance-ark-2-0-mini" …):
 * the one whose originals carry the file's model (from its credentials, else the claim). A model
 * without originals of its own gets none, never another model's. Providers whose originals name no
 * model (MiniMax through fal.ai) have one fingerprint for all.
 */
export function pickFingerprint(all: Fingerprint[], base: string, model: string): Fingerprint | undefined {
  const own = all.filter((f) => f.name === base || f.name.startsWith(`${base}-`));
  if (!own.some((f) => Object.keys(f.c2pa.models).length)) return own.find((f) => f.name === base);
  if (!model) return undefined;
  const want = normalizeVideoModel(model);
  return own.find((f) => Object.keys(f.c2pa.models).some((m) => normalizeVideoModel(m) === want));
}

/**
 * The video codec against the originals of that size. Seedance 2.5 sends 1080p as 10-bit HEVC and
 * smaller sizes as H.264, so x264 settings only apply to H.264. Returns null when the x264 comparison
 * should run instead (an H.264 file where the originals of that size are H.264 too, or no codec data).
 */
export function codecCheck(fp: Fingerprint, facts: { video?: { codec: string; width?: number; height?: number } }): { outcome: "match" | "suspicious"; codec: string; size: string; usual: string } | null {
  const v = facts.video;
  if (!fp.codecs || !v?.width || !v.height) return null;
  const size = `${v.width}x${v.height}`;
  const all = Object.values(fp.codecs).reduce<Record<string, number>>((m, x) => (Object.entries(x).forEach(([k, n]) => (m[k] = (m[k] ?? 0) + n)), m), {});
  const usualFor = fp.codecs[size] ?? fp.codecs[`${v.height}x${v.width}`];
  const usual = usualFor ? Object.entries(usualFor).sort((a, b) => b[1] - a[1])[0][0] : undefined;
  if (v.codec === "avc1" && (!usual || usual === "avc1")) return null;
  if (usual) return { outcome: usual === v.codec ? "match" : "suspicious", codec: v.codec, size, usual };
  // A size the originals never had: same codec family as any of them is fine, another is not.
  return { outcome: all[v.codec] ? "match" : "suspicious", codec: v.codec, size, usual: Object.keys(all).join("/") };
}

const CODEC: Record<string, string> = { avc1: "H.264", avc3: "H.264", hvc1: "HEVC", hev1: "HEVC", av01: "AV1", vp09: "VP9" };
const codecName = (c: string) => CODEC[c] ?? c;

/** "doubao-seedance-2-5", "Seedance 2.5", "seedance-2.5-pro" → "seedance-2.5" (family-version), plus the rest. */
export function normalizeVideoModel(s: string) {
  const t = s.toLowerCase().replace(/^doubao[-_ ]/, "").replace(/[_ ]+/g, "-");
  const m = /(seedance|hailuo|minimax|h)[-]?(\d+)(?:[-.](\d+))?(.*)$/.exec(t);
  if (!m) return t;
  return `${m[1] === "hailuo" ? "minimax" : m[1]}-${m[2]}${m[3] ? `.${m[3]}` : ""}${m[4] ? m[4].replace(/^-?/, "-").replace(/-$/, "") : ""}`;
}

const T = {
  zh: {
    prov: "来源凭证（C2PA）",
    provOk: (agent: string, model: string, signer: string) => `视频带内容凭证：生成方 ${agent}${model ? `，模型 ${model}` : ""}，签名方 ${signer || "（未读出）"}。`,
    provModelBad: (got: string, want: string) => `凭证写的模型是 ${got}，跟声称的 ${want} 不一致。`,
    provOther: (agent: string, want: string) => `凭证显示是 ${agent} 生成的，不是声称的 ${want}。`,
    provNone: (want: string) => `没有内容凭证。${want} 的官方原件都带凭证；缺失说明视频被重新编码或处理过，或者不是官方原件。`,
    provNoneMm: "没有内容凭证。经 fal.ai 生成的 MiniMax 原件都带凭证；MiniMax 官方接口直接生成的是否带，尚未核实。",
    provNoModel: "凭证里没有写模型名（经 fal.ai 生成的 MiniMax 就是这样），只能确认来源平台，确认不了具体型号。",
    sig: "签名验证",
    sigValid: "c2patool 验证通过：签名和画面哈希都有效，视频没有被改动。",
    sigInvalid: (d: string) => `c2patool 验证失败：${d}`,
    sigNot: "没有验证签名（未安装 c2patool）。凭证内容是读出来的，理论上可以被伪造；安装 c2patool 后可以验证签名和画面哈希。",
    enc: "编码指纹",
    encOk: (n: number, fp: string) => `${n} 项稳定的编码参数都跟 ${fp} 的官方原件一致。`,
    encBad: (diff: string, fp: string) => `编码参数跟 ${fp} 的官方原件不一样：${diff}。说明视频被重新编码过（中转站处理、加水印或压缩）。`,
    encNone: "没有这家的官方指纹，跳过。",
    encNoModel: (m: string) => `还没有 ${m} 的官方原件指纹，跳过（不拿别的型号的指纹比）。`,
    encCodec: (c: { outcome: string; codec: string; size: string; usual: string }, fp: string) =>
      c.outcome === "match" ? `${c.size} 用的是 ${codecName(c.codec)} 编码，和 ${fp} 的官方原件一致。` : `${c.size} 用的是 ${codecName(c.codec)} 编码，${fp} 的官方原件这个尺寸用的是 ${codecName(c.usual)}：说明视频被重新编码过。`,
    sizeNew: (size: string, seen: string) => `官方原件样本里没有 ${size} 这个尺寸（见过：${seen}）。可能是新规格，也可能被缩放过，只作参考。`,
    spec: "规格",
    specLine: (got: string, want: string) => `实际 ${got}；要求 ${want}`,
    size: (w: number, h: number) => `${w}×${h}`,
    noAudio: "没有声音",
    hasAudio: "有声音",
    sec: (s: number) => `${s.toFixed(2)} 秒`,
    fps: (f: number) => `${f} 帧/秒`,
    aigc: "国标隐式标识（GB 45438）",
    aigcYes: (j: string) => `有 AIGC 标识：${j}`,
    aigcNo: "没有 AIGC 元数据标识（两家的官方原件目前都没有，用的是 C2PA，只作参考）。",
    genuine: "官方原件：凭证、签名和编码都对得上。",
    "no-issue": "未发现问题：来源和规格都对得上（签名未验证，或这家凭证不含型号）。",
    suspicious: "可疑：有对不上的地方，见下表。",
    "likely-fake": "很可能不是声称的模型或不是官方原件。",
    unknown: "无法判断：没有足够的信息。",
  },
  en: {
    prov: "Content Credentials (C2PA)",
    provOk: (agent: string, model: string, signer: string) => `The video carries Content Credentials: made by ${agent}${model ? `, model ${model}` : ""}, signed by ${signer || "(unread)"}.`,
    provModelBad: (got: string, want: string) => `The credentials name the model ${got}, not the claimed ${want}.`,
    provOther: (agent: string, want: string) => `The credentials say ${agent} made it, not the claimed ${want}.`,
    provNone: (want: string) => `No Content Credentials. ${want} originals always carry them; missing means re-encoded or processed, or not an original.`,
    provNoneMm: "No Content Credentials. MiniMax originals made through fal.ai carry them; whether MiniMax's own API adds them is not yet known.",
    provNoModel: "The credentials name no model (MiniMax through fal.ai): the platform is confirmed, the exact model is not.",
    sig: "Signature",
    sigValid: "c2patool: signature and media hash valid; the video is unchanged.",
    sigInvalid: (d: string) => `c2patool: validation failed: ${d}`,
    sigNot: "Signature not checked (c2patool not installed). The credentials were read, and could in theory be forged; install c2patool to verify.",
    enc: "Encoder fingerprint",
    encOk: (n: number, fp: string) => `All ${n} stable encoder settings match ${fp} originals.`,
    encBad: (diff: string, fp: string) => `Encoder settings differ from ${fp} originals: ${diff}. The video was re-encoded (relay processing, watermark or compression).`,
    encNone: "No fingerprint for this provider; skipped.",
    encNoModel: (m: string) => `No fingerprint of ${m} originals yet; skipped (never compared with another model's).`,
    encCodec: (c: { outcome: string; codec: string; size: string; usual: string }, fp: string) =>
      c.outcome === "match" ? `${c.size} is ${codecName(c.codec)}, like the ${fp} originals.` : `${c.size} is ${codecName(c.codec)}; ${fp} originals of this size are ${codecName(c.usual)}: the video was re-encoded.`,
    sizeNew: (size: string, seen: string) => `No ${size} among the original samples (seen: ${seen}). A new size, or rescaled; for reference only.`,
    spec: "Specification",
    specLine: (got: string, want: string) => `got ${got}; ordered ${want}`,
    size: (w: number, h: number) => `${w}×${h}`,
    noAudio: "no sound",
    hasAudio: "sound",
    sec: (s: number) => `${s.toFixed(2)} s`,
    fps: (f: number) => `${f} fps`,
    aigc: "GB 45438 implicit label",
    aigcYes: (j: string) => `AIGC label: ${j}`,
    aigcNo: "No AIGC metadata label (neither provider's originals carry one today; they use C2PA). Info only.",
    genuine: "Original: credentials, signature and encoding all match.",
    "no-issue": "No problem found: source and specification match (signature unchecked, or the credentials name no model).",
    suspicious: "Suspicious: something does not match; see below.",
    "likely-fake": "Very likely not the claimed model, or not an original.",
    unknown: "Cannot tell: not enough information.",
  },
};

/** Verifies the manifest with c2patool when it is installed (signature and media hash). */
export function verifySignature(file: string): SignatureCheck {
  const r = spawnSync(process.env.MODELCHECK_C2PATOOL || "c2patool", [file], { encoding: "utf8", timeout: 60_000, windowsHide: true });
  if (r.error || r.status === null) return { state: "not-checked" };
  const out = `${r.stdout}${r.stderr}`;
  try {
    const j = JSON.parse(r.stdout);
    const errs = (j.validation_status ?? j.validation_results?.activeManifest?.failure ?? []).filter((s: any) => !/trusted|untrusted/i.test(String(s.code ?? "")) || /invalid|mismatch/i.test(String(s.code ?? "")));
    const all = j.validation_status ?? j.validation_results?.activeManifest?.failure ?? [];
    const untrusted = all.some((s: any) => /untrusted/i.test(String(s.code ?? "")));
    return errs.length ? { state: "invalid", detail: errs.map((s: any) => s.code).join(", ").slice(0, 200) } : { state: "valid", untrusted };
  } catch {
    return /error|invalid/i.test(out) ? { state: "invalid", detail: out.slice(0, 200) } : { state: "not-checked" };
  }
}

const STABLE = ["crf", "bframes", "keyint", "me", "subme"] as const;

export function checkVideo(bytes: Uint8Array, claim: VideoClaim, lang: Lang = "zh", o: { file?: string; fingerprints?: Fingerprint[] } = {}): VideoVerdict {
  const t = T[lang];
  const facts = inspect(bytes);
  const ev: Evidence[] = [];
  const add = (id: string, outcome: Outcome, strength: Strength, title: string, detail: string) => ev.push({ id, outcome, strength, title, detail });
  const agent = facts.c2pa?.agents[0] ?? facts.c2pa?.generator[0] ?? "";
  // Which provider: the claim, else what the credentials say.
  const key: keyof typeof PROVIDERS | null =
    claim.provider !== "auto" ? claim.provider : PROVIDERS.seedance.agents.some((r) => r.test(agent)) ? "seedance" : PROVIDERS.minimax.agents.some((r) => r.test(agent)) ? "minimax" : null;
  const prov = key ? PROVIDERS[key] : null;
  const want = prov ? prov.label[lang] : "";

  // 0. A cut-together work (an ad made from clips): its own maker, and where the clips came from.
  const c0 = facts.c2pa;
  const composite = !!c0 && (c0.ingredients.length > 0 || /composite/i.test(c0.digitalSourceType ?? ""));
  if (c0 && composite) {
    const from = c0.ingredients.map((i) => i.agents[0] ?? i.generator[0] ?? "?");
    const count = from.reduce<Record<string, number>>((m, a) => ((m[a] = (m[a] ?? 0) + 1), m), {});
    const list = Object.entries(count).map(([a, n]) => `${a} ×${n}`).join(lang === "zh" ? "、" : ", ");
    const models = [...new Set(c0.ingredients.flatMap((i) => i.models))];
    const fromProvider = prov ? c0.ingredients.filter((i) => prov.agents.some((r) => r.test(i.agents[0] ?? i.generator[0] ?? ""))).length : 0;
    const maker = c0.agents[0] ?? c0.generator[0] ?? "?";
    const detail =
      lang === "zh"
        ? `合成作品：由 ${maker} 合成（签名方 ${c0.signer.join(", ") || "?"}），用了 ${c0.ingredients.length} 个原料${list ? `：${list}` : ""}${models.length ? `；原料模型 ${models.join("、")}` : ""}。原料保留了各自厂商的签名凭证。`
        : `A cut-together work by ${maker} (signed by ${c0.signer.join(", ") || "?"}), from ${c0.ingredients.length} ingredients${list ? `: ${list}` : ""}${models.length ? `; ingredient models ${models.join(", ")}` : ""}. The ingredients keep their providers' signed credentials.`;
    const outcome: Outcome = !prov ? "info" : fromProvider === 0 ? "mismatch" : fromProvider < c0.ingredients.length ? "suspicious" : "match";
    add("composite", outcome, prov ? "strong" : "none", lang === "zh" ? "合成作品与原料" : "Cut-together work and ingredients", detail);
  }

  // 1. Content Credentials.
  if (composite) {
    // judged above, from the ingredients
  } else if (!facts.c2pa) {
    if (key === "seedance") add("provenance", "suspicious", "strong", t.prov, t.provNone(want));
    else if (key === "minimax") add("provenance", "suspicious", "medium", t.prov, t.provNoneMm);
    else add("provenance", "info", "none", t.prov, t.provNone(lang === "zh" ? "两家" : "Both providers'"));
  } else if (prov && !prov.agents.some((r) => r.test(agent))) {
    add("provenance", "mismatch", "strong", t.prov, t.provOther(agent, want));
  } else {
    const c = facts.c2pa;
    const model = c.models[0] ?? "";
    add("provenance", "match", "strong", t.prov, t.provOk(agent, model, c.signer.join(", ")));
    if (claim.model && model && normalizeVideoModel(model) !== normalizeVideoModel(claim.model)) add("model", "mismatch", "strong", t.prov, t.provModelBad(model, claim.model));
    else if (claim.model && !model) add("model", "info", "none", t.prov, t.provNoModel);
    if (prov && !c.signer.some((s) => prov.signers.some((r) => r.test(s)))) add("signer", "suspicious", "medium", t.prov, t.provOk(agent, model, c.signer.join(", ") || "?"));
  }

  // 2. Signature (when c2patool is there).
  const signature: SignatureCheck = facts.c2pa && o.file ? verifySignature(o.file) : { state: "not-checked" };
  if (facts.c2pa) {
    if (signature.state === "valid")
      add("signature", "match", "strong", t.sig, t.sigValid + (signature.untrusted ? (lang === "zh" ? "（c2patool 未配置 C2PA 信任名单，签名方身份以证书上的名字为准。）" : " (c2patool has no C2PA trust list configured; the signer is as named in its certificate.)") : ""));
    else if (signature.state === "invalid") add("signature", "mismatch", "strong", t.sig, t.sigInvalid(signature.detail ?? ""));
    else add("signature", "info", "none", t.sig, t.sigNot);
  }

  // 3. Encoder fingerprint (settings that never vary between the provider's originals).
  const fpModel = facts.c2pa?.models[0] || claim.model || "";
  const fp = composite || !prov ? undefined : pickFingerprint(o.fingerprints ?? fingerprints(), prov.fingerprint, fpModel);
  if (composite) add("encoder", "skipped", "medium", t.enc, lang === "zh" ? "合成作品会重新编码，编码参数不跟原件比。" : "A cut-together work is re-encoded by design; not compared.");
  else if (!fp) add("encoder", "skipped", "medium", t.enc, fpModel && prov ? t.encNoModel(fpModel) : t.encNone);
  else if (codecCheck(fp, facts)) {
    const c = codecCheck(fp, facts)!;
    add("encoder", c.outcome, "medium", t.enc, t.encCodec(c, fp.name));
  } else {
    const diffs: string[] = [];
    let checked = 0;
    for (const k of STABLE) {
      const dist = fp.x264[k] ?? {};
      const total = Object.values(dist).reduce((a, b) => a + b, 0);
      const [top, n] = Object.entries(dist).sort((a, b) => b[1] - a[1])[0] ?? [];
      if (!top || n / total < 0.9) continue; // not stable in the originals
      checked++;
      const got = facts.encoder[k] ?? "none";
      if (String(got) !== top) diffs.push(`${k} ${got}（${lang === "zh" ? "官方" : "original"} ${top}）`);
    }
    add("encoder", diffs.length >= 2 ? "mismatch" : diffs.length === 1 ? "suspicious" : "match", "medium", t.enc, diffs.length ? t.encBad(diffs.join("，"), fp.name) : t.encOk(checked, fp.name));
  }

  // 4. Specification against the order.
  const v = facts.video;
  if (v?.width && v.height) {
    const short = Math.min(v.width, v.height);
    const wantShort = claim.resolution ? Number(/(\d+)/.exec(claim.resolution)?.[1]) : NaN;
    const parts: string[] = [];
    let bad = 0;
    let soft = 0;
    if (Number.isFinite(wantShort)) {
      parts.push(t.specLine(t.size(v.width, v.height), claim.resolution!));
      if (short < wantShort * 0.9) bad++;
    }
    if (claim.seconds && facts.seconds) {
      parts.push(t.specLine(t.sec(facts.seconds), t.sec(claim.seconds)));
      if (facts.seconds < claim.seconds - 0.6) bad++;
    }
    if (claim.audio !== undefined) {
      parts.push(t.specLine(facts.audio ? t.hasAudio : t.noAudio, claim.audio ? t.hasAudio : t.noAudio));
      if (claim.audio && !facts.audio) bad++;
    }
    if (fp && v.fps) {
      const top = Object.entries(fp.fps).sort((a, b) => b[1] - a[1])[0]?.[0];
      if (top && Math.abs(Number(top) - v.fps) > 0.5) {
        soft++;
        parts.push(t.specLine(t.fps(v.fps), t.fps(Number(top))));
      }
    }
    // A size never seen in the originals (rescaled? a new option?): noted, not counted against it.
    const seenSizes = fp ? Object.keys(fp.sizes) : [];
    const sz = `${v.width}x${v.height}`;
    if (fp && fp.samples >= 8 && seenSizes.length && !seenSizes.includes(sz) && !seenSizes.includes(`${v.height}x${v.width}`)) add("size", "info", "none", t.spec, t.sizeNew(sz, seenSizes.join("、")));
    if (!parts.length) parts.push(`${t.size(v.width, v.height)}，${facts.seconds ? t.sec(facts.seconds) : ""}，${v.fps ? t.fps(v.fps) : ""}，${facts.audio ? t.hasAudio : t.noAudio}`);
    // A smaller picture or a shorter clip than ordered is measured, not inferred: strong evidence.
    add("spec", bad ? "mismatch" : soft ? "suspicious" : "match", bad ? "strong" : "medium", t.spec, parts.join(lang === "zh" ? "；" : "; "));
  }

  // 5. GB 45438 label (info).
  add("aigc", "info", "none", t.aigc, facts.aigc ? t.aigcYes(JSON.stringify(facts.aigc).slice(0, 200)) : t.aigcNo);

  const strongBad = ev.some((e) => e.outcome === "mismatch" && e.strength === "strong");
  const mediumBad = ev.filter((e) => e.outcome === "mismatch" && e.strength === "medium").length;
  const susp = ev.filter((e) => e.outcome === "suspicious").length;
  const pen = ev.reduce((n, e) => n + (e.outcome === "mismatch" ? { strong: 50, medium: 25, weak: 8, none: 0 }[e.strength] : e.outcome === "suspicious" ? { strong: 20, medium: 10, weak: 4, none: 0 }[e.strength] : 0), 0);
  const modelConfirmed = (!!facts.c2pa?.models.length && !ev.some((e) => e.id === "model")) || (composite && ev.find((e) => e.id === "composite")?.outcome === "match");
  const verdict: VideoVerdict["verdict"] = !key && !facts.c2pa ? "unknown" : strongBad || mediumBad >= 2 ? "likely-fake" : mediumBad || susp ? "suspicious" : signature.state === "valid" && modelConfirmed && !composite ? "genuine" : "no-issue";
  return { verdict, score: Math.max(0, 100 - pen), summary: t[verdict], evidence: ev, facts, signature };
}

/** Same, from a file on disk (the signature can then be verified with c2patool). */
export function checkVideoFile(file: string, claim: VideoClaim, lang: Lang = "zh"): VideoVerdict {
  return checkVideo(new Uint8Array(fs.readFileSync(file)), claim, lang, { file });
}

/** Writes uploaded bytes to a temporary file for c2patool, and removes it after. */
export function checkVideoBytes(bytes: Uint8Array, claim: VideoClaim, lang: Lang = "zh"): VideoVerdict {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "modelcheck-video-"));
  const file = path.join(dir, "upload.mp4");
  try {
    fs.writeFileSync(file, bytes);
    return checkVideo(bytes, claim, lang, { file });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

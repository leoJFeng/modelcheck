import { decodeCbor } from "./cbor.ts";

/**
 * Reading what an MP4 says about itself, with no dependencies: the box tree, the tracks (size,
 * duration, frame rate, audio), the encoder strings, a C2PA manifest (Content Credentials: who made
 * it, with which model, signed by whom) and a GB 45438-2025 "AIGC" implicit label.
 */
export type Box = { type: string; start: number; size: number; header: number; children?: Box[] };

const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "udta", "edts", "dinf", "mvex", "moof", "traf", "ilst", "meta"]);
const C2PA_UUID = "d8fec3d61b0e483c92975828877ec481";

export function parseBoxes(b: Uint8Array, start = 0, end = b.length, depth = 0): Box[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: Box[] = [];
  let off = start;
  while (off + 8 <= end) {
    let size = dv.getUint32(off);
    const type = String.fromCharCode(b[off + 4], b[off + 5], b[off + 6], b[off + 7]);
    let header = 8;
    if (size === 1) {
      size = Number(dv.getBigUint64(off + 8));
      header = 16;
    } else if (size === 0) size = end - off;
    if (size < header || off + size > end) break;
    const box: Box = { type, start: off, size, header };
    if (type === "uuid") box.header += 16;
    if (depth < 8 && CONTAINERS.has(type)) {
      // "meta" is a full box (4 bytes of version and flags) in MP4; in QuickTime it is not.
      let inner = off + header;
      if (type === "meta" && dv.getUint32(inner) === 0) inner += 4;
      box.children = parseBoxes(b, inner, off + size, depth + 1);
    }
    out.push(box);
    off += size;
  }
  return out;
}

export const find = (boxes: Box[], path: string): Box[] => {
  const [head, ...rest] = path.split("/");
  const hits = boxes.filter((x) => x.type === head);
  return rest.length ? hits.flatMap((h) => find(h.children ?? [], rest.join("/"))) : hits;
};

export type Track = { kind: "video" | "audio" | "other"; codec: string; width?: number; height?: number; seconds?: number; frames?: number; fps?: number };

function tracks(b: Uint8Array, root: Box[]): Track[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return find(root, "moov/trak").map((trak) => {
    const kids = trak.children ?? [];
    const hdlr = find(kids, "mdia/hdlr")[0];
    const handler = hdlr ? String.fromCharCode(...b.subarray(hdlr.start + hdlr.header + 8, hdlr.start + hdlr.header + 12)) : "";
    const mdhd = find(kids, "mdia/mdhd")[0];
    let seconds: number | undefined;
    if (mdhd) {
      const p = mdhd.start + mdhd.header;
      const v = b[p];
      const timescale = v === 1 ? dv.getUint32(p + 20) : dv.getUint32(p + 12);
      const dur = v === 1 ? Number(dv.getBigUint64(p + 24)) : dv.getUint32(p + 16);
      if (timescale) seconds = dur / timescale;
    }
    const stsd = find(kids, "mdia/minf/stbl/stsd")[0];
    const codec = stsd ? String.fromCharCode(...b.subarray(stsd.start + stsd.header + 12, stsd.start + stsd.header + 16)) : "";
    const tkhd = find(kids, "tkhd")[0];
    let width: number | undefined;
    let height: number | undefined;
    if (tkhd) {
      const e = tkhd.start + tkhd.size;
      width = dv.getUint32(e - 8) / 65536;
      height = dv.getUint32(e - 4) / 65536;
    }
    const stsz = find(kids, "mdia/minf/stbl/stsz")[0];
    const frames = stsz ? dv.getUint32(stsz.start + stsz.header + 8) : undefined;
    const kind = handler === "vide" ? "video" : handler === "soun" ? "audio" : "other";
    return { kind, codec, ...(kind === "video" ? { width, height, frames, fps: frames && seconds ? Math.round((frames / seconds) * 100) / 100 : undefined } : {}), seconds };
  });
}

/** One JUMBF box: its label (from the description box) and its content boxes. */
type Jumbf = { label: string; children: Jumbf[]; content: { type: string; data: Uint8Array }[] };
function parseJumbf(b: Uint8Array, start: number, end: number, depth = 0): Jumbf[] {
  const out: Jumbf[] = [];
  for (const box of parseBoxes(b, start, end, 99)) {
    if (box.type !== "jumb" || depth > 10) continue;
    const inner = parseBoxes(b, box.start + box.header, box.start + box.size, 99);
    const jumd = inner.find((x) => x.type === "jumd");
    let label = "";
    if (jumd) {
      const p = jumd.start + jumd.header + 16 + 1; // type UUID, toggles
      const z = b.indexOf(0, p);
      label = new TextDecoder().decode(b.subarray(p, z > p && z < jumd.start + jumd.size ? z : jumd.start + jumd.size));
    }
    const node: Jumbf = { label, children: [], content: [] };
    for (const x of inner) {
      if (x === jumd) continue;
      if (x.type === "jumb") node.children.push(...parseJumbf(b, x.start, x.start + x.size, depth + 1));
      else node.content.push({ type: x.type, data: b.subarray(x.start + x.header, x.start + x.size) });
    }
    out.push(node);
  }
  return out;
}

export type ManifestSummary = {
  manifest: string;
  generator: string[];
  agents: string[];
  models: string[];
  digitalSourceType?: string;
  when?: string;
  signer: string[];
};

export type C2pa = {
  /** Manifests of ingredients (clips an ad was cut from, …), each with its own maker and signer. */
  ingredients: ManifestSummary[];
  manifest: string;
  generator: string[]; // claim_generator_info names
  agents: string[]; // softwareAgent names of "created" actions
  models: string[]; // model names in action parameters
  digitalSourceType?: string;
  when?: string;
  signer: string[]; // readable names from the signing certificates
  assertions: Record<string, unknown>;
  hashBound: boolean; // a hash of the media is part of the claim
};

const textOf = (x: unknown): string => (typeof x === "string" ? x : "");
/** Printable strings in a byte range (certificate subjects and issuers). */
const strings = (b: Uint8Array, min = 6) => (new TextDecoder("latin1").decode(b).match(new RegExp(`[\\x20-\\x7e]{${min},}`, "g")) ?? []);

/** Readable names in the signing certificates: e-mail addresses and organisation names (DER length bytes trimmed). */
export function signerNames(sig: Uint8Array): string[] {
  const out = new Set<string>();
  // Certificate common names: OID 2.5.4.3 (06 03 55 04 03), then a UTF8String / PrintableString.
  for (let i = 0; i + 7 < sig.length; i++) {
    if (sig[i] === 0x06 && sig[i + 1] === 0x03 && sig[i + 2] === 0x55 && sig[i + 3] === 0x04 && sig[i + 4] === 0x03 && [0x0c, 0x13, 0x16].includes(sig[i + 5]!)) {
      const n = sig[i + 6]!;
      if (n < 128) out.add(Buffer.from(sig.subarray(i + 7, i + 7 + n)).toString("utf8"));
    }
  }
  for (const s of strings(sig, 5)) {
    for (const m of s.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []) out.add(m.replace(/\d+$/, ""));
    const org = /[A-Za-z][\w&.,' -]*?(Inc\.|Ltd\.?|LLC|Co\.,? ?Ltd\.?|Corporation|Root CA|GmbH)/.exec(s);
    if (org) out.add(org[0].trim());
  }
  return [...out].slice(0, 6);
}

export function readC2pa(b: Uint8Array, root: Box[]): C2pa | null {
  const box = root.find((x) => x.type === "uuid" && Buffer.from(b.subarray(x.start + 8, x.start + 24)).toString("hex") === C2PA_UUID);
  if (!box) return null;
  // The C2PA uuid box: version/flags, a purpose string ("manifest"), an offset, then the JUMBF store.
  const p = box.start + box.header + 4;
  const z = b.indexOf(0, p);
  const jumbStart = z + 1 + 8;
  const store = parseJumbf(b, jumbStart, box.start + box.size);
  const manifests = store.flatMap((s) => s.children).filter((x) => x.label.startsWith("urn:"));
  // The active manifest is the last one; the others belong to ingredients.
  const m = manifests[manifests.length - 1];
  if (!m) return null;
  const active = summarize(b, m);
  return { ...active, ingredients: manifests.slice(0, -1).map((x) => { const s = summarize(b, x); return { manifest: s.manifest, generator: s.generator, agents: s.agents, models: s.models, digitalSourceType: s.digitalSourceType, when: s.when, signer: s.signer }; }) };
}

function summarize(b: Uint8Array, m: Jumbf): Omit<C2pa, "ingredients"> {
  const assertions: Record<string, unknown> = {};
  for (const a of m.children.find((c) => c.label === "c2pa.assertions")?.children ?? []) {
    const cbor = a.content.find((c) => c.type === "cbor");
    if (cbor) {
      try {
        assertions[a.label] = decodeCbor(cbor.data).value;
      } catch {
        assertions[a.label] = "(unreadable)";
      }
    }
  }
  let claim: Record<string, any> = {};
  const claimBox = m.children.find((c) => c.label.startsWith("c2pa.claim"));
  const claimCbor = claimBox?.content.find((c) => c.type === "cbor");
  if (claimCbor) claim = (decodeCbor(claimCbor.data).value as Record<string, any>) ?? {};
  const actions = ((assertions["c2pa.actions.v2"] ?? assertions["c2pa.actions"]) as any)?.actions ?? [];
  const created = actions.filter((a: any) => /created|opened/.test(textOf(a?.action)));
  const sig = m.children.find((c) => c.label === "c2pa.signature")?.content[0]?.data;
  const gen = Array.isArray(claim.claim_generator_info) ? claim.claim_generator_info : claim.claim_generator_info ? [claim.claim_generator_info] : [];
  return {
    manifest: m.label,
    generator: gen.map((g: any) => textOf(g?.name)).filter(Boolean),
    agents: [...new Set(created.map((a: any) => textOf(a?.softwareAgent?.name ?? a?.softwareAgent)).filter(Boolean))] as string[],
    models: [...new Set(created.map((a: any) => textOf(a?.parameters?.model_name ?? a?.parameters?.model)).filter(Boolean))] as string[],
    digitalSourceType: textOf(created[0]?.digitalSourceType) || undefined,
    when: textOf(created[0]?.when) || undefined,
    signer: sig ? signerNames(sig) : [],
    assertions,
    hashBound: Object.keys(assertions).some((k) => k.startsWith("c2pa.hash")),
  };
}

/** The GB 45438-2025 implicit label: an "AIGC" metadata item holding JSON (Label, ContentProducer, ProduceID…). */
export function readAigcLabel(b: Uint8Array, root: Box[] = parseBoxes(b)): Record<string, unknown> | null {
  // Only metadata boxes are searched: four letters can turn up by chance in megabytes of media data.
  const meta = root.filter((x) => x.type === "moov" || x.type === "uuid" || x.type === "meta");
  const text = meta.map((x) => new TextDecoder("latin1").decode(b.subarray(x.start, x.start + Math.min(x.size, 16 * 1024 * 1024)))).join("\n");
  const at = text.search(/AIGC/);
  if (at < 0) return null;
  const json = /\{[^{}]*"?Label"?[^{}]*\}/.exec(text.slice(at, at + 4000));
  if (!json) return { raw: text.slice(at, at + 200).replace(/[^\x20-\x7e]/g, "") };
  try {
    return JSON.parse(json[0]);
  } catch {
    return { raw: json[0] };
  }
}

/** Encoder strings: the muxer (Lavf…) and x264's settings (core, crf, threads, preset-like options). */
export function readEncoder(b: Uint8Array) {
  const text = new TextDecoder("latin1").decode(b.subarray(0, Math.min(b.length, 64 * 1024 * 1024)));
  const lavf = /Lavf\d+\.\d+\.\d+/.exec(text)?.[0];
  const x264 = /x264 - core (\d+)[^\n]*?options: ([^\x00]{0,1200})/.exec(text);
  const opt = (k: string) => (x264 ? new RegExp(`(?:^| )${k}=([^ ]+)`).exec(x264[2])?.[1] : undefined);
  return {
    muxer: lavf,
    x264Core: x264 ? Number(x264[1]) : undefined,
    crf: opt("crf"),
    threads: opt("threads"),
    bframes: opt("bframes"),
    keyint: opt("keyint"),
    me: opt("me"),
    subme: opt("subme"),
  };
}

export type VideoFacts = {
  bytes: number;
  brands: string[];
  topBoxes: string[];
  video?: Track;
  audio?: Track;
  seconds?: number;
  bitrateKbps?: number;
  encoder: ReturnType<typeof readEncoder>;
  c2pa: C2pa | null;
  aigc: Record<string, unknown> | null;
};

export function inspect(b: Uint8Array): VideoFacts {
  const root = parseBoxes(b);
  if (!root.length || root[0].type !== "ftyp") throw new Error("不是 MP4 文件");
  const ftyp = root[0];
  const brands = [String.fromCharCode(...b.subarray(ftyp.start + 8, ftyp.start + 12))];
  for (let p = ftyp.start + 16; p + 4 <= ftyp.start + ftyp.size; p += 4) brands.push(String.fromCharCode(...b.subarray(p, p + 4)));
  const ts = tracks(b, root);
  const video = ts.find((t) => t.kind === "video");
  const audio = ts.find((t) => t.kind === "audio");
  const seconds = video?.seconds ?? audio?.seconds;
  return {
    bytes: b.length,
    brands: [...new Set(brands)],
    topBoxes: root.map((x) => x.type),
    video,
    audio,
    seconds,
    bitrateKbps: seconds ? Math.round((b.length * 8) / seconds / 1000) : undefined,
    encoder: readEncoder(b),
    c2pa: readC2pa(b, root),
    aigc: readAigcLabel(b, root),
  };
}

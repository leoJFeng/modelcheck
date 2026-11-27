// MP4s built for tests: boxes, tracks, an x264 settings string, and a C2PA manifest shaped like the
// providers' real ones (no provider media is kept in the repository).
// ── A tiny CBOR encoder and MP4 / JUMBF builder ─────────────────────
export function cbor(v: unknown): Buffer {
  const head = (mt: number, n: number) => (n < 24 ? Buffer.from([(mt << 5) | n]) : n < 256 ? Buffer.from([(mt << 5) | 24, n]) : Buffer.from([(mt << 5) | 25, n >> 8, n & 255]));
  if (typeof v === "string") return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (typeof v === "number") return head(0, v);
  if (typeof v === "boolean") return Buffer.from([v ? 0xf5 : 0xf4]);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cbor)]);
  const e = Object.entries(v as object);
  return Buffer.concat([head(5, e.length), ...e.flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}
export const box = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  const h = Buffer.alloc(8);
  h.writeUInt32BE(8 + body.length);
  h.write(type, 4, "latin1");
  return Buffer.concat([h, body]);
};
const u32 = (...n: number[]) => Buffer.concat(n.map((x) => (({ b }) => (b.writeUInt32BE(x >>> 0), b))({ b: Buffer.alloc(4) })));
const jumb = (label: string, ...content: Buffer[]) => box("jumb", box("jumd", Buffer.alloc(16), Buffer.from([3]), Buffer.from(label + "\0")), ...content);

type ManifestSpec = { agent: string; model?: string; generator: string; signer: string; extra?: Record<string, unknown>; source?: string; label?: string };
function manifestJumb(o: ManifestSpec) {
  const params = o.model ? { model_name: o.model, name: o.agent } : undefined;
  const actions = { actions: [{ action: "c2pa.created", when: "2026-11-27T00:00:00Z", softwareAgent: { name: o.agent }, ...(params ? { parameters: params } : {}), digitalSourceType: o.source ?? "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia" }] };
  return jumb(
    o.label ?? `urn:c2pa:${o.agent}-${Math.random().toString(36).slice(2)}`,
    jumb("c2pa.assertions", jumb("c2pa.actions.v2", box("cbor", cbor(actions))), jumb("c2pa.hash.bmff.v3", box("cbor", cbor({ alg: "sha256" }))), ...(o.extra ? [jumb("ai.fal.info", box("cbor", cbor(o.extra)))] : [])),
    jumb("c2pa.claim.v2", box("cbor", cbor({ claim_generator_info: { name: o.generator }, alg: "sha256" }))),
    jumb("c2pa.signature", box("cbor", cbor([Buffer.from(`0\x82\x01!${o.signer}0`, "latin1")]))),
  );
}
/** A store with several manifests: ingredients first, the active one (the composite) last. */
export function c2paStore(...manifests: ManifestSpec[]) {
  return box("uuid", Buffer.from("d8fec3d61b0e483c92975828877ec481", "hex"), u32(0), Buffer.from("manifest\0"), Buffer.alloc(8), jumb("c2pa", ...manifests.map(manifestJumb)));
}
export const FAL: ManifestSpec = { agent: "fal.ai", generator: "fal.ai", signer: "fal - Features & Labels Inc.", extra: { request_id: "v1-abc" } };
export const ARK: ManifestSpec = { agent: "Volcengine_Ark_CN", model: "doubao-seedance-2-5", generator: "c2pa-rs", signer: "certificate_center@volcengine.com" };
export const ADMAKER: ManifestSpec = { agent: "AdMaker", generator: "AdMaker", signer: "AdMaker Signing", source: "http://cv.iptc.org/newscodes/digitalsourcetype/compositeWithTrainedAlgorithmicMedia" };

export function c2paBox(o: { agent: string; model?: string; generator: string; signer: string; extra?: Record<string, unknown> }) {
  const params = o.model ? { model_name: o.model, name: o.agent } : undefined;
  const actions = { actions: [{ action: "c2pa.created", when: "2026-11-27T00:00:00Z", softwareAgent: { name: o.agent }, ...(params ? { parameters: params } : {}), digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia" }] };
  const store = jumb(
    "c2pa",
    jumb(
      "urn:c2pa:test-manifest",
      jumb("c2pa.assertions", jumb("c2pa.actions.v2", box("cbor", cbor(actions))), jumb("c2pa.hash.bmff.v3", box("cbor", cbor({ alg: "sha256" }))), ...(o.extra ? [jumb("ai.fal.info", box("cbor", cbor(o.extra)))] : [])),
      jumb("c2pa.claim.v2", box("cbor", cbor({ claim_generator_info: { name: o.generator }, alg: "sha256" }))),
      jumb("c2pa.signature", box("cbor", cbor([Buffer.from(`0\x82\x01!${o.signer}0`, "latin1")]))),
    ),
  );
  return box("uuid", Buffer.from("d8fec3d61b0e483c92975828877ec481", "hex"), u32(0), Buffer.from("manifest\0"), Buffer.alloc(8), store);
}

export function mp4(o: { w: number; h: number; seconds: number; fps?: number; audio?: boolean; x264?: string; muxer?: string; c2pa?: Buffer; aigc?: string }) {
  const fps = o.fps ?? 24;
  const ts = 12288;
  const trak = (handler: string, codec: string, w = 0, h = 0, frames = 0) => {
    const tkhd = box("tkhd", Buffer.alloc(76), u32(w * 65536, h * 65536));
    const mdhd = box("mdhd", u32(0, 0, 0, ts, Math.round(o.seconds * ts)), Buffer.alloc(4));
    const hdlr = box("hdlr", u32(0, 0), Buffer.from(handler), Buffer.alloc(13));
    const stsd = box("stsd", u32(0, 1), box(codec, Buffer.alloc(8)));
    const stsz = box("stsz", u32(0, 0, frames));
    return box("trak", tkhd, box("mdia", mdhd, hdlr, box("minf", box("stbl", stsd, stsz))));
  };
  const udta = o.aigc ? box("udta", box("meta", u32(0), box("ilst", box("AIGC", Buffer.from(o.aigc))))) : Buffer.alloc(0);
  const moov = box("moov", box("mvhd", Buffer.alloc(100)), trak("vide", "avc1", o.w, o.h, Math.round(o.seconds * fps)), ...(o.audio ? [trak("soun", "mp4a")] : []), udta);
  const sei = `${o.muxer ?? "Lavf58.76.100"}\0x264 - core 164 - H.264/MPEG-4 AVC codec - options: ${o.x264 ?? "cabac=1 ref=1 me=hex subme=2 threads=18 bframes=3 keyint=250 rc=crf crf=11.0 qcomp=0.60"}\0`;
  return new Uint8Array(Buffer.concat([box("ftyp", Buffer.from("isom"), u32(512), Buffer.from("isomiso2avc1mp41")), ...(o.c2pa ? [o.c2pa] : []), box("mdat", Buffer.from(sei), Buffer.alloc(2000)), moov]));
}

export const seedanceC2pa = (model = "doubao-seedance-2-5") => c2paBox({ agent: "Volcengine_Ark_CN", model, generator: "c2pa-rs", signer: "certificate_center@volcengine.com" });
export const falC2pa = () => c2paBox({ agent: "fal.ai", generator: "fal.ai", signer: "fal - Features & Labels Inc.", extra: { request_id: "v1-abc" } });
export const FAL_X264 = "cabac=0 ref=1 me=dia subme=0 threads=26 bframes=0 keyint=48 rc=crf crf=18.0";

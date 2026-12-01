import fs from "node:fs";
import path from "node:path";
import { inspect, type VideoFacts } from "./mp4.ts";

/**
 * A provider's file fingerprint: what its original outputs look like (signer, agent, model names,
 * muxer, x264 settings, frame rates, sizes, audio). Built from real outputs; holds no media and no
 * prompts. `node src/video/fingerprint.ts <name> <folder> [--out file.json]`
 */
export type Fingerprint = {
  name: string;
  provider: string;
  samples: number;
  builtAt: string;
  c2pa: { share: number; agents: Record<string, number>; generators: Record<string, number>; signers: Record<string, number>; models: Record<string, number>; hashBound: number };
  muxer: Record<string, number>;
  x264: Record<string, Record<string, number>>; // per setting: value → count
  fps: Record<string, number>;
  sizes: Record<string, number>;
  audio: number; // share with an audio track
  /** Video codec per picture size ("1920x1080" → { hvc1: 2 }): Seedance 2.5 sends 1080p as 10-bit
   *  HEVC and smaller sizes as H.264. The x264 settings above come from the H.264 originals only. */
  codecs?: Record<string, Record<string, number>>;
};

const bump = (m: Record<string, number>, k: string | number | undefined) => {
  if (k === undefined || k === "") return;
  m[String(k)] = (m[String(k)] ?? 0) + 1;
};

export function buildFingerprint(name: string, provider: string, facts: VideoFacts[]): Fingerprint {
  const fp: Fingerprint = { name, provider, samples: facts.length, builtAt: new Date().toISOString().slice(0, 10), c2pa: { share: 0, agents: {}, generators: {}, signers: {}, models: {}, hashBound: 0 }, muxer: {}, x264: {}, fps: {}, sizes: {}, audio: 0, codecs: {} };
  for (const f of facts) {
    if (f.c2pa) {
      fp.c2pa.share++;
      f.c2pa.agents.forEach((a) => bump(fp.c2pa.agents, a));
      f.c2pa.generator.forEach((g) => bump(fp.c2pa.generators, g));
      f.c2pa.signer.forEach((s) => bump(fp.c2pa.signers, s));
      f.c2pa.models.forEach((m) => bump(fp.c2pa.models, m));
      if (f.c2pa.hashBound) fp.c2pa.hashBound++;
    }
    bump(fp.muxer, f.encoder.muxer ?? "none");
    const codec = f.video?.codec || "?";
    if (codec === "avc1") for (const k of ["x264Core", "crf", "threads", "bframes", "keyint", "me", "subme"] as const) bump((fp.x264[k] ??= {}), f.encoder[k] ?? "none");
    bump(fp.fps, f.video?.fps);
    if (f.video?.width && f.video.height) {
      const size = `${f.video.width}x${f.video.height}`;
      bump(fp.sizes, size);
      bump((fp.codecs![size] ??= {}), codec);
    }
    if (f.audio) fp.audio++;
  }
  const n = facts.length || 1;
  fp.c2pa.share = Math.round((fp.c2pa.share / n) * 100) / 100;
  fp.c2pa.hashBound = Math.round((fp.c2pa.hashBound / n) * 100) / 100;
  fp.audio = Math.round((fp.audio / n) * 100) / 100;
  return fp;
}

const DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1")), "..", "..", "profiles", "video");
export function fingerprints(): Fingerprint[] {
  if (!fs.existsSync(DIR)) return [];
  return fs
    .readdirSync(DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8")) as Fingerprint);
}

if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("video/fingerprint.ts")) {
  const [name, folder] = process.argv.slice(2);
  const provider = process.argv.includes("--provider") ? process.argv[process.argv.indexOf("--provider") + 1] : name;
  const files = fs.readdirSync(folder).filter((f) => f.toLowerCase().endsWith(".mp4")).map((f) => path.join(folder, f));
  const facts: VideoFacts[] = [];
  for (const f of files) {
    try {
      facts.push(inspect(new Uint8Array(fs.readFileSync(f))));
    } catch (e) {
      process.stderr.write(`skip ${f}: ${(e as Error).message}\n`);
    }
  }
  const fp = buildFingerprint(name, provider, facts);
  const out = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : null;
  const json = JSON.stringify(fp, null, 1);
  if (out) fs.writeFileSync(out, json);
  process.stdout.write(json + "\n");
}

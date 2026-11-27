// Video file checks on MP4s built here: boxes, tracks, an x264 settings string, and a C2PA manifest
// shaped like the providers' real ones (no provider media is kept in the repository).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { decodeCbor } from "../src/video/cbor.ts";
import { checkVideo, normalizeVideoModel } from "../src/video/check.ts";
import { fingerprints } from "../src/video/fingerprint.ts";
import { inspect } from "../src/video/mp4.ts";

import { ARK, c2paStore, cbor, FAL, FAL_X264, falC2pa, mp4, ADMAKER, seedanceC2pa } from "./mp4fixture.ts";

const id = (v: ReturnType<typeof checkVideo>, x: string) => v.evidence.find((e) => e.id === x);

test("CBOR, box tree, tracks, encoder strings and the C2PA manifest are read", () => {
  assert.deepEqual(decodeCbor(new Uint8Array(cbor({ a: [1, "x", true], b: { c: "d" } }))).value, { a: [1, "x", true], b: { c: "d" } });
  const f = inspect(mp4({ w: 854, h: 480, seconds: 5, audio: true, c2pa: seedanceC2pa() }));
  assert.deepEqual([f.video?.width, f.video?.height, f.video?.fps, f.audio?.kind], [854, 480, 24, "audio"]);
  assert.ok(Math.abs(f.seconds! - 5) < 0.01);
  assert.equal(f.encoder.crf, "11.0");
  assert.equal(f.encoder.muxer, "Lavf58.76.100");
  assert.deepEqual(f.c2pa?.models, ["doubao-seedance-2-5"]);
  assert.deepEqual(f.c2pa?.agents, ["Volcengine_Ark_CN"]);
  assert.ok(f.c2pa?.signer.includes("certificate_center@volcengine.com"), JSON.stringify(f.c2pa?.signer));
  assert.ok(f.c2pa?.hashBound);
  assert.deepEqual(inspect(mp4({ w: 480, h: 832, seconds: 4, aigc: '{"Label":"1","ContentProducer":"X","ProduceID":"42"}' })).aigc, { Label: "1", ContentProducer: "X", ProduceID: "42" });
  assert.throws(() => inspect(new Uint8Array(Buffer.from("not a video at all"))), /MP4/);
});

test("model names compare across spellings", () => {
  assert.equal(normalizeVideoModel("doubao-seedance-2-5"), normalizeVideoModel("Seedance 2.5"));
  assert.notEqual(normalizeVideoModel("doubao-seedance-2-5"), normalizeVideoModel("seedance-2.0"));
  assert.notEqual(normalizeVideoModel("doubao-seedance-2-0"), normalizeVideoModel("doubao-seedance-2-0-fast"));
});

test("fingerprints of the two providers ship with the project (built from real originals)", () => {
  const names = fingerprints().map((f) => f.name).sort();
  assert.deepEqual(names, ["minimax-fal", "seedance-ark"]);
  const s = fingerprints().find((f) => f.name === "seedance-ark")!;
  assert.ok(s.samples >= 30 && s.c2pa.share === 1 && s.x264.crf["11.0"] === s.samples);
});

test("Seedance original as claimed: no problem; the same file sold as 2.0: likely not the claimed model", () => {
  const file = mp4({ w: 854, h: 480, seconds: 5, audio: true, c2pa: seedanceC2pa() });
  const ok = checkVideo(file, { provider: "seedance", model: "seedance-2.5", resolution: "480p", seconds: 5, audio: true });
  assert.equal(ok.verdict, "no-issue", JSON.stringify(ok.evidence.map((e) => [e.id, e.outcome])));
  assert.equal(id(ok, "encoder")!.outcome, "match");
  const sold = checkVideo(file, { provider: "seedance", model: "doubao-seedance-2-0" });
  assert.equal(id(sold, "model")!.outcome, "mismatch");
  assert.equal(sold.verdict, "likely-fake");
});

test("re-encoded by a relay: credentials gone and encoder settings changed → suspicious", () => {
  const v = checkVideo(mp4({ w: 854, h: 480, seconds: 5, x264: "me=hex subme=7 bframes=3 keyint=250 crf=23.0" }), { provider: "seedance" });
  assert.equal(id(v, "provenance")!.outcome, "suspicious");
  assert.notEqual(id(v, "encoder")!.outcome, "match");
  assert.equal(v.verdict, "suspicious");
});

test("1080p and 10 s ordered, 480p and 5 s delivered: measured, so strong", () => {
  const v = checkVideo(mp4({ w: 854, h: 480, seconds: 5, c2pa: seedanceC2pa() }), { provider: "seedance", resolution: "1080p", seconds: 10 });
  assert.equal(id(v, "spec")!.outcome, "mismatch");
  assert.equal(id(v, "spec")!.strength, "strong");
  assert.equal(v.verdict, "likely-fake");
});

test("another provider's video sold as MiniMax, and a real MiniMax through fal.ai", () => {
  const wrong = checkVideo(mp4({ w: 854, h: 480, seconds: 5, c2pa: seedanceC2pa() }), { provider: "minimax", model: "minimax-h3-max" });
  assert.equal(id(wrong, "provenance")!.outcome, "mismatch");
  assert.equal(wrong.verdict, "likely-fake");
  const real = checkVideo(mp4({ w: 480, h: 832, seconds: 4.5, audio: true, x264: FAL_X264, c2pa: falC2pa() }), { provider: "minimax", model: "minimax-h3-max", resolution: "480p" });
  assert.equal(real.verdict, "no-issue", JSON.stringify(real.evidence.map((e) => [e.id, e.outcome, e.detail])));
  assert.match(id(real, "model")!.detail, /没有写模型名/);
  // Unsure which provider: the credentials tell.
  assert.match(id(checkVideo(mp4({ w: 854, h: 480, seconds: 5, c2pa: seedanceC2pa() }), { provider: "auto" }), "provenance")!.detail, /Volcengine_Ark_CN/);
});

test("an ad cut from MiniMax clips, signed by its maker: the ingredients are read and judged", () => {
  const ad = mp4({ w: 1080, h: 1920, seconds: 14, fps: 30, audio: true, x264: "me=hex subme=7 bframes=3 keyint=250 crf=18.0", c2pa: c2paStore(FAL, FAL, FAL, ADMAKER) });
  const f = inspect(ad);
  assert.equal(f.c2pa?.agents[0], "AdMaker");
  assert.equal(f.c2pa?.ingredients.length, 3);
  assert.deepEqual(f.c2pa?.ingredients.map((i) => i.agents[0]), ["fal.ai", "fal.ai", "fal.ai"]);
  const v = checkVideo(ad, { provider: "minimax" });
  assert.equal(id(v, "composite")!.outcome, "match", id(v, "composite")!.detail);
  assert.match(id(v, "composite")!.detail, /AdMaker.*fal\.ai ×3/);
  assert.equal(id(v, "encoder")!.outcome, "skipped", "re-encoding is expected in a cut-together work");
  assert.equal(v.verdict, "no-issue");
  // Sold as a MiniMax ad but cut from Seedance clips: the ingredients say so.
  const other = checkVideo(mp4({ w: 1080, h: 1920, seconds: 14, c2pa: c2paStore(ARK, ARK, ADMAKER) }), { provider: "minimax" });
  assert.equal(id(other, "composite")!.outcome, "mismatch");
  assert.equal(other.verdict, "likely-fake");
});

// Real originals, when a folder of them is at hand (not in the repository): MODELCHECK_VIDEO_SAMPLES=dir with seedance/ and minimax/.
const SAMPLES = process.env.MODELCHECK_VIDEO_SAMPLES;
test("real originals (optional)", { skip: !SAMPLES || !fs.existsSync(SAMPLES) }, () => {
  for (const [dir, provider] of [["seedance", "seedance"], ["minimax", "minimax"]] as const) {
    for (const f of fs.readdirSync(path.join(SAMPLES!, dir)).slice(0, 10)) {
      const v = checkVideo(new Uint8Array(fs.readFileSync(path.join(SAMPLES!, dir, f))), { provider });
      assert.equal(v.verdict, "no-issue", `${dir}/${f}: ${JSON.stringify(v.evidence.map((e) => [e.id, e.outcome]))}`);
    }
  }
});

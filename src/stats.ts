/**
 * Statistics for comparing two endpoints from samples. Seeded random numbers, so a report can be
 * reproduced from its saved samples.
 */

/** Mulberry32: small, seeded, good enough for permutations. */
export function rng(seed = 42) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(xs: T[], rand: () => number) {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [xs[i], xs[j]] = [xs[j], xs[i]];
  }
  return xs;
}

/** A free-choice answer reduced to what matters: lower case, first line, no punctuation or quotes. */
export function normalizeChoice(text: string): string {
  return (text ?? "")
    .split(/\r?\n/)[0]
    .toLowerCase()
    .replace(/[*_`"'“”‘’.,!?;:()[\]{}，。！？；：（）【】「」]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
}

/** Total variation distance between the answer frequencies of two samples. */
export function tvDistance(a: string[], b: string[]): number {
  const keys = new Set([...a, ...b]);
  let d = 0;
  for (const k of keys) d += Math.abs(a.filter((x) => x === k).length / a.length - b.filter((x) => x === k).length / b.length);
  return d / 2;
}

/** Two-sample test: are both answer lists drawn from the same distribution? (TV distance, permutation p-value) */
export function distributionTest(a: string[], b: string[], perms = 2000, seed = 42): { distance: number; p: number } {
  const observed = tvDistance(a, b);
  const pooled = [...a, ...b];
  const rand = rng(seed);
  let atLeast = 0;
  for (let i = 0; i < perms; i++) {
    shuffle(pooled, rand);
    if (tvDistance(pooled.slice(0, a.length), pooled.slice(a.length)) >= observed - 1e-12) atLeast++;
  }
  return { distance: observed, p: (atLeast + 1) / (perms + 1) };
}

/** Fisher's method: one p-value for several independent tests. */
export function fisher(ps: number[]): number {
  const valid = ps.filter((p) => p > 0 && p <= 1);
  if (!valid.length) return 1;
  const x = -2 * valid.reduce((n, p) => n + Math.log(p), 0);
  // Survival function of chi-squared with 2k degrees of freedom (closed form for even df).
  let term = 1;
  let sum = 1;
  for (let i = 1; i < valid.length; i++) {
    term *= x / 2 / i;
    sum += term;
  }
  return Math.min(1, Math.exp(-x / 2) * sum);
}

const L = 48;
/** A completion as a fixed-length character sequence (lower case, single spaces), for the Hamming kernel. */
export function asSequence(text: string): string {
  return (text ?? "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, L).padEnd(L, "\u0000");
}

const hamming = (x: string, y: string) => {
  let n = 0;
  for (let i = 0; i < L; i++) if (x[i] === y[i]) n++;
  return n / L;
};

type Sample = { prompt: number; seq: string };

function mmd2(x: Sample[], y: Sample[]): number {
  const k = (a: Sample, b: Sample) => (a.prompt === b.prompt ? hamming(a.seq, b.seq) : 0);
  let xx = 0;
  for (let i = 0; i < x.length; i++) for (let j = 0; j < x.length; j++) if (i !== j) xx += k(x[i], x[j]);
  let yy = 0;
  for (let i = 0; i < y.length; i++) for (let j = 0; j < y.length; j++) if (i !== j) yy += k(y[i], y[j]);
  let xy = 0;
  for (const a of x) for (const b of y) xy += k(a, b);
  return xx / (x.length * (x.length - 1)) + yy / (y.length * (y.length - 1)) - (2 * xy) / (x.length * y.length);
}

/**
 * Model equality test (after Gao et al., "Model Equality Testing: Which model is this API serving?",
 * as used in sunblaze-ucb/llm-api-audit, MIT): MMD with a Hamming kernel over the first characters of
 * completions to the same prompts; labels are permuted within each prompt for the p-value.
 */
export function equalityTest(ref: string[][], target: string[][], perms = 1000, seed = 7): { mmd: number; p: number } {
  const x: Sample[] = ref.flatMap((list, prompt) => list.map((t) => ({ prompt, seq: asSequence(t) })));
  const y: Sample[] = target.flatMap((list, prompt) => list.map((t) => ({ prompt, seq: asSequence(t) })));
  if (x.length < 2 || y.length < 2) return { mmd: 0, p: 1 };
  const observed = mmd2(x, y);
  const rand = rng(seed);
  const prompts = [...new Set([...x, ...y].map((s) => s.prompt))];
  let atLeast = 0;
  for (let i = 0; i < perms; i++) {
    const px: Sample[] = [];
    const py: Sample[] = [];
    for (const p of prompts) {
      const xs = x.filter((s) => s.prompt === p);
      const pooled = shuffle([...xs, ...y.filter((s) => s.prompt === p)], rand);
      px.push(...pooled.slice(0, xs.length));
      py.push(...pooled.slice(xs.length));
    }
    if (mmd2(px, py) >= observed - 1e-12) atLeast++;
  }
  return { mmd: observed, p: (atLeast + 1) / (perms + 1) };
}

export const median = (xs: number[]) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};

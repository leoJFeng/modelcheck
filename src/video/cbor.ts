/** A small CBOR decoder (RFC 8949): enough for C2PA assertions. Byte strings come back as Uint8Array. */
export function decodeCbor(b: Uint8Array, start = 0): { value: unknown; end: number } {
  let i = start;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const arg = (ai: number): number => {
    if (ai < 24) return ai;
    if (ai === 24) return b[i++];
    if (ai === 25) return (i += 2), dv.getUint16(i - 2);
    if (ai === 26) return (i += 4), dv.getUint32(i - 4);
    if (ai === 27) return (i += 8), Number(dv.getBigUint64(i - 8));
    throw new Error(`cbor: indefinite length not supported (${ai})`);
  };
  const item = (depth: number): unknown => {
    if (depth > 64) throw new Error("cbor: too deep");
    if (i >= b.length) throw new Error("cbor: truncated");
    const ib = b[i++];
    const mt = ib >> 5;
    const ai = ib & 31;
    if (mt === 7) {
      if (ai === 20) return false;
      if (ai === 21) return true;
      if (ai === 22 || ai === 23) return null;
      if (ai === 25) {
        const h = dv.getUint16(i);
        i += 2;
        const s = h & 0x8000 ? -1 : 1;
        const e = (h >> 10) & 31;
        const f = h & 1023;
        return e === 0 ? s * 2 ** -14 * (f / 1024) : e === 31 ? (f ? NaN : s * Infinity) : s * 2 ** (e - 15) * (1 + f / 1024);
      }
      if (ai === 26) return (i += 4), dv.getFloat32(i - 4);
      if (ai === 27) return (i += 8), dv.getFloat64(i - 8);
      return null;
    }
    const n = arg(ai);
    switch (mt) {
      case 0:
        return n;
      case 1:
        return -1 - n;
      case 2:
        return b.slice(i, (i += n));
      case 3:
        return new TextDecoder().decode(b.subarray(i, (i += n)));
      case 4:
        return Array.from({ length: n }, () => item(depth + 1));
      case 5: {
        const o: Record<string, unknown> = {};
        for (let k = 0; k < n; k++) {
          const key = item(depth + 1);
          o[String(key)] = item(depth + 1);
        }
        return o;
      }
      case 6:
        return item(depth + 1); // tags are dropped
    }
    return null;
  };
  const value = item(0);
  return { value, end: i };
}

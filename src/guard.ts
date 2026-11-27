import dns from "node:dns/promises";
import net from "node:net";

/**
 * Public mode (MODELCHECK_PUBLIC=1): the page is open to anyone, so the server must not become a way
 * into private networks. Endpoints must name a host whose addresses are all public, and redirects are
 * not followed. Deploy it also with the operating system refusing private destinations
 * (docs/deploy.md): a host can resolve differently a moment later.
 */
export const isPublicMode = () => process.env.MODELCHECK_PUBLIC === "1";

function v4Private(ip: string) {
  const [a, b, c, d] = ip.split(".").map(Number) as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF protocol assignments, TEST-NET-1
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 168 && b === 63 && c === 129 && d === 16) || // Azure platform (wire server)
    a >= 224 // multicast, reserved, broadcast
  );
}

/** Whether an address is loopback, private, link-local, reserved or otherwise not on the public internet. */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return v4Private(ip);
  if (!net.isIPv6(ip)) return true;
  const x = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
  if (mapped) return v4Private(mapped[1]!);
  return x === "::" || x === "::1" || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x) || x.startsWith("64:ff9b:") || x.startsWith("2001:db8:") || x.startsWith("100::");
}

/** Throws unless the URL is http(s) to a host whose every address is public. */
export async function assertPublicUrl(raw: string, label = "接口地址") {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`${label}格式不对`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error(`${label}要以 http:// 或 https:// 开头`);
  if (u.username || u.password) throw new Error(`${label}里不能带用户名和密码`);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw new Error(`${label}必须是公网地址`);
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true, verbatim: true }).catch(() => [])).map((a) => a.address);
  if (!addrs.length) throw new Error(`${label}的域名解析不到`);
  if (addrs.some(isPrivateAddress)) throw new Error(`${label}必须是公网地址（这个网站不能访问内网、本机地址）`);
}

/** Small in-memory limits per client: running checks and checks started in the last hour. */
export class Limits {
  private running = new Map<string, number>();
  private started = new Map<string, number[]>();
  readonly maxTotal: number;
  readonly perClient: number;
  readonly perHour: number;
  constructor(maxTotal = 4, perClient = 1, perHour = 10) {
    this.maxTotal = maxTotal;
    this.perClient = perClient;
    this.perHour = perHour;
  }
  total() {
    let n = 0;
    for (const v of this.running.values()) n += v;
    return n;
  }
  /** Reserves a slot, or says why not. */
  take(client: string): string | null {
    const now = Date.now();
    const recent = (this.started.get(client) ?? []).filter((t) => now - t < 3600_000);
    if (this.started.size > 10_000) this.started.clear();
    if ((this.running.get(client) ?? 0) >= this.perClient) return "你已经有一个检测在运行，请等它结束";
    if (recent.length >= this.perHour) return `每小时最多检测 ${this.perHour} 次，请稍后再来`;
    if (this.total() >= this.maxTotal) return "现在检测的人比较多，请过几分钟再试";
    recent.push(now);
    this.started.set(client, recent);
    this.running.set(client, (this.running.get(client) ?? 0) + 1);
    return null;
  }
  private pings = new Map<string, number[]>();
  /** Lighter calls (model lists, video files): 60 a minute per client. */
  ping(client: string, perMinute = 60): boolean {
    const now = Date.now();
    const recent = (this.pings.get(client) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= perMinute) return false;
    recent.push(now);
    this.pings.set(client, recent);
    if (this.pings.size > 10_000) this.pings.clear();
    return true;
  }
  release(client: string) {
    const n = (this.running.get(client) ?? 1) - 1;
    if (n > 0) this.running.set(client, n);
    else this.running.delete(client);
  }
}

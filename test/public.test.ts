// Public mode: the server never reaches private addresses, only the site's own page may call it, and
// each visitor gets a few checks at a time.
import assert from "node:assert/strict";
import { after, test } from "node:test";

process.env.MODELCHECK_PUBLIC = "1";
process.env.MODELCHECK_ORIGIN = "https://check.example.com";
const { assertPublicUrl, isPrivateAddress, Limits } = await import("../src/guard.ts");
const { server } = await import("../src/server.ts");
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => server.close());

test("private, loopback, link-local and reserved addresses are recognised", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "168.63.129.16", "224.0.0.1", "192.0.2.5", "::1", "::", "fc00::1", "fd12::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "not-an-ip"])
    assert.ok(isPrivateAddress(ip), ip);
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "192.0.78.9", "168.63.1.1", "2606:4700::1111", "::ffff:8.8.8.8"]) assert.ok(!isPrivateAddress(ip), ip);
});

test("endpoint addresses must be public", async () => {
  for (const u of ["http://127.0.0.1:3000/v1", "http://localhost/v1", "http://169.254.169.254/metadata", "http://[::1]:8080/", "http://10.0.0.5/", "http://svc.internal/", "ftp://8.8.8.8/", "https://user:pw@8.8.8.8/"])
    await assert.rejects(assertPublicUrl(u), undefined, u);
  await assertPublicUrl("https://8.8.8.8/v1");
});

test("limits: one running check per visitor, a few per hour, a cap on all", () => {
  const l = new Limits(2, 1, 3);
  assert.equal(l.take("a"), null);
  assert.match(l.take("a")!, /已经有一个/);
  assert.equal(l.take("b"), null);
  assert.match(l.take("c")!, /人比较多/);
  l.release("a");
  l.release("b");
  assert.equal(l.take("a"), null);
  l.release("a");
  assert.equal(l.take("a"), null);
  l.release("a");
  assert.match(l.take("a")!, /每小时最多/);
});

test("the public server: only its own origin, never a private endpoint, nothing saved", async () => {
  const body = { mode: "compare", depth: "quick", target: { base: "http://127.0.0.1:1/v1", model: "x", key: "sk-test" }, ref: { kind: "none" } };
  const post = (origin?: string) => fetch(`${base}/api/jobs`, { method: "POST", headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify(body) });
  assert.equal((await post()).status, 403, "no Origin: refused in public mode");
  assert.equal((await post("https://evil.example")).status, 403);
  const r = await post("https://check.example.com");
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /公网地址/);
  const models = await fetch(`${base}/api/models`, { method: "POST", headers: { Origin: "https://check.example.com" }, body: JSON.stringify({ base: "http://169.254.169.254/", key: "k" }) });
  assert.match((await models.json()).error, /公网地址/);
  const p = await fetch(`${base}/api/profiles`).then((x) => x.json());
  assert.equal(p.public, true);
  assert.equal(p.maxVideoMb, 100);
});

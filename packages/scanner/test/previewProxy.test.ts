import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devAddress, startPreview } from "../src/preview/proxy.ts";

const VIEWER = "http://localhost:5199";
const page = "<html><head><title>x</title></head><body>app</body></html>";
const servers: Server[] = [];
const dir = mkdtempSync(join(tmpdir(), "rae-proxy-"));
afterAll(() => {
  for (const s of servers) s.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A dev server: an HTML page, a redirect to its own absolute address, a cookie for its name. */
function app(s: Server, host: string, self: () => string, port = 0) {
  s.on("request", (q, r) => {
    if (q.url === "/go") return void r.writeHead(302, { location: `${self()}/there?x=1` }).end();
    r.writeHead(200, { "content-type": "text/html", "set-cookie": "sid=1; Domain=myapp.test; Path=/; HttpOnly" });
    r.end(page);
  });
  return new Promise<number>((ok) => s.listen(port, host, () => ok((s.address() as { port: number }).port)));
}
/** What the proxy answers: status, body, headers (redirects not followed). */
async function through(proxy: string, path = "/") {
  const res = await fetch(proxy + path, { redirect: "manual" });
  return { status: res.status, body: await res.text(), location: res.headers.get("location"), cookie: res.headers.get("set-cookie") };
}

describe("preview proxy targets", () => {
  test("addresses: this machine and private networks only", () => {
    expect(["127.0.0.1", "127.1.2.3", "::1", "::ffff:127.0.0.1"].map(devAddress)).toEqual(["loopback", "loopback", "loopback", "loopback"]);
    expect(["10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.20", "100.64.0.1", "169.254.1.1", "fd12:3456::1", "fe80::1"].map(devAddress).every((k) => k === "private")).toBe(true);
    expect(["8.8.8.8", "172.32.0.1", "192.169.0.1", "100.128.0.1", "2001:4860::8888", "0.0.0.0"].map(devAddress)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  test("a public address is refused", async () => {
    expect(await startPreview("http://8.8.8.8:80", dir, VIEWER)).toHaveProperty("error");
    expect(await startPreview("http://user@127.0.0.1:80", dir, VIEWER)).toHaveProperty("error");
  });

  test("localhost reaches a dev server listening on ::1 only; redirects and cookies stay with the preview", async () => {
    const s = createServer();
    servers.push(s);
    let port = 0;
    port = await app(s, "::1", () => `http://localhost:${port}`);
    const r = await startPreview(`http://localhost:${port}`, dir, VIEWER);
    if (!("url" in r)) throw new Error(r.error);
    const got = await through(r.url);
    expect(got.status).toBe(200);
    expect(got.body).toContain('<head><script src="/__rae_preview/hook.js"></script>');
    expect(got.cookie).toBe("sid=1; Path=/; HttpOnly");
    expect((await through(r.url, "/go")).location).toBe(`${r.url}/there?x=1`);
  });

  test("an https dev server with its own certificate (on this machine)", async () => {
    try {
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-days", "1", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
    } catch {
      return; // no openssl: nothing to test with
    }
    const s = createHttpsServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) });
    servers.push(s as unknown as Server);
    let port = 0;
    port = await app(s as unknown as Server, "127.0.0.1", () => `https://localhost:${port}`);
    const r = await startPreview(`https://localhost:${port}`, dir, VIEWER);
    if (!("url" in r)) throw new Error(r.error);
    const got = await through(r.url);
    expect(got.status).toBe(200);
    expect(got.body).toContain("/__rae_preview/hook.js");
    expect((await through(r.url, "/go")).location).toBe(`${r.url}/there?x=1`);
  });
  test("a dev server that comes up after the preview, on the name's other address, is found on the next request", async () => {
    // a free port: listen, note it, close
    const probe = createServer();
    const port = await new Promise<number>((ok) => probe.listen(0, "127.0.0.1", () => ok((probe.address() as { port: number }).port)));
    await new Promise((ok) => probe.close(ok));
    const r = await startPreview(`http://localhost:${port}`, dir, VIEWER);
    if (!("url" in r)) throw new Error(r.error);
    const s = createServer();
    servers.push(s);
    await app(s, "127.0.0.1", () => `http://localhost:${port}`, port);
    let status = (await through(r.url)).status;
    for (let i = 0; i < 20 && status !== 200; i++) {
      await Bun.sleep(100);
      status = (await through(r.url)).status;
    }
    expect(status).toBe(200);
  });

  test("the frame resolver only answers the preview's own pages", async () => {
    const s = createServer();
    servers.push(s);
    const port = await app(s, "127.0.0.1", () => `http://127.0.0.1:${port}`);
    const r = await startPreview(`http://127.0.0.1:${port}`, dir, VIEWER);
    if ("error" in r) throw new Error(r.error);
    const ask = (site?: string) =>
      fetch(`${r.url}/__rae_preview/resolve`, { method: "POST", headers: { "content-type": "application/json", ...(site ? { "sec-fetch-site": site } : {}) }, body: JSON.stringify({ frames: [] }) }).then((res) => res.status);
    expect(await ask("same-origin")).toBe(200);
    expect(await ask()).toBe(200);
    expect(await ask("cross-site")).toBe(403);
    expect(await ask("same-site")).toBe(403);
  });
});

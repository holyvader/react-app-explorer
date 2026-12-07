import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { createResolver } from "./frames.ts";
import { raePreviewHook } from "./hook.ts";

/*
 * The live preview's proxy: the app's dev server at another port, the same in every way (paths,
 * cookies, websockets for HMR) except that each HTML page gets the preview script first in <head>
 * (`/__rae_preview/hook.js`), and `/__rae_preview/resolve` turns stack frames into source lines.
 * Whatever the bundler (Vite, webpack, Turbopack, Rspack…): nothing of the app is changed on disk.
 *
 * One proxy per dev server, started on demand (`startPreview`) and kept while the server runs. Node's
 * http only, so the Vite plugin (Node) and the desktop sidecar (Bun) share it.
 */

const HOOK_PATH = "/__rae_preview/hook.js";
const RESOLVE_PATH = "/__rae_preview/resolve";
const TAG = `<script src="${HOOK_PATH}"></script>`;

/** Only dev servers on this machine. */
export const LOCAL_TARGET = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::\d+)?\/?$/;

interface Running {
  server: Server;
  url: string;
  root: string;
  /** The viewers (origins) that asked for this proxy: the only ones allowed to frame its pages and talk to them. */
  viewers: Set<string>;
}
/*
 * On globalThis, as the script runs are (scripts.ts): a host loading this module again (Vite
 * restarting) closes the proxies the previous copy started instead of leaving them listening; pages
 * framing one reconnect through a new one on their next request for it.
 */
const PROXIES = "__raePreviewProxies";
const g = globalThis as { [PROXIES]?: Map<string, Promise<Running>> };
for (const p of g[PROXIES]?.values() ?? []) void p.then((r) => (r.server.close(), r.server.closeAllConnections()), () => {});
const proxies = (g[PROXIES] = new Map<string, Promise<Running>>());

/**
 * The proxy for a dev server (`target`: its origin) of the project at `root`, started if needed.
 * `viewer`: the origin of the page asking (the viewer): it alone (with any earlier ones) may frame
 * the proxy's pages and exchange messages with them.
 */
export async function startPreview(target: string, root: string, viewer: string): Promise<{ url: string } | { error: string }> {
  if (!/^https?:\/\/[^/]+$/.test(viewer)) return { error: "Unknown viewer origin" };
  const origin = target.replace(/\/$/, "").replace("://0.0.0.0", "://localhost");
  if (!LOCAL_TARGET.test(origin)) return { error: "Only a dev server on this machine (http://localhost:…) can be previewed" };
  const key = `${origin}|${root}`;
  let p = proxies.get(key);
  if (!p) {
    p = listen(origin, root, new Set());
    proxies.set(key, p);
    p.catch(() => proxies.delete(key));
  }
  try {
    const r = await p;
    r.viewers.add(viewer);
    return { url: r.url };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

function listen(upstream: string, root: string, viewers: Set<string>): Promise<Running> {
  const up = new URL(upstream);
  let self = "";
  let resolver: ReturnType<typeof createResolver>;
  const hookFn = raePreviewHook.toString();

  // only requests addressed to this proxy itself: a page on another name that resolves here (DNS
  // rebinding) has another Host and is refused, so no site can read the dev app through it
  const ownHost = (req: IncomingMessage) => {
    const port = self.slice(self.lastIndexOf(":") + 1);
    const host = (req.headers.host ?? "").toLowerCase();
    return !!port && (host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`);
  };
  const server = createServer((req, res) => {
    if (!ownHost(req)) {
      res.writeHead(403, { "content-type": "text/plain" });
      res.end("Not this proxy's address");
      return;
    }
    const path = (req.url ?? "/").split("?")[0];
    if (path === HOOK_PATH) {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      res.end(`(${hookFn})(${JSON.stringify([...viewers])});`);
      return;
    }
    if (path === RESOLVE_PATH && req.method === "POST") {
      void readBody(req).then(async (body) => {
        let frames: string[] = [];
        try {
          const parsed = JSON.parse(body) as { frames?: unknown };
          if (Array.isArray(parsed.frames)) frames = parsed.frames.filter((f): f is string => typeof f === "string").slice(0, 2000);
        } catch {
          /* empty answer */
        }
        const sites = await resolver.resolve(frames);
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(sites));
      });
      return;
    }
    forward(req, res);
  });

  const headersFor = (req: IncomingMessage) => {
    const h: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) h[k] = v;
    h.host = up.host;
    const swap = (v: string) => (self && v.startsWith(self) ? upstream + v.slice(self.length) : v);
    if (typeof h.origin === "string") h.origin = swap(h.origin);
    if (typeof h.referer === "string") h.referer = swap(h.referer);
    return h;
  };

  const forward = (req: IncomingMessage, res: ServerResponse) => {
    const headers = headersFor(req);
    // pages are rewritten: ask for them uncompressed
    headers["accept-encoding"] = "identity";
    const out = httpRequest({ host: up.hostname, port: up.port || 80, method: req.method, path: req.url, headers }, (upRes) => {
      const h: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(upRes.headers)) if (v !== undefined) h[k] = v;
      // framed by the viewer, and only by it: the page's own framing rules and CSP give way to that
      delete h["x-frame-options"];
      delete h["content-security-policy"];
      delete h["content-security-policy-report-only"];
      h["content-security-policy"] = `frame-ancestors 'self' ${[...viewers].join(" ")}`;
      if (typeof h.location === "string" && h.location.startsWith(upstream)) h.location = self + h.location.slice(upstream.length);
      const html = String(h["content-type"] ?? "").includes("text/html");
      if (!html) {
        res.writeHead(upRes.statusCode ?? 502, upRes.statusMessage, h);
        upRes.pipe(res);
        return;
      }
      delete h["content-length"];
      delete h.etag;
      h["cache-control"] = "no-store";
      res.writeHead(upRes.statusCode ?? 200, upRes.statusMessage, h);
      // streamed pages (Next's, with Suspense) keep streaming: the tag goes in as soon as <head> has come
      let pending = "";
      let done = false;
      upRes.setEncoding("utf8");
      upRes.on("data", (chunk: string) => {
        if (done) return void res.write(chunk);
        pending += chunk;
        const at = injectAt(pending);
        if (at >= 0 || pending.length > 16_384) {
          const i = at >= 0 ? at : 0;
          res.write(pending.slice(0, i) + TAG + pending.slice(i));
          pending = "";
          done = true;
        }
      });
      upRes.on("end", () => {
        if (!done && pending) {
          const at = injectAt(pending);
          const i = at >= 0 ? at : 0;
          res.write(pending.slice(0, i) + TAG + pending.slice(i));
        }
        res.end();
      });
      upRes.on("error", () => res.destroy());
    });
    out.on("error", (e) => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      res.end(`The dev server at ${upstream} didn't answer: ${e.message}`);
    });
    req.pipe(out);
  };

  // websockets (HMR): the request handed over as it came, then bytes both ways
  server.on("upgrade", (req: IncomingMessage, socket, head: Buffer) => {
    if (!ownHost(req)) {
      socket.destroy();
      return;
    }
    const upstreamSocket = connect(Number(up.port || 80), up.hostname, () => {
      const headers = headersFor(req);
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (const [k, v] of Object.entries(headers)) for (const one of Array.isArray(v) ? v : [v]) lines.push(`${k}: ${one}`);
      upstreamSocket.write(lines.join("\r\n") + "\r\n\r\n");
      if (head.length) upstreamSocket.write(head);
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    });
    const close = () => {
      upstreamSocket.destroy();
      socket.destroy();
    };
    upstreamSocket.on("error", close);
    socket.on("error", close);
    socket.on("close", () => upstreamSocket.destroy());
    upstreamSocket.on("close", () => socket.destroy());
  });

  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      self = `http://127.0.0.1:${port}`;
      resolver = createResolver(upstream, self, root);
      ok({ server, url: self, root, viewers });
    });
  });
}

/** Where the script goes: right after `<head …>`, else before the first `<script`, else -1 (not yet seen). */
function injectAt(html: string): number {
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) return head.index + head[0].length;
  const script = /<script[\s>]/i.exec(html);
  if (script) return script.index;
  const body = /<body(\s[^>]*)?>/i.exec(html);
  return body ? body.index + body[0].length : -1;
}

function readBody(req: IncomingMessage, limit = 2_000_000): Promise<string> {
  return new Promise((ok) => {
    let s = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      s += c;
      if (s.length > limit) req.destroy();
    });
    req.on("end", () => ok(s));
    req.on("error", () => ok(""));
  });
}

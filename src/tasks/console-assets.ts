import fs from "node:fs/promises";
import type { ServerResponse } from "node:http";

const HTML = "text/html; charset=utf-8";
const JS = "text/javascript; charset=utf-8";
const assets = new Map([
  ["/", HTML],
  ["/tasks", HTML],
  ["/tasks.js", JS],
  ["/remote.js", JS],
  ["/document-worker.js", JS],
  ["/vendor/marked.js", JS],
  ["/vendor/purify.js", JS],
  ["/vendor/highlight.js", JS],
  ["/vendor/anydoc_wasm.js", JS],
  ["/vendor/anydoc_wasm_bg.wasm", "application/wasm"]
]);

export async function serveConsoleAsset(res: ServerResponse, pathname: string, remote = false) {
  const type = assets.get(pathname);
  if (!type || (!remote && pathname === "/remote.js")) return false;
  const filename = type === HTML ? "/tasks.html" : pathname;
  const body = await fs.readFile(new URL("../../public" + filename, import.meta.url));
  if (pathname === "/document-worker.js") {
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'");
  }
  res.setHeader("Content-Type", type);
  res.end(remote && type === HTML
    ? body.toString("utf8").replace('<script src="/tasks.js"', '<script src="/remote.js"></script><script src="/tasks.js"')
    : body);
  return true;
}

export function setConsoleHeaders(res: ServerResponse) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'unsafe-inline' blob:; img-src 'self' blob: data:; media-src blob:; frame-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
}

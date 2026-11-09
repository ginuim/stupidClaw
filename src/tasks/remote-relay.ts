import { createServer } from "node:http";
import { timingSafeEqual, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { WebSocket, WebSocketServer } from "ws";

// A single-owner signaling service. Never forwards task commands or results.
export async function startRemoteRelay(options: { token: string; port: number; host?: string; iceServers?: unknown[] }) {
  if (options.token.length < 16 || /\s/.test(options.token)) throw new Error("信令密钥至少需要 16 个非空白字符。");
  const secret = Buffer.from(options.token);
  let host: WebSocket | undefined;
  const clients = new Map<string, WebSocket>();
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    const assets: Record<string, string> = { "/": "tasks.html", "/tasks": "tasks.html", "/tasks.js": "tasks.js", "/remote.js": "remote.js", "/vendor/marked.js": "vendor/marked.js", "/vendor/purify.js": "vendor/purify.js", "/vendor/highlight.js": "vendor/highlight.js" };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline' blob:; img-src 'self' blob: data:; media-src blob:; frame-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    if (req.method !== "GET" || !assets[pathname]) { res.writeHead(404).end(); return; }
    try {
      let body = await fs.readFile(new URL("../../public/" + assets[pathname], import.meta.url), "utf8");
      if (assets[pathname] === "tasks.html") body = body.replace('<script src="/tasks.js"', '<script src="/remote.js"></script><script src="/tasks.js"');
      res.setHeader("Content-Type", pathname.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8");
      res.end(body);
    } catch { res.writeHead(500).end(); }
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });
  server.on("upgrade", (req, socket, head) => {
    if (req.url !== "/signal" || (req.headers.origin && !["http://" + req.headers.host, "https://" + req.headers.host].includes(req.headers.origin))) return socket.destroy();
    if (wss.clients.size >= 16) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
  });
  wss.on("connection", (ws) => {
    let role = "", id = "";
    let alive = true;
    const deadline = setTimeout(() => ws.close(4001, "Unauthorized"), 5000);
    const heartbeat = setInterval(() => { if (!alive) return ws.terminate(); alive = false; ws.ping(); }, 30000);
    ws.on("pong", () => { alive = true; });
    const send = (target: WebSocket | undefined, data: unknown) => { if (target?.readyState === WebSocket.OPEN) target.send(JSON.stringify(data)); };
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (!role) {
          const candidate = Buffer.from(typeof msg.token === "string" ? msg.token : "");
          if (candidate.length !== secret.length || !timingSafeEqual(candidate, secret) || !["host", "client"].includes(msg.role)) return ws.close(4001, "Unauthorized");
          if (msg.role === "host" && host) return ws.close(4009, "Host already connected");
          if (msg.role === "client" && (!host || clients.size >= 4)) return ws.close(4004, "Host offline or busy");
          clearTimeout(deadline);
          role = msg.role;
          if (role === "host") host = ws;
          else { id = randomUUID(); clients.set(id, ws); }
          send(ws, { type: "ready", id, iceServers: options.iceServers ?? [] });
          return;
        }
        if (role === "client" && msg.type === "offer" && typeof msg.sdp === "string") send(host, { type: "offer", id, sdp: msg.sdp });
        if (role === "host" && msg.type === "answer" && typeof msg.id === "string" && typeof msg.sdp === "string") send(clients.get(msg.id), { type: "answer", sdp: msg.sdp });
      } catch { ws.close(4000, "Invalid signal"); }
    });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      clearTimeout(deadline); clearInterval(heartbeat);
      if (role === "host" && host === ws) { host = undefined; for (const client of clients.values()) client.close(4004, "Host offline"); }
      if (role === "client") { clients.delete(id); send(host, { type: "leave", id }); }
    });
  });
  server.on("close", () => { for (const ws of wss.clients) ws.terminate(); wss.close(); });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(options.port, options.host ?? "127.0.0.1", resolve); });
  return server;
}

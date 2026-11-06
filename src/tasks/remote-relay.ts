import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { WebSocket, WebSocketServer } from "ws";
import { createRelayAuth, sameSecret } from "./relay-auth.js";
import { readRelayUsers, mutateRelayUsers } from "./relay-users.js";

// Each configured token owns an isolated signaling room; task data stays on hosts.
export async function startRemoteRelay(options: { token?: string; instances?: Record<string, string>; username?: string; password?: string; usersFile?: string; port: number; host?: string; iceServers?: unknown[] }) {
  let users = options.usersFile ? await readRelayUsers(options.usersFile) : undefined;
  const entries = Object.entries(users?.instances ?? options.instances ?? { default: options.token ?? "" });
  if ((!entries.length && !users?.instances) || entries.length > 100 || entries.some(([name, token]) => !name || typeof token !== "string" || token.length < 16 || /\s/.test(token)) || new Set(entries.map(([, token]) => token)).size !== entries.length) throw new Error("实例密钥必须唯一，且至少包含 16 个非空白字符（最多 100 个实例）。");
  const rooms = entries.map(([name, token]) => ({ name, token, host: undefined as WebSocket | undefined, clients: new Map<string, WebSocket>() }));
  if (users && (!users.admin || !users.instances)) users = await mutateRelayUsers(options.usersFile!, (data) => {
    data.admin ||= Object.keys(data.users)[0]; data.instances ||= Object.fromEntries(entries);
  });
  if (users) {
    const names = new Set(rooms.map((room) => room.name));
    if (Object.values(users.users).some((user) => user.instances.some((name) => !names.has(name)))) throw new Error("用户 JSON 引用了未配置的实例名称。");
  }
  const auth = createRelayAuth(options.username || "", options.password || "", users, options.usersFile, (instances) => {
    for (const room of [...rooms]) if (instances[room.name] !== room.token) {
      room.host?.close(4004, "Instance key changed");
      for (const client of room.clients.values()) client.close(4004, "Instance key changed");
      rooms.splice(rooms.indexOf(room), 1);
    }
    for (const [name, token] of Object.entries(instances)) if (!rooms.some((room) => room.name === name)) rooms.push({ name, token, host: undefined, clients: new Map() });
  });
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    const authenticated = auth.session(req);
    const assets: Record<string, string> = { "/": "tasks.html", "/login": "relay-login.html", "/admin": "relay-admin.html", "/relay-admin.js": "relay-admin.js", "/relay-login.js": "relay-login.js", "/tasks": "tasks.html", "/tasks.js": "tasks.js", "/remote.js": "remote.js", "/vendor/marked.js": "vendor/marked.js", "/vendor/purify.js": "vendor/purify.js" };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline' blob:; img-src 'self' blob: data:; frame-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    if (await auth.handle(req, res, pathname)) return;
    if (pathname === "/login" && authenticated) { res.writeHead(302, { Location: "/tasks" }).end(); return; }
    if (!["/login", "/relay-login.js"].includes(pathname) && !authenticated) {
      res.writeHead(302, { Location: "/login" }).end(); return;
    }
    if (["/admin", "/relay-admin.js"].includes(pathname) && !auth.isAdmin(authenticated)) { res.writeHead(403).end(); return; }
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
    if (wss.clients.size >= 600) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });
  wss.on("connection", (ws, req) => {
    let room: typeof rooms[number] | undefined;
    const login = auth.session(req);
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
          room = rooms.find((candidate) => sameSecret(typeof msg.token === "string" ? msg.token : "", candidate.token));
          if (!room || !["host", "client"].includes(msg.role)) return ws.close(4001, "Unauthorized");
          if (msg.role === "client" && (!login || login.expires <= Date.now())) return ws.close(4003, "Login required");
          if (msg.role === "client" && login?.instances && !login.instances.includes(room.name)) return ws.close(4001, "Unauthorized");
          if (msg.role === "host" && room.host) return ws.close(4009, "Host already connected");
          if (msg.role === "client" && (!room.host || room.clients.size >= 4)) return ws.close(4004, "Host offline or busy");
          clearTimeout(deadline);
          role = msg.role;
          if (role === "host") room.host = ws;
          else { id = randomUUID(); room.clients.set(id, ws); login!.sockets.add(ws); }
          send(ws, { type: "ready", id, instance: room.name, iceServers: options.iceServers ?? [] });
          return;
        }
        if (!room) return;
        if (role === "client" && msg.type === "offer" && typeof msg.sdp === "string") send(room.host, { type: "offer", id, sdp: msg.sdp });
        if (role === "host" && msg.type === "answer" && typeof msg.id === "string" && typeof msg.sdp === "string") send(room.clients.get(msg.id), { type: "answer", sdp: msg.sdp });
      } catch { ws.close(4000, "Invalid signal"); }
    });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      clearTimeout(deadline); clearInterval(heartbeat);
      if (!room) return;
      login?.sockets.delete(ws);
      if (role === "host" && room.host === ws) { room.host = undefined; for (const client of room.clients.values()) client.close(4004, "Host offline"); }
      if (role === "client") { room.clients.delete(id); send(room.host, { type: "leave", id }); }
    });
  });
  server.on("close", () => { auth.close(); for (const ws of wss.clients) ws.terminate(); wss.close(); });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(options.port, options.host ?? "127.0.0.1", resolve); });
  return server;
}

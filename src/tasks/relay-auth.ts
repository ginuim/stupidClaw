import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { manageRelay, relayAdminView } from "./relay-admin.js";
import type { WebSocket } from "ws";
import { verifyRelayPassword, hashRelayPassword, updateRelayUser, type RelayUsersFile } from "./relay-users.js";

const digest = (value: string) => createHash("sha256").update(value).digest();
export const sameSecret = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

export function createRelayAuth(username: string, password: string, users?: RelayUsersFile, usersFile?: string, onInstancesChanged?: (instances: Record<string, string>) => void) {
  if (!users && (!username || password.length < 16)) throw new Error("请配置 STUPID_RELAY_USERNAME 和至少 16 字符的 STUPID_RELAY_PASSWORD。");
  const sessions = new Map<string, { expires: number; sockets: Set<WebSocket>; instances: string[] | null; username: string }>();
  const attempts = new Map<string, { count: number; expires: number }>();
  function prune() {
    for (const [key, session] of sessions) if (session.expires <= Date.now()) {
      for (const ws of session.sockets) ws.close(4003, "Login required");
      sessions.delete(key);
    }
    for (const [key, attempt] of attempts) if (attempt.expires <= Date.now()) attempts.delete(key);
  }
  const timer = setInterval(prune, 30000); timer.unref();
  function session(req: IncomingMessage) {
    prune();
    const key = /(?:^|;\s*)veloce_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || "")?.[1];
    return key ? sessions.get(key) : undefined;
  }
  function cookie(req: IncomingMessage, value: string, age: number) {
    const secure = req.headers["x-forwarded-proto"] === "https" || "encrypted" in req.socket;
    return `veloce_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? "; Secure" : ""}`;
  }
  const isAdmin = (current: ReturnType<typeof session>) => Boolean(current && users?.admin === current.username);
  async function handle(req: IncomingMessage, res: ServerResponse, pathname: string) {
    if (pathname === "/auth/me" && req.method === "GET") {
      const current = session(req);
      res.setHeader("Content-Type", "application/json");
      res.writeHead(current ? 200 : 401).end(JSON.stringify(current ? { username: current.username, admin: isAdmin(current) } : {})); return true;
    }
    if (pathname === "/auth/admin" && req.method === "GET") {
      if (!isAdmin(session(req)) || !users) { res.writeHead(403).end(); return true; }
      res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(relayAdminView(users))); return true;
    }
    if (!["/auth/login", "/auth/logout", "/auth/password", "/auth/admin"].includes(pathname)) return false;
    if (req.method !== "POST" || !req.headers["content-type"]?.startsWith("application/json") ||
      (req.headers.origin && ![`http://${req.headers.host}`, `https://${req.headers.host}`].includes(req.headers.origin))) {
      res.writeHead(403).end(); return true;
    }
    if (pathname === "/auth/logout") {
      const current = session(req);
      if (current) { current.expires = 0; prune(); }
      res.setHeader("Set-Cookie", cookie(req, "", 0)); res.writeHead(204).end(); return true;
    }
    const current = session(req);
    if (["/auth/password", "/auth/admin"].includes(pathname) && !current) { res.writeHead(401).end(); return true; }
    prune();
    const ip = pathname + ":" + (req.socket.remoteAddress || "unknown");
    let attempt = attempts.get(ip);
    if (!attempt) {
      if (attempts.size >= 4096) { res.writeHead(429).end(); return true; }
      attempts.set(ip, attempt = { count: 0, expires: Date.now() + 60000 });
    }
    if (++attempt.count > (pathname === "/auth/admin" ? 120 : 20) || sessions.size >= 1024) { res.writeHead(429).end(); return true; }
    try {
      let body = "";
      for await (const chunk of req) { body += chunk; if (body.length > 4096) { res.writeHead(413).end(); return true; } }
      const data = JSON.parse(body);
      if (pathname === "/auth/admin") {
        if (!isAdmin(current) || !users || !usersFile) { res.writeHead(403).end(); return true; }
        try {
          const previous = users.users;
          const result = await manageRelay(usersFile, data, current!.username);
          Object.assign(users, result.data);
          for (const item of sessions.values()) {
            if (JSON.stringify(previous[item.username]) !== JSON.stringify(users.users[item.username])) item.expires = 0;
          }
          prune(); onInstancesChanged?.(users.instances || {});
          res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ ...relayAdminView(users), generated: result.generated }));
        } catch (error) { res.writeHead(409).end((error as Error).message); }
        return true;
      }
      if (pathname === "/auth/password") {
        if (!users || !usersFile) { res.writeHead(409).end("请先配置用户 JSON 文件以启用在线修改密码。"); return true; }
        const user = users.users[current!.username];
        if (!user || typeof data.currentPassword !== "string" || !await verifyRelayPassword(data.currentPassword, user.passwordHash)) {
          res.writeHead(403).end("当前密码不正确。"); return true;
        }
        if (typeof data.newPassword !== "string" || data.newPassword.length < 16 || data.newPassword.length > 1024 || data.newPassword !== data.confirmPassword) {
          res.writeHead(400).end("新密码需要 16 到 1024 个字符，且两次输入一致。"); return true;
        }
        if (data.newPassword === data.currentPassword) { res.writeHead(400).end("新密码不能与当前密码相同。"); return true; }
        try {
          const updated = await updateRelayUser(usersFile, current!.username,
            { passwordHash: await hashRelayPassword(data.newPassword), instances: user.instances }, user.passwordHash);
          users.users[current!.username] = updated!;
        } catch { res.writeHead(409).end("账号已变更或暂时无法保存，请稍后重试。"); return true; }
        for (const item of sessions.values()) if (item.username === current!.username) item.expires = 0;
        prune();
        res.setHeader("Set-Cookie", cookie(req, "", 0)); res.writeHead(204).end(); return true;
      }
      const name = typeof data.username === "string" ? data.username : "";
      const secret = typeof data.password === "string" ? data.password : "";
      const user = users && Object.hasOwn(users.users, name) ? users.users[name] : undefined;
      const valid = users ? await verifyRelayPassword(secret, user?.passwordHash) : sameSecret(name, username) && sameSecret(secret, password);
      if (!valid || user?.disabled || (users && users.users[name] !== user)) {
        res.writeHead(401).end(); return true;
      }
      const key = randomBytes(32).toString("hex");
      sessions.set(key, { expires: Date.now() + 12 * 3600000, sockets: new Set(), instances: user ? [...user.instances] : null, username: name });
      res.setHeader("Set-Cookie", cookie(req, key, 12 * 3600)); res.writeHead(204).end();
    } catch { if (!res.headersSent) res.writeHead(400).end(); }
    return true;
  }
  return { session, isAdmin, handle, close() { clearInterval(timer); sessions.clear(); } };
}

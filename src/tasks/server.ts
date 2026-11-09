import { timingSafeEqual } from "node:crypto";
import fs from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { WebSocket, WebSocketServer } from "ws";
import { getModelCatalog } from "../engine.js";
import { isThinkingLevel, type ModelSelection } from "../model-config.js";
import { listArtifacts, openArtifact } from "./artifacts.js";
import { createSystemStats } from "./system-stats.js";
import type { TaskBoard } from "./task-board.js";

const page = new URL("../../public/tasks.html", import.meta.url);
const script = new URL("../../public/tasks.js", import.meta.url);

class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const ARTIFACT_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8"
};

function artifactContentType(name: string): string {
  return ARTIFACT_MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream";
}

function json(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

async function readTaskText(req: IncomingMessage, textOnly = false): Promise<{ text: string; sessionId?: string; modelSelection?: ModelSelection }> {
  if (!req.headers["content-type"]?.startsWith("application/json")) {
    throw new RequestError(415, "需要 JSON 格式。");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  // Keep the socket open long enough to send a 413 response.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 64 * 1024) {
      req.resume();
      throw new RequestError(413, "任务描述过长。");
    }
    chunks.push(chunk);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RequestError(400, "任务格式无效。");
  }
  const text = (body as { text?: unknown })?.text;
  if (typeof text !== "string" || !text.trim() || text.trim().length > 12_000) {
    throw new RequestError(400, "请输入 1 到 12,000 字的任务描述。");
  }
  if (textOnly) return { text: text.trim() };
  const sessionId = (body as { sessionId?: unknown })?.sessionId;
  if (sessionId !== undefined && typeof sessionId !== "string") {
    throw new RequestError(400, "会话格式无效。");
  }
  const { model, thinkingLevel } = body as { model?: unknown; thinkingLevel?: unknown };
  if (model === undefined && thinkingLevel === undefined) {
    return { text: text.trim(), sessionId: sessionId || undefined };
  }
  if (typeof model !== "string" || (thinkingLevel !== undefined && !isThinkingLevel(thinkingLevel))) {
    throw new RequestError(400, "模型或思考等级无效。");
  }
  const { models } = await readModelCatalog();
  const selected = models.find((entry) => entry.ref === model);
  if (!selected || (thinkingLevel !== undefined && !selected.levels.includes(thinkingLevel))) {
    throw new RequestError(400, "所选模型不可用，或不支持该思考等级。");
  }
  return { text: text.trim(), sessionId: sessionId || undefined, modelSelection: { model, thinkingLevel } };
}

async function readModelCatalog() {
  try {
    return await getModelCatalog();
  } catch (error) {
    // Return actionable model configuration errors without breaking task history access.
    throw new RequestError(503, error instanceof Error ? error.message : "无法读取模型配置。");
  }
}

export async function startTaskServer(board: TaskBoard, options: {
  token: string; host: string; port: number;
}) {
  const { host, port, token } = options;
  if (token.length < 16 || /\s/.test(token)) throw new Error("STUPID_TASK_TOKEN 至少需要 16 个非空白字符。");
  const secret = Buffer.from(token);
  const systemStats = createSystemStats();
  function authorized(value: string): boolean {
    const candidate = Buffer.from(value);
    return candidate.length === secret.length && timingSafeEqual(candidate, secret);
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const { pathname, searchParams } = url;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline' blob:; img-src 'self' blob: data:; media-src blob:; frame-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    if (req.method === "GET" && ["/", "/tasks", "/tasks.js", "/vendor/marked.js", "/vendor/purify.js", "/vendor/highlight.js"].includes(pathname)) {
      const isScript = pathname.endsWith(".js");
      const body = await fs.readFile(pathname.startsWith("/vendor/") ? new URL("../../public" + pathname, import.meta.url) : isScript ? script : page);
      res.writeHead(200, { "Content-Type": isScript ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8" });
      res.end(body);
      return;
    }
    if (!pathname.startsWith("/api/")) throw new RequestError(404, "找不到页面。");
    if (!authorized(req.headers.authorization?.replace(/^Bearer /, "") ?? "") ||
        !req.headers.authorization?.startsWith("Bearer ")) {
      throw new RequestError(401, "访问密钥无效。");
    }
    if (pathname === "/api/artifacts" && req.method === "GET") {
      return json(res, 200, await board.listArtifactFiles());
    }
    if (pathname === "/api/system") {
      if (req.method === "GET") return json(res, 200, await systemStats.snapshot());
    }
    if (pathname === "/api/tasks/models" && req.method === "GET") return json(res, 200, await readModelCatalog());
    if (pathname === "/api/sessions") {
      if (req.method === "GET") return json(res, 200, board.listSessions());
      if (req.method === "POST") return json(res, 201, board.createSession());
    }
    if (pathname === "/api/tasks") {
      if (req.method === "GET") return json(res, 200, board.list());
      if (req.method === "POST") {
        const { text, sessionId, modelSelection } = await readTaskText(req);
        const { task } = board.submit(text, { sessionId, modelSelection });
        return json(res, 201, { id: task.id, sessionId: task.sessionId });
      }
    }
    const match = /^\/api\/tasks\/([0-9a-f-]{36})(?:\/(cancel|retry|file|interrupt-tool|steer))?$/.exec(pathname);
    const task = match && board.get(match[1]);
    if (!match || !task) throw new RequestError(404, "找不到任务。");
    const action = match[2];
    if (req.method === "GET" && !action) {
      return json(res, 200, { ...task, files: await listArtifacts(board.workspace, task.id) });
    }
    if (req.method === "POST" && action === "steer") {
      const { text } = await readTaskText(req, true);
      if (!board.steer(task.id, text)) throw new RequestError(409, "当前无法追加指令。可用「排队发送」提交下一条消息。");
      return json(res, 202, { status: "queued" });
    }
    if (req.method === "POST" && action === "interrupt-tool") {
      const callId = searchParams.get("callId") ?? "";
      if (!board.interruptTool(task.id, callId)) throw new RequestError(409, "该工具已结束或当前无法中止。");
      return json(res, 200, { status: "interrupting" });
    }
    if (req.method === "POST" && action === "cancel") {
      const queuedOnly = searchParams.get("queued") === "1";
      if (!board.cancel(task.id, queuedOnly)) {
        throw new RequestError(409, queuedOnly ? "这条消息已离开队列。" : "任务当前无法取消。");
      }
      return json(res, 200, { status: task.status });
    }
    if (req.method === "POST" && action === "retry") {
      const retry = board.retry(task.id);
      if (!retry) throw new RequestError(409, "任务当前无法重试。");
      return json(res, 201, { id: retry.id });
    }
    if (req.method === "GET" && action === "file") {
      const relative = searchParams.get("path") ?? "";
      const preview = searchParams.get("preview") === "1";
      const { file, size } = await openArtifact(board.workspace, task.id, relative).catch(() => {
        throw new RequestError(404, "找不到制品文件。");
      });
      if (preview && size > 256 * 1024) {
        await file.close();
        throw new RequestError(413, "文件较大，请下载查看。");
      }
      res.setHeader("Content-Type", preview ? "text/plain; charset=utf-8" : artifactContentType(relative));
      if (!preview) {
        const name = encodeURIComponent(path.basename(relative)).replace(/['()*]/g, (char) =>
          `%${char.charCodeAt(0).toString(16)}`
        );
        res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${name}`);
      }
      await pipeline(file.createReadStream(preview ? { end: 256 * 1024 - 1 } : {}), res);
      return;
    }
    throw new RequestError(405, "此操作不可用。");
  }

  const server = createServer((req, res) => {
    void route(req, res).catch((error) => {
      if (!(error instanceof RequestError)) console.error("[error] Task board request failed:", error);
      if (res.headersSent || res.destroyed) return res.destroy();
      const status = error instanceof RequestError ? error.status : 500;
      json(res, status, { error: error instanceof RequestError ? error.message : "任务台暂时无法完成此操作。" });
    });
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on("upgrade", (req, socket, head) => {
    const origin = req.headers.origin;
    const allowed = !origin || origin === `http://${req.headers.host}` || origin === `https://${req.headers.host}`;
    if (req.url !== "/events" || !allowed) return socket.destroy();
    sockets.handleUpgrade(req, socket, head, (ws) => sockets.emit("connection", ws));
  });
  sockets.on("connection", (ws) => {
    const timer = setTimeout(() => ws.close(4001, "Unauthorized"), 5000);
    let unsubscribe: (() => void) | undefined;
    const ping = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN && unsubscribe) ws.send('{"type":"ping"}');
    }, 15_000);
    ws.once("message", (data) => {
      clearTimeout(timer);
      if (!authorized(data.toString())) return ws.close(4001, "Unauthorized");
      unsubscribe = board.subscribe((id) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (ws.bufferedAmount > 128 * 1024) return ws.terminate();
        ws.send(JSON.stringify({ type: "changed", id }));
      });
      ws.send('{"type":"ready"}');
    });
    ws.on("error", () => ws.terminate());
    ws.once("close", () => {
      clearTimeout(timer);
      clearInterval(ping);
      unsubscribe?.();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return server;
}

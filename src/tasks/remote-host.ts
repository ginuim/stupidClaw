import { timingSafeEqual } from "node:crypto";
import { TASK_BODY_LIMIT } from "./attachments.js";
import { WebSocket } from "ws";
import { RTCPeerConnection } from "werift";
import type { TaskBoard } from "./task-board.js";

const MAX_RESPONSE = 16 * 1024 * 1024;
export function startRemoteHost(options: { url: string; token: string; localUrl: string; board: TaskBoard }) {
  const relay = new URL(options.url);
  if (relay.protocol !== "wss:" && !(relay.protocol === "ws:" && ["127.0.0.1", "localhost", "[::1]"].includes(relay.hostname))) throw new Error("公网信令必须使用 wss://。");
  const authorization = Buffer.from(`Bearer ${options.token}`);
  let stopped = false;
  let socket: WebSocket;
  let retry: ReturnType<typeof setTimeout>;
  const peers = new Map<string, () => void>();
  function connect() {
    socket = new WebSocket(relay);
    socket.on("open", () => socket.send(JSON.stringify({ role: "host", token: options.token })));
    let iceServers: any[] = [];
    socket.on("message", (raw) => {
      void (async () => {
        const message = JSON.parse(raw.toString());
        if (message.type === "ready") { iceServers = message.iceServers; console.log("[remote] 公网信令已连接"); return; }
        if (message.type === "leave") { peers.get(message.id)?.(); return; }
        if (message.type !== "offer" || typeof message.id !== "string" || typeof message.sdp !== "string") return;
        peers.get(message.id)?.();
        if (peers.size >= 4) return;
        // werift selects only the first TURN URL; prefer TCP when available.
        // Outbound UDP can be blocked even when HTTPS signaling works.
        const hostIceServers = iceServers.map((server) => ({ ...server,
          urls: (Array.isArray(server.urls) ? [...server.urls] : [server.urls])
            .sort((a: string, b: string) => Number(b.includes("transport=tcp")) - Number(a.includes("transport=tcp")))
        }));
        const pc = new RTCPeerConnection({ iceServers: hostIceServers });
        let unsubscribe: (() => void) | undefined;
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        const abort = new AbortController();
        const deadline = setTimeout(close, 45000);
        function close() {
          if (abort.signal.aborted) return;
          clearTimeout(deadline); clearInterval(heartbeat); unsubscribe?.(); abort.abort();
          peers.delete(message.id); void pc.close();
        }
        peers.set(message.id, close);
        pc.connectionStateChange.subscribe((state) => { if (state === "failed" || state === "closed") close(); });
        pc.onDataChannel.subscribe((channel) => {
          if (channel.label !== "tasks") return close();
          let busy = 0;
          let upload: { id: string; chunks: string[]; size: number; timer: ReturnType<typeof setTimeout> } | undefined;
          function clearUpload() {
            clearTimeout(upload?.timer);
            upload = undefined;
          }
          abort.signal.addEventListener("abort", clearUpload, { once: true });
          async function send(data: unknown) {
            while (channel.bufferedAmount > 256 * 1024) {
              if (abort.signal.aborted) throw new Error("Disconnected");
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            if (channel.readyState !== "open") throw new Error("Disconnected");
            channel.send(JSON.stringify(data));
          }
          channel.stateChange.subscribe((state) => {
            if (state === "closed") close();
            if (state === "open") {
              clearTimeout(deadline);
              unsubscribe = options.board.subscribe((id) => { void send({ type: "changed", id }).catch(close); });
              heartbeat = setInterval(() => { void send({ type: "ping" }).catch(close); }, 15000);
            }
          });
          channel.onMessage.subscribe((raw) => {
            void (async () => {
              let id: unknown;
              let counted = false;
              try {
                if (raw.length > 80 * 1024) return close();
                let msg = JSON.parse(raw.toString()); id = msg.id;
                if (typeof id !== "string" || id.length > 64) return close();
                if (msg.type === "request_start") {
                  if (upload) throw new Error("已有附件正在上传。");
                  const candidate = Buffer.from(typeof msg.authorization === "string" ? msg.authorization : "");
                  if (candidate.length !== authorization.length || !timingSafeEqual(candidate, authorization)) {
                    throw new Error("访问密钥无效。");
                  }
                  upload = { id, chunks: [], size: 0, timer: setTimeout(clearUpload, 90_000) };
                  return;
                }
                if (msg.type === "request_chunk" || msg.type === "request_end" || msg.type === "request_cancel") {
                  if (upload?.id !== id) return;
                  if (msg.type === "request_cancel") return clearUpload();
                  if (msg.type === "request_chunk") {
                    if (typeof msg.data !== "string" || !msg.data || msg.data.length > 12_000 ||
                        upload.chunks.length >= 1500 || (upload.size += Buffer.byteLength(msg.data)) > TASK_BODY_LIMIT) {
                      clearUpload();
                      throw new Error("附件上传超过大小限制。");
                    }
                    upload.chunks.push(msg.data);
                    return;
                  }
                  msg = { url: "/api/tasks", method: "POST", body: upload.chunks.join(""), authorization: authorization.toString() };
                  clearUpload();
                }
                if (busy >= 8) throw new Error("远程通道繁忙，请稍后重试。");
                if (typeof msg.url !== "string" || !/^\/api\/(tasks|sessions|system|artifacts|desktop)(?:[/?]|$)/.test(msg.url) || msg.url.includes("\\") || !["GET", "POST"].includes(msg.method)) return close();
                const target = new URL(msg.url, options.localUrl);
                if (target.origin !== new URL(options.localUrl).origin || !target.pathname.startsWith("/api/")) return close();
                busy++;
                counted = true;
                const response = await fetch(target, {
                  method: msg.method,
                  headers: { Authorization: typeof msg.authorization === "string" ? msg.authorization : "", "Content-Type": "application/json" },
                  body: msg.method === "POST" ? msg.body : undefined,
                  signal: AbortSignal.any([abort.signal, AbortSignal.timeout(30000)])
                });
                const chunks: Buffer[] = []; let size = 0;
                const reader = response.body?.getReader();
                try { if (reader) while (true) {
                  const { done, value: chunk } = await reader.read();
                  if (done) break;
                  size += chunk.length;
                  if (size > MAX_RESPONSE) throw new Error("远程响应超过 16MB，请在本机查看。");
                  chunks.push(Buffer.from(chunk));
                } } finally { await reader?.cancel(); }
                const body = Buffer.concat(chunks).toString("base64");
                const headers: Record<string, string> = {};
                response.headers.forEach((value, key) => { headers[key] = value; });
                await send({ type: "response", id, status: response.status, headers });
                for (let i = 0; i < body.length; i += 12000) await send({ type: "chunk", id, data: body.slice(i, i + 12000) });
                await send({ type: "end", id });
              } catch (error) {
                await send({ type: "error", id, error: error instanceof Error ? error.message : "远程请求失败" }).catch(close);
              } finally { if (counted) busy--; }
            })();
          });
        });
        console.log("[remote] 正在解析 offer");
        await pc.setRemoteDescription({ type: "offer", sdp: message.sdp });
        console.log("[remote] 正在生成 answer");
        await pc.setLocalDescription(await pc.createAnswer());
        console.log("[remote] answer 已就绪");
        if (!abort.signal.aborted && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "answer", id: message.id, sdp: pc.localDescription!.sdp }));
      })().catch((error) => console.error("[remote] 信令协商失败:", error instanceof Error ? error.message : "unknown error"));
    });
    socket.on("error", () => socket.close());
    socket.on("close", () => { for (const close of [...peers.values()]) close(); if (!stopped) retry = setTimeout(connect, 3000); });
  }
  connect();
  return () => { stopped = true; clearTimeout(retry); socket.close(); for (const close of [...peers.values()]) close(); };
}

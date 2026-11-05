import { randomUUID } from "node:crypto";
import type { ChatProgress } from "../engine.js";
import type { IncomingMessage } from "./index.js";

export function reportImProgress(message: IncomingMessage, mode: string) {
  const send = message.sendProgress;
  if (!send || mode === "result") return;
  const sendStatus = send;
  const id = randomUUID();
  let plan = "";
  let current = "已收到，正在处理。";
  let sent = "";
  let latestTool = "";
  let sending = Promise.resolve();
  let nextUpdate = 0;
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(flush, 3000);
  const milestones = mode === "detailed" ? undefined : setInterval(() => {
    if (!latestTool) return;
    current = [plan, latestTool].filter(Boolean).join("\n");
    clearTimeout(timer);
    flush();
  }, 25_000);

  function flush() {
    timer = undefined;
    if (sent === current) return;
    sent = current;
    const text = sent;
    nextUpdate = Date.now() + 5000;
    sending = sending.then(() => sendStatus(id, text)).catch(() => {});
  }

  return {
    update(event: ChatProgress) {
      if (event.type === "plan") plan = event.text;
      const detail = event.type === "tool_started" ? `正在运行 ${event.tool}`
        : event.type === "tool_finished" ? `${event.tool} ${event.isError ? "执行失败" : "已结束"}`
        : "";
      if (detail) {
        latestTool = detail;
        if (mode !== "detailed") return;
      }
      current = [plan, detail].filter(Boolean).join("\n");
      clearTimeout(timer);
      timer = setTimeout(flush, Math.max(0, nextUpdate - Date.now()));
    },
    finish(status: string) {
      clearTimeout(timer);
      clearInterval(milestones);
      if (!sent) return;
      current = [status, plan].filter(Boolean).join("\n");
      flush();
    }
  };
}

import fs from "node:fs/promises";
import path from "node:path";
import { resolveSafePath } from "./workspace-path.js";

export type HistoryRole = "user" | "assistant";
export type HistoryEventType = "message" | "tool_call" | "tool_result";

export interface HistoryEvent {
  ts: string;
  chatId: string;
  role: HistoryRole;
  type: HistoryEventType;
  text?: string;
  tool?: string;
  callId?: string;
  args?: Record<string, unknown>;
  result?: string;
  isError?: boolean;
}

const HISTORY_DIR = resolveSafePath("history");

function getDateString(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getHistoryFilePath(date: Date): string {
  return path.resolve(HISTORY_DIR, `${getDateString(date)}.jsonl`);
}

async function ensureHistoryDir(): Promise<void> {
  await fs.mkdir(HISTORY_DIR, { recursive: true });
}

export async function appendHistoryEvent(event: HistoryEvent): Promise<void> {
  await ensureHistoryDir();
  const filePath = getHistoryFilePath(new Date(event.ts));
  const line = `${JSON.stringify(event)}\n`;
  await fs.appendFile(filePath, line, "utf-8");
}

export interface QueryHistoryInput {
  chatId?: string;
  date?: string;
  limit?: number;
}

/**
 * 检查 history 目录是否为空（无任何 .jsonl 文件）
 * 用于首次对话检测
 */
export async function isHistoryEmpty(): Promise<boolean> {
  try {
    const historyDir = resolveSafePath("history");
    const entries = await fs.readdir(historyDir);
    return !entries.some(e => e.endsWith(".jsonl"));
  } catch {
    // 目录不存在也视为空
    return true;
  }
}

export async function queryHistory(
  input: QueryHistoryInput
): Promise<HistoryEvent[]> {
  const date = input.date ?? getDateString(new Date());
  const filePath = resolveSafePath(`history/${date}.jsonl`);
  const limit = Math.max(1, Math.min(input.limit ?? 20, 200));

  try {
    const raw = await fs.readFile(filePath, "utf-8");
    const events = raw
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as HistoryEvent];
        } catch {
          return [];
        }
      })
      .filter((event) => (input.chatId ? event.chatId === input.chatId : true));
    return events.slice(-limit);
  } catch (error) {
    const code =
      typeof error === "object" && error && "code" in error
        ? String((error as { code?: string }).code)
        : "";
    if (code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

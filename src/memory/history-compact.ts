import fs from "node:fs/promises";
import { normalizeHistoryEvent, type HistoryEvent } from "./history-store.js";

export interface CompactResult {
  file: string;
  bytesBefore: number;
  bytesAfter: number;
  linesBefore: number;
  linesAfter: number;
  /** 无法解析的损坏行（旧版本大行并发写入留下）直接丢弃的数量 */
  droppedCorrupt: number;
  written: boolean;
}

/**
 * 原地压缩一个 history 日文件：
 * - tool_result 里的图片落盘到附件目录，历史行只留路径引用；
 * - result / args / message text 按当前写入上限截断；
 * - 无法解析的损坏行丢弃（它们本来也读不出来）。
 *
 * 压缩期间文件被其他进程修改会抛错中止，避免覆盖正在写入的数据。
 */
export async function compactHistoryFile(
  filePath: string,
  { write = false } = {}
): Promise<CompactResult> {
  const statBefore = await fs.stat(filePath);
  const raw = await fs.readFile(filePath, "utf8");
  const lines = raw.split("\n").filter((line) => line.trim().length > 0);

  const kept: string[] = [];
  let droppedCorrupt = 0;
  for (const line of lines) {
    let event: HistoryEvent;
    try {
      event = JSON.parse(line) as HistoryEvent;
    } catch {
      droppedCorrupt += 1;
      continue;
    }
    if (!event || typeof event !== "object") {
      droppedCorrupt += 1;
      continue;
    }
    kept.push(JSON.stringify(normalizeHistoryEvent(event)));
  }

  const next = kept.length > 0 ? `${kept.join("\n")}\n` : "";
  const statAfter = await fs.stat(filePath);
  if (statAfter.size !== statBefore.size || statAfter.mtimeMs !== statBefore.mtimeMs) {
    throw new Error(
      "文件在压缩期间被修改（StupidClaw 可能仍在运行），已中止；请先停止应用再执行 --write。"
    );
  }

  let written = false;
  if (write && next !== raw) {
    const tempPath = `${filePath}.compacting`;
    await fs.writeFile(tempPath, next, "utf8");
    await fs.rename(tempPath, filePath);
    written = true;
  }

  return {
    file: filePath,
    bytesBefore: statBefore.size,
    bytesAfter: Buffer.byteLength(next, "utf8"),
    linesBefore: lines.length,
    linesAfter: kept.length,
    droppedCorrupt,
    written
  };
}

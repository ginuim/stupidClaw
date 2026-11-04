import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { compactHistoryFile } from "../src/memory/history-compact.js";
import { getStupidClawRootPath, resolveSafePath } from "../src/memory/workspace-path.js";

function formatMb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function runningPid(): number | null {
  try {
    const raw = fsSync.readFileSync(path.join(getStupidClawRootPath(), "polling.lock"), "utf8");
    const pid = Number.parseInt(String(raw).trim(), 10);
    if (!Number.isFinite(pid) || pid <= 0) {
      return null;
    }
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

const args = process.argv.slice(2);
const write = args.includes("--write");
const force = args.includes("--force");
const explicitFiles = args.filter((arg) => !arg.startsWith("--"));

if (!write) {
  console.log("[dry-run] 只统计不写入；加 --write 才会原地压缩。");
}
if (write && !force) {
  const pid = runningPid();
  if (pid !== null) {
    console.error(
      `检测到 StupidClaw 正在运行（pid ${pid}），为避免覆盖运行中的历史写入，已中止。` +
        "请先停止应用，或加 --force 明确承担风险。"
    );
    process.exit(1);
  }
}

let files = explicitFiles;
if (files.length === 0) {
  const dir = resolveSafePath("history");
  try {
    files = (await fs.readdir(dir))
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => path.join(dir, name));
  } catch {
    files = [];
  }
}

if (files.length === 0) {
  console.log("没有找到 history/*.jsonl 文件。");
} else {
  let totalBefore = 0;
  let totalAfter = 0;
  for (const file of files) {
    try {
      const result = await compactHistoryFile(file, { write });
      totalBefore += result.bytesBefore;
      totalAfter += result.bytesAfter;
      console.log(
        `${path.basename(file)}: ${formatMb(result.bytesBefore)} → ${formatMb(result.bytesAfter)}, ` +
          `行 ${result.linesBefore} → ${result.linesAfter}` +
          (result.droppedCorrupt > 0 ? `（丢弃损坏行 ${result.droppedCorrupt}）` : "") +
          (result.written ? "，已写入" : "")
      );
    } catch (error) {
      console.error(`${path.basename(file)}: 失败 - ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  console.log(`合计：${formatMb(totalBefore)} → ${formatMb(totalAfter)}`);
}

if (!write) {
  console.log("确认无误后执行：pnpm run compact-history -- --write");
}

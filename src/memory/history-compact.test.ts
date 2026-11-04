import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import assert from "node:assert/strict";

// 压缩会读取/写入 history 与附件目录，二者都基于 process.cwd()，先切 cwd 再动态 import。
const originalCwd = process.cwd();
const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "stupidclaw-history-compact-"));
process.chdir(workspace);
const { compactHistoryFile } = await import("./history-compact.js");

after(async () => {
  process.chdir(originalCwd);
  await fs.rm(workspace, { recursive: true, force: true });
});

const ROOT = path.join(workspace, ".stupidClaw");
const HISTORY_DIR = path.join(ROOT, "history");
const DATE = "2026-11-05";
const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function resetHistoryDir(): Promise<void> {
  await fs.rm(HISTORY_DIR, { recursive: true, force: true });
  await fs.mkdir(HISTORY_DIR, { recursive: true });
}

function eventLine(event: Record<string, unknown>): string {
  return JSON.stringify(event);
}

async function writeBrokenDay(): Promise<string> {
  await resetHistoryDir();
  const filePath = path.join(HISTORY_DIR, `${DATE}.jsonl`);
  const lines = [
    // 1 行损坏 JSON（旧版本大行并发写入的碎片）
    '{"ts":"2026-11-05T01:00:00.000Z","chatId":"web:a","role":"assistant","type":"tool_result","result":"broken',
    eventLine({
      ts: `${DATE}T01:00:01.000Z`,
      chatId: "web:a",
      role: "assistant",
      type: "tool_result",
      tool: "read",
      callId: "c1",
      isError: false,
      result: JSON.stringify({
        content: [{ type: "image", data: PNG_1PX, mimeType: "image/png" }]
      })
    }),
    eventLine({
      ts: `${DATE}T01:00:02.000Z`,
      chatId: "web:a",
      role: "user",
      type: "message",
      text: "长".repeat(30000)
    }),
    eventLine({
      ts: `${DATE}T01:00:03.000Z`,
      chatId: "web:a",
      role: "assistant",
      type: "message",
      text: "正常回复"
    })
  ];
  await fs.writeFile(filePath, `${lines.join("\n")}\n`, "utf8");
  return filePath;
}

test("压缩：抽图片、截长文、丢损坏行，文件显著变小", async () => {
  const filePath = await writeBrokenDay();
  const before = await fs.stat(filePath);
  const result = await compactHistoryFile(filePath, { write: true });

  assert.equal(result.written, true);
  assert.equal(result.droppedCorrupt, 1);
  assert.equal(result.linesBefore, 4);
  assert.equal(result.linesAfter, 3);
  assert.ok(result.bytesAfter < result.bytesBefore, "压缩后应更小");
  assert.ok(before.size > result.bytesAfter);

  const raw = await fs.readFile(filePath, "utf8");
  assert.ok(!raw.includes(PNG_1PX.slice(0, 40)), "压缩后不应再有 base64 图片");
  assert.ok(raw.includes(".attachments/"), "图片应变成附件路径引用");

  const lines = raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(lines.length, 3);
  const toolResult = lines.find((line) => line.type === "tool_result");
  assert.ok(Array.isArray(toolResult?.attachments));
  const attachmentPath = (toolResult?.attachments as string[])[0];
  assert.match(attachmentPath, /^workspace\/\.attachments\/2026-11-05\/.+\.png$/);
  await fs.stat(path.join(ROOT, attachmentPath));

  const longMessage = lines.find((line) => typeof line.text === "string" && String(line.text).length > 1000);
  assert.ok(longMessage);
  assert.ok(String(longMessage.text).length <= 20000 + 64, "长消息应被截断");
  assert.ok(String(longMessage.text).includes("已截断"));
  assert.ok(lines.some((line) => line.text === "正常回复"));
});

test("压缩：write=false 只统计不改文件，bytesAfter 是预计值", async () => {
  const filePath = await writeBrokenDay();
  const rawBefore = await fs.readFile(filePath, "utf8");
  const result = await compactHistoryFile(filePath, { write: false });

  const rawAfter = await fs.readFile(filePath, "utf8");
  assert.equal(rawAfter, rawBefore, "dry-run 不应修改文件");
  assert.equal(result.written, false);
  assert.ok(result.bytesAfter < result.bytesBefore, "预计大小应更小");
  assert.equal(result.linesAfter, 3);
});

test("压缩：没有损坏行时全部保留", async () => {
  await resetHistoryDir();
  const filePath = path.join(HISTORY_DIR, `${DATE}.jsonl`);
  await fs.writeFile(
    filePath,
    `${[
      eventLine({ ts: `${DATE}T01:00:00.000Z`, chatId: "web:a", role: "user", type: "message", text: "你好" }),
      eventLine({ ts: `${DATE}T01:00:01.000Z`, chatId: "web:a", role: "assistant", type: "message", text: "在" })
    ].join("\n")}\n`,
    "utf8"
  );

  const result = await compactHistoryFile(filePath, { write: false });
  assert.equal(result.droppedCorrupt, 0);
  assert.equal(result.linesBefore, 2);
  assert.equal(result.linesAfter, 2);
});

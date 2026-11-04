import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import assert from "node:assert/strict";

// history 与附件目录都基于 process.cwd() 解析，先切 cwd 再动态 import。
const originalCwd = process.cwd();
const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "stupidclaw-history-attachments-"));
process.chdir(workspace);
const store = await import("./history-store.js");

after(async () => {
  process.chdir(originalCwd);
  await fs.rm(workspace, { recursive: true, force: true });
});

const ROOT = path.join(workspace, ".stupidClaw");
const HISTORY_DIR = path.join(ROOT, "history");
const DATE = "2026-11-05";
const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
// 约 200KB 的“图片”，用于验证超大 tool_result 仍会被截断
const BIG_IMAGE = Buffer.alloc(200_000, 7).toString("base64");

async function resetHistoryDir(): Promise<void> {
  await fs.rm(HISTORY_DIR, { recursive: true, force: true });
  await fs.mkdir(HISTORY_DIR, { recursive: true });
}

async function readDayLines(): Promise<Array<Record<string, unknown>>> {
  const raw = await fs.readFile(path.join(HISTORY_DIR, `${DATE}.jsonl`), "utf8");
  return raw
    .trim()
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function seedWithImages(): Promise<void> {
  await resetHistoryDir();
  await store.appendHistoryEvent({
    ts: `${DATE}T02:00:00.000Z`,
    chatId: "web:attach",
    role: "user",
    type: "message",
    text: "帮我看看截图"
  });
  await store.appendHistoryEvent({
    ts: `${DATE}T02:00:01.000Z`,
    chatId: "web:attach",
    role: "assistant",
    type: "tool_call",
    tool: "read",
    callId: "call-1",
    args: { path: "shot.png" }
  });
  // 新格式：engine 传入结构化对象
  await store.appendHistoryEvent({
    ts: `${DATE}T02:00:02.000Z`,
    chatId: "web:attach",
    role: "assistant",
    type: "tool_result",
    tool: "read",
    callId: "call-1",
    isError: false,
    result: {
      content: [
        { type: "text", text: "Read image file [image/png]" },
        { type: "image", data: PNG_1PX, mimeType: "image/png" }
      ]
    }
  });
  // 旧格式：result 是 JSON 字符串，图片 block 藏在字符串里
  await store.appendHistoryEvent({
    ts: `${DATE}T02:00:03.000Z`,
    chatId: "web:attach",
    role: "assistant",
    type: "tool_result",
    tool: "read",
    callId: "call-2",
    isError: false,
    result: JSON.stringify({
      content: [{ type: "image", data: PNG_1PX, mimeType: "image/png" }]
    })
  });
  // 超大图片：序列化后仍要被截到 4000 字以内
  await store.appendHistoryEvent({
    ts: `${DATE}T02:00:04.000Z`,
    chatId: "web:attach",
    role: "assistant",
    type: "tool_result",
    tool: "read",
    callId: "call-3",
    isError: false,
    result: { content: [{ type: "image", data: BIG_IMAGE, mimeType: "image/png" }] }
  });
}

test("写入：图片 base64 不落盘到历史，附件路径写进 attachments 字段", async () => {
  await seedWithImages();
  const lines = await readDayLines();
  const serialized = JSON.stringify(lines);
  assert.ok(!serialized.includes(PNG_1PX.slice(0, 40)), "历史里不应再出现 base64");

  const imageResults = lines.filter(
    (line) => line.type === "tool_result" && Array.isArray(line.attachments)
  );
  assert.ok(imageResults.length >= 2, "图片类工具结果应带 attachments 字段");
  for (const line of imageResults) {
    const paths = line.attachments as string[];
    assert.ok(paths.length > 0);
    for (const relativePath of paths) {
      assert.match(relativePath, /^workspace\/\.attachments\/2026-11-05\/.+\.png$/);
      const stat = await fs.stat(path.join(ROOT, relativePath));
      assert.ok(stat.size > 0);
    }
    assert.ok(String(line.result).includes(".attachments/"), "result 里应是路径引用");
  }

  const bigResult = lines.find((line) => line.callId === "call-3");
  assert.ok(bigResult);
  assert.ok(
    String(bigResult.result).length <= 4000,
    `超大图片结果应被截断，实际 ${String(bigResult.result).length}`
  );
  assert.ok(!String(bigResult.result).includes(BIG_IMAGE.slice(0, 40)));
});

test("写入：同一张图片多次调用只落一个附件文件", async () => {
  const root = path.join(ROOT, "workspace/.attachments");
  const days = await fs.readdir(root).catch(() => []);
  const files: string[] = [];
  for (const day of days) {
    for (const name of await fs.readdir(path.join(root, day))) {
      if (name.endsWith(".png")) {
        files.push(name);
      }
    }
  }
  const hashNames = new Set(files);
  assert.ok(files.length >= 2, "至少有两张不同的图片");
  assert.equal(hashNames.size, files.length, "相同图片不应产生重复文件名");
});

test("查询：默认与 include=[\"qa\"] 都只返回问答对，不含工具/图片层", async () => {
  await seedWithImages();
  for (const include of [undefined, ["qa"] as const]) {
    const result = await store.queryHistory({ date: DATE, limit: 50, ...(include ? { include: [...include] } : {}) });
    assert.ok(result.messages.length > 0);
    assert.ok(
      result.messages.every((message) => message.toolCalls === undefined && message.attachments === undefined),
      "问答层不应带 toolCalls/attachments"
    );
    const text = store.formatHistoryDigest(result, { date: DATE, limit: 50 });
    assert.ok(!text.includes("[工具:"), "默认摘要不应出现工具名");
    assert.ok(!text.includes(".attachments/"), "默认摘要不应出现附件路径");
    assert.ok(text.includes("帮我看看截图"));
  }
});

test("查询：include=[\"tools\"] 附带工具名与图片路径，仍不含原始输出", async () => {
  await seedWithImages();
  const result = await store.queryHistory({
    date: DATE,
    limit: 50,
    include: ["qa", "tools"]
  });
  const withToolsMessage = result.messages.find(
    (message) => (message.toolCalls ?? []).length > 0 || (message.attachments ?? []).length > 0
  );
  assert.ok(withToolsMessage, "应有消息归集到工具/图片层");
  assert.ok(
    withToolsMessage.toolCalls?.includes("read"),
    `应有工具名：${JSON.stringify(withToolsMessage.toolCalls)}`
  );
  assert.ok(
    withToolsMessage.attachments?.some((relativePath) =>
      relativePath.startsWith("workspace/.attachments/")
    ),
    `应有附件路径：${JSON.stringify(withToolsMessage.attachments)}`
  );

  const text = store.formatHistoryDigest(result, {
    date: DATE,
    limit: 50,
    include: ["qa", "tools"]
  });
  assert.ok(text.includes("[工具: read]"));
  assert.ok(text.includes("[图片: workspace/.attachments/"));
  assert.ok(!text.includes(PNG_1PX.slice(0, 40)));
  assert.ok(text.length <= store.HISTORY_DIGEST_OUTPUT_MAX);
});

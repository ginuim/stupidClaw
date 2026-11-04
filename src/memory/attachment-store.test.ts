import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import assert from "node:assert/strict";

// 附件目录基于 process.cwd() 解析，先把 cwd 切到临时工作区再动态 import。
const originalCwd = process.cwd();
const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "stupidclaw-attachment-"));
process.chdir(workspace);
const attachments = await import("./attachment-store.js");

after(async () => {
  process.chdir(originalCwd);
  await fs.rm(workspace, { recursive: true, force: true });
});

const ROOT = path.join(workspace, ".stupidClaw");
const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const OTHER_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const TS = "2026-11-05T02:00:00.000Z";

function absolutePath(relativePath: string): string {
  return path.join(ROOT, relativePath);
}

async function listAttachmentFiles(): Promise<string[]> {
  const files: string[] = [];
  const root = absolutePath("workspace/.attachments");
  const days = await fs.readdir(root).catch(() => []);
  for (const day of days) {
    const names = await fs.readdir(path.join(root, day)).catch(() => []);
    for (const name of names) {
      files.push(path.join(root, day, name));
    }
  }
  return files;
}

test("saveAttachment：写入按日期分目录的附件，扩展名按 mimeType 推断", async () => {
  const saved = attachments.saveAttachment(PNG_1PX, "image/png", TS);
  assert.ok(saved);
  assert.equal(saved.mimeType, "image/png");
  assert.match(
    saved.path,
    /^workspace\/\.attachments\/2026-11-05\/[0-9a-f]{16}\.png$/,
    `路径格式不对：${saved.path}`
  );
  const stat = await fs.stat(absolutePath(saved.path));
  assert.equal(stat.size, saved.bytes);
  assert.ok(saved.bytes > 0);
});

test("saveAttachment：同内容只落一个文件（sha256 去重）", async () => {
  const first = attachments.saveAttachment(PNG_1PX, "image/png", TS);
  const second = attachments.saveAttachment(PNG_1PX, "image/png", TS);
  assert.ok(first && second);
  assert.equal(first.path, second.path);
  const files = await listAttachmentFiles();
  const sameContentFiles = files.filter((file) => file.endsWith(path.basename(first.path)));
  assert.equal(sameContentFiles.length, 1);
});

test("saveAttachment：不同内容、不同 mimeType 分开落盘", async () => {
  const png = attachments.saveAttachment(PNG_1PX, "image/png", TS);
  const other = attachments.saveAttachment(OTHER_PNG, "image/jpeg", TS);
  assert.ok(png && other);
  assert.notEqual(png.path, other.path);
  assert.ok(other.path.endsWith(".jpg"), `jpeg 应落 .jpg：${other.path}`);
});

test("saveAttachment：空数据与非法数据返回 null", () => {
  assert.equal(attachments.saveAttachment("", "image/png", TS), null);
  assert.equal(attachments.saveAttachment("   ", "image/png", TS), null);
  assert.equal(attachments.saveAttachment("data:image/png;base64,", "image/png", TS), null);
});

test("saveAttachment：超过单张上限返回 null 且不落盘", async () => {
  const before = (await listAttachmentFiles()).length;
  const huge = Buffer.alloc(attachments.MAX_ATTACHMENT_BYTES + 1).toString("base64");
  assert.equal(attachments.saveAttachment(huge, "image/png", TS), null);
  assert.equal((await listAttachmentFiles()).length, before);
});

test("extractAttachments：image block 换成路径引用，入参不被修改", async () => {
  const input = {
    content: [
      { type: "text", text: "Read image file [image/png]" },
      { type: "image", data: PNG_1PX, mimeType: "image/png" }
    ]
  };
  const { value, attachments: saved } = attachments.extractAttachments(input, TS);
  assert.equal(saved.length, 1);
  const imageBlock = (value as typeof input).content[1] as unknown as Record<string, unknown>;
  assert.equal(imageBlock.type, "image");
  assert.equal(typeof imageBlock.path, "string");
  assert.ok(String(imageBlock.path).includes(".attachments/"));
  assert.equal(imageBlock.mimeType, "image/png");
  assert.equal(typeof imageBlock.bytes, "number");
  assert.ok(!JSON.stringify(value).includes(PNG_1PX.slice(0, 40)), "结果里不应再出现 base64");
  // 入参保持不变
  const originalBlock = input.content[1] as { data?: string };
  assert.equal(originalBlock.data, PNG_1PX);
  await fs.stat(absolutePath(String(imageBlock.path)));
});

test("extractAttachments：同一结果里重复图片只记一次附件", async () => {
  const { attachments: saved } = attachments.extractAttachments(
    {
      content: [
        { type: "image", data: PNG_1PX, mimeType: "image/png" },
        { type: "image", data: PNG_1PX, mimeType: "image/png" }
      ]
    },
    TS
  );
  assert.equal(saved.length, 1);
});

test("extractAttachments：文本里的 data URL 也换成路径引用", async () => {
  const { value, attachments: saved } = attachments.extractAttachments(
    { content: [{ type: "text", text: `截图：data:image/png;base64,${PNG_1PX}` }] },
    TS
  );
  assert.equal(saved.length, 1);
  const text = (value as { content: Array<{ text: string }> }).content[0].text;
  assert.match(text, /^截图：\[图片: workspace\/\.attachments\/.+\.png\]$/);
  assert.ok(!text.includes(PNG_1PX.slice(0, 40)));
});

test("extractAttachments：mimeType 缺失默认 jpeg，数据缺失记 omitted", async () => {
  const { value, attachments: saved } = attachments.extractAttachments(
    {
      content: [
        { type: "image", data: PNG_1PX },
        { type: "image" }
      ]
    },
    TS
  );
  assert.equal(saved.length, 1);
  assert.equal(saved[0].mimeType, "image/jpeg");
  const blocks = (value as { content: Array<Record<string, unknown>> }).content;
  assert.equal(blocks[1].omitted, true);
  assert.equal(blocks[1].path, undefined);
});

test("extractAttachments：超过 maxBytes 的图片不落盘，标 omitted", async () => {
  const before = (await listAttachmentFiles()).length;
  const { value, attachments: saved } = attachments.extractAttachments(
    { content: [{ type: "image", data: PNG_1PX, mimeType: "image/png" }] },
    TS,
    { maxBytes: 10 }
  );
  assert.equal(saved.length, 0);
  assert.equal((await listAttachmentFiles()).length, before);
  const block = (value as { content: Array<Record<string, unknown>> }).content[0];
  assert.equal(block.omitted, true);
  assert.match(String(block.note), /过大/);
});

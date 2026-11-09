import test from "node:test";
import assert from "node:assert/strict";
import { Type } from "@earendil-works/pi-schema";
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
  SKILL_OUTPUT_MAX_CHARS,
  truncateToolText,
  withOutputBudget
} from "./output-budget.js";

const fakeParams = Type.Object({});

type ContentBlock = { type: string; text?: string };
type ToolResult = { content: ContentBlock[]; details: unknown };
type Execute = (toolCallId: string, params: unknown) => Promise<ToolResult>;

function makeWrappedTool(result: AgentToolResult<unknown>) {
  const tool: ToolDefinition<typeof fakeParams, unknown> = {
    name: "fake_tool",
    label: "Fake Tool",
    description: "用于测试的假工具",
    parameters: fakeParams,
    execute: async () => result
  };
  return withOutputBudget(tool);
}

async function runTool(result: AgentToolResult<unknown>): Promise<ToolResult> {
  const wrapped = makeWrappedTool(result);
  const execute = wrapped.execute as unknown as Execute;
  return execute("call-1", {});
}

function textOf(result: ToolResult): string {
  return result.content
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

function detailsOf(result: ToolResult): Record<string, unknown> {
  return (result.details ?? {}) as Record<string, unknown>;
}

// ---------- 基础 ----------

test("SKILL_OUTPUT_MAX_CHARS 为 12000", () => {
  assert.equal(SKILL_OUTPUT_MAX_CHARS, 12000);
});

test("withOutputBudget: 保留工具的元信息字段", () => {
  const wrapped = makeWrappedTool({
    content: [{ type: "text", text: "hi" }],
    details: {}
  });

  assert.equal(wrapped.name, "fake_tool");
  assert.equal(wrapped.label, "Fake Tool");
  assert.equal(wrapped.description, "用于测试的假工具");
  assert.deepEqual(wrapped.parameters, fakeParams);
});

// ---------- 未超限 ----------

test("小输出原样返回，details 不变", async () => {
  const text = "small output\nsecond line";
  const details = { foo: "bar", n: 1 };
  const result = await runTool({
    content: [{ type: "text", text }],
    details
  });

  assert.equal(result.content.length, 1);
  assert.deepEqual(result.content[0], { type: "text", text });
  assert.deepEqual(result.details, details);
});

test("恰好等于上限时原样返回", async () => {
  const text = "y".repeat(SKILL_OUTPUT_MAX_CHARS);
  const result = await runTool({
    content: [{ type: "text", text }],
    details: {}
  });

  assert.equal(textOf(result), text);
  assert.equal(detailsOf(result).truncated, undefined);
});

// ---------- 超限 ----------

test("超大输出被截到不超过上限（含截断提示），保留头部并标注原始字数", async () => {
  const original = `HEAD-MARKER\n${"x".repeat(20000)}`;
  const result = await runTool({
    content: [{ type: "text", text: original }],
    details: { foo: "bar" }
  });
  const out = textOf(result);

  assert.ok(
    out.length <= SKILL_OUTPUT_MAX_CHARS,
    `输出长度 ${out.length} 应 <= ${SKILL_OUTPUT_MAX_CHARS}`
  );
  assert.ok(out.startsWith("HEAD-MARKER"), "应保留头部内容");
  assert.ok(out.includes("已截断"), `应包含截断提示，实际结尾：${out.slice(-120)}`);
  assert.ok(
    out.includes(String(original.length)),
    `应包含原始字数 ${original.length}，实际结尾：${out.slice(-120)}`
  );

  const details = detailsOf(result);
  assert.equal(details.truncated, true);
  assert.equal(details.foo, "bar", "原 details 字段应保留");
});

test("多行文本在行边界截断，不落在行中间", async () => {
  const lineWidth = 40;
  const lines = Array.from(
    { length: 400 },
    (_, i) => `line-${String(i).padStart(4, "0")}-${"x".repeat(lineWidth)}`
  );
  const lineLength = lines[0].length;
  const result = await runTool({
    content: [{ type: "text", text: lines.join("\n") }],
    details: {}
  });
  const out = textOf(result);

  assert.ok(out.length <= SKILL_OUTPUT_MAX_CHARS);
  assert.ok(out.includes("已截断"));

  const noticeAt = out.indexOf("…");
  assert.ok(noticeAt > 0, "应能在提示前定位被保留的头部");
  const head = out.slice(0, noticeAt);
  const headLines = head.split("\n").filter((line) => line.length > 0);
  assert.ok(headLines.length > 0, "头部不应为空");
  for (const line of headLines) {
    assert.equal(
      line.length,
      lineLength,
      `截断不应落在行中间，异常行：${JSON.stringify(line)}`
    );
  }
});

test("无换行的超长单行直接硬切", async () => {
  const original = "z".repeat(20000);
  const result = await runTool({
    content: [{ type: "text", text: original }],
    details: {}
  });
  const out = textOf(result);

  assert.ok(out.length <= SKILL_OUTPUT_MAX_CHARS);
  assert.ok(out.startsWith("zzzz"));
  assert.ok(out.includes("已截断"));
  assert.equal(detailsOf(result).truncated, true);
});

test("多个 text 块总长超限时只保留头部，非 text 块保留", async () => {
  const result = await runTool({
    content: [
      { type: "text", text: "a".repeat(8000) },
      { type: "text", text: "b".repeat(8000) },
      { type: "image", data: "aGVsbG8=", mimeType: "image/png" }
    ],
    details: { keep: "yes" }
  });
  const out = textOf(result);

  assert.ok(
    out.length <= SKILL_OUTPUT_MAX_CHARS,
    `多块输出总长 ${out.length} 应 <= ${SKILL_OUTPUT_MAX_CHARS}`
  );
  assert.ok(out.startsWith("a"), "应保留第一块头部内容");
  assert.ok(out.includes("已截断"));
  assert.ok(
    result.content.some((block) => block.type === "image"),
    "非 text 块（image）应保留"
  );

  const details = detailsOf(result);
  assert.equal(details.truncated, true);
  assert.equal(details.keep, "yes");
});

// ---------- truncateToolText ----------

test("truncateToolText: 未超限时原样返回", () => {
  const result = truncateToolText("hello");

  assert.deepEqual(result, {
    text: "hello",
    truncated: false,
    originalChars: 5
  });
});

test("truncateToolText: 默认上限生效，结果不超过上限且带提示", () => {
  const original = "q".repeat(20000);
  const result = truncateToolText(original);

  assert.equal(result.truncated, true);
  assert.equal(result.originalChars, 20000);
  assert.ok(result.text.length <= SKILL_OUTPUT_MAX_CHARS);
  assert.ok(result.text.includes("已截断"));
});

test("truncateToolText: maxChars 参数生效（越小输出越短）", () => {
  const original = "w".repeat(20000);
  const small = truncateToolText(original, 500);
  const medium = truncateToolText(original, 3000);

  assert.equal(small.truncated, true);
  assert.equal(medium.truncated, true);
  assert.equal(small.originalChars, 20000);
  assert.equal(medium.originalChars, 20000);
  assert.ok(
    small.text.length <= 500,
    `maxChars=500 时实际长度 ${small.text.length}`
  );
  assert.ok(
    medium.text.length <= 3000,
    `maxChars=3000 时实际长度 ${medium.text.length}`
  );
  assert.ok(
    small.text.length < medium.text.length,
    `maxChars 越小输出应越短：${small.text.length} vs ${medium.text.length}`
  );
});

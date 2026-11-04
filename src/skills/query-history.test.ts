import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import assert from "node:assert/strict";

// 必须先 chdir 再动态 import：.stupidClaw 根路径在模块加载时固化。
const originalCwd = process.cwd();
const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "stupidclaw-query-history-"));
process.chdir(workspace);
const { createQueryHistorySkill } = await import("./memory/query_history.js");

after(async () => {
  process.chdir(originalCwd);
  await fs.rm(workspace, { recursive: true, force: true });
});

const HISTORY_DIR = path.join(workspace, ".stupidClaw", "history");
const DATE = "2026-11-05";
const RAW_BASH_SENTINEL = "BASH_RAW_OUTPUT_SENTINEL_e41b";
const RAW_JSON_SENTINEL = "NESTED_JSON_SENTINEL_a7c1";

interface RawEvent {
  ts: string;
  chatId: string;
  role: "user" | "assistant";
  type: "message" | "tool_call" | "tool_result";
  text?: string;
  tool?: string;
  args?: Record<string, unknown>;
  result?: string;
  isError?: boolean;
}

function message(
  ts: string,
  role: "user" | "assistant",
  text: string,
  chatId = "web:d59e0c94"
): RawEvent {
  return { ts, chatId, role, type: "message", text };
}

async function writeDay(events: RawEvent[], date = DATE): Promise<void> {
  await fs.mkdir(HISTORY_DIR, { recursive: true });
  const body = `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
  await fs.writeFile(path.join(HISTORY_DIR, `${date}.jsonl`), body, "utf-8");
}

/** 基础一天：若干正文消息 + 一次 100KB 的 bash 原始输出。 */
function basicDayEvents(): RawEvent[] {
  return [
    message(`${DATE}T09:00:00.000Z`, "user", "帮我总结一下今天的对话"),
    message(`${DATE}T09:01:00.000Z`, "assistant", "好的，我先查一下历史。"),
    {
      ts: `${DATE}T09:01:30.000Z`,
      chatId: "web:d59e0c94",
      role: "assistant",
      type: "tool_call",
      tool: "bash",
      args: { command: "cat build.log" }
    },
    {
      ts: `${DATE}T09:01:40.000Z`,
      chatId: "web:d59e0c94",
      role: "assistant",
      type: "tool_result",
      tool: "bash",
      result: `${RAW_BASH_SENTINEL} ${RAW_JSON_SENTINEL} ${"Z".repeat(100_000)}`
    },
    message(`${DATE}T09:02:00.000Z`, "assistant", "查完了，今天主要是改历史预算。"),
    message(`${DATE}T14:19:00.000Z`, "user", "今天的所有对话"),
    message(`${DATE}T14:19:30.000Z`, "assistant", "预算怎么控制，我们用了 12000 字兜底。"),
    message(`${DATE}T14:20:00.000Z`, "user", "USER_MARKER_最后一问")
  ];
}

type ExecResult = {
  content: Array<{ type: string; text?: string }>;
  details: Record<string, unknown>;
};
type Exec = (toolCallId: string, params: Record<string, unknown>) => Promise<ExecResult>;

function toolOf() {
  const skill = createQueryHistorySkill();
  const run = skill.tool.execute as unknown as Exec;
  return { skill, tool: skill.tool, run };
}

test("query_history 工具：名称与 8 个参数齐全", () => {
  const { skill, tool } = toolOf();
  assert.equal(skill.name, "query_history");
  assert.equal(tool.name, "query_history");

  const parameters = tool.parameters as unknown as {
    properties?: Record<string, unknown>;
  };
  const properties = parameters.properties ?? {};
  for (const key of [
    "date",
    "days",
    "chatId",
    "query",
    "limit",
    "detail",
    "before",
    "include"
  ]) {
    assert.ok(key in properties, `parameters 应包含 ${key}`);
  }
  assert.ok(!("includeTools" in properties), "旧参数 includeTools 应已移除");
  assert.match(tool.description, /8000/);
  assert.match(tool.description, /tool output/i);
});

test("query_history 工具：limit=200 返回日期头部摘要，不含工具原始输出", async () => {
  await writeDay(basicDayEvents());
  const { run } = toolOf();
  const result = await run("call-1", { date: DATE, limit: 200 });
  const text = result.content.map((block) => block.text ?? "").join("");

  assert.ok(
    text.length <= 8000,
    `输出长度 ${text.length} 应 <= 8000`
  );
  assert.ok(text.startsWith(DATE), `应以日期头部开头，实际：${text.slice(0, 40)}`);
  assert.ok(!text.startsWith("["), "不应再返回 JSON 数组（旧实现行为）");
  assert.ok(text.includes("条消息"));
  assert.ok(text.includes("USER_MARKER_最后一问"), "应包含用户正文");
  assert.ok(text.includes("今天主要是改历史预算"), "应包含助手正文");
  assert.ok(!text.includes(RAW_BASH_SENTINEL), "不应包含 bash 原始输出");
  assert.ok(!text.includes(RAW_JSON_SENTINEL), "不应包含嵌套 JSON 原始内容");
  assert.ok(!text.includes('"tool_result"'), "不应出现 tool_result 原始 JSON 结构");

  assert.equal(result.details.total, 6);
  assert.equal(result.details.shown, 6);
  assert.equal(result.details.hasMore, false);
  assert.deepEqual(result.details.dates, [DATE]);
});

test("query_history 工具：query 关键词检索与空结果", async () => {
  await writeDay(basicDayEvents());
  const { run } = toolOf();

  const hit = await run("call-2", { date: DATE, query: "预算", limit: 20 });
  const hitText = hit.content.map((block) => block.text ?? "").join("");
  assert.ok(hitText.includes("关键词「预算」"), "头部应注明关键词");
  assert.ok(hitText.includes("预算怎么控制"));
  assert.ok(!hitText.includes(RAW_BASH_SENTINEL));

  const miss = await run("call-3", {
    date: DATE,
    query: "根本不存在的词xyz",
    limit: 20
  });
  const missText = miss.content.map((block) => block.text ?? "").join("");
  assert.ok(missText.includes("没有找到"));
  assert.ok(!missText.includes(RAW_BASH_SENTINEL));
});

test("query_history 工具：默认与 include=[\"qa\"] 都只返回问答对", async () => {
  await writeDay(basicDayEvents());
  const { run } = toolOf();
  for (const params of [
    { date: DATE, limit: 50 },
    { date: DATE, limit: 50, include: ["qa"] }
  ]) {
    const result = await run("call-default", params as unknown as Record<string, unknown>);
    const text = result.content.map((block) => block.text ?? "").join("");
    assert.ok(!text.includes("[工具:"), `默认不应出现工具层：${text.slice(0, 160)}`);
    assert.ok(text.includes("条消息"));
  }
});

test('query_history 工具：include=["tools"] 只给工具名，不给原始输出', async () => {
  await writeDay(basicDayEvents());
  const { run } = toolOf();
  const result = await run("call-4", { date: DATE, include: ["tools"], limit: 50 });
  const text = result.content.map((block) => block.text ?? "").join("");

  assert.ok(text.includes("[工具:"), `应出现工具调用名：${text.slice(0, 200)}`);
  assert.ok(text.includes("bash"));
  assert.ok(!text.includes(RAW_BASH_SENTINEL), "工具原始输出绝不返回");
  assert.ok(text.length <= 8000);
});

test("query_history 工具：limit 被夹到 50，大量消息仍不超过 8000 字符", async () => {
  const base = Date.UTC(2026, 10, 5, 0, 0, 0);
  const events: RawEvent[] = [];
  for (let index = 0; index < 60; index += 1) {
    const ts = new Date(base + index * 60_000).toISOString();
    events.push(
      message(ts, index % 2 === 0 ? "user" : "assistant", `第${index}条 ${"内容".repeat(3000)}`)
    );
  }
  await writeDay(events);

  const { run } = toolOf();
  const result = await run("call-5", { date: DATE, limit: 200 });
  const text = result.content.map((block) => block.text ?? "").join("");

  assert.equal(result.details.total, 60);
  assert.equal(result.details.shown, 50, "limit=200 应被夹到 50");
  assert.equal(result.details.hasMore, true);
  assert.ok(text.length <= 8000, `输出长度 ${text.length} 应 <= 8000`);
  assert.ok(text.startsWith(DATE));
});

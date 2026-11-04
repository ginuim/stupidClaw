import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import assert from "node:assert/strict";

// history 目录在模块加载时按 process.cwd() 固化为 .stupidClaw，
// 因此必须先把 cwd 切到临时工作区，再动态 import 被测模块。
const originalCwd = process.cwd();
const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "stupidclaw-history-store-"));
process.chdir(workspace);
const store = await import("./history-store.js");

after(async () => {
  process.chdir(originalCwd);
  await fs.rm(workspace, { recursive: true, force: true });
});

const HISTORY_DIR = path.join(workspace, ".stupidClaw", "history");
const DATE = "2026-11-05";
const PREV_DATE = "2026-11-04";

const CHAT_A = "web:aaaa-1111";
const CHAT_B = "web:bbbb-2222";
const TOOL_SENTINEL = "TOOL_RESULT_SENTINEL_7f3a9c";
const RAW_JSON_SENTINEL = "RAW_JSON_ESCAPED_SENTINEL_5c2d";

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
  chatId: string,
  role: "user" | "assistant",
  text: string
): RawEvent {
  return { ts, chatId, role, type: "message", text };
}

function toolCall(
  ts: string,
  chatId: string,
  tool: string,
  args: Record<string, unknown> = {}
): RawEvent {
  return { ts, chatId, role: "assistant", type: "tool_call", tool, args };
}

function toolResult(
  ts: string,
  chatId: string,
  tool: string,
  result: string,
  isError = false
): RawEvent {
  return {
    ts,
    chatId,
    role: "assistant",
    type: "tool_result",
    tool,
    result,
    isError
  };
}

/** 一天的基础事件：多会话、user/assistant、带巨大 tool_call/tool_result 的大块。 */
function baseDayEvents(): RawEvent[] {
  return [
    message(`${DATE}T08:00:00.000Z`, CHAT_A, "user", "帮我看看今天的对话"),
    message(`${DATE}T08:01:00.000Z`, CHAT_A, "assistant", "好的，我查一下。"),
    toolCall(`${DATE}T08:01:30.000Z`, CHAT_A, "query_history", {
      date: DATE,
      limit: 200
    }),
    toolResult(
      `${DATE}T08:01:40.000Z`,
      CHAT_A,
      "query_history",
      `${TOOL_SENTINEL} ${RAW_JSON_SENTINEL} ${"Z".repeat(50000)}`
    ),
    message(`${DATE}T08:02:00.000Z`, CHAT_A, "assistant", "查到了。"),
    message(`${DATE}T09:00:00.000Z`, CHAT_B, "user", "预算怎么控制"),
    message(`${DATE}T09:01:00.000Z`, CHAT_B, "assistant", "用 12000 字兜底。"),
    message(`${DATE}T10:00:00.000Z`, CHAT_A, "user", "历史查询结果优化"),
    message(
      `${DATE}T10:01:00.000Z`,
      CHAT_B,
      "user",
      "我们先做历史记录，再查询，最后看结果。"
    ),
    toolCall(`${DATE}T11:00:00.000Z`, CHAT_A, "bash", {
      command: "npm run build",
      output: "Q".repeat(10000)
    }),
    toolResult(
      `${DATE}T11:00:05.000Z`,
      CHAT_A,
      "bash",
      `${TOOL_SENTINEL} bash raw output ${"R".repeat(100000)}`,
      true
    )
  ];
}

async function resetHistoryDir(): Promise<void> {
  await fs.rm(HISTORY_DIR, { recursive: true, force: true });
  await fs.mkdir(HISTORY_DIR, { recursive: true });
}

async function writeDay(date: string, events: RawEvent[]): Promise<void> {
  await fs.mkdir(HISTORY_DIR, { recursive: true });
  const body = `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
  await fs.writeFile(path.join(HISTORY_DIR, `${date}.jsonl`), body, "utf-8");
}

async function readDay(date = DATE): Promise<Array<Record<string, unknown>>> {
  const raw = await fs.readFile(path.join(HISTORY_DIR, `${date}.jsonl`), "utf-8");
  return raw
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function setupBaseDay(): Promise<void> {
  await resetHistoryDir();
  await writeDay(DATE, baseDayEvents());
}

// ---------- 写入收口 ----------

test("写入收口：100000 字的 tool_result.result 落盘被截到 4000 内并标记", async () => {
  await resetHistoryDir();
  const tailSentinel = "TAIL_OF_RESULT_SHOULD_BE_DROPPED_9d2e";
  const originalResult = `${"R".repeat(100000)}${tailSentinel}`;
  await store.appendHistoryEvent({
    ts: `${DATE}T10:00:00.000Z`,
    chatId: CHAT_A,
    role: "assistant",
    type: "tool_result",
    tool: "bash",
    result: originalResult
  });

  const lines = await readDay();
  assert.equal(lines.length, 1);
  const result = String(lines[0].result);

  assert.equal(store.HISTORY_TOOL_RESULT_MAX, 4000);
  assert.ok(
    result.length <= store.HISTORY_TOOL_RESULT_MAX,
    `result 长度 ${result.length} 应 <= 4000`
  );
  assert.ok(result.startsWith("RRRR"), "应保留头部内容");
  assert.ok(result.includes("已截断"), "应带截断标记");
  assert.ok(
    result.includes(String(originalResult.length)),
    `应记录原始字数 ${originalResult.length}，实际：${result.slice(-80)}`
  );
  assert.equal(lines[0].truncated, true);
  assert.ok(!result.includes(tailSentinel), "尾部内容应被丢弃");
});

test("写入收口：超大 tool_call.args 截到 2000 内且保留截断对象结构", async () => {
  await resetHistoryDir();
  await store.appendHistoryEvent({
    ts: `${DATE}T10:00:00.000Z`,
    chatId: CHAT_A,
    role: "assistant",
    type: "tool_call",
    tool: "bash",
    args: { command: "npm run build", output: "A".repeat(10000) }
  });

  const lines = await readDay();
  const args = lines[0].args as Record<string, unknown>;

  assert.equal(store.HISTORY_TOOL_ARGS_MAX, 2000);
  assert.ok(
    JSON.stringify(args).length <= store.HISTORY_TOOL_ARGS_MAX,
    `args 序列化长度 ${JSON.stringify(args).length} 应 <= 2000`
  );
  assert.equal(args._truncated, true);
  assert.equal(typeof args.preview, "string");
  assert.ok(String(args.preview).includes("已截断"));
  assert.equal(lines[0].truncated, true);
});

test("写入收口：message.text 截到 20000 内并标记", async () => {
  await resetHistoryDir();
  await store.appendHistoryEvent({
    ts: `${DATE}T10:00:00.000Z`,
    chatId: CHAT_B,
    role: "user",
    type: "message",
    text: "M".repeat(30000)
  });

  const lines = await readDay();
  const text = String(lines[0].text);

  assert.equal(store.HISTORY_MESSAGE_TEXT_MAX, 20000);
  assert.ok(text.length <= store.HISTORY_MESSAGE_TEXT_MAX);
  assert.ok(text.includes("已截断"));
  assert.equal(lines[0].truncated, true);
});

test("写入收口：未超限事件原样落盘并保留字段", async () => {
  await resetHistoryDir();
  const ts = `${DATE}T10:00:00.000Z`;
  await store.appendHistoryEvent({
    ts,
    chatId: CHAT_A,
    role: "assistant",
    type: "message",
    text: "hello world"
  });
  await store.appendHistoryEvent({
    ts: `${DATE}T10:00:01.000Z`,
    chatId: CHAT_A,
    role: "assistant",
    type: "tool_result",
    tool: "read",
    result: "small result"
  });

  const lines = await readDay();
  assert.equal(lines.length, 2);
  assert.equal(lines[0].ts, ts);
  assert.equal(lines[0].chatId, CHAT_A);
  assert.equal(lines[0].role, "assistant");
  assert.equal(lines[0].text, "hello world");
  assert.equal(lines[0].truncated, undefined);
  assert.equal(lines[1].result, "small result");
  assert.equal(lines[1].truncated, undefined);
});

test("写入收口：按事件 ts 的 UTC 日期分文件（与写入日期一致）", async () => {
  await resetHistoryDir();
  await store.appendHistoryEvent({
    ts: `${PREV_DATE}T23:30:00.000Z`,
    chatId: CHAT_A,
    role: "user",
    type: "message",
    text: "昨天深夜"
  });
  await store.appendHistoryEvent({
    ts: `${DATE}T00:30:00.000Z`,
    chatId: CHAT_A,
    role: "user",
    type: "message",
    text: "今天凌晨"
  });

  const prevLines = await readDay(PREV_DATE);
  const todayLines = await readDay(DATE);
  assert.equal(prevLines.length, 1);
  assert.equal(prevLines[0].text, "昨天深夜");
  assert.equal(todayLines.length, 1);
  assert.equal(todayLines[0].text, "今天凌晨");
});

// ---------- 查询语义 ----------

test("查询：默认只返回 user/assistant 正文，绝不带 tool_result 原文", async () => {
  await setupBaseDay();
  const result = await store.queryHistory({ date: DATE, limit: 50 });

  assert.equal(result.total, 7);
  assert.equal(result.messages.length, 7);
  assert.deepEqual(result.dates, [DATE]);
  assert.equal(result.hasMore, false);
  assert.equal(result.nextBefore, undefined);
  for (const digest of result.messages) {
    assert.ok(digest.role === "user" || digest.role === "assistant");
    assert.ok(digest.text.length > 0);
  }

  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(TOOL_SENTINEL), "不应包含 tool_result 原文");
  assert.ok(!serialized.includes(RAW_JSON_SENTINEL), "不应包含原始 JSON 转义内容");
});

test("查询：时间升序返回，limit 生效且 total/hasMore/nextBefore 正确", async () => {
  await setupBaseDay();
  const result = await store.queryHistory({ date: DATE, limit: 3 });

  assert.equal(result.total, 7);
  assert.equal(result.messages.length, 3);
  assert.equal(result.hasMore, true);
  assert.equal(result.nextBefore, result.messages[0].ts);

  const times = result.messages.map((digest) => digest.ts);
  assert.deepEqual(times, ["09:01", "10:00", "10:01"].map((clock) => `${DATE}T${clock}:00.000Z`));
  assert.deepEqual(
    times,
    [...times].sort((left, right) => Date.parse(left) - Date.parse(right))
  );
});

test("查询：chatId 过滤生效", async () => {
  await setupBaseDay();
  const resultA = await store.queryHistory({ date: DATE, chatId: CHAT_A, limit: 50 });
  const resultB = await store.queryHistory({ date: DATE, chatId: CHAT_B, limit: 50 });

  assert.equal(resultA.total, 4);
  assert.equal(resultB.total, 3);
  assert.ok(resultA.messages.every((digest) => digest.chatId === CHAT_A));
  assert.ok(resultB.messages.every((digest) => digest.chatId === CHAT_B));
  assert.equal(resultA.messages.length + resultB.messages.length, 7);
});

test("查询：关键词命中（含中文模糊）与不命中", async () => {
  await setupBaseDay();

  const exact = await store.queryHistory({ date: DATE, query: "预算", limit: 20 });
  assert.equal(exact.total, 1);
  assert.ok(exact.messages[0].text.includes("预算"));

  const fuzzy = await store.queryHistory({
    date: DATE,
    query: "历史查询结果",
    limit: 20
  });
  assert.equal(fuzzy.total, 2, "完整命中 1 条 + 二元组模糊命中 1 条");
  assert.ok(
    fuzzy.messages.some((digest) => digest.text.includes("历史查询结果")),
    "应包含完整命中"
  );
  assert.ok(
    fuzzy.messages.some((digest) => digest.text.includes("我们先做历史记录")),
    "应包含二元组模糊命中"
  );

  const miss = await store.queryHistory({
    date: DATE,
    query: "完全不存在的关键词xyz",
    limit: 20
  });
  assert.equal(miss.total, 0);
  assert.deepEqual(miss.messages, []);
  assert.equal(miss.hasMore, false);

  const fuzzySerialized = JSON.stringify(fuzzy);
  assert.ok(!fuzzySerialized.includes(TOOL_SENTINEL));
});

test("查询：days=2 跨天合并，dates 升序", async () => {
  await setupBaseDay();
  await writeDay(PREV_DATE, [
    message(`${PREV_DATE}T20:00:00.000Z`, CHAT_A, "user", "昨天的问题"),
    message(`${PREV_DATE}T21:00:00.000Z`, CHAT_A, "assistant", "昨天的回答")
  ]);

  const result = await store.queryHistory({ date: DATE, days: 2, limit: 50 });

  assert.deepEqual(result.dates, [PREV_DATE, DATE]);
  assert.equal(result.total, 9);
  assert.equal(result.messages.length, 9);
  assert.ok(result.messages[0].ts.startsWith(PREV_DATE));
  assert.ok(result.messages[result.messages.length - 1].ts.startsWith(DATE));
  const times = result.messages.map((digest) => digest.ts);
  assert.deepEqual(
    times,
    [...times].sort((left, right) => Date.parse(left) - Date.parse(right))
  );
});

test("查询：before 游标分页无重叠且能翻完全部", async () => {
  await setupBaseDay();
  const page1 = await store.queryHistory({ date: DATE, limit: 2 });
  const page2 = await store.queryHistory({
    date: DATE,
    limit: 2,
    before: page1.nextBefore
  });

  assert.equal(page1.messages.length, 2);
  assert.equal(page2.messages.length, 2);
  const page1Ts = page1.messages.map((digest) => digest.ts);
  const page2Ts = page2.messages.map((digest) => digest.ts);
  assert.ok(page2Ts.every((ts) => !page1Ts.includes(ts)), "第二页不应与第一页重叠");
  assert.ok(
    page2Ts.every((ts) => ts < page1.nextBefore!),
    "第二页应严格早于第一页游标"
  );

  const seen: string[] = [];
  let cursor: string | undefined;
  for (let round = 0; round < 10; round += 1) {
    const page = await store.queryHistory({ date: DATE, limit: 2, before: cursor });
    seen.push(...page.messages.map((digest) => digest.ts));
    if (!page.hasMore) {
      break;
    }
    cursor = page.nextBefore;
  }
  assert.equal(seen.length, 7, "分页翻完应覆盖全部 7 条消息");
  assert.equal(new Set(seen).size, 7, "分页结果不应有重复");
});

test("查询：detail brief/normal/full 限制单条摘录长度", async () => {
  await resetHistoryDir();
  const longText = "细节".repeat(3000); // 6000 字
  await writeDay(DATE, [
    message(`${DATE}T08:00:00.000Z`, CHAT_A, "user", "开始"),
    message(`${DATE}T08:01:00.000Z`, CHAT_A, "assistant", longText)
  ]);

  const lengths: Record<string, number> = {};
  for (const [detail, max] of [
    ["brief", 120],
    ["normal", 400],
    ["full", 2000]
  ] as const) {
    const result = await store.queryHistory({ date: DATE, detail, limit: 10 });
    const last = result.messages[result.messages.length - 1];
    assert.ok(last.text.length > 0);
    assert.ok(
      last.text.length <= max,
      `detail=${detail} 时摘录长度 ${last.text.length} 应 <= ${max}`
    );
    lengths[detail] = last.text.length;
  }
  assert.ok(lengths.brief <= lengths.normal);
  assert.ok(lengths.normal <= lengths.full);
  assert.ok(lengths.full > lengths.brief, "full 应比 brief 给出更多正文");
});

test("查询：include=[\"tools\"] 归集工具调用名且不含原始输出", async () => {
  await setupBaseDay();
  const result = await store.queryHistory({
    date: DATE,
    limit: 50,
    include: ["tools"]
  });

  const assistant = result.messages.find((digest) =>
    digest.ts.startsWith(`${DATE}T08:01:00`)
  );
  assert.ok(
    assistant?.toolCalls?.includes("query_history"),
    `助手消息应归集 query_history，实际：${JSON.stringify(assistant?.toolCalls)}`
  );

  const errored = result.messages.find((digest) =>
    digest.ts.startsWith(`${DATE}T10:01:00`)
  );
  assert.ok(
    errored?.toolCalls?.includes("!bash"),
    `失败的 bash 应标记为 !bash，实际：${JSON.stringify(errored?.toolCalls)}`
  );

  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(TOOL_SENTINEL), "不应包含工具原始输出");

  const withoutTools = await store.queryHistory({ date: DATE, limit: 50 });
  assert.ok(
    withoutTools.messages.every((digest) => digest.toolCalls === undefined),
    "默认不应带 toolCalls"
  );
});

// ---------- formatHistoryDigest ----------

test("格式化：结果为空时返回人话", async () => {
  await resetHistoryDir();
  const result = await store.queryHistory({ date: "2030-01-01" });
  const text = store.formatHistoryDigest(result, { date: "2030-01-01" });

  assert.deepEqual(result.messages, []);
  assert.equal(result.total, 0);
  assert.equal(result.hasMore, false);
  assert.ok(text.includes("2030-01-01"));
  assert.ok(text.includes("没有找到"));
});

test("格式化：头部写明日期范围、条数与关键词", async () => {
  await setupBaseDay();
  const query = "预算";
  const result = await store.queryHistory({ date: DATE, query, limit: 20 });
  const text = store.formatHistoryDigest(result, { date: DATE, query, limit: 20 });

  assert.ok(text.startsWith(`${DATE}（最近 1 天）`), `头部：${text.split("\n")[0]}`);
  assert.ok(text.includes("关键词「预算」"));
  assert.ok(text.includes("条消息"));
  assert.ok(text.includes("预算"));
});

test("格式化：超大量消息时总长不超过 8000 且保留最新消息与分页提示", async () => {
  await resetHistoryDir();
  const base = Date.UTC(2026, 10, 5, 0, 0, 0);
  const events: RawEvent[] = [];
  for (let index = 0; index < 200; index += 1) {
    const ts = new Date(base + index * 60_000).toISOString();
    const text = `第${index}条 ${"内容".repeat(1500)}`;
    events.push(
      message(ts, `web:${index % 5}`, index % 2 === 0 ? "user" : "assistant", text)
    );
  }
  events[199] = message(
    new Date(base + 199 * 60_000).toISOString(),
    "web:final",
    "assistant",
    `最新消息-MARK ${"内容".repeat(1500)}`
  );
  await writeDay(DATE, events);

  const result = await store.queryHistory({ date: DATE, limit: 50 });
  assert.equal(result.total, 200);
  assert.equal(result.messages.length, 50);
  assert.equal(result.hasMore, true);

  const text = store.formatHistoryDigest(result, { date: DATE, limit: 50 });
  assert.ok(
    text.length <= store.HISTORY_DIGEST_OUTPUT_MAX,
    `格式化长度 ${text.length} 应 <= ${store.HISTORY_DIGEST_OUTPUT_MAX}`
  );
  assert.equal(store.HISTORY_DIGEST_OUTPUT_MAX, 8000);
  assert.ok(text.includes("最新消息-MARK"), "应保留最新消息");
  assert.ok(text.includes("[分页]"), `应给出分页提示：${text.slice(-160)}`);
  assert.ok(text.includes("更早的还有"), "头部应说明还有更早的消息");

  const lines = text.split("\n");
  assert.ok(
    lines.slice(1).some((line) => line.includes("最新消息-MARK")),
    "最新消息应出现在正文行中"
  );
});

test("格式化：预算截断时「本页 N 条」与分页游标都指向实际显示的消息", async () => {
  await resetHistoryDir();
  const base = Date.UTC(2026, 10, 5, 0, 0, 0);
  const events: RawEvent[] = [];
  for (let index = 0; index < 60; index += 1) {
    const ts = new Date(base + index * 60_000).toISOString();
    events.push(
      message(
        ts,
        `web:${index % 3}`,
        index % 2 === 0 ? "user" : "assistant",
        `第${index}条 ${"正文".repeat(300)}`
      )
    );
  }
  await writeDay(DATE, events);

  const page1 = await store.queryHistory({ date: DATE, limit: 50 });
  assert.equal(page1.total, 60);
  assert.equal(page1.messages.length, 50);
  assert.equal(page1.hasMore, true);

  const text = store.formatHistoryDigest(page1, { date: DATE, limit: 50 });
  assert.ok(
    text.length <= store.HISTORY_DIGEST_OUTPUT_MAX,
    `格式化长度 ${text.length} 应 <= 8000`
  );

  // 头部「本页 X 条」= 实际显示条数，而不是已选条数 50
  const headerMatch = text.match(/本页 (\d+) 条/);
  assert.ok(headerMatch, `头部应有「本页 N 条」：${text.split("\n")[0]}`);
  const displayed = Number(headerMatch[1]);
  assert.ok(displayed > 0);
  assert.ok(displayed < 50, `实际显示 ${displayed} 条应明显小于已选的 50 条`);

  const bodyLines = text
    .split("\n")
    .filter((line) => /^\[\d{2}:\d{2}\]/.test(line));
  assert.equal(bodyLines.length, displayed, "正文行数应与头部「本页 N 条」一致");

  // 分页游标必须等于实际显示过的最早一条消息的 ts，
  // 而不是已选消息里最早的 nextBefore（否则被预算挤掉的更早消息永远翻不到）。
  const cursorMatch = text.match(/before=(\S+)/);
  assert.ok(cursorMatch, `应给出分页游标：${text.slice(-160)}`);
  const cursor = cursorMatch[1];
  const firstDisplayed = page1.messages[page1.messages.length - displayed];
  assert.equal(cursor, firstDisplayed.ts);
  assert.ok(page1.nextBefore !== undefined);
  assert.ok(
    Date.parse(cursor) > Date.parse(page1.nextBefore),
    "预算截断时游标应晚于 nextBefore，否则被预算挤掉的消息会被跳过"
  );
  assert.ok(
    cursor < page1.messages[page1.messages.length - 1].ts,
    "游标应严格早于最新一条消息"
  );

  // 用该游标翻第二页：非空，且包含第一页未返回的更早消息。
  const page2 = await store.queryHistory({ date: DATE, limit: 50, before: cursor });
  assert.ok(page2.messages.length > 0);
  assert.ok(page2.messages.every((digest) => digest.ts < cursor));
  const page1Ts = new Set(page1.messages.map((digest) => digest.ts));
  assert.ok(
    page2.messages.some((digest) => !page1Ts.has(digest.ts)),
    "第二页应包含第一页未返回的消息，证明被预算挤掉的消息没有被跳过"
  );
});

test("格式化：detail=full 大结果仍不超 8000 字符", async () => {
  await resetHistoryDir();
  const base = Date.UTC(2026, 10, 5, 0, 0, 0);
  const events: RawEvent[] = [];
  for (let index = 0; index < 120; index += 1) {
    const ts = new Date(base + index * 60_000).toISOString();
    events.push(
      message(ts, `web:${index % 3}`, "user", `第${index}条 ${"长".repeat(2500)}`)
    );
  }
  await writeDay(DATE, events);

  const result = await store.queryHistory({
    date: DATE,
    limit: 50,
    detail: "full"
  });
  const text = store.formatHistoryDigest(result, {
    date: DATE,
    limit: 50,
    detail: "full"
  });

  assert.ok(
    text.length <= store.HISTORY_DIGEST_OUTPUT_MAX,
    `格式化长度 ${text.length} 应 <= 8000`
  );
});

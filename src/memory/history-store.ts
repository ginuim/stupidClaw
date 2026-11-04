import fs from "node:fs/promises";
import path from "node:path";
import { extractAttachments } from "./attachment-store.js";
import { makeExcerpt, scoreHistoryText, tokenizeQuery } from "./history-search.js";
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
  /** 工具结果：可以是结构化对象，落盘前会被序列化并把图片换成路径引用 */
  result?: unknown;
  isError?: boolean;
  /** 本次工具结果落盘的图片附件路径（相对 .stupidClaw 根目录） */
  attachments?: string[];
  /** 落盘时是否因长度上限被截断 */
  truncated?: boolean;
  /** 读取时归集的工具调用名（tools 层用，不落盘） */
  toolCalls?: string[];
}

/** 单条工具结果写入 history 时的上限 */
export const HISTORY_TOOL_RESULT_MAX = 4000;
/** 单次工具参数写入 history 时的序列化上限 */
export const HISTORY_TOOL_ARGS_MAX = 2000;
/** 单条消息正文写入 history 时的上限 */
export const HISTORY_MESSAGE_TEXT_MAX = 20000;
/** query_history / formatHistoryDigest 单次返回给模型的字符上限 */
export const HISTORY_DIGEST_OUTPUT_MAX = 8000;

const DETAIL_LIMITS = { brief: 120, normal: 400, full: 2000 } as const;
export type HistoryDetail = keyof typeof DETAIL_LIMITS;

/** history 目录在调用时解析，便于测试先 chdir 到临时工作区再动态 import。 */
function getHistoryDir(): string {
  return resolveSafePath("history");
}

function getDateString(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function normalizeDateString(value: string | undefined): string {
  if (!value) {
    return getDateString(new Date());
  }
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new Error(`date 格式必须是 YYYY-MM-DD，收到：${value}`);
  }
  return trimmed;
}

function shiftDate(date: string, deltaDays: number): string {
  const [year, month, day] = date.split("-").map((part) => Number(part));
  const shifted = new Date(Date.UTC(year, month - 1, day));
  shifted.setUTCDate(shifted.getUTCDate() + deltaDays);
  return getDateString(shifted);
}

function clamp(value: number | undefined, min: number, max: number, fallback: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  return Math.max(min, Math.min(Math.floor(numeric), max));
}

function truncatedMarker(originalChars: number): string {
  return `\n…（已截断，原文 ${originalChars} 字）`;
}

/** 保留头部并追加截断标记，最终长度不超过 max。 */
function truncateStored(value: string, max: number): { value: string; truncated: boolean } {
  if (value.length <= max) {
    return { value, truncated: false };
  }
  const marker = truncatedMarker(value.length);
  const room = Math.max(0, max - marker.length);
  return { value: `${value.slice(0, room)}${marker}`, truncated: true };
}

/** 工具参数：能原样放下就保留对象；超限则换成带预览的截断对象，序列化后不超过 max。 */
function truncateArgs(
  args: Record<string, unknown> | undefined,
  max: number
): { args?: Record<string, unknown>; truncated: boolean } {
  if (!args) {
    return { args, truncated: false };
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(args) ?? "";
  } catch {
    serialized = String(args);
  }
  if (serialized.length <= max) {
    return { args, truncated: false };
  }

  const marker = truncatedMarker(serialized.length);
  let preview = `${serialized.slice(0, Math.max(0, max - marker.length - 40))}${marker}`;
  let wrapped: Record<string, unknown> = { _truncated: true, preview };
  // 逐步收缩，保证 JSON.stringify(wrapped) 不超过 max。
  for (let guard = 0; guard < 32; guard += 1) {
    const over = JSON.stringify(wrapped).length - max;
    if (over <= 0 || preview.length === 0) {
      break;
    }
    preview = preview.slice(0, Math.max(0, preview.length - over - 1));
    wrapped = { _truncated: true, preview };
  }
  return { args: wrapped, truncated: true };
}

/**
 * 写入前归一化事件：工具结果里的图片落到附件目录并换成路径引用，
 * 工具结果、工具参数、消息正文都有长度上限，防止 history 被单次输出撑爆。
 */
export function normalizeHistoryEvent(event: HistoryEvent): HistoryEvent {
  const normalized: HistoryEvent = { ...event };
  let truncated = false;

  if (normalized.type === "tool_result") {
    // 兼容旧格式：result 是 JSON 字符串时先还原成对象，图片 block 才能被识别。
    let resultValue: unknown = normalized.result;
    if (typeof resultValue === "string") {
      const trimmed = resultValue.trim();
      if (
        (trimmed.startsWith("{") || trimmed.startsWith("[")) &&
        trimmed.includes('"type":"image"')
      ) {
        try {
          resultValue = JSON.parse(trimmed);
        } catch {
          resultValue = normalized.result;
        }
      }
    }
    const extracted = extractAttachments(resultValue, normalized.ts);
    if (extracted.attachments.length > 0) {
      normalized.attachments = Array.from(
        new Set(extracted.attachments.map((attachment) => attachment.path))
      );
    }
    const serialized =
      typeof extracted.value === "string"
        ? extracted.value
        : JSON.stringify(extracted.value ?? null);
    const capped = truncateStored(serialized, HISTORY_TOOL_RESULT_MAX);
    normalized.result = capped.value;
    truncated = truncated || capped.truncated;
  }
  if (normalized.type === "tool_call") {
    const capped = truncateArgs(normalized.args, HISTORY_TOOL_ARGS_MAX);
    normalized.args = capped.args;
    truncated = truncated || capped.truncated;
  }
  if (normalized.type === "message" && typeof normalized.text === "string") {
    const capped = truncateStored(normalized.text, HISTORY_MESSAGE_TEXT_MAX);
    normalized.text = capped.value;
    truncated = truncated || capped.truncated;
  }

  if (event.truncated || truncated) {
    normalized.truncated = true;
  }
  return normalized;
}

async function ensureHistoryDir(): Promise<void> {
  await fs.mkdir(getHistoryDir(), { recursive: true });
}

export async function appendHistoryEvent(event: HistoryEvent): Promise<void> {
  await ensureHistoryDir();
  const filePath = path.resolve(getHistoryDir(), `${getDateString(new Date(event.ts))}.jsonl`);
  const line = `${JSON.stringify(normalizeHistoryEvent(event))}\n`;
  await fs.appendFile(filePath, line, "utf-8");
}

/**
 * 检查 history 目录是否为空（无任何 .jsonl 文件）
 * 用于首次对话检测
 */
export async function isHistoryEmpty(): Promise<boolean> {
  try {
    const entries = await fs.readdir(getHistoryDir());
    return !entries.some((entry) => entry.endsWith(".jsonl"));
  } catch {
    // 目录不存在也视为空
    return true;
  }
}

export interface DigestMessage {
  ts: string;
  chatId: string;
  role: HistoryRole;
  text: string;
  /** include 含 "tools" 时出现，形如 "query_history" / "!bash"（! 表示失败） */
  toolCalls?: string[];
  /** include 含 "tools" 时出现的图片附件路径引用 */
  attachments?: string[];
}

/** 查询要返回的层：默认只给用户与 AI 的问答对，工具明细需要显式加 "tools" */
export type HistoryLayer = "qa" | "tools";

export interface QueryHistoryInput {
  /** YYYY-MM-DD，默认今天（UTC 日期，与写入一致） */
  date?: string;
  /** 向前回溯天数（含 date），默认 1，最大 14 */
  days?: number;
  /** chatId 过滤，不传返回所有会话 */
  chatId?: string;
  /** 关键词，空格分隔；不传则按时间返回最近消息 */
  query?: string;
  /** 返回消息条数，默认 20，最大 50 */
  limit?: number;
  /** 单条正文上限：brief 120 / normal 400 / full 2000 */
  detail?: HistoryDetail;
  /** 分页游标：只返回 ts 早于该时间的消息 */
  before?: string;
  /** 返回哪些层，默认 ["qa"]：只给 user/assistant 问答对；加 "tools" 才附带工具名与图片路径 */
  include?: HistoryLayer[];
}

export interface QueryHistoryResult {
  messages: DigestMessage[];
  /** 命中消息总数（limit / 分页之前） */
  total: number;
  hasMore: boolean;
  /** 返回消息里最早一条的 ts，供下一页 before 使用 */
  nextBefore?: string;
  /** 实际扫描的日期，升序 */
  dates: string[];
}

interface Candidate {
  event: HistoryEvent;
  score: number;
  index: number;
}

function extractToolName(line: string): string {
  const match = line.match(/"tool":"((?:[^"\\]|\\.)+)"/);
  if (!match) {
    return "tool";
  }
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return match[1];
  }
}

/**
 * 读取某一天的 message 事件（以及可选的工具名）。
 * 大文件里绝大多数是巨大的 tool_result 行，未选 tools 层时用廉价子串判断直接跳过，
 * 避免对 63MB 单日文件做全量 JSON.parse。
 */
async function readDayEvents(date: string, includeTools: boolean): Promise<HistoryEvent[]> {
  const filePath = path.resolve(getHistoryDir(), `${date}.jsonl`);
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf-8");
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

  const events: HistoryEvent[] = [];
  let lastMessage: HistoryEvent | undefined;
  for (const line of raw.split("\n")) {
    if (!line) {
      continue;
    }
    if (includeTools && (line.includes('"type":"tool_call"') || line.includes('"type":"tool_result"'))) {
      if (lastMessage) {
        const tool = extractToolName(line);
        const isError = line.includes('"isError":true');
        const calls = (lastMessage.toolCalls = lastMessage.toolCalls ?? []);
        const last = calls[calls.length - 1];
        if (last === tool || last === `!${tool}`) {
          // tool_call 与 tool_result 是成对写入的两行，同一次调用只留一个名字；
          // 结果失败时把名字升级成 !tool，仍能看出成败。
          if (isError) {
            calls[calls.length - 1] = `!${tool}`;
          }
        } else {
          calls.push(`${isError ? "!" : ""}${tool}`);
        }
        if (line.includes('"type":"tool_result"') && line.includes('"attachments":[')) {
          const match = line.match(/"attachments":\[([^\]]*)\]/);
          if (match) {
            try {
              const paths = JSON.parse(`[${match[1]}]`) as unknown;
              if (Array.isArray(paths)) {
                const merged = new Set(
                  (lastMessage.attachments ?? []).filter((item): item is string => typeof item === "string")
                );
                for (const item of paths) {
                  if (typeof item === "string") {
                    merged.add(item);
                  }
                }
                if (merged.size > 0) {
                  lastMessage.attachments = [...merged];
                }
              }
            } catch {
              // 损坏的附件字段忽略即可
            }
          }
        }
      }
      continue;
    }
    if (!line.includes('"type":"message"')) {
      continue;
    }
    let event: HistoryEvent;
    try {
      event = JSON.parse(line) as HistoryEvent;
    } catch {
      continue;
    }
    if (event?.type !== "message" || typeof event.text !== "string") {
      continue;
    }
    if (event.role !== "user" && event.role !== "assistant") {
      continue;
    }
    events.push(event);
    lastMessage = event;
  }
  return events;
}

function sortByTimestampAsc(a: Candidate, b: Candidate): number {
  const left = Date.parse(a.event.ts);
  const right = Date.parse(b.event.ts);
  const safeLeft = Number.isFinite(left) ? left : 0;
  const safeRight = Number.isFinite(right) ? right : 0;
  return safeLeft - safeRight;
}

function formatClock(ts: string): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) {
    return "--:--";
  }
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

function normalizeLayers(value: HistoryLayer[] | undefined): HistoryLayer[] {
  const layers = Array.isArray(value)
    ? value.filter((layer): layer is HistoryLayer => layer === "qa" || layer === "tools")
    : [];
  // qa 是默认层；只有显式要 tools 才附带工具明细。
  return layers.includes("tools") ? ["qa", "tools"] : ["qa"];
}

/**
 * 查询历史对话并返回紧凑摘要。默认只返回 user/assistant 问答对，
 * 工具层需要显式 include: ["qa", "tools"]；绝不把工具原始输出带进结果。
 */
export async function queryHistory(input: QueryHistoryInput = {}): Promise<QueryHistoryResult> {
  const date = normalizeDateString(input.date);
  const days = clamp(input.days, 1, 14, 1);
  const limit = clamp(input.limit, 1, 50, 20);
  const detailLimit = DETAIL_LIMITS[input.detail ?? "normal"] ?? DETAIL_LIMITS.normal;
  const includeTools = normalizeLayers(input.include).includes("tools");
  const tokens = input.query ? tokenizeQuery(input.query) : [];
  const before = input.before;

  const dates: string[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    dates.push(shiftDate(date, -offset));
  }

  const events: HistoryEvent[] = [];
  for (const day of dates) {
    const dayEvents = await readDayEvents(day, includeTools);
    for (const event of dayEvents) {
      if (input.chatId && event.chatId !== input.chatId) {
        continue;
      }
      if (before && !(event.ts < before)) {
        continue;
      }
      events.push(event);
    }
  }

  let selected: Candidate[];
  let total: number;
  if (tokens.length > 0) {
    const scored: Candidate[] = [];
    for (const event of events) {
      const score = scoreHistoryText(event.text ?? "", tokens);
      if (score.score > 0) {
        scored.push({ event, score: score.score, index: score.index });
      }
    }
    scored.sort((a, b) => b.score - a.score || sortByTimestampAsc(b, a));
    total = scored.length;
    selected = scored.slice(0, limit);
    selected.sort(sortByTimestampAsc);
  } else {
    total = events.length;
    selected = events.slice(-limit).map((event) => ({ event, score: 0, index: -1 }));
  }

  const messages: DigestMessage[] = selected.map((candidate) => ({
    ts: candidate.event.ts,
    chatId: candidate.event.chatId,
    role: candidate.event.role,
    text: makeExcerpt(candidate.event.text ?? "", candidate.index, detailLimit),
    ...(candidate.event.toolCalls && candidate.event.toolCalls.length > 0
      ? { toolCalls: [...candidate.event.toolCalls] }
      : {}),
    ...(candidate.event.attachments && candidate.event.attachments.length > 0
      ? { attachments: [...candidate.event.attachments] }
      : {})
  }));

  const hasMore = total > messages.length;
  return {
    messages,
    total,
    hasMore,
    ...(hasMore && messages.length > 0 ? { nextBefore: messages[0].ts } : {}),
    dates
  };
}

function roleLabel(role: HistoryRole): string {
  return role === "user" ? "我" : "Claw";
}

function describeRange(date: string, days: number): string {
  if (days <= 1) {
    return `${date}（最近 1 天）`;
  }
  return `${shiftDate(date, -(days - 1))} ~ ${date}（最近 ${days} 天）`;
}

/**
 * 把查询结果格式化成紧凑文本：固定头部统计 + 每条一行（含时间/会话/角色/摘录），
 * 有分页游标与截断提示。总长度保证不超过 HISTORY_DIGEST_OUTPUT_MAX。
 */
export function formatHistoryDigest(
  result: QueryHistoryResult,
  input: QueryHistoryInput = {}
): string {
  const date = normalizeDateString(input.date);
  const days = clamp(input.days, 1, 14, 1);
  const query = (input.query ?? "").trim();
  const range = describeRange(date, days);
  const where = `${range}${query ? ` · 关键词「${query}」` : ""}`;

  if (result.messages.length === 0) {
    return `${where} 没有找到${query ? "匹配" : ""}对话。`;
  }

  const max = HISTORY_DIGEST_OUTPUT_MAX;
  const shown = result.messages.length;

  const messageLine = (message: DigestMessage): string => {
    const tools = message.toolCalls?.length ? `[工具: ${message.toolCalls.join(", ")}]` : "";
    const attachments = message.attachments?.length
      ? `[图片: ${message.attachments.join(", ")}]`
      : "";
    return `[${formatClock(message.ts)}] ${message.chatId} ${roleLabel(message.role)}: ${message.text}${tools}${attachments}`;
  };

  // 从最新一条往前累加，放不下就停：宁可少给，也要保证最新上下文可控。
  // 头部/分页尾部的实际长度在选完消息后才知道，这里先按保守值预留。
  const headerReserve = 220;
  const footerReserve = 220;
  const bodyBudget = max - headerReserve - footerReserve;
  const keptMessages: DigestMessage[] = [];
  let used = 0;
  for (let i = result.messages.length - 1; i >= 0; i -= 1) {
    const line = messageLine(result.messages[i]);
    if (used + line.length + 1 > bodyBudget && keptMessages.length > 0) {
      break;
    }
    keptMessages.unshift(result.messages[i]);
    used += line.length + 1;
  }
  if (keptMessages.length === 0) {
    keptMessages.push(result.messages[result.messages.length - 1]);
  }
  const kept = keptMessages.map(messageLine);

  const displayed = keptMessages.length;
  const remaining = Math.max(0, result.total - displayed);
  const headerStats =
    remaining > 0
      ? `（本页 ${displayed} 条，更早的还有 ${remaining} 条）`
      : `（本页 ${displayed} 条）`;
  const header = `${where} · ${result.total} 条消息${headerStats}`;

  const footers: string[] = [];
  if (remaining > 0) {
    // 游标必须指向「实际显示过的最早一条」：预算截断时若沿用 nextBefore（已选消息里
    // 最早的那条），被预算挤掉的那些更早消息就再也翻不回来了。
    const cursor = keptMessages[0]?.ts ?? result.nextBefore ?? "";
    footers.push(
      `[分页] 还有更早的 ${remaining} 条：再调 query_history，before=${cursor}`
    );
  }
  if (displayed < shown) {
    footers.push(
      `[提示] 结果已按 ${max} 字上限截断，用 query 关键词、更小 limit 或 before 游标缩小范围。`
    );
  }

  let text = [header, ...kept, ...footers].join("\n");
  if (text.length > max) {
    // 极端情况（单条摘录就超预算）：硬切，但保证不超上限。
    const safeBudget = max - 1;
    if (displayed < shown) {
      // 优先保留头部与最新一条的片段
      const latest = kept[kept.length - 1] ?? "";
      const room = Math.max(0, safeBudget - header.length - 1);
      text = `${header}\n${latest.slice(0, room)}…`;
    } else {
      text = `${text.slice(0, safeBudget)}…`;
    }
    if (text.length > max) {
      text = text.slice(0, max);
    }
  }
  return text;
}

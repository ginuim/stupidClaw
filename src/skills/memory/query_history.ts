import { Type } from "@earendil-works/pi-schema";
import {
  formatHistoryDigest,
  queryHistory,
  type HistoryDetail,
  type HistoryLayer,
  type QueryHistoryInput
} from "../../memory/history-store.js";
import type { SkillDefinition } from "../contracts.js";

interface QueryHistoryParams {
  date?: string;
  days?: number;
  chatId?: string;
  query?: string;
  limit?: number;
  detail?: HistoryDetail;
  before?: string;
  include?: HistoryLayer[];
}

function toInput(params: QueryHistoryParams): QueryHistoryInput {
  const input: QueryHistoryInput = {};
  if (typeof params.date === "string" && params.date.trim()) {
    input.date = params.date.trim();
  }
  if (typeof params.days === "number") {
    input.days = params.days;
  }
  if (typeof params.chatId === "string" && params.chatId.trim()) {
    input.chatId = params.chatId.trim();
  }
  if (typeof params.query === "string" && params.query.trim()) {
    input.query = params.query.trim();
  }
  if (typeof params.limit === "number") {
    input.limit = params.limit;
  }
  if (params.detail === "brief" || params.detail === "normal" || params.detail === "full") {
    input.detail = params.detail;
  }
  if (typeof params.before === "string" && params.before.trim()) {
    input.before = params.before.trim();
  }
  if (Array.isArray(params.include)) {
    input.include = params.include.filter(
      (layer): layer is HistoryLayer => layer === "qa" || layer === "tools"
    );
  }
  return input;
}

export function createQueryHistorySkill(): SkillDefinition {
  return {
    name: "query_history",
    description: "按日期/关键词检索历史对话，返回正文摘要（不含工具原始输出）",
    exposure: "on_demand",
    tool: {
      name: "query_history",
      label: "Query History",
      description:
        "Search past conversations by date and keyword. Returns a compact digest of user/assistant messages only " +
        "(no raw tool output), with a hard 8000-character budget. When the user asks what was discussed before, " +
        "pass query keywords; for a whole-day overview keep limit between 20 and 50. " +
        "Tool details are a separate layer: only pass include=[\"qa\",\"tools\"] when tool names or image paths matter. " +
        "If the result says it was truncated, narrow the range with query, a smaller limit, or the before cursor.",
      parameters: Type.Object({
        date: Type.Optional(
          Type.String({
            description: "日期，格式 YYYY-MM-DD。默认今天。"
          })
        ),
        days: Type.Optional(
          Type.Number({
            description: "向前回溯天数（含 date），默认 1，最大 14。配合 query 检索最近几天时用。"
          })
        ),
        chatId: Type.Optional(
          Type.String({
            description: "可选 chatId 过滤，默认返回所有会话。"
          })
        ),
        query: Type.Optional(
          Type.String({
            description: "关键词，空格分隔。不传则按时间返回最近消息；问「之前聊过什么」时先传关键词。"
          })
        ),
        limit: Type.Optional(
          Type.Number({
            description: "最多返回多少条消息，默认 20，最大 50。"
          })
        ),
        detail: Type.Optional(
          Type.Union([Type.Literal("brief"), Type.Literal("normal"), Type.Literal("full")], {
            description: "单条摘要长度：brief 120 / normal 400 / full 2000 字，默认 normal。"
          })
        ),
        before: Type.Optional(
          Type.String({
            description: "分页游标：上一页结果里给出的 nextBefore 时间戳，用于继续往前翻。"
          })
        ),
        include: Type.Optional(
          Type.Array(
            Type.Union([Type.Literal("qa"), Type.Literal("tools")]),
            {
              description:
                "返回哪些层，默认 [\"qa\"]，只给用户与 AI 的问答对；加 \"tools\" 才附带工具调用名与图片路径。永不返回工具原始输出。"
            }
          )
        )
      }),
      execute: async (_toolCallId, rawParams) => {
        const input = toInput((rawParams ?? {}) as QueryHistoryParams);
        const result = await queryHistory(input);
        return {
          content: [
            {
              type: "text",
              text: formatHistoryDigest(result, input)
            }
          ],
          details: {
            total: result.total,
            shown: result.messages.length,
            hasMore: result.hasMore,
            dates: result.dates
          }
        };
      }
    }
  };
}

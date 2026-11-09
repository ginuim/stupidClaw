import { Type } from "@earendil-works/pi-schema";
import type { SkillDefinition } from "../contracts.js";

export function createSkipChatSkill(): SkillDefinition {
  return {
    name: "skip_chat",
    description:
      "在 Cron 主动唤醒场景下，如果你觉得现在没什么可聊的、用户可能在忙、或者实在找不到话题，调用此工具跳过本次主动聊天。这会极大增加拟真度——真人不会每天准点找你聊天。",
    exposure: "on_demand",
    tool: {
      name: "skip_chat",
      label: "Skip Chat",
      description: "Skip the current proactive chat session",
      parameters: Type.Object({
        reason: Type.Optional(
          Type.String({
            description: "跳过原因，如'用户这个时间点通常在开会'"
          })
        )
      }),
      execute: async (_toolCallId, rawParams) => {
        const params = rawParams as { reason?: string };
        const reasonText = params.reason?.trim() || "无特别原因";
        return {
          content: [
            {
              type: "text" as const,
              text: `[SKIP_CHAT] 本次主动聊天已跳过。原因：${reasonText}`
            }
          ],
          details: {}
        };
      }
    }
  };
}

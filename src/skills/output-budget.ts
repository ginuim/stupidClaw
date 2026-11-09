import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { TSchema } from "@earendil-works/pi-schema";

/**
 * 所有 skill 工具结果的统一长度上限。
 * 单个工具无论返回什么，都不能把模型上下文打爆；真正的信息筛选交给工具自己
 * （例如 query_history 的输出预算是 8000 字），这里只是最后一道兜底。
 */
export const SKILL_OUTPUT_MAX_CHARS = 12000;

export function truncateToolText(
  text: string,
  maxChars: number = SKILL_OUTPUT_MAX_CHARS
): { text: string; truncated: boolean; originalChars: number } {
  const originalChars = text.length;
  const limit = Math.max(1, Math.floor(maxChars));
  if (originalChars <= limit) {
    return { text, truncated: false, originalChars };
  }

  const marker = `\n\n…（工具结果已截断：原 ${originalChars} 字，上限 ${limit} 字。请缩小查询范围后重试）`;
  if (limit <= marker.length + 1) {
    return { text: text.slice(0, limit), truncated: true, originalChars };
  }

  const room = limit - marker.length;
  let head = text.slice(0, room);
  const lastNewline = head.lastIndexOf("\n");
  // 尽量在行边界切，但不为了对齐换行把内容砍得太狠。
  if (lastNewline >= Math.floor(room * 0.5)) {
    head = head.slice(0, lastNewline);
  }
  return { text: `${head}${marker}`, truncated: true, originalChars };
}

type ToolContent = TextContent | ImageContent;

function isTextBlock(block: ToolContent): block is TextContent {
  return block.type === "text";
}

/**
 * 给任意 ToolDefinition 套上输出预算：结果里的 text 总长超过 maxChars 时，
 * 保留头部、在行边界截断并追加提示；图片等非文本块原样保留。
 */
export function withOutputBudget<TParams extends TSchema, TDetails = unknown>(
  tool: ToolDefinition<TParams, TDetails>,
  maxChars: number = SKILL_OUTPUT_MAX_CHARS
): ToolDefinition<TParams, TDetails> {
  return {
    ...tool,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const result = await tool.execute(toolCallId, params, signal, onUpdate, ctx);
      const content: ToolContent[] = Array.isArray(result.content) ? result.content : [];
      const textBlocks = content.filter(isTextBlock);
      const total = textBlocks.reduce((sum, block) => sum + block.text.length, 0);
      if (total <= maxChars) {
        return result;
      }

      const combined = textBlocks.map((block) => block.text).join("\n");
      const cut = truncateToolText(combined, maxChars);

      let inserted = false;
      const nextContent: ToolContent[] = [];
      for (const block of content) {
        if (isTextBlock(block)) {
          if (!inserted) {
            nextContent.push({ type: "text", text: cut.text });
            inserted = true;
          }
          continue;
        }
        nextContent.push(block);
      }

      const sourceDetails: unknown = result.details;
      const details =
        sourceDetails && typeof sourceDetails === "object" && !Array.isArray(sourceDetails)
          ? { ...(sourceDetails as Record<string, unknown>), truncated: true }
          : { truncated: true };

      return {
        ...result,
        content: nextContent,
        details: details as unknown as TDetails
      };
    }
  };
}

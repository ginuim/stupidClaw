/**
 * 跨渠道统一会话。
 *
 * 每个 chatId 原本对应一个独立的 pi 会话：Telegram、网页任务台、IM 各聊各的。
 * 现在默认把这些渠道映射到同一个「共享上下文键」，让同一个用户在哪个渠道说话，
 * 另一个渠道都记得；history 仍按真实 chatId 记录，任务台分组也不受影响。
 *
 * STUPID_SHARED_CONTEXT 取值：
 * - 未设置 / `1` / `true` / `on`：使用默认共享键 `owner`
 * - `0` / `off` / `false` / `no`：关闭，恢复每个 chatId 独立会话
 * - 其他字符串：自定义共享键（例如 `tao`）
 */
export const DEFAULT_SHARED_CONTEXT_KEY = "owner";

const DISABLED_VALUES = new Set(["0", "off", "false", "no", "disabled"]);
const DEFAULT_VALUES = new Set(["1", "true", "on", "yes"]);

/** 解析环境变量，返回共享上下文键；返回 undefined 表示关闭共享、按 chatId 隔离。 */
export function resolveSharedContextKey(
  env: Record<string, string | undefined> = process.env
): string | undefined {
  const raw = (env.STUPID_SHARED_CONTEXT ?? "").trim();
  if (!raw) {
    return DEFAULT_SHARED_CONTEXT_KEY;
  }
  const lower = raw.toLowerCase();
  if (DISABLED_VALUES.has(lower)) {
    return undefined;
  }
  if (DEFAULT_VALUES.has(lower)) {
    return DEFAULT_SHARED_CONTEXT_KEY;
  }
  return raw;
}

/**
 * 计算 pi 会话缓存键：显式 contextKey 优先，其次环境变量里的共享键，
 * 都没有时才退回真实 chatId（旧行为）。
 */
export function resolveSessionKey(
  chatId: string,
  contextKey?: string,
  env: Record<string, string | undefined> = process.env
): string {
  const explicit = contextKey?.trim();
  if (explicit) {
    return explicit;
  }
  return resolveSharedContextKey(env) ?? chatId;
}

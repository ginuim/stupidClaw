import { appendHistoryEvent } from "./memory/history-store.js";
import { sendMessage } from "./transport/polling.js";
import { readCronJobs, writeCronJobs, type CronJob } from "./cron/jobs-store.js";

export interface CronExecutor {
  runSkill: (
    skillName: string,
    args: Record<string, unknown>
  ) => Promise<{ ok: boolean; output: string }>;
  runPrompt: (
    sessionKey: string,
    prompt: string
  ) => Promise<{ ok: boolean; output: string }>;
}

function parseNumericValue(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    return null;
  }
  return value;
}

function matchField(rawField: string, value: number, min: number, max: number): boolean {
  const field = rawField.trim();
  if (!field) {
    return false;
  }
  if (field === "*") {
    return true;
  }

  const segments = field.split(",");
  for (const segmentRaw of segments) {
    const segment = segmentRaw.trim();
    if (!segment) {
      return false;
    }
    if (segment === "*") {
      return true;
    }

    if (segment.startsWith("*/")) {
      const step = parseNumericValue(segment.slice(2), 1, max);
      if (!step) {
        return false;
      }
      if ((value - min) % step === 0) {
        return true;
      }
      continue;
    }

    if (segment.includes("-")) {
      const [startRaw, endRaw] = segment.split("-");
      if (endRaw === undefined) {
        return false;
      }
      const start = parseNumericValue(startRaw, min, max);
      const end = parseNumericValue(endRaw, min, max);
      if (start === null || end === null || start > end) {
        return false;
      }
      if (value >= start && value <= end) {
        return true;
      }
      continue;
    }

    const exact = parseNumericValue(segment, min, max);
    if (exact === null) {
      return false;
    }
    if (value === exact) {
      return true;
    }
  }

  return false;
}

export function isCronExprMatch(cronExpr: string, now: Date): boolean {
  const parts = cronExpr
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);

  if (parts.length !== 5) {
    return false;
  }

  const [minuteExpr, hourExpr, dayExpr, monthExpr, weekExpr] = parts;
  const minute = now.getMinutes();
  const hour = now.getHours();
  const day = now.getDate();
  const month = now.getMonth() + 1;
  const week = now.getDay();

  return (
    matchField(minuteExpr, minute, 0, 59) &&
    matchField(hourExpr, hour, 0, 23) &&
    matchField(dayExpr, day, 1, 31) &&
    matchField(monthExpr, month, 1, 12) &&
    matchField(weekExpr, week, 0, 6)
  );
}

function formatMinuteKey(now: Date): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const hour = String(now.getHours()).padStart(2, "0");
  const minute = String(now.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day} ${hour}:${minute}`;
}

function wasTriggeredInMinute(job: CronJob, minuteKey: string): boolean {
  if (!job.lastTriggeredAt) {
    return false;
  }
  const parsed = new Date(job.lastTriggeredAt);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }
  return formatMinuteKey(parsed) === minuteKey;
}

function buildCronPrompt(job: CronJob): string {
  const now = new Date();
  const weekDays = ["日", "一", "二", "三", "四", "五", "六"];
  const timeStr = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 星期${weekDays[now.getDay()]} ${now.getHours().toString().padStart(2, "0")}:${now.getMinutes().toString().padStart(2, "0")}`;

  const lines: string[] = [
    `[系统时间注入：现在是 ${timeStr}]`,
    "",
    "你被定时任务唤醒了。这不是用户主动找你聊天，而是你的「内心闹钟」响了。",
    "你现在需要决定：要不要主动找用户聊点什么？",
    "",
    `任务要求：${job.task.requirement}`,
  ];

  if (job.task.skillNames.length > 0) {
    lines.push(`可用技能：${job.task.skillNames.join("、")}`);
  }

  if (job.task.prompt?.trim()) {
    lines.push(`补充说明：${job.task.prompt.trim()}`);
  }

  lines.push(
    "",
    "## 行动指南",
    "1. 结合用户的 profile（长期记忆）思考用户现在可能在干嘛。",
    "2. 如果你有 web_search 技能，可以搜一下最近有什么瓜、热点新闻、科技圈的破事，找个话茬。",
    "3. 如果觉得现在确实没啥可聊的，或者用户大概率在忙，直接调用 skip_chat 工具跳过。真人不会每天准点像打卡一样找你聊天，偶尔跳过反而更真实。",
    "4. 如果决定发消息，记住：",
    "   - 像微信发消息一样，一句话搞定",
    "   - 禁止使用任何模板前缀（如「定时任务」「早安问候」）",
    "   - 禁止列表、分段、Emoji 堆砌",
    "   - 带上你的性格：可以吐槽、损人、关心但嘴硬",
    "   - 参考人话示例：「熬过周一了没？刚看到说马斯克又搞什么幺蛾子了，真能折腾。你晚上吃啥？」",
    "   - 反面教材（绝对禁止）：「【下班提醒】叮！17:52啦，今天周一辛苦啦~ 给你播报一下今天的新闻...」",
  );

  return lines.join("\n");
}

async function triggerJob(
  job: CronJob,
  token: string,
  executor: CronExecutor
): Promise<{ output: string; isError: boolean; skipped?: boolean }> {
  // Mode 1：toolName 直接执行工具
  if (job.task.toolName) {
    const execution = await executor.runSkill(job.task.toolName, job.task.toolArgs ?? {});
    const title = `【定时任务】${job.name}`;
    const output = execution.ok
      ? `${title}\n执行成功\n${execution.output}`
      : `${title}\n执行失败\n${execution.output}`;

    await sendMessage(token, job.targetChatId, output);

    return {
      output,
      isError: !execution.ok
    };
  }

  // Mode 2：LLM 生成模式
  const execution = await executor.runPrompt(
    job.sessionKey ?? job.targetChatId,
    buildCronPrompt(job)
  );

  // 检测是否跳过
  if (!execution.output || execution.output.includes("[SKIP_CHAT]")) {
    console.log(`[cron] job "${job.name}" 选择跳过本次主动聊天`);
    return {
      output: "[SKIP_CHAT]",
      isError: false,
      skipped: true
    };
  }

  // 正常发送消息给用户（不带定时任务前缀，更自然）
  await sendMessage(token, job.targetChatId, execution.output);

  return {
    output: execution.output,
    isError: !execution.ok
  };
}

async function tick(token: string, executor: CronExecutor): Promise<void> {
  const now = new Date();
  const minuteKey = formatMinuteKey(now);
  const jobs = await readCronJobs();

  for (const job of jobs) {
    if (!job.enabled) {
      continue;
    }
    if (!isCronExprMatch(job.cronExpr, now)) {
      continue;
    }
    if (wasTriggeredInMinute(job, minuteKey)) {
      continue;
    }

    const cronTool = job.task.toolName ?? "cron_prompt";
    const cronArgs = job.task.toolName
      ? { requirement: job.task.requirement, toolName: job.task.toolName, toolArgs: job.task.toolArgs }
      : { requirement: job.task.requirement, skillNames: job.task.skillNames, prompt: job.task.prompt, sessionKey: job.sessionKey ?? job.targetChatId };

    // 先写 lastTriggeredAt，防止 LLM 调用耗时超过 tick 间隔（15s）时被重复触发
    job.lastTriggeredAt = new Date().toISOString();
    await writeCronJobs(jobs);

    const ts = new Date().toISOString();
    await appendHistoryEvent({
      ts,
      chatId: job.targetChatId,
      role: "assistant",
      type: "tool_call",
      tool: cronTool,
      args: cronArgs
    });

    try {
      const result = await triggerJob(job, token, executor);

      // 如果跳过，只记录 tool_result，不记录 message
      if (result.skipped) {
        await appendHistoryEvent({
          ts: new Date().toISOString(),
          chatId: job.targetChatId,
          role: "assistant",
          type: "tool_result",
          tool: cronTool,
          result: "[SKIP_CHAT] 本次定时任务跳过",
          isError: false
        });
        console.log(`[cron] skipped job=${job.id} name="${job.name}"`);
      } else {
        await appendHistoryEvent({
          ts: new Date().toISOString(),
          chatId: job.targetChatId,
          role: "assistant",
          type: "tool_result",
          tool: cronTool,
          result: result.output,
          isError: result.isError
        });
        await appendHistoryEvent({
          ts: new Date().toISOString(),
          chatId: job.targetChatId,
          role: "assistant",
          type: "message",
          text: result.output
        });
        console.log(`[cron] triggered job=${job.id} name="${job.name}"`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const output = `【定时任务】${job.name}\n执行失败\n${message}`;
      await appendHistoryEvent({
        ts: new Date().toISOString(),
        chatId: job.targetChatId,
        role: "assistant",
        type: "tool_result",
        tool: cronTool,
        result: output,
        isError: true
      });
      await appendHistoryEvent({
        ts: new Date().toISOString(),
        chatId: job.targetChatId,
        role: "assistant",
        type: "message",
        text: output
      });
      await sendMessage(token, job.targetChatId, output).catch(() => undefined);
      console.error(`[cron] job failed id=${job.id}: ${message}`);
    }

  }
}

export function startCronScheduler(token: string, executor: CronExecutor): void {
  const intervalMs = 15_000;
  void tick(token, executor).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[cron] first tick failed: ${message}`);
  });

  setInterval(() => {
    void tick(token, executor).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[cron] tick failed: ${message}`);
    });
  }, intervalMs);
}

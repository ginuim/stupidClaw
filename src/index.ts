#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { startCronScheduler } from "./cron.js";
import { startProviderDiscovery } from "./provider-discovery.js";
import { chat } from "./engine.js";
import { isHistoryEmpty } from "./memory/history-store.js";
import {
  ensureWorkspaceDirs,
  getStupidClawRootPath,
  resolveSafePath
} from "./memory/workspace-path.js";
import { createSkillRegistry } from "./skills/registry.js";
import { startTransport } from "./transport/index.js";
import { reportImProgress } from "./transport/progress.js";
import { TaskBoard } from "./tasks/task-board.js";
import { startTaskServer } from "./tasks/server.js";

// 解析命令行参数，支持 --config 指定 .env 路径
const args = process.argv.slice(2);

// --- init 子命令 ---
if (args[0] === "init") {
  const { runInit } = await import("./init.js");
  await runInit(process.cwd());
  process.exit(0);
}

const configIdx = args.indexOf("--config");
// --no-env-file: 桌面版通过环境变量注入配置，跳过 .env 文件读取
const noEnvFile = args.includes("--no-env-file");
const configPath =
  configIdx > -1 && args[configIdx + 1]
    ? path.resolve(process.cwd(), args[configIdx + 1])
    : path.resolve(process.cwd(), ".env");

// 显式加载指定的 .env 文件
if (noEnvFile) {
  // 桌面版：环境变量已由 Tauri 注入，无需读取 .env
} else if (fs.existsSync(configPath)) {
  dotenv.config({ path: configPath, quiet: true });
} else if (configIdx > -1) {
  // 如果用户指定了但不存在，报错
  console.error(`[error] 配置文件未找到: ${configPath}`);
  process.exit(1);
} else {
  // 如果默认的 .env 也不存在，给个友好提示，而不是直接崩掉（或者等后面报 Missing Token）
  console.warn(`[warn] 未检测到 .env 配置文件，程序可能无法正常工作。`);
  console.warn(`[hint] 运行以下命令初始化配置，然后填写必要的 Token 和 API Key：`);
  console.warn(`[hint]   npx stupid-claw init`);
}

// 数据目录可由 STUPID_DATA_DIR 指定，锁文件也随之落在各自的数据目录里，
// 因此多实例可以共用同一份代码、各自独立跑。
function getLockFilePath(): string {
  return path.resolve(getStupidClawRootPath(), "polling.lock");
}

function readLockPid(lockFile: string): number | null {
  try {
    const pid = Number(fs.readFileSync(lockFile, "utf-8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM 说明进程存在，只是没权限给它发信号
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function acquireSingleInstanceLock(): void {
  fs.mkdirSync(getStupidClawRootPath(), { recursive: true });
  const lockFile = getLockFilePath();

  // 先尝试一次；EEXIST 时看持有者是否还活着，已死（kill -9 / 断电 / pm2 强杀）
  // 就当作残留锁清掉重试，避免崩溃后永远起不来。
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockFile, "wx");
      fs.writeFileSync(fd, String(process.pid));
      fs.closeSync(fd);
      return;
    } catch (error) {
      const code =
        typeof error === "object" && error && "code" in error
          ? String((error as { code?: string }).code)
          : "";
      if (code !== "EEXIST") {
        throw error;
      }

      const holder = readLockPid(lockFile);
      if (holder !== null && isProcessAlive(holder)) {
        throw new Error(
          `Another polling instance is already running (pid ${holder}, lock file: ${lockFile})`
        );
      }

      console.warn(
        `[warn] 清理残留的单实例锁（pid ${holder ?? "unknown"} 已不存在）: ${lockFile}`
      );
      try {
        fs.unlinkSync(lockFile);
      } catch {
        // 别人刚好一起清掉了，忽略
      }
    }
  }

  throw new Error(`无法获取单实例锁（lock file: ${lockFile}）`);
}

function releaseSingleInstanceLock(): void {
  const lockFile = getLockFilePath();
  if (fs.existsSync(lockFile)) {
    fs.unlinkSync(lockFile);
  }
}

function registerShutdownHooks(): void {
  const cleanupAndExit = (signal: string) => {
    try {
      releaseSingleInstanceLock();
    } finally {
      process.exit(signal === "SIGINT" ? 130 : 143);
    }
  };
  process.on("SIGINT", () => cleanupAndExit("SIGINT"));
  process.on("SIGTERM", () => cleanupAndExit("SIGTERM"));
  process.on("exit", () => {
    releaseSingleInstanceLock();
  });
}

function toTextOutput(result: unknown): string {
  if (!result || typeof result !== "object") {
    return JSON.stringify(result ?? null);
  }

  const payload = result as {
    content?: Array<{ type?: string; text?: unknown }>;
  };
  const textParts = Array.isArray(payload.content)
    ? payload.content
        .filter((item) => item && item.type === "text")
        .map((item) => (typeof item.text === "string" ? item.text : ""))
        .filter((item) => item.length > 0)
    : [];

  if (textParts.length > 0) {
    return textParts.join("\n");
  }

  try {
    return JSON.stringify(result, null, 2);
  } catch {
    return "执行完成，但结果无法序列化。";
  }
}

async function main(): Promise<void> {
  if (args[0] === "relay-user") {
    const { runRelayUserCommand } = await import("./tasks/relay-users.js");
    await runRelayUserCommand(args.slice(1));
    return;
  }
  if (args[0] === "relay") {
    const { startRemoteRelay } = await import("./tasks/remote-relay.js");
    const port = Number(process.env.STUPID_RELAY_PORT || "8790");
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("信令端口无效");
    await startRemoteRelay({ token: process.env.STUPID_TASK_TOKEN || "", port,
      instances: process.env.STUPID_RELAY_INSTANCES ? JSON.parse(process.env.STUPID_RELAY_INSTANCES) : undefined,
      usersFile: process.env.STUPID_RELAY_USERS_FILE,
      username: process.env.STUPID_RELAY_USERNAME || "", password: process.env.STUPID_RELAY_PASSWORD || "",
      host: process.env.STUPID_RELAY_HOST || "127.0.0.1",
      iceServers: JSON.parse(process.env.STUPID_ICE_SERVERS || "[]") });
    console.log(`[relay] 信令服务已监听 ${port}`);
    return;
  }

  acquireSingleInstanceLock();
  ensureWorkspaceDirs();
  registerShutdownHooks();

  let board: TaskBoard | undefined;
  if (process.env.STUPID_TASK_TOKEN) {
    const host = process.env.STUPID_TASK_HOST || "127.0.0.1";
    const port = Number(process.env.STUPID_TASK_PORT || "8788");
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("STUPID_TASK_PORT 必须是 1 到 65535 的端口号。");
    }
    board = new TaskBoard(resolveSafePath("tasks"), resolveSafePath("workspace"), chat);
    await startTaskServer(board, { host, port, token: process.env.STUPID_TASK_TOKEN });
    startProviderDiscovery();
    if (process.env.STUPID_RELAY_URL) {
      const { startRemoteHost } = await import("./tasks/remote-host.js");
      startRemoteHost({ url: process.env.STUPID_RELAY_URL, token: process.env.STUPID_TASK_TOKEN,
        localUrl: `http://${host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "[::1]" : host}:${port}`, board });
    }
    console.log(`[boot] 任务台已监听 ${host}:${port}，打开主机地址的 /tasks`);
  }
  const progressMode = process.env.STUPID_IM_PROGRESS ?? "milestones";

  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.warn("[warn] TELEGRAM_BOT_TOKEN 未配置，Telegram 轮询和定时任务不会启动。");
  }

  const skillRegistry = createSkillRegistry();
  const skillMap = new Map(skillRegistry.all.map((skill) => [skill.name, skill]));

  if (token) {
    startCronScheduler(token, {
    runSkill: async (skillName, args) => {
      if (!skillName.trim()) {
        return {
          ok: false,
          output: "任务配置错误：toolName 不能为空。"
        };
      }
      const skill = skillMap.get(skillName);
      if (!skill) {
        return {
          ok: false,
          output: `未知技能：${skillName}。请先用 manage_cron_jobs 删除或修正任务。`
        };
      }
      try {
        const result = await skill.tool.execute(
          "cron",
          args,
          undefined,
          undefined,
          {} as never
        );
        return {
          ok: true,
          output: toTextOutput(result)
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          output: message
        };
      }
    },
    runPrompt: async (sessionKey, prompt) => {
      const text = prompt.trim();
      if (!text) {
        return {
          ok: false,
          output: "任务配置错误：prompt 不能为空。"
        };
      }
      try {
        const result = await chat({
          chatId: sessionKey,
          text,
          // 定时任务按目标会话隔离，不并入跨渠道共享上下文
          contextKey: sessionKey
        });
        return {
          ok: true,
          output: result.replyText
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          output: message
        };
      }
    }
    });
  }

  await startTransport(token, async (message) => {
    const progress = reportImProgress(message, progressMode);
    let status = "处理失败。";
    message.sendChatAction().catch(() => {});
    const typingInterval = setInterval(() => {
      message.sendChatAction().catch(() => {});
    }, 4000);

    try {
      // 首次对话检测：如果 history 目录为空，注入打招呼上下文
      const empty = await isHistoryEmpty();
      let text = message.text;
      if (empty) {
        text = [
          "[系统提示] 这是你第一次见到这个用户，你们之前完全没有聊过天。",
          "请在回应用户消息的同时，自然地打个招呼，像真人加了新好友收到第一条消息一样。",
          "可以顺便了解一下对方，但别搞得像客服问卷，保持你的性格。",
          "",
          "用户说：" + message.text,
        ].join("\n");
      }

      const input = {
        chatId: message.chatId,
        text,  // 使用可能被修改过的 text
        onProgress: progress?.update
      };
      if (board) {
        const task = await board.submit(message.text, { im: input }).completion;
        status = task.status === "cancelled" ? "任务已取消。" : status;
        await message.reply(task.result ?? task.error ?? status);
        if (task.status === "completed") status = "处理完成。";
      } else {
        const result = await chat(input);
        await message.reply(result.replyText);
        status = "处理完成。";
      }
      const updateIdText = message.updateId === undefined ? "-" : String(message.updateId);
      console.log(
        `[ok] chatId=${message.chatId} updateId=${updateIdText} text="${message.text}"`
      );
    } finally {
      clearInterval(typingInterval);
      progress?.finish(status);
    }
  }, async (chatId, send) => {
    // 首次连接打招呼
    try {
      const empty = await isHistoryEmpty();
      if (!empty) return;  // history 目录不为空，不打招呼

      const greetingPrompt = [
        "[系统指令] 这是你第一次见到这个用户，你们之前完全没有聊过天。",
        "请主动打个招呼，像真人加了新好友一样，随意聊几句。",
        "可以顺便问问对方是做什么的、平时喜欢干嘛之类的，但不要像客服问卷调查一样一次问一堆问题。",
        "记住你的人设，保持你的性格，一两句话就够了。",
      ].join("\n");

      const result = await chat({ chatId, text: greetingPrompt });
      if (result.replyText) {
        send(result.replyText);
      }
    } catch (err) {
      console.error("[stupidIM] greeting failed:", err);
      // 打招呼失败不影响正常功能
    }
  });
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[fatal] ${message}`);
  process.exit(1);
});

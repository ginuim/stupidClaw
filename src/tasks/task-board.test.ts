import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { listArtifacts, openArtifact } from "./artifacts.js";
import type { ChatInput } from "../engine.js";
import { TaskBoard } from "./task-board.js";

async function workspace(context: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "stupidclaw-task-test-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const directory = path.join(root, "tasks");
  const files = path.join(root, "workspace");
  await fs.mkdir(files);
  return { root, directory, files };
}

test("任务串行执行，可取消、重试并重新加载", async (context) => {
  const { directory, files } = await workspace(context);
  const board = new TaskBoard(directory, files, async ({ text, signal, onProgress }) => {
    if (text === "阻塞") {
      await new Promise((resolve) => signal?.addEventListener("abort", resolve, { once: true }));
      signal?.throwIfAborted();
    }
    onProgress?.({ type: "tool_started", tool: "write", callId: "call-1" });
    return { replyText: "完成" };
  });
  const running = board.submit("阻塞");
  const queued = board.submit("生成文件");
  await setImmediate();
  assert.equal(running.task.status, "running");
  assert.equal(queued.task.status, "queued");
  assert.equal(board.cancel(queued.task.id), true);
  assert.equal((await queued.completion).status, "cancelled");
  assert.equal(board.cancel(running.task.id), true);
  assert.equal((await running.completion).status, "cancelled");

  const retried = board.retry(queued.task.id);
  assert.ok(retried);
  await setImmediate();
  assert.equal(retried.retryOf, queued.task.id);
  assert.equal(retried.status, "completed");
  const restored = new TaskBoard(directory, files, async () => assert.fail("加载历史时不得重新执行"));
  assert.deepEqual(restored.get(retried.id)?.events.map(({ detail }) => detail.type),
    ["status", "status", "tool_started", "status"]);
});

test("网页任务不再以 ephemeral 运行，同一会话跨轮保留上下文", async (context) => {
  const { directory, files } = await workspace(context);
  const inputs: ChatInput[] = [];
  const board = new TaskBoard(directory, files, async (input) => {
    inputs.push(input);
    return { replyText: "完成" };
  });
  const session = board.createSession();
  await board.submit("第一轮", { sessionId: session.id }).completion;
  await board.submit("第二轮", { sessionId: session.id }).completion;

  assert.equal(inputs.length, 2);
  assert.equal(inputs[0].ephemeral, undefined, "网页任务不应再主动 dispose 会话");
  assert.equal(inputs[0].chatId, inputs[1].chatId, "同一会话复用同一 chatId，保留上下文");
  assert.equal(inputs[0].chatId, session.id);
});

test("同一会话的任务共用 chatId，新建会话后独立", async (context) => {
  const { directory, files } = await workspace(context);
  const chatIds: string[] = [];
  const board = new TaskBoard(directory, files, async ({ chatId }) => {
    chatIds.push(chatId);
    return { replyText: "完成" };
  });

  const session = board.createSession();
  assert.equal((await board.submit("第一条", { sessionId: session.id }).completion).status, "completed");
  assert.equal((await board.submit("第二条", { sessionId: session.id }).completion).status, "completed");
  assert.equal(chatIds.length, 2);
  assert.equal(chatIds[0], chatIds[1]);
  assert.equal(chatIds[0], session.id);

  const other = board.createSession();
  await board.submit("新话题", { sessionId: other.id }).completion;
  assert.notEqual(chatIds[2], chatIds[0]);

  // 未指定会话时落到共享会话，旧客户端行为不变
  await new Promise((resolve) => setTimeout(resolve, 2));
  await board.submit("旧客户端").completion;
  assert.equal(chatIds[3], "web-shared");

  const sessions = board.listSessions();
  assert.equal(sessions.length, 3);
  const titled = sessions.find((item) => item.id === session.id);
  assert.ok(titled);
  assert.equal(titled.title, "第一条");
  assert.equal(titled.taskCount, 2);
  assert.deepEqual(titled.messages.map(({ text }) => text), ["第一条", "第二条"]);
  assert.equal(titled.messages[0].result, "完成");
  assert.equal(titled.messages[0].toolCount, 0);
  assert.equal(sessions[0].id, "web:web-shared");
});

test("IM 任务按 chatId 归入会话", async (context) => {
  const { directory, files } = await workspace(context);
  const board = new TaskBoard(directory, files, async () => ({ replyText: "完成" }));
  await board.submit("telegram 消息", {
    im: { chatId: "10086", text: "telegram 消息", onProgress: () => {} }
  }).completion;
  const session = board.createSession();
  await board.submit("网页消息", { sessionId: session.id }).completion;

  const sessions = board.listSessions();
  assert.equal(sessions.length, 2);
  const im = sessions.find((item) => item.source === "im");
  assert.ok(im);
  assert.equal(im.id, "im:10086");
  assert.equal(im.title, "telegram 消息");
});

test("工具进度事件记录参数与结果，并可从历史恢复", async (context) => {
  const { directory, files } = await workspace(context);
  const board = new TaskBoard(directory, files, async ({ onProgress }) => {
    onProgress?.({
      type: "tool_started", tool: "read", callId: "c1", args: '{"path":"a.md"}'
    });
    onProgress?.({
      type: "tool_finished", tool: "read", callId: "c1", result: "长".repeat(10), truncated: false
    });
    return { replyText: "完成" };
  });
  await board.submit("读文件").completion;

  // 会话概要要带上回复、计划与工具摘要，前端才能渲染完整的一轮
  const [summary] = board.listSessions();
  assert.equal(summary.messages[0].result, "完成");
  assert.equal(summary.messages[0].toolCount, 1);
  assert.deepEqual(summary.messages[0].tools, ["read"]);
  assert.equal(summary.messages[0].plan, undefined);

  const restored = new TaskBoard(directory, files, async () => assert.fail("加载历史时不得重新执行"));
  const [task] = restored.list();
  const detail = restored.get(task.id);
  assert.ok(detail);
  assert.deepEqual(detail.events.map(({ detail: item }) => item), [
    { type: "status", status: "queued" },
    { type: "status", status: "running" },
    { type: "tool_started", tool: "read", callId: "c1", args: '{"path":"a.md"}' },
    { type: "tool_finished", tool: "read", callId: "c1", result: "长".repeat(10), truncated: false },
    { type: "status", status: "completed" }
  ]);
  assert.equal(detail.sessionId, "web:web-shared");
});

test("只允许读取制品目录中的普通文件", async (context) => {
  const { root, files } = await workspace(context);
  const id = "test-task";
  const artifact = path.join(files, "artifacts", id);
  const privateFile = path.join(root, "private.txt");
  await fs.mkdir(artifact, { recursive: true });
  await fs.writeFile(privateFile, "private");
  await fs.writeFile(path.join(artifact, "report.md"), "# Report");
  await fs.symlink(privateFile, path.join(artifact, "alias.txt"));
  await fs.link(privateFile, path.join(artifact, "hard-link.txt"));

  assert.deepEqual(await listArtifacts(files, id), [{ path: "report.md", size: 8 }]);
  await assert.rejects(openArtifact(files, id, "../../../private.txt"));
  await assert.rejects(openArtifact(files, id, "alias.txt"));
  await assert.rejects(openArtifact(files, id, "hard-link.txt"));
  const { file } = await openArtifact(files, id, "report.md");
  try {
    assert.equal(await file.readFile("utf8"), "# Report");
  } finally {
    await file.close();
  }
});

test("中止工具仅路由到活动任务与指定调用，不取消任务或队列", async (context) => {
  const { directory, files } = await workspace(context);
  let interrupted = false;
  let release!: () => void;
  const board = new TaskBoard(directory, files, async ({ text, signal, onToolControl }) => {
    if (text === "工具阻塞") {
      await new Promise<void>((resolve) => {
        release = resolve;
        onToolControl?.((callId) => {
          if (callId !== "bash-1" || interrupted) return false;
          interrupted = true;
          release();
          return true;
        });
      });
      assert.equal(signal?.aborted, false);
      onToolControl?.(undefined);
    }
    return { replyText: "继续完成" };
  });
  const first = board.submit("工具阻塞");
  const second = board.submit("后续消息");
  await setImmediate();
  assert.equal(board.interruptTool(second.task.id, "bash-1"), false);
  assert.equal(board.interruptTool(first.task.id, "stale"), false);
  assert.equal(board.interruptTool(first.task.id, "bash-1"), true);
  assert.equal((await first.completion).status, "completed");
  assert.equal((await second.completion).status, "completed");
  assert.equal(board.interruptTool(first.task.id, "bash-1"), false);
});

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { listArtifacts, openArtifact } from "./artifacts.js";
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

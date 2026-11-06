import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { TaskBoard } from "./task-board.js";
import { startTaskServer } from "./server.js";

test("制品库跨会话与消息汇总，同名文件独立下载，最新空消息不隐藏早期文件", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "stupid-library-"));
  const workspace = path.join(root, "workspace");
  await fs.mkdir(workspace);
  const board = new TaskBoard(path.join(root, "tasks"), workspace, async ({ text, artifactDirectory }) => {
    if (text !== "空消息") await fs.writeFile(path.join(workspace, artifactDirectory!, "report.md"), text);
    if (text === "部分制品后失败") throw new Error("模拟后续步骤失败");
    return { replyText: text };
  });
  const sessionA = board.createSession();
  const a = board.submit("文章 A", { sessionId: sessionA.id });
  await a.completion;
  await board.submit("空消息", { sessionId: sessionA.id }).completion;
  const sessionB = board.createSession();
  const b = board.submit("文章 B", { sessionId: sessionB.id });
  await b.completion;
  const failed = board.submit("部分制品后失败", { sessionId: sessionB.id });
  await failed.completion;
  await fs.writeFile(path.join(root, "secret.txt"), "不应被列出");
  await fs.symlink(path.join(root, "secret.txt"), path.join(workspace, "artifacts", a.task.id, "secret.txt"));
  const server = await startTaskServer(board, { host: "127.0.0.1", port: 0, token: "artifact-test-token-123" });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  assert.equal((await fetch(base + "/api/artifacts")).status, 401);
  for (const asset of ["/vendor/marked.js", "/vendor/purify.js"]) {
    const script = await fetch(base + asset);
    assert.equal(script.status, 200);
    assert.match(script.headers.get("content-type") || "", /javascript/);
  }
  const headers = { Authorization: "Bearer artifact-test-token-123" };
  const response = await fetch(base + "/api/artifacts", { headers });
  assert.equal(response.status, 200);
  const files = await response.json() as Awaited<ReturnType<TaskBoard["listArtifactFiles"]>>;
  assert.equal(files.length, 3);
  assert.equal(files.filter((file) => file.sessionId === sessionA.id).length, 1);
  assert.equal(files.filter((file) => file.sessionId === sessionB.id).length, 2);
  assert.equal(new Set(files.map((file) => file.taskId + ":" + file.path)).size, 3);
  assert.ok(files.every((file) => file.path === "report.md" && file.sessionTitle && file.taskTitle));
  for (const item of [a, b, failed]) {
    const content = await fetch(`${base}/api/tasks/${item.task.id}/file?path=report.md`, { headers }).then((r) => r.text());
    assert.equal(content, item.task.text);
  }
  assert.equal((await fetch(`${base}/api/tasks/${a.task.id}/file?path=..%2Fsecret.txt`, { headers })).status, 404);
});

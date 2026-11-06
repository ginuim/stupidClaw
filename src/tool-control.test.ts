import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createBashToolDefinition, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { ToolControl, createTimedBashTool } from "./tool-control.js";

test("手动中止真实 bash 进程树，回合信号与下一次调用仍可用", { timeout: 10000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "stupid-tool-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const control = new ToolControl();
  const task = new AbortController();
  const tool = control.wrap(createBashToolDefinition(directory, { exposeSessionEnvironment: false }));
  const invoke = (id: string, command: string) => tool.execute(id, { command }, task.signal, undefined, {} as never);
  const running = invoke("blocked", "echo ready > ready; sleep 30; echo late > late");
  // Attach rejection handler before interrupting.
  const stopped = assert.rejects(running, /用户已中止/);
  for (let n = 0; n < 100; n++) {
    if (await fs.stat(path.join(directory, "ready")).catch(() => null)) break;
    await delay(20);
  }
  assert.equal(control.interrupt("old-call"), false);
  assert.equal(control.interrupt("blocked"), true);
  assert.equal(control.interrupt("blocked"), false);
  await stopped;
  assert.equal(task.signal.aborted, false);
  assert.equal(control.interrupt("blocked"), false);
  const result = await invoke("next", "echo continued");
  assert.match(JSON.stringify(result.content), /continued/);
  assert.equal(await fs.stat(path.join(directory, "late")).catch(() => null), null);
});

test("bash 默认超时与显式超时透传", async () => {
  const tool = createTimedBashTool(process.cwd(), 0.05);
  const ctx = { sessionManager: { getSessionId: () => "test", getSessionFile: () => undefined } } as never;
  await assert.rejects(tool.execute("timeout", { command: "sleep 30" }, undefined, undefined, ctx), /timed out|timeout/i);
  const result = await tool.execute("longer", { command: "sleep 0.1; echo ok", timeout: 2 }, undefined, undefined, ctx);
  assert.match(JSON.stringify(result.content), /ok/);
});

test("取消整个任务仍传递给工具，清理后不能中止旧调用", async () => {
  const control = new ToolControl();
  const task = new AbortController();
  const tool: ToolDefinition = {
    name: "wait", label: "wait", description: "wait", parameters: {} as never,
    async execute(_id, _params, signal) {
      await delay(30000, undefined, { signal });
      return { content: [], details: {} };
    }
  };
  const execution = control.wrap(tool).execute("call", {}, task.signal, undefined, {} as never);
  const stopped = assert.rejects(execution, /abort/i);
  task.abort();
  await stopped;
  assert.equal(control.interrupt("call"), false);
});

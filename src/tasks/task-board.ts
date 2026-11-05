import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ChatInput, ChatOutput, ChatProgress } from "../engine.js";

export type TaskStatus = "queued" | "running" | "cancelling" | "completed" | "failed" | "cancelled";

interface TaskEvent {
  seq: number;
  at: string;
  detail: ChatProgress | { type: "status"; status: TaskStatus };
}

interface Task {
  id: string;
  source: "web" | "im";
  text: string;
  status: TaskStatus;
  createdAt: string;
  events: TaskEvent[];
  result?: string;
  error?: string;
  retryOf?: string;
}

interface PendingTask {
  task: Task;
  input: ChatInput;
  controller: AbortController;
  resolve: (task: Task) => void;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class TaskBoard {
  private readonly tasks = new Map<string, Task>();
  private readonly queue: PendingTask[] = [];
  private readonly listeners = new Set<(id: string) => void>();
  private active?: PendingTask;

  constructor(
    private readonly directory: string,
    readonly workspace: string,
    private readonly runChat: (input: ChatInput) => Promise<ChatOutput>
  ) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    for (const file of fs.readdirSync(directory)) {
      if (!file.endsWith(".json") || !UUID.test(file.slice(0, -5))) continue;
      const task = JSON.parse(fs.readFileSync(path.join(directory, file), "utf8")) as Task;
      if (file !== `${task.id}.json`) throw new Error("任务记录 ID 与文件名不符。");
      this.tasks.set(task.id, task);
      if (["queued", "running", "cancelling"].includes(task.status)) {
        this.transition(task, "failed", "主机在任务完成前退出，可以手动重试。");
      }
    }
  }

  list() {
    return [...this.tasks.values()].reverse().sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ id, source, text, status, createdAt }) => ({
        id, source, title: text.trim().slice(0, 90), status, createdAt
      }));
  }

  get(id: string) {
    return this.tasks.get(id);
  }

  subscribe(listener: (id: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  submit(text: string, options: {
    im?: Pick<ChatInput, "chatId" | "text" | "onProgress">;
    retryOf?: string;
  } = {}) {
    if (this.queue.length >= 50) throw new Error("任务队列已满，请稍后再提交。");
    const id = randomUUID();
    const task: Task = {
      id, text, status: "queued", source: options.im ? "im" : "web",
      createdAt: new Date().toISOString(), events: [], retryOf: options.retryOf
    };
    this.tasks.set(id, task);
    try {
      this.record(task, { type: "status", status: "queued" });
    } catch (error) {
      this.tasks.delete(id);
      throw error;
    }
    const controller = new AbortController();
    const completion = new Promise<Task>((resolve) => {
      this.queue.push({
        task, controller, resolve,
        input: {
          chatId: `task:${id}`, text, ...options.im, strict: true,
          ephemeral: !options.im,
          signal: controller.signal,
          artifactDirectory: `artifacts/${id}`,
          onProgress: (event) => {
            this.record(task, event);
            options.im?.onProgress?.(event);
          }
        }
      });
    });
    queueMicrotask(() => this.runNext());
    return { task, completion };
  }

  retry(id: string) {
    const task = this.get(id);
    if (!task || !["failed", "cancelled"].includes(task.status)) return;
    return this.submit(task.text, { retryOf: id }).task;
  }

  cancel(id: string): boolean {
    const queued = this.queue.findIndex(({ task }) => task.id === id);
    if (queued !== -1) {
      const pending = this.queue[queued];
      this.transition(pending.task, "cancelled");
      this.queue.splice(queued, 1);
      pending.resolve(pending.task);
      return true;
    }
    if (this.active?.task.id !== id || this.active.task.status !== "running") return false;
    this.transition(this.active.task, "cancelling");
    this.active.controller.abort();
    return true;
  }

  private runNext(): void {
    if (this.active) return;
    const pending = this.queue.shift();
    if (!pending) return;
    this.active = pending;
    void this.execute(pending).finally(() => {
      pending.resolve(pending.task);
      this.active = undefined;
      this.runNext();
    });
  }

  private async execute({ task, controller, input }: PendingTask): Promise<void> {
    try {
      this.transition(task, "running");
      if (!fs.lstatSync(this.workspace).isDirectory()) throw new Error("工作目录不可访问。");
      const base = fs.realpathSync(this.workspace);
      const artifacts = path.join(base, "artifacts");
      fs.mkdirSync(artifacts, { recursive: true });
      if (fs.realpathSync(artifacts) !== artifacts) throw new Error("制品目录不能使用符号链接。");
      fs.mkdirSync(path.join(artifacts, task.id));
      const { replyText } = await this.runChat(input);
      controller.signal.throwIfAborted();
      task.result = replyText;
      this.transition(task, "completed");
    } catch (error) {
      delete task.result;
      const message = error instanceof Error ? error.message : String(error);
      try {
        if (controller.signal.aborted) this.transition(task, "cancelled");
        else this.transition(task, "failed", message.slice(0, 1000));
      } catch (writeError) {
        console.error("[error] 保存任务状态失败:", writeError);
      }
    }
  }

  private transition(task: Task, status: TaskStatus, error?: string): void {
    const previous = task.status;
    const previousError = task.error;
    task.status = status;
    task.error = error;
    try {
      this.record(task, { type: "status", status });
    } catch (cause) {
      task.status = previous;
      task.error = previousError;
      throw cause;
    }
  }

  private record(task: Task, detail: TaskEvent["detail"]): void {
    const previous = task.events;
    task.events = [...previous.slice(-499), {
      seq: (previous.at(-1)?.seq ?? 0) + 1, at: new Date().toISOString(), detail
    }];
    const file = path.join(this.directory, `${task.id}.json`);
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(task), { mode: 0o600, flag: "wx" });
      fs.renameSync(temp, file);
    } catch (error) {
      task.events = previous;
      fs.rmSync(temp, { force: true });
      throw error;
    }
    for (const listener of this.listeners) listener(task.id);
  }
}

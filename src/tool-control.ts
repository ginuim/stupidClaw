import { createBashToolDefinition, createLocalBashOperations, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "@earendil-works/pi-schema";

/** Cancels one invocation, without aborting the agent loop or a later invocation. */
export class ToolControl {
  private readonly running = new Map<string, AbortController>();

  interrupt(callId: string): boolean {
    const controller = this.running.get(callId);
    if (!controller || controller.signal.aborted) return false;
    controller.abort();
    return true;
  }

  wrap<T extends TSchema, D>(tool: ToolDefinition<T, D>): ToolDefinition<T, D> {
    const control = this;
    return {
      ...tool,
      async execute(callId, params, signal, onUpdate, ctx) {
        const controller = new AbortController();
        const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
        control.running.set(callId, controller);
        try {
          const result = await tool.execute(callId, params, combined, onUpdate, ctx);
          if (controller.signal.aborted) throw new Error("用户已中止本次工具调用。请根据用户最新指示继续，不要自动重试相同调用。");
          return result;
        } catch (error) {
          if (controller.signal.aborted && !signal?.aborted) {
            throw new Error("用户已中止本次工具调用。请根据用户最新指示继续，不要自动重试相同调用。");
          }
          throw error;
        } finally {
          control.running.delete(callId);
        }
      }
    };
  }
}

/** Use pi's process-tree cleanup, including a timeout when the model omits one. */
export function createTimedBashTool(cwd: string, defaultSeconds = 120): ReturnType<typeof createBashToolDefinition> {
  const operations = createLocalBashOperations();
  const tool = createBashToolDefinition(cwd, {
    operations: { exec: (command, directory, options) => operations.exec(command, directory, {
      ...options, timeout: options.timeout ?? defaultSeconds
    }) }
  });
  Object.assign(tool.parameters.properties.timeout, { description: `Timeout in seconds (optional, defaults to ${defaultSeconds} seconds)` });
  tool.description += ` Default timeout: ${defaultSeconds} seconds; supply timeout in seconds for longer commands.`;
  return tool;
}

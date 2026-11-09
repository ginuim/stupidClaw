import fs from "node:fs";

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = typeof THINKING_LEVELS[number];
export interface ModelSelection {
  model?: string;
  thinkingLevel?: ThinkingLevel;
}

interface ModelOptions {
  thinkingLevel?: ThinkingLevel;
  name?: string;
  input?: ("text" | "image")[];
  contextWindow?: number;
  maxTokens?: number;
  thinkingLevels?: ThinkingLevel[];
}

export interface ModelConfig {
  defaultModel: string;
  models: Record<string, ModelOptions>;
  fallback: string[];
}

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return THINKING_LEVELS.some((level) => level === value);
}

export function splitModelRef(ref: string): [string, string] {
  const separator = ref.indexOf(":");
  return [ref.slice(0, separator), ref.slice(separator + 1)];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function parseModelConfig(value: unknown): ModelConfig {
  if (!isObject(value) || !isObject(value.models) || typeof value.defaultModel !== "string") {
    throw new Error("需要配置 defaultModel 和 models 对象。");
  }
  const models: ModelConfig["models"] = Object.create(null);
  for (const [ref, entry] of Object.entries(value.models)) {
    if (!/^[\w.-]+:\S+$/.test(ref) || !isObject(entry)) {
      throw new Error("models 必须使用 provider:model_id 键和对象值。");
    }
    const { thinkingLevel } = entry;
    if (thinkingLevel !== undefined && !isThinkingLevel(thinkingLevel)) {
      throw new Error(`模型 ${ref} 的 thinkingLevel 无效。`);
    }
    const { name, input, contextWindow, maxTokens, thinkingLevels } = entry;
    if (name !== undefined && (typeof name !== "string" || !name.trim() || name.length > 120)) {
      throw new Error(`模型 ${ref} 的 name 无效。`);
    }
    if (input !== undefined && (!Array.isArray(input) || !input.includes("text") ||
        input.some((item) => item !== "text" && item !== "image"))) {
      throw new Error(`模型 ${ref} 的 input 必须包含 text，可选 image。`);
    }
    if (thinkingLevels !== undefined && (!Array.isArray(thinkingLevels) || !thinkingLevels.every(isThinkingLevel))) {
      throw new Error(`模型 ${ref} 的 thinkingLevels 无效。`);
    }
    for (const limit of [contextWindow, maxTokens]) {
      if (limit !== undefined && (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit <= 0)) {
        throw new Error(`模型 ${ref} 的 token 上限必须为正整数。`);
      }
    }
    if (typeof contextWindow === "number" && typeof maxTokens === "number" && maxTokens > contextWindow) {
      throw new Error(`模型 ${ref} 的 maxTokens 超过 contextWindow。`);
    }
    models[ref] = {
      thinkingLevel, name, input: input as ModelOptions["input"],
      contextWindow: contextWindow as ModelOptions["contextWindow"], maxTokens: maxTokens as ModelOptions["maxTokens"],
      thinkingLevels: thinkingLevels as ModelOptions["thinkingLevels"],
    };
  }
  if (!Object.hasOwn(models, value.defaultModel)) {
    throw new Error("defaultModel 必须在 models 中声明。");
  }
  const fallback: unknown = value.fallback === undefined ? [] : value.fallback;
  if (!Array.isArray(fallback) ||
      fallback.some((ref) => typeof ref !== "string" || !Object.hasOwn(models, ref) || ref === value.defaultModel) ||
      new Set(fallback).size !== fallback.length) {
    throw new Error("fallback 必须是已声明的备用模型列表，且不能重复或包含 defaultModel。");
  }
  return { defaultModel: value.defaultModel, models, fallback };
}

let cached: { file: string; config: ModelConfig } | undefined;

export function readModelConfig(): ModelConfig | undefined {
  const file = process.env.STUPID_MODELS_FILE;
  if (!file) return undefined;
  if (cached?.file === file) return cached.config;
  try {
    const config = parseModelConfig(JSON.parse(fs.readFileSync(file, "utf8")));
    cached = { file, config };
    return config;
  } catch (error) {
    // JSON.parse errors can include snippets from the file. Keep those out of the API.
    const reason = error instanceof SyntaxError ? "文件不是有效的 JSON。" :
      error instanceof Error && "code" in error ? "无法读取文件。" : (error as Error).message;
    throw new Error(`STUPID_MODELS_FILE 配置错误：${reason}`);
  }
}

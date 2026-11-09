import fs from "node:fs";
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { isThinkingLevel, readModelConfig, splitModelRef, type ModelConfig, type ModelSelection } from "./model-config.js";
import { ToolControl, createTimedBashTool } from "./tool-control.js";
import {
  createReadToolDefinition,
  createWriteToolDefinition,
  createEditToolDefinition,
  ModelRuntime,
  getAgentDir,
  createAgentSession,
  createCodemodeExtension,
  DefaultResourceLoader,
  formatSkillsForPrompt,
  ModelRegistry,
  SessionManager,
  type ToolDefinition,
  type AgentSession
} from "@earendil-works/pi-coding-agent";
import { extractAttachments } from "./memory/attachment-store.js";
import { appendHistoryEvent } from "./memory/history-store.js";
import { readPersona } from "./memory/persona-store.js";
import { readProfileMarkdown } from "./memory/profile-store.js";
import { resolveSessionKey, resolveSharedContextKey } from "./memory/shared-context.js";
import { normalizeModelError, PROVIDER_ENV_KEY_MAP } from "./model-errors.js";
import { resolveSafePath } from "./memory/workspace-path.js";
import { IDENTITY_PROMPT_LINES } from "./prompt/identity.js";
import { loadStandardFileSkills } from "./skills/file-skills.js";
import { createSkillRegistry, type SkillRegistry } from "./skills/registry.js";

export type Steer = (text: string, onDelivered: () => void) => void;

export interface ChatInput {
  chatId: string;
  /** 共享上下文键；不传时按 STUPID_SHARED_CONTEXT 决定，默认所有渠道共用一个会话 */
  contextKey?: string;
  text: string;
  signal?: AbortSignal;
  onProgress?: (event: ChatProgress) => void;
  artifactDirectory?: string;
  onToolControl?: (interrupt: ((callId: string) => boolean) | undefined) => void;
  onSteerControl?: (steer: Steer | undefined) => void;
  modelSelection?: ModelSelection;
  strict?: boolean;
  ephemeral?: boolean;
}

export type ChatProgress =
  | { type: "plan"; text: string }
  | { type: "model_fallback"; from: string; to: string }
  | {
      type: "tool_started";
      tool: string;
      callId: string;
      /** 工具参数摘要，按 TOOL_ARGS_MAX 截断 */
      args?: string;
    }
  | {
      type: "tool_finished";
      tool: string;
      callId: string;
      isError?: boolean;
      /** 工具结果摘要，按 TOOL_RESULT_MAX 截断 */
      result?: string;
      truncated?: boolean;
    };

/** 进度事件里保存的工具参数/结果上限，避免任务记录被单次输出撑爆 */
const TOOL_ARGS_MAX = 20_000;
const TOOL_RESULT_MAX = 40_000;

type ToolPayload = { text?: string; truncated?: boolean };

function summarizeToolPayload(raw: string, label: string, max: number): ToolPayload {
  const text = stripThinkTags(raw).trim();
  if (!text) {
    return {};
  }
  if (text.length <= max) {
    return { text };
  }
  return { text: `${text.slice(0, max)}\n\n…（${label}已截断，共 ${text.length} 字）`, truncated: true };
}

function serializeToolValue(value: unknown): string {
  if (value == null) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export interface ChatOutput {
  replyText: string;
}

interface ChatSession {
  modelRegistry: ModelRegistry;
  toolControl: ToolControl;
  session: AgentSession;
  skillRegistry: SkillRegistry;
  fileSkillNames: string[];
  /** 当前轮的真实渠道 chatId；共享会话会在不同渠道之间切换 */
  identity: { chatId: string };
}

const chatSessions = new Map<string, ChatSession>();
const chatTurns = new Map<string, Promise<ChatOutput>>();
const DEBUG_ENGINE = process.env.DEBUG_STUPIDCLAW === "1";
const DEBUG_PROMPT = process.env.DEBUG_PROMPT === "1";
// 延迟解析：工作区根目录随 STUPID_DATA_DIR 变化
function workspaceRoot(): string {
  return resolveSafePath("workspace");
}
let startupConfigLogged = false;

function debugLog(message: string): void {
  if (DEBUG_ENGINE) {
    console.log(`[debug][engine] ${message}`);
  }
}

function debugPromptLog(chatId: string, prompt: string): void {
  if (!DEBUG_PROMPT) {
    return;
  }
  console.log("[debug][prompt] begin");
  console.log(`chatId=${chatId}`);
  console.log(prompt);
  console.log("[debug][prompt] end");
}

function summarizeSchema(schema: unknown): string {
  try {
    const raw = JSON.stringify(schema);
    if (!raw) {
      return "(empty)";
    }
    return raw.length > 240 ? `${raw.slice(0, 240)}...` : raw;
  } catch {
    return "(unserializable)";
  }
}

function collectSessionToolNames(session: AgentSession): string[] {
  const names = new Set<string>();
  const candidates: unknown[] = [
    (session as unknown as { tools?: unknown }).tools,
    (session as unknown as { agent?: { tools?: unknown } }).agent?.tools,
    (session as unknown as { agent?: { state?: { tools?: unknown } } }).agent?.state?.tools
  ];

  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    if (Array.isArray(candidate)) {
      for (const item of candidate) {
        if (
          item &&
          typeof item === "object" &&
          "name" in item &&
          typeof (item as { name?: unknown }).name === "string"
        ) {
          names.add((item as { name: string }).name);
        }
      }
      continue;
    }
    if (typeof candidate === "object") {
      for (const key of Object.keys(candidate as Record<string, unknown>)) {
        names.add(key);
      }
    }
  }

  return Array.from(names).sort();
}

function debugToolsLog(
  session: AgentSession,
  skillRegistry: SkillRegistry,
  fileSkillNames: string[]
): void {
  if (!DEBUG_PROMPT) {
    return;
  }
  const sessionToolNames = collectSessionToolNames(session);
  const customToolSummary = skillRegistry.all.map((skill) => ({
    name: skill.tool.name,
    exposure: skill.exposure,
    parameters: summarizeSchema(skill.tool.parameters)
  }));

  console.log("[debug][tools] begin");
  console.log(`sessionTools=${JSON.stringify(sessionToolNames)}`);
  console.log(`customTools=${JSON.stringify(customToolSummary)}`);
  console.log(`fileSkills=${JSON.stringify(fileSkillNames)}`);
  console.log("[debug][tools] end");
}

function maskSecret(value: string | undefined): string {
  if (!value) {
    return "(missing)";
  }
  if (value.length <= 8) {
    return "*".repeat(value.length);
  }
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

function fallbackReply(text: string): string {
  return `收到：${text}`;
}

function stripThinkTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

function buildStaticSystemPrompt(
  fileSkillsPrompt: string,
  persona: string,
  profile: string
): string {
  const lines: string[] = [...IDENTITY_PROMPT_LINES];
  if (fileSkillsPrompt.trim()) {
    lines.push("", "<file_skills>", fileSkillsPrompt.trim(), "</file_skills>");
  }
  // persona 与长期记忆 profile 都是稳定内容，放进 system prompt 只付一次钱，
  // 后续轮次命中前缀缓存；修改后新会话生效（与 update_profile 的提示一致）。
  lines.push(
    "",
    "以下是你的人设定义，必须严格遵守：",
    "<persona>",
    persona.trim(),
    "</persona>",
    "",
    "以下是长期记忆 profile.md，请优先遵守并引用其中稳定事实。",
    "",
    "<profile>",
    profile.trim(),
    "</profile>"
  );
  return lines.join("\n");
}

function pickModel(modelRegistry: ModelRegistry) {
  const config = process.env.STUPID_MODEL || process.env.MINIMAX_MODEL;
  const available = modelRegistry.getAvailable();

  if (config) {
    // 支持 provider:model_id 格式，也兼容旧的直接 model_id 格式（默认为 minimax-cn/minimax）
    if (config.includes(":")) {
      const separator = config.indexOf(":");
      const provider = config.slice(0, separator);
      const id = config.slice(separator + 1);
      const found = modelRegistry.find(provider, id);
      if (found) {
        debugLog(`selected model from config: ${provider}/${id}`);
        return found;
      }
      const providerKey =
        PROVIDER_ENV_KEY_MAP[provider] ?? `${provider.toUpperCase()}_API_KEY`;
      const providerModels = available
        .filter((m) => m.provider === provider)
        .map((m) => m.id);
      if (providerModels.length === 0) {
        throw new Error(
          `STUPID_MODEL=${config} 无法匹配可用模型：provider=${provider} 当前没有可用模型。` +
            `请检查 ${providerKey} 是否已正确配置，或确认该 provider 是否受当前运行时支持。`
        );
      }
      throw new Error(
        `STUPID_MODEL=${config} 无法匹配可用模型。` +
          `provider=${provider} 当前可用模型：${providerModels.join(", ")}。` +
          `请检查 model_id 拼写，或改成上述可用模型之一。`
      );
    } else {
      // 兼容旧逻辑：如果是纯 model_id，尝试在 minimax 家族里找
      const found =
        modelRegistry.find("minimax-cn", config) ||
        modelRegistry.find("minimax", config);
      if (found) {
        debugLog(`selected preferred minimax model=${found.provider}/${found.id}`);
        return found;
      }
    }
  }

  // 默认兜底：优先找 minimax-cn，找不到就用第一个可用的
  return (
    modelRegistry.find("minimax-cn", "MiniMax-M2.5") ??
    available.find((m) => m.provider === "minimax-cn") ??
    available.find((m) => m.provider === "minimax") ??
    available[0]
  );
}

async function createModelRegistry(config = readModelConfig()) {
  const modelRuntime = await ModelRuntime.create();
  // 某些 provider 的环境变量名与内部 provider 名不完全一一对应，这里显式映射。
  if (process.env.OPENROUTER_API_KEY) {
    await modelRuntime.setRuntimeApiKey("openrouter", process.env.OPENROUTER_API_KEY);
    debugLog("OPENROUTER_API_KEY loaded for openrouter");
  }
  // MiniMax 兼容：如果只填了 MINIMAX_API_KEY，则复用到 minimax-cn
  if (process.env.MINIMAX_API_KEY && !process.env.MINIMAX_CN_API_KEY) {
    await modelRuntime.setRuntimeApiKey("minimax-cn", process.env.MINIMAX_API_KEY);
    debugLog("MINIMAX_CN_API_KEY missing; reuse MINIMAX_API_KEY for minimax-cn");
  }

  const registry = new ModelRegistry(modelRuntime);

  // Ollama（本地模型，OpenAI 兼容，无需 API Key）
  const ollamaModelIds = configuredModelIds("ollama", config);
  if (ollamaModelIds.length) {
    const ollamaBaseUrl = (process.env.OLLAMA_BASE_URL ?? "http://localhost:11434/v1").replace(/\/+$/, "");
    registry.registerProvider("ollama", {
      baseUrl: ollamaBaseUrl,
      apiKey: "ollama",
      api: "openai-completions",
      models: ollamaModelIds.map((id) => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32768, maxTokens: 4096 })),
    });
    debugLog(`ollama provider registered, baseUrl=${ollamaBaseUrl}`);
  }

  // LM Studio（本地模型，OpenAI 兼容，无需 API Key）
  const lmstudioModelIds = configuredModelIds("lmstudio", config);
  if (lmstudioModelIds.length) {
    const lmstudioBaseUrl = (process.env.LMSTUDIO_BASE_URL ?? "http://localhost:1234/v1").replace(/\/+$/, "");
    registry.registerProvider("lmstudio", {
      baseUrl: lmstudioBaseUrl,
      apiKey: "lm-studio",
      api: "openai-completions",
      models: lmstudioModelIds.map((id) => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32768, maxTokens: 4096 })),
    });
    debugLog(`lmstudio provider registered, baseUrl=${lmstudioBaseUrl}`);
  }

  // DeepSeek 官方（OpenAI 兼容）
  if (process.env.DEEPSEEK_API_KEY) {
    registry.registerProvider("deepseek", {
      baseUrl: (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com/v1").replace(/\/+$/, ""),
      apiKey: process.env.DEEPSEEK_API_KEY,
      api: "openai-completions",
      models: [
        { id: "deepseek-flash", compat: { thinkingFormat: "deepseek" }, name: "DeepSeek V4.1 Flash", reasoning: true, input: ["text", "image"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000000, maxTokens: 8192, thinkingLevelMap: { minimal: "low", low: "low", medium: "high", high: "high", xhigh: "high", max: "max" } },
        { id: "deepseek-chat", name: "DeepSeek Chat (V3)", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 8192 },
        { id: "deepseek-reasoner", name: "DeepSeek Reasoner (R1)", reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 8192 },
      ],
    });
    debugLog("deepseek provider registered");
  }

  // Kimi（Moonshot AI，OpenAI 兼容）
  if (process.env.MOONSHOT_API_KEY) {
    registry.registerProvider("kimi", {
      baseUrl: "https://api.moonshot.cn/v1",
      apiKey: process.env.MOONSHOT_API_KEY,
      api: "openai-completions",
      models: [
        { id: "moonshot-v1-128k", name: "moonshot-v1-128k", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 8192 },
        { id: "moonshot-v1-32k", name: "moonshot-v1-32k", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32768, maxTokens: 8192 },
        { id: "moonshot-v1-8k", name: "moonshot-v1-8k", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 4096 },
        { id: "kimi-k2-0711-preview", name: "Kimi K2", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 131072, maxTokens: 8192 },
        { id: "kimi-thinking-preview", name: "Kimi Thinking", reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 131072, maxTokens: 8192 },
      ],
    });
    debugLog("kimi provider registered");
  }

  // 阿里云 DashScope（OpenAI 兼容）
  if (process.env.DASHSCOPE_API_KEY) {
    registry.registerProvider("dashscope", {
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      apiKey: process.env.DASHSCOPE_API_KEY,
      api: "openai-completions",
      models: [
        { id: "qwen-max", name: "Qwen Max", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32768, maxTokens: 8192 },
        { id: "qwen-plus", name: "Qwen Plus", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 131072, maxTokens: 8192 },
        { id: "qwen-turbo", name: "Qwen Turbo", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 131072, maxTokens: 8192 },
        { id: "qwen3-235b-a22b", name: "Qwen3 235B", reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 131072, maxTokens: 8192 },
        { id: "qwen3-72b", name: "Qwen3 72B", reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 131072, maxTokens: 8192 },
      ],
    });
    debugLog("dashscope provider registered");
  }

  // 智谱 bigmodel.cn（OpenAI 兼容）
  if (process.env.ZHIPU_API_KEY) {
    registry.registerProvider("bigmodel", {
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      apiKey: process.env.ZHIPU_API_KEY,
      api: "openai-completions",
      models: [
        { id: "glm-4", name: "GLM-4", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 },
        { id: "glm-4-flash", name: "GLM-4-Flash", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 },
        { id: "glm-z1-flash", name: "GLM-Z1-Flash", reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 },
      ],
    });
    debugLog("bigmodel provider registered");
  }

  // 自定义 OpenAI 兼容接口
  if (process.env.CUSTOM_OPENAI_BASE_URL && process.env.CUSTOM_OPENAI_API_KEY) {
    const modelIds = configuredModelIds("custom-openai", config);
    registry.registerProvider("custom-openai", {
      baseUrl: process.env.CUSTOM_OPENAI_BASE_URL,
      apiKey: process.env.CUSTOM_OPENAI_API_KEY,
      api: "openai-completions",
      models: modelIds.map((modelId) => ({ id: modelId, name: modelId, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 8192 })),
    });
    debugLog(`custom-openai provider registered, baseUrl=${process.env.CUSTOM_OPENAI_BASE_URL}`);
  }

  // 自定义 Anthropic 兼容接口
  if (process.env.CUSTOM_ANTHROPIC_BASE_URL && process.env.CUSTOM_ANTHROPIC_API_KEY) {
    const modelIds = configuredModelIds("custom-anthropic", config);
    registry.registerProvider("custom-anthropic", {
      baseUrl: process.env.CUSTOM_ANTHROPIC_BASE_URL,
      apiKey: process.env.CUSTOM_ANTHROPIC_API_KEY,
      api: "anthropic-messages",
      models: modelIds.map((modelId) => ({ id: modelId, name: modelId, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 8192 })),
    });
    debugLog(`custom-anthropic provider registered, baseUrl=${process.env.CUSTOM_ANTHROPIC_BASE_URL}`);
  }

  return { registry, modelRuntime };
}

function configuredModelIds(provider: string, config?: ModelConfig): string[] {
  const refs = config ? Object.keys(config.models) : [process.env.STUPID_MODEL ?? ""];
  return refs.filter((ref) => ref.startsWith(`${provider}:`) && ref.length > provider.length + 1)
    .map((ref) => splitModelRef(ref)[1]);
}

function modelRef(model: { provider: string; id: string }): string {
  return `${model.provider}:${model.id}`;
}

function defaultThinkingLevel() {
  const level = process.env.STUPID_THINKING_LEVEL || "off";
  if (!isThinkingLevel(level)) throw new Error(`Invalid STUPID_THINKING_LEVEL: ${level}`);
  return level;
}

export async function getModelCatalog() {
  const config = readModelConfig();
  const { registry } = await createModelRegistry(config);
  const legacyModel = config ? undefined : pickModel(registry);
  const defaultModel = config?.defaultModel ?? (legacyModel && modelRef(legacyModel));
  const models = (config ? Object.keys(config.models) : defaultModel ? [defaultModel] : []).flatMap((ref) => {
    const model = registry.find(...splitModelRef(ref));
    if (!model || !registry.hasConfiguredAuth(model)) return [];
    const levels = getSupportedThinkingLevels(model);
    const requested = config ? config.models[ref].thinkingLevel ?? "off" : defaultThinkingLevel();
    return [{ ref, name: model.name, levels, thinkingLevel: clampThinkingLevel(model, requested) }];
  });
  return { defaultModel, models };
}

async function createChatSession(chatId: string, selection?: ModelSelection): Promise<ChatSession | null> {
  const config = readModelConfig();
  const { registry: modelRegistry, modelRuntime } = await createModelRegistry(config);
  // Bootstrap on a registered model, even if the preferred provider cannot be used.
  // The per-turn routing below applies auth checks and tries the configured order.
  const preferred = selection?.model ?? config?.defaultModel;
  const refs = preferred ? [preferred, ...(config?.fallback ?? [])] : [];
  const model = refs.length
    ? refs.map((ref) => modelRegistry.find(...splitModelRef(ref))).find(Boolean)
    : pickModel(modelRegistry);
  if (!model && preferred) throw new Error(`模型不可用：${refs.join(" → ")}，请检查模型 ID 与供应商配置。`);

  if (!model) {
    debugLog("createChatSession failed: no model available. Please check your API keys in .env");
    return null;
  }

  if (DEBUG_ENGINE && !startupConfigLogged) {
    startupConfigLogged = true;
    console.log(
      "[debug][engine] runtime config:",
      JSON.stringify(
        {
          telegramMode: process.env.TELEGRAM_MODE ?? "polling",
          stupidModelEnv: process.env.STUPID_MODEL ?? "(empty)",
          selectedProvider: model.provider,
          selectedModelId: model.id,
          selectedBaseUrl: model.baseUrl,
          workspaceRoot: workspaceRoot(),
          sharedContext: resolveSharedContextKey() ?? "(disabled)",
          debugEnabled: DEBUG_ENGINE
        },
        null,
        2
      )
    );
  }

  fs.mkdirSync(workspaceRoot(), { recursive: true });
  const [persona, profile] = await Promise.all([readPersona(), readProfileMarkdown()]);
  // 共享会话可能被不同渠道复用，技能默认 chatId 必须跟着当前轮走。
  const identity = { chatId };
  const skillRegistry = createSkillRegistry({
    getDefaultChatId: () => identity.chatId
  });

  const fileSkills = loadStandardFileSkills();
  const fileSkillNames = fileSkills.map((skill) => skill.name);
  const fileSkillsPrompt = fileSkills.length > 0 ? formatSkillsForPrompt(fileSkills) : "";

  const toolControl = new ToolControl();
  const codeModeEnabled = process.env.STUPID_CODE_MODE !== "0";
  const codeMode = createCodemodeExtension({ mode: "on", models: false });
  const loader = new DefaultResourceLoader({
    cwd: workspaceRoot(),
    agentDir: getAgentDir(),
    noExtensions: true,
    extensionFactories: codeModeEnabled ? [
      (pi) => codeMode({
        ...pi,
        registerTool: (tool) => pi.registerTool(toolControl.wrap(tool))
      })
    ] : [],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    systemPromptOverride: () => buildStaticSystemPrompt(fileSkillsPrompt, persona, profile),
    appendSystemPromptOverride: () => []
  });
  await loader.reload();

  const bash = createTimedBashTool(workspaceRoot());
  const controlledTools = [
    toolControl.wrap(bash),
    toolControl.wrap(createReadToolDefinition(workspaceRoot())),
    toolControl.wrap(createWriteToolDefinition(workspaceRoot())),
    toolControl.wrap(createEditToolDefinition(workspaceRoot())),
    ...skillRegistry.all.map((skill) => toolControl.wrap(skill.tool))
  ];
  let session: AgentSession;
  try {
    ({ session } = await createAgentSession({
      modelRuntime,
      cwd: workspaceRoot(),
      model,
      sessionManager: SessionManager.inMemory(),
      tools: [
        ...controlledTools.map((tool) => tool.name),
        ...(codeModeEnabled ? ["codemode"] : [])
      ],
      // SDK accepts heterogeneous schemas at runtime; its default schema type is invariant.
      customTools: controlledTools as ToolDefinition[],
      thinkingLevel: "off",
      resourceLoader: loader
    }));
  } catch (error) {
    throw normalizeModelError(error);
  }

  debugLog(`chat session created with model=${model.provider}/${model.id}`);
  return { session, modelRegistry, skillRegistry, fileSkillNames, identity, toolControl };
}

async function getChatSession(sessionKey: string, chatId: string, selection?: ModelSelection): Promise<ChatSession | null> {
  const existing = chatSessions.get(sessionKey);
  if (existing) {
    existing.identity.chatId = chatId;
    debugLog(`reuse session key=${sessionKey} chatId=${chatId}`);
    return existing;
  }

  const created = await createChatSession(chatId, selection);
  if (!created) {
    return null;
  }
  chatSessions.set(sessionKey, created);
  debugLog(`store new session key=${sessionKey} chatId=${chatId}`);
  return created;
}

function safeAppend(event: Parameters<typeof appendHistoryEvent>[0]): void {
  appendHistoryEvent(event).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[error] append history failed: ${message}`);
  });
}

async function buildTurnPrompt(chatId: string, text: string): Promise<string> {
  const now = new Date();
  const nowIso = now.toISOString();
  const nowLocal = now.toLocaleString("zh-CN", { hour12: false });

  return [
    "以下是当前回合的运行上下文，请优先使用，不要向用户重复索要这些信息。",
    "",
    "<runtime_context>",
    `chat_id=${chatId}`,
    `now_iso=${nowIso}`,
    `now_local=${nowLocal}`,
    "</runtime_context>",
    "",
    "<user_message>",
    text,
    "</user_message>"
  ].join("\n");
}

async function chatWithPi(input: ChatInput, sessionKey: string): Promise<string | null> {
  const { chatId, signal, strict, modelSelection } = input;
  const config = readModelConfig();
  const preferred = modelSelection?.model ?? config?.defaultModel;
  if (config && preferred && !Object.hasOwn(config.models, preferred)) {
    throw new Error(`模型 ${preferred} 不在配置清单中。`);
  }
  const chatSession = await getChatSession(sessionKey, chatId, modelSelection);
  signal?.throwIfAborted();
  if (!chatSession) {
    if (strict) throw new Error("模型不可用，请检查模型配置。");
    return null;
  }
  const { session, modelRegistry } = chatSession;
  const legacyModel = preferred ? undefined : pickModel(modelRegistry);
  const first = preferred ?? modelRef(legacyModel ?? session.model!);
  const chain = [...new Set([first, ...(config?.fallback ?? [])])];
  const failures: string[] = [];
  let lastError: unknown;
  for (const ref of chain) {
    signal?.throwIfAborted();
    const model = modelRegistry.find(...splitModelRef(ref));
    const leaf = session.sessionManager.getLeafId();
    let toolStarted = false;
    let steeringDelivered = false;
    const unsubscribe = session.subscribe((event) => {
      if (event.type === "tool_execution_start") toolStarted = true;
    });
    try {
      if (!model) throw new ModelUnavailableError(`模型 ${ref} 未注册，请检查供应商配置。`);
      if (!modelRegistry.hasConfiguredAuth(model)) {
        throw new ModelUnavailableError(`缺少 ${model.provider} 的认证配置，请检查 ${PROVIDER_ENV_KEY_MAP[model.provider] ?? "供应商密钥"}。`);
      }
      if (!session.model || modelRef(session.model) !== ref) await session.setModel(model);
      const thinkingLevel = (ref === first ? modelSelection?.thinkingLevel : undefined) ??
        (config ? config.models[ref].thinkingLevel ?? "off" : defaultThinkingLevel());
      session.setThinkingLevel(thinkingLevel);
      signal?.throwIfAborted();
      return await promptModel(input, chatSession, () => { steeringDelivered = true; });
    } catch (error) {
      signal?.throwIfAborted();
      lastError = error;
      failures.push(ref);
      const next = chain[failures.length];
      if (!next || toolStarted || steeringDelivered || !canFallback(error)) break;
      if (leaf === null) session.sessionManager.resetLeaf();
      else session.sessionManager.branch(leaf);
      session.refreshContext();
      input.onProgress?.({ type: "model_fallback", from: ref, to: next });
    } finally {
      unsubscribe();
    }
  }

  const modelError = normalizeModelError(lastError, config ? "" : undefined);
  const message = failures.length > 1 ? `已尝试 ${failures.join(" → ")}。最后一次失败：${modelError.message}` : modelError.message;
  if (strict) throw failures.length > 1 ? new Error(message, { cause: modelError }) : modelError;
  return `模型调用失败：${message}`;
}

class ModelUnavailableError extends Error {}

function canFallback(error: unknown): boolean {
  if (error instanceof ModelUnavailableError) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /^(?:HTTP\s+)?(?:401|402|403|408|429|5\d\d)\b|\bHTTP\s+(?:401|402|403|408|429|5\d\d)\b|no api key|unauthorized|insufficient_quota|quota exceeded|rate.?limit|too many requests|overloaded|connection error|fetch failed|network error|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|timed? out/i.test(message);
}

async function promptModel(input: ChatInput, chatSession: ChatSession, onSteeringDelivered: () => void): Promise<string> {
  const { chatId, text, signal, onProgress, artifactDirectory } = input;
  input.onToolControl?.((callId) => chatSession.toolControl.interrupt(callId));
  let replyBuffer = "";
  let receivedDelta = false;
  let firstTool = true;
  let assistantError = "";
  const abort = () => {
    void chatSession.session.abort().catch((error) => console.error("[error] abort failed:", error));
  };

  const { agent } = chatSession.session;
  const steering = new Map<object, { text: string; onDelivered: () => void }>();
  const steer: Steer = (text, onDelivered) => {
    const message = { role: "user" as const, content: [{ type: "text" as const, text }], timestamp: Date.now() };
    steering.set(message, { text, onDelivered });
    agent.steer(message);
  };

  const unsubscribe = chatSession.session.subscribe((event) => {
    if (event.type === "agent_start") {
      if (signal?.aborted) abort();
      else input.onSteerControl?.(steer);
    }
    if (event.type === "agent_end") input.onSteerControl?.(undefined);
    if (event.type === "message_start" && event.message.role === "user") {
      const injected = steering.get(event.message);
      if (injected) {
        steering.delete(event.message);
        replyBuffer = "";
        receivedDelta = false;
        onSteeringDelivered();
        injected.onDelivered();
        safeAppend({ ts: new Date().toISOString(), chatId, role: "user", type: "message", text: injected.text });
      }
    }
    if (event.type === "message_end" && event.message.role === "assistant") {
      assistantError = event.message.errorMessage ?? "";
    }
    if (
      event.type === "message_update" &&
      event.assistantMessageEvent.type === "text_delta"
    ) {
      receivedDelta = true;
      replyBuffer += event.assistantMessageEvent.delta;
      return;
    }
    if (
      event.type === "message_update" &&
      event.assistantMessageEvent.type === "text_end"
    ) {
      // Some providers send full content in text_end even after deltas.
      // If we already streamed deltas, appending text_end would duplicate output.
      if (!receivedDelta) {
        replyBuffer += event.assistantMessageEvent.content;
      }
      return;
    }
    if (
      event.type === "message_update" &&
      event.assistantMessageEvent.type === "done"
    ) {
      const doneText = extractAssistantText(event.assistantMessageEvent.message);
      if (doneText) {
        replyBuffer = doneText;
      }
      return;
    }
    if (event.type === "tool_execution_start") {
      if (firstTool) {
        firstTool = false;
        const plan = stripThinkTags(replyBuffer).trim().slice(0, 500);
        if (plan) onProgress?.({ type: "plan", text: plan });
      }
      const args = summarizeToolPayload(serializeToolValue(event.args), "参数", TOOL_ARGS_MAX);
      onProgress?.({ type: "tool_started", tool: event.toolName, callId: event.toolCallId, args: args.text });
      safeAppend({
        ts: new Date().toISOString(),
        chatId,
        role: "assistant",
        type: "tool_call",
        callId: event.toolCallId,
        tool: event.toolName,
        args:
          typeof event.args === "object" && event.args
            ? (event.args as Record<string, unknown>)
            : undefined
      });
      return;
    }

    if (event.type === "tool_execution_end") {
      // 图片等二进制先落到附件目录，进度与历史里只留路径引用，避免 base64 撑爆记录。
      const recorded = extractAttachments(event.result ?? null);
      const result = summarizeToolPayload(serializeToolValue(recorded.value), "结果", TOOL_RESULT_MAX);
      onProgress?.({
        type: "tool_finished", tool: event.toolName, callId: event.toolCallId, isError: event.isError,
        result: result.text, truncated: result.truncated
      });
      safeAppend({
        ts: new Date().toISOString(),
        chatId,
        role: "assistant",
        type: "tool_result",
        callId: event.toolCallId,
        tool: event.toolName,
        result: recorded.value,
        attachments:
          recorded.attachments.length > 0
            ? recorded.attachments.map((attachment) => attachment.path)
            : undefined,
        isError: event.isError
      });
    }
  });

  try {
    const instructions = [
      onProgress && "若要调用工具完成多步任务，请先用一句面向用户的话说明接下来会做什么，再在同一轮开始执行。",
      artifactDirectory && `若用户需要交付文件，请把最终制品保存到工作目录下的 ${artifactDirectory}/，并在最终回复里说明。`
    ].filter(Boolean);
    const basePrompt = await buildTurnPrompt(chatId, text);
    const prompt = [...instructions, basePrompt].join("\n\n");
    debugPromptLog(chatId, prompt);
    debugToolsLog(chatSession.session, chatSession.skillRegistry, chatSession.fileSkillNames);
    signal?.throwIfAborted();
    const execution = chatSession.session.prompt(prompt);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    await execution;
    signal?.throwIfAborted();
  } finally {
    signal?.removeEventListener("abort", abort);
    input.onToolControl?.(undefined);
    input.onSteerControl?.(undefined);
    if (steering.size) agent.clearSteeringQueue();
    unsubscribe();
  }

  if (assistantError) throw new Error(assistantError);
  const directReply = stripThinkTags(replyBuffer);
  if (directReply) return directReply;
  throw new Error("模型执行结束，但没有返回结果。");
}

function extractAssistantText(message: unknown): string {
  if (!message || typeof message !== "object") {
    return "";
  }
  const m = message as { role?: string; content?: unknown };
  if (m.role !== "assistant") {
    return "";
  }
  if (typeof m.content === "string") {
    return m.content;
  }
  if (Array.isArray(m.content)) {
    const parts = m.content
      .map((item) => {
        if (!item || typeof item !== "object") {
          return "";
        }
        const c = item as {
          type?: string;
          text?: unknown;
          content?: unknown;
          value?: unknown;
        };
        if (typeof c.text === "string") {
          return c.text;
        }
        if (typeof c.content === "string") {
          return c.content;
        }
        if (typeof c.value === "string") {
          return c.value;
        }
        return "";
      })
      .filter((part) => part.length > 0);
    return parts.join("");
  }
  return "";
}

export async function chat(input: ChatInput): Promise<ChatOutput> {
  const sessionKey = resolveSessionKey(input.chatId, input.contextKey);
  const previous = chatTurns.get(sessionKey);
  const turn = (previous ? previous.catch(() => {}) : Promise.resolve()).then(() =>
    runChat(input, sessionKey)
  );
  chatTurns.set(sessionKey, turn);
  try {
    return await turn;
  } finally {
    if (chatTurns.get(sessionKey) === turn) {
      chatTurns.delete(sessionKey);
      if (input.ephemeral) {
        const session = chatSessions.get(sessionKey);
        chatSessions.delete(sessionKey);
        session?.session.dispose();
      }
    }
  }
}

async function runChat(input: ChatInput, sessionKey: string): Promise<ChatOutput> {
  input.signal?.throwIfAborted();
  debugLog(`chat start chatId=${input.chatId} sessionKey=${sessionKey}`);
  await appendHistoryEvent({
    ts: new Date().toISOString(),
    chatId: input.chatId,
    role: "user",
    type: "message",
    text: input.text
  });

  const piReply = await chatWithPi(input, sessionKey);
  const replyText = piReply ?? fallbackReply(input.text);
  if (!piReply) {
    debugLog("fallback reply used because piReply is null");
  }

  await appendHistoryEvent({
    ts: new Date().toISOString(),
    chatId: input.chatId,
    role: "assistant",
    type: "message",
    text: replyText
  });

  return { replyText };
}

import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import { ModelDiscoveryCache, readModelList } from "./model-discovery-cache.js";
import type { ThinkingLevel } from "./model-config.js";

type ProviderConfig = Parameters<ModelRegistry["registerProvider"]>[1];
type ChatModel = Extract<NonNullable<ProviderConfig["models"]>[number], { reasoning: boolean }>;
const BASE_URL = "https://api.deepseek.com/v1";
const LEVELS = ["low", "high", "max"] as const;

function reasoningModel(id: string, name: string, image: boolean, levels: string[] = [...LEVELS]): ChatModel {
  return {
    id, name, reasoning: Boolean(levels.length), input: image ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1_048_576,
    maxTokens: 8192,
    compat: { thinkingFormat: "deepseek", supportsReasoningEffort: true },
    thinkingLevelMap: {
      minimal: null, low: levels.includes("low") ? "low" : null,
      medium: null, high: levels.includes("high") ? "high" : null,
      xhigh: null, max: levels.includes("max") ? "max" : null,
    },
  };
}

const builtin = [
  reasoningModel("deepseek-flash", "DeepSeek-V4.1-Flash", true),
  reasoningModel("deepseek-v4-pro", "DeepSeek-V4-Pro", false),
];
const legacy: ChatModel[] = [
  { ...builtin[0], id: "deepseek-v4-flash" },
  { ...builtin[0], id: "deepseek-v4-flash-vision-exp" },
  { id: "deepseek-chat", name: "DeepSeek Chat (V3)", reasoning: false, input: ["text"], cost: builtin[0].cost, contextWindow: 65536, maxTokens: 8192 },
  { id: "deepseek-reasoner", name: "DeepSeek Reasoner (R1)", reasoning: true, input: ["text"], cost: builtin[0].cost, contextWindow: 65536, maxTokens: 8192 },
];

function providerSettings() {
  return {
    apiKey: process.env.DEEPSEEK_API_KEY?.trim(),
    baseUrl: (process.env.DEEPSEEK_BASE_URL || BASE_URL).replace(/\/+$/, ""),
  };
}

function parseCatalog(response: unknown) {
  const data = (response as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new Error("Invalid model catalog");
  const models = new Map<string, ChatModel>();
  for (const item of data.slice(0, 200)) {
    if (!item || typeof item.id !== "string" || !/^[\w.-]{1,128}$/.test(item.id)) continue;
    const known = builtin.find((model) => model.id === item.id);
    const input = Array.isArray(item.input_modalities) ? item.input_modalities : undefined;
    const output = Array.isArray(item.output_modalities) ? item.output_modalities : undefined;
    if ((input && !input.includes("text")) || (output && !output.includes("text"))) continue;
    // Only advertise unknown models when the provider confirms they are text-capable chat models.
    if (!known && (!input || !output || legacy.some((model) => model.id === item.id))) continue;
    const advertised = item.effort?.supported_levels;
    const levels = Array.isArray(advertised) ? LEVELS.filter((level) => advertised.includes(level))
      : known ? [...LEVELS] : [];
    const name = typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 120) : known?.name ?? item.id;
    const model = reasoningModel(item.id, name, input?.includes("image") ?? known?.input.includes("image") ?? false, levels);
    if (Number.isSafeInteger(item.context_window) && item.context_window > 0) model.contextWindow = item.context_window;
    if (Number.isSafeInteger(item.max_output_tokens) && item.max_output_tokens > 0) {
      model.maxTokens = Math.min(model.maxTokens, item.max_output_tokens);
    }
    models.set(model.id, model);
  }
  if (!models.size) throw new Error("Empty model catalog");
  return [...models.values()];
}

const discovery = new ModelDiscoveryCache<ChatModel[]>();

export async function listDeepSeekModels(apiKey: string, baseUrl = BASE_URL): Promise<ChatModel[]> {
  const endpoint = baseUrl === BASE_URL ? "https://api.deepseek.com/models" : baseUrl + "/models";
  return parseCatalog(await readModelList(endpoint, { headers: { Authorization: `Bearer ${apiKey}` } }));
}

export function refreshDeepSeekModels() {
  const { apiKey, baseUrl } = providerSettings();
  if (!apiKey) return;
  return discovery.refresh("deepseek", JSON.stringify([baseUrl, apiKey]), () => listDeepSeekModels(apiKey, baseUrl));
}

function snapshot({ baseUrl, apiKey } = providerSettings()) {
  return discovery.read("deepseek", JSON.stringify([baseUrl, apiKey])) ?? builtin;
}

const registered = new WeakMap<ModelRegistry, { baseUrl: string; apiKey: string; models: ChatModel[] }>();

export function registerDeepSeekModels(registry: ModelRegistry) {
  const { apiKey, baseUrl } = providerSettings();
  if (!apiKey) return;
  const models = snapshot({ apiKey, baseUrl });
  const previous = registered.get(registry);
  if (previous?.models === models && previous.apiKey === apiKey && previous.baseUrl === baseUrl) return;
  const merged = new Map([...builtin, ...legacy, ...models].map((model) => [model.id, model]));
  registry.registerProvider("deepseek", { baseUrl, apiKey, api: "openai-completions", models: [...merged.values()] });
  registered.set(registry, { apiKey, baseUrl, models });
}

export function deepSeekModelRefs() {
  if (!providerSettings().apiKey) return [];
  return snapshot().map((model) => `deepseek:${model.id}`);
}

export function canonicalThinkingLevel(model: { provider: string; compat?: unknown }, level: ThinkingLevel): ThinkingLevel {
  if (model.provider !== "deepseek" ||
      (model.compat as { thinkingFormat?: string } | undefined)?.thinkingFormat !== "deepseek") return level;
  if (level === "minimal") return "low";
  if (level === "medium" || level === "xhigh") return "high";
  return level;
}

import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import { ModelDiscoveryCache, readModelList } from "./model-discovery-cache.js";
import { deepSeekModelRefs, listDeepSeekModels, refreshDeepSeekModels, registerDeepSeekModels } from "./deepseek-models.js";
import { isThinkingLevel, splitModelRef, type ModelConfig, type ThinkingLevel } from "./model-config.js";

type ProviderConfig = Parameters<ModelRegistry["registerProvider"]>[1];
type ChatModel = Extract<NonNullable<ProviderConfig["models"]>[number], { reasoning: boolean }>;
type Row = Record<string, unknown>;
type Source = {
  id: string;
  baseUrl: string;
  apiKey?: string;
  api: Api;
  format?: "anthropic" | "gemini" | "router" | "ollama" | "lmstudio";
  compatible?: boolean;
  local?: boolean;
  idPattern?: RegExp;
};

const CLOUD_SOURCES: (Source & { key: string })[] = [
  { id: "openai", key: "OPENAI_API_KEY", baseUrl: "https://api.openai.com/v1", api: "openai-responses", idPattern: /^(gpt-[45]|o[134](?:-|$)|chatgpt-)/ },
  { id: "anthropic", key: "ANTHROPIC_API_KEY", baseUrl: "https://api.anthropic.com/v1", api: "anthropic-messages", format: "anthropic", idPattern: /^claude-/ },
  { id: "google", key: "GEMINI_API_KEY", baseUrl: "https://generativelanguage.googleapis.com/v1beta", api: "google-generative-ai", format: "gemini" },
  { id: "openrouter", key: "OPENROUTER_API_KEY", baseUrl: "https://openrouter.ai/api/v1", api: "openai-completions", format: "router" },
  { id: "groq", key: "GROQ_API_KEY", baseUrl: "https://api.groq.com/openai/v1", api: "openai-completions", idPattern: /^(llama-|openai\/gpt-oss|qwen\/|moonshotai\/kimi-|meta-llama\/llama-)/ },
  { id: "xai", key: "XAI_API_KEY", baseUrl: "https://api.x.ai/v1", api: "openai-responses", idPattern: /^grok-/ },
  { id: "mistral", key: "MISTRAL_API_KEY", baseUrl: "https://api.mistral.ai/v1", api: "mistral-conversations", idPattern: /^(mistral-|codestral-|devstral-|ministral-|magistral-|pixtral-)/ },
  { id: "kimi", key: "MOONSHOT_API_KEY", baseUrl: "https://api.moonshot.cn/v1", api: "openai-completions", idPattern: /^(kimi-|moonshot-v)/ },
  { id: "dashscope", key: "DASHSCOPE_API_KEY", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", api: "openai-completions", idPattern: /^(qwen|qwq)/ },
  { id: "bigmodel", key: "ZHIPU_API_KEY", baseUrl: "https://open.bigmodel.cn/api/paas/v4", api: "openai-completions", idPattern: /^glm-/ },
  { id: "minimax", key: "MINIMAX_API_KEY", baseUrl: "https://api.minimax.io/v1", api: "openai-completions", idPattern: /^MiniMax-M/i },
  { id: "minimax-cn", key: "MINIMAX_CN_API_KEY", baseUrl: "https://api.minimaxi.com/v1", api: "openai-completions", idPattern: /^MiniMax-M/i },
];

function compatibleSources(): Source[] {
  const sources: Source[] = [
    { id: "ollama", baseUrl: process.env.OLLAMA_BASE_URL || "http://localhost:11434/v1",
      apiKey: process.env.OLLAMA_API_KEY, api: "openai-completions", format: "ollama", local: true, compatible: true },
    { id: "lmstudio", baseUrl: process.env.LMSTUDIO_BASE_URL || "http://localhost:1234/v1",
      apiKey: process.env.LMSTUDIO_API_KEY, api: "openai-completions", format: "lmstudio", local: true, compatible: true },
  ];
  if (process.env.CUSTOM_OPENAI_BASE_URL && process.env.CUSTOM_OPENAI_API_KEY) {
    sources.push({ id: "custom-openai", baseUrl: process.env.CUSTOM_OPENAI_BASE_URL,
      apiKey: process.env.CUSTOM_OPENAI_API_KEY, api: "openai-completions", compatible: true });
  }
  if (process.env.CUSTOM_ANTHROPIC_BASE_URL && process.env.CUSTOM_ANTHROPIC_API_KEY) {
    sources.push({ id: "custom-anthropic", baseUrl: process.env.CUSTOM_ANTHROPIC_BASE_URL,
      apiKey: process.env.CUSTOM_ANTHROPIC_API_KEY, api: "anthropic-messages", format: "anthropic", compatible: true });
  }
  return sources;
}

function sourceBaseUrl(source: Source, baseUrl = source.baseUrl) {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return source.local && /^https?:\/\/[^/]+$/.test(trimmed) ? trimmed + "/v1" : trimmed;
}

function sources() {
  const cloud = CLOUD_SOURCES.flatMap(({ key, ...source }) => {
    const apiKey = process.env[key]?.trim();
    return apiKey ? [{ ...source, apiKey }] : [];
  });
  return [...cloud, ...compatibleSources()].map((source) =>
    ({ ...source, baseUrl: sourceBaseUrl(source) }));
}

interface ListedModel {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  image?: boolean;
  levels?: ThinkingLevel[];
  offSupported?: boolean;
}

const cache = new ModelDiscoveryCache<ListedModel[]>();
const connection = (source: Source) => JSON.stringify([source.baseUrl, source.apiKey]);
const snapshot = (source: Source) => cache.read(source.id, connection(source));
const rows = (value: unknown): Row[] => {
  if (!Array.isArray(value)) throw new Error("Invalid provider model list");
  return value.filter((item): item is Row => Boolean(item && typeof item === "object")).slice(0, 2000);
};
const record = (value: unknown): Row => value && typeof value === "object" ? value as Row : {};
const number = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
const label = (value: unknown) => typeof value === "string" && value.trim() ? value.trim().slice(0, 120) : undefined;
const tokens = (values: unknown): ThinkingLevel[] | undefined =>
  Array.isArray(values) ? values.filter(isThinkingLevel) : undefined;
const nonChat = /(?:^|[\/_-])(?:embed(?:ding)?s?|rerank\w*|whisper|tts|realtime|image|audio|vision-image|transcri\w*|moderation|ocr|video|search|guard|safeguard|deep-research|computer-use)(?:[\/_-]|$)/i;

function normalized(id: unknown, metadata: Omit<ListedModel, "id"> = {}): ListedModel[] {
  return typeof id === "string" && /^[^\s\x00-\x1f]{1,220}$/.test(id) ? [{ id, ...metadata }] : [];
}

function parseList(source: Source, data: Row): ListedModel[] {
  if (source.format === "gemini") {
    return rows(data.models).flatMap((item) => {
      if (!Array.isArray(item.supportedGenerationMethods) || !item.supportedGenerationMethods.includes("generateContent")) return [];
      const id = label(item.name)?.replace(/^models\//, "");
      return id && !nonChat.test(id) ? normalized(id, {
        name: label(item.displayName), contextWindow: number(item.inputTokenLimit), maxTokens: number(item.outputTokenLimit),
      }) : [];
    });
  }
  return rows(data.data).flatMap((item) => {
    if (typeof item.id !== "string" || nonChat.test(item.id) || item.type === "embedding") return [];
    if (source.format === "router") {
      const { input_modalities: input, output_modalities: output } = record(item.architecture);
      if (Array.isArray(output) && !output.includes("text")) return [];
      return normalized(item.id, { name: label(item.name), contextWindow: number(item.context_length),
        maxTokens: number(record(item.top_provider).max_completion_tokens),
        image: Array.isArray(input) ? input.includes("image") : undefined });
    }
    if (source.format === "anthropic") {
      const { image_input: image, effort } = record(item.capabilities);
      const supported = Object.entries(record(effort)).flatMap(([level, value]) =>
        isThinkingLevel(level) && record(value).supported === true ? [level] : []);
      return normalized(item.id, { name: label(item.display_name), contextWindow: number(item.max_input_tokens),
        maxTokens: number(item.max_tokens), image: record(image).supported === true || undefined,
        levels: supported.length ? supported : undefined });
    }
    return normalized(item.id, { name: label(item.name) ?? label(item.display_name),
      contextWindow: number(item.context_window) ?? number(item.context_length),
      maxTokens: number(item.max_output_tokens),
      image: typeof item.supports_image_in === "boolean" ? item.supports_image_in : undefined });
  });
}

async function readSource(source: Source): Promise<ListedModel[]> {
  const { baseUrl, apiKey, format } = source;
  const headers: Record<string, string> = {};
  if (apiKey) {
    if (format === "anthropic") Object.assign(headers, { "x-api-key": apiKey, "anthropic-version": "2023-06-01" });
    else if (format === "gemini") headers["x-goog-api-key"] = apiKey;
    else headers.Authorization = `Bearer ${apiKey}`;
  }
  const signal = AbortSignal.timeout(5_000);
  const get = (url: string) => readModelList(url, { headers, signal });
  const root = baseUrl.replace(/\/v1$/, "");
  if (format === "lmstudio" && root !== baseUrl) {
    try {
      return rows((await get(root + "/api/v1/models")).models).flatMap((item) => {
        if (item.type !== "llm") return [];
        const capabilities = record(item.capabilities);
        const instances = Array.isArray(item.loaded_instances) ? rows(item.loaded_instances) : [];
        const options = record(capabilities.reasoning).allowed_options;
        const levels = tokens(options)?.filter((level) => ["low", "medium", "high"].includes(level));
        const metadata = { name: label(item.display_name), image: capabilities.vision === true,
          contextWindow: number(item.max_context_length), levels: levels?.length ? levels : undefined,
          offSupported: Array.isArray(options) ? options.includes("off") : undefined };
        return [...normalized(item.key, metadata), ...instances.flatMap((entry) =>
          normalized(entry.id, { ...metadata, contextWindow: number(record(entry.config).context_length) ?? metadata.contextWindow }))];
      });
    } catch { /* Older versions expose the OpenAI-compatible list. */ }
  }
  if (format === "ollama" && root !== baseUrl) {
    try {
      const entries = rows((await get(root + "/api/tags")).models);
      const listed = entries.flatMap((entry) => normalized(entry.name ?? entry.model)).filter((entry) => !nonChat.test(entry.id));
      const result: ListedModel[] = [];
      // Read capability metadata in small batches without loading any model into memory.
      for (let i = 0; i < Math.min(listed.length, 40); i += 8) {
        const batch = await Promise.all(listed.slice(i, i + 8).map(async (entry) => {
          try {
            const details = await readModelList(root + "/api/show", { method: "POST",
              headers: { ...headers, "Content-Type": "application/json" }, signal, body: JSON.stringify({ model: entry.id }) });
            const capabilities = Array.isArray(details.capabilities) ? details.capabilities : undefined;
            if (capabilities && !capabilities.includes("completion")) return [];
            const values = record(details.thinking).values;
            const levels = tokens(values)?.filter((level) => ["low", "medium", "high"].includes(level));
            return [{ ...entry, image: capabilities?.includes("vision"), levels: levels?.length ? levels : undefined,
              offSupported: Array.isArray(values) ? values.includes(false) : undefined }];
          } catch { return [entry]; }
        }));
        result.push(...batch.flat());
      }
      return [...result, ...listed.slice(40)];
    } catch { /* Compatible proxies may only expose /models. */ }
  }
  if (format === "router") {
    try { return parseList(source, await get(baseUrl + "/models/user")); }
    catch { return parseList(source, await get(baseUrl + "/models")); }
  }
  if (format === "gemini" || format === "anthropic") {
    const result: ListedModel[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const params = new URLSearchParams();
      params.set(format === "gemini" ? "pageSize" : "limit", "100");
      if (cursor) params.set(format === "gemini" ? "pageToken" : "after_id", cursor);
      const data = await get(baseUrl + "/models?" + params);
      result.push(...parseList(source, data));
      cursor = label(format === "gemini" ? data.nextPageToken : data.has_more ? data.last_id : undefined);
      if (!cursor) break;
    }
    return result;
  }
  return parseList(source, await get(baseUrl + "/models"));
}

export async function discoverModelsForInit(id: string, apiKey: string, baseUrl?: string): Promise<ListedModel[]> {
  if (id === "deepseek") return listDeepSeekModels(apiKey).then((models) => models.map(({ id, name }) => ({ id, name }))).catch(() => []);
  const source = CLOUD_SOURCES.find((item) => item.id === id) ??
    compatibleSources().find((item) => item.id === id);
  const custom = id === "custom-openai" || id === "custom-anthropic";
  if (!source && !(custom && baseUrl)) return [];
  const resolved: Source = source ?? {
    id, baseUrl: baseUrl!, api: id === "custom-anthropic" ? "anthropic-messages" : "openai-completions",
    format: id === "custom-anthropic" ? "anthropic" : undefined, compatible: true,
  };
  try {
    const models = await readSource({ ...resolved, apiKey, baseUrl: sourceBaseUrl(resolved, baseUrl) });
    return [...new Map(models.filter(({ id }) => !resolved.idPattern || resolved.idPattern.test(id))
      .map((model) => [model.id, model])).values()];
  } catch {
    return [];
  }
}

export function refreshProviderModels() {
  return Promise.all([refreshDeepSeekModels(), ...sources().map((source) =>
    cache.refresh(source.id, connection(source), () => readSource(source), source.local ? 60 * 60 * 1000 : undefined))]);
}

export function startProviderDiscovery() {
  void refreshProviderModels();
  setInterval(() => { void refreshProviderModels(); }, 60 * 60 * 1000).unref();
}

const applied = new WeakMap<ModelRegistry, Map<string, {
  baseline: Readonly<NonNullable<ProviderConfig["models"]>>;
  snapshot: ListedModel[] | undefined;
}>>();

function modelDefinition(source: Source, row: ListedModel, known?: Model<Api>, override?: ModelConfig["models"][string]): ChatModel {
  const levels = override?.thinkingLevels ?? row.levels;
  const contextWindow = override?.contextWindow ?? row.contextWindow ?? known?.contextWindow ?? 32768;
  const compat = source.api === "openai-completions" && !known && (source.compatible || source.id === "dashscope" || source.id === "bigmodel")
    ? { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: Boolean(levels?.some((level) => level !== "off")) }
    : known?.compat;
  return {
    ...known, id: row.id, name: override?.name ?? row.name ?? known?.name ?? row.id,
    api: known?.api ?? source.api,
    input: override?.input ?? (row.image === undefined ? known?.input ?? ["text"] : row.image ? ["text", "image"] : ["text"]),
    contextWindow, maxTokens: Math.min(override?.maxTokens ?? row.maxTokens ?? known?.maxTokens ?? 8192, contextWindow),
    cost: known?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, compat,
    reasoning: levels ? levels.some((level) => level !== "off") : known?.reasoning ?? false,
    thinkingLevelMap: levels ? {
      off: row.offSupported === false ? null : source.compatible ? "none" : known?.thinkingLevelMap?.off,
      ...Object.fromEntries(["minimal", "low", "medium", "high", "xhigh", "max"].map((level) =>
        [level, levels.includes(level as ThinkingLevel) ? level : null]))
    } : known?.thinkingLevelMap,
  };
}

export function registerDiscoveredModels(registry: ModelRegistry, config?: ModelConfig) {
  registerDeepSeekModels(registry);
  let registrations = applied.get(registry);
  if (!registrations) applied.set(registry, registrations = new Map());
  const manualRefs = config ? Object.keys(config.models) : [process.env.STUPID_MODEL ?? ""];
  for (const source of sources()) {
    const previous = registrations.get(source.id);
    const listed = snapshot(source);
    if (previous && previous.snapshot === listed) continue;
    const provider = registry.getProvider(source.id);
    const baseline = previous?.baseline ?? (provider?.getAllModels?.() ?? provider?.getModels() ?? []);
    const base = new Map(baseline.map((model) => [model.id, model]));
    const models = new Map(base);
    const template = source.id === "kimi" ? "moonshotai-cn" : source.id === "bigmodel" ? "zai" : undefined;
    const known = (id: string) => {
      const model = base.get(id);
      return model && "reasoning" in model ? model as Model<Api> : template ? registry.find(template, id) : undefined;
    };
    const manualIds = manualRefs.filter((ref) => ref.startsWith(source.id + ":")).map((ref) => splitModelRef(ref)[1]);
    const fallback = template ? registry.getModelsOfType("chat", template).map(({ id }) => ({ id })) : [];
    const candidates = new Map<string, ListedModel>((listed ?? fallback).map((row) => [row.id, row]));
    for (const id of manualIds) if (!candidates.has(id)) candidates.set(id, { id });
    for (const { id, ...data } of candidates.values()) {
      const existing = known(id);
      if (!existing && !source.compatible && !source.idPattern?.test(id) && !["gemini", "router"].includes(source.format ?? "")) continue;
      const override = source.compatible ? config?.models[`${source.id}:${id}`] : undefined;
      if (existing?.provider === source.id && !override && !Object.values(data).some((value) => value !== undefined)) continue;
      const model = modelDefinition(source, { id, ...data }, existing, override);
      // Alias the SDK's capability metadata while keeping requests on the configured endpoint.
      if (existing && existing.provider !== source.id) model.baseUrl = source.baseUrl;
      models.set(id, model);
    }
    if ((listed && (models.size || previous?.snapshot?.length)) || fallback.length || manualIds.length) {
      registry.registerProvider(source.id, source.compatible ? {
        baseUrl: source.baseUrl, apiKey: source.apiKey || source.id, api: source.api, models: [...models.values()],
      } : { models: [...models.values()].map((model) =>
        "reasoning" in model && !model.baseUrl ? { ...model, baseUrl: source.baseUrl } : model) });
    }
    registrations.set(source.id, { baseline, snapshot: listed });
  }
}

export function automaticModelRefs(registry: ModelRegistry) {
  const active = new Map(sources().map((source) => [source.id, snapshot(source)]));
  const deepseek = deepSeekModelRefs();
  const discovered = new Map([...active].flatMap(([provider, list]) =>
    list === undefined ? [] : [[provider, new Set(list.map((model) => model.id))] as const]));
  return registry.getAvailable().flatMap((model) => {
    if (nonChat.test(model.id)) return [];
    if (active.has("kimi") && (model.provider === "moonshotai-cn" || model.provider === "moonshotai")) return [];
    const ref = `${model.provider}:${model.id}`;
    if (model.provider === "deepseek" && deepseek.length) return deepseek.includes(ref) ? [ref] : [];
    const published = discovered.get(model.provider);
    return !published || published.has(model.id) ? [ref] : [];
  });
}

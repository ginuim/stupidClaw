/** 各 provider 缺失 API Key 时提示用户配置的环境变量。 */
export const PROVIDER_ENV_KEY_MAP: Record<string, string> = {
  minimax: "MINIMAX_API_KEY",
  "minimax-cn": "MINIMAX_CN_API_KEY",
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  google: "GEMINI_API_KEY",
  groq: "GROQ_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  xai: "XAI_API_KEY",
  "kimi-coding": "KIMI_API_KEY",
  huggingface: "HF_TOKEN",
  ollama: "OLLAMA_BASE_URL",
  deepseek: "DEEPSEEK_API_KEY",
  mistral: "MISTRAL_API_KEY",
  kimi: "MOONSHOT_API_KEY",
  dashscope: "DASHSCOPE_API_KEY",
  bigmodel: "ZHIPU_API_KEY",
  "custom-openai": "CUSTOM_OPENAI_API_KEY",
  "custom-anthropic": "CUSTOM_ANTHROPIC_API_KEY"
};

/** 各家接口对「上下文超限」的措辞不同，统一识别。 */
const CONTEXT_LIMIT_PATTERN =
  /context window|maximum context|too many tokens|prompt is too long|context length|exceeds limit/i;

function contextOverflowMessage(original: string): Error {
  const preview = original.length > 300 ? `${original.slice(0, 300)}…` : original;
  return new Error(
    `本轮上下文超出模型上限（原始错误：${preview}）。` +
      "可以新开一个会话继续，或让我用 query_history 按关键词检索历史，而不是整段回放。"
  );
}

/**
 * 把模型/供应商错误转成用户看得懂的一句话：
 * 1. 上下文超限 → 提示新开会话或按关键词检索历史，而不是裸 400；
 * 2. 缺少 API Key → 按 STUPID_MODEL 指向的 provider 给出可操作提示。
 */
export function normalizeModelError(error: unknown, configuredModel = process.env.STUPID_MODEL ?? ""): Error {
  const rawMessage = error instanceof Error ? error.message : String(error);
  if (CONTEXT_LIMIT_PATTERN.test(rawMessage)) {
    return contextOverflowMessage(rawMessage);
  }

  const keyMatch = rawMessage.match(/No API key found for ([\w-]+)/i);
  if (!keyMatch) {
    return error instanceof Error ? error : new Error(rawMessage);
  }

  const missingProvider = keyMatch[1];
  const configuredProvider = configuredModel.includes(":") ? configuredModel.split(":")[0] : "";

  if (configuredProvider && configuredProvider !== missingProvider) {
    const configuredKey = PROVIDER_ENV_KEY_MAP[configuredProvider] ?? `${configuredProvider.toUpperCase()}_API_KEY`;
    return new Error(
      `当前 STUPID_MODEL=${configuredModel}，但运行时提示缺少 ${missingProvider} 的 API Key。` +
        `这通常表示已回退到默认 provider。请确认 ${configuredKey} 已正确配置，且 STUPID_MODEL 的 provider/model_id 拼写正确。`
    );
  }

  const missingKey = PROVIDER_ENV_KEY_MAP[missingProvider];
  if (missingKey) {
    return new Error(`缺少 ${missingProvider} 的 API Key，请在 .env 中配置 ${missingKey}。`);
  }
  return new Error(`缺少 ${missingProvider} 的 API Key，请检查 .env 中对应 provider 的密钥配置。`);
}

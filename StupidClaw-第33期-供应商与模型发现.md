# StupidClaw 第 33 期 · 模型发现与思考档位

控制台的模型菜单支持搜索模型名、ID 和供应商。执行主机用 Pi SDK 的模型目录与推理协议，并用已配置供应商的列表接口刷新可选模型。DeepSeek V4.1 Flash 和 V4 Pro 显示「关闭、低、高、最大」。旧配置或任务记录里的 `minimal` 沿用「低」，`medium` 和 `xhigh` 沿用「高」。[Pi 供应商实现](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/providers.md) · [DeepSeek 思考模式](https://api-docs.deepseek.com/guides/thinking_mode/)

## 云供应商

在执行主机的 `.env` 填入对应密钥并重启。可同时配置多家，也可以用 `STUPID_MODEL=provider:model_id` 固定首选模型。

| 供应商 | 配置变量 |
| --- | --- |
| OpenAI、Anthropic、Google Gemini | `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`GEMINI_API_KEY` |
| DeepSeek、Kimi、阿里云百炼、智谱 | `DEEPSEEK_API_KEY`、`MOONSHOT_API_KEY`、`DASHSCOPE_API_KEY`、`ZHIPU_API_KEY` |
| MiniMax 国内、MiniMax 国际 | `MINIMAX_CN_API_KEY`、`MINIMAX_API_KEY` |
| OpenRouter、Groq、xAI、Mistral | `OPENROUTER_API_KEY`、`GROQ_API_KEY`、`XAI_API_KEY`、`MISTRAL_API_KEY` |

云端目录成功后每 24 小时刷新一次。请求失败时保留进程内上一份可用目录，约 1 小时后再试。首次失败时使用 Pi 的内置目录和本地配置。账号列表只返回 ID 时，思考和视觉能力优先沿用 Pi 已知的模型定义。DeepSeek 可以通过 `DEEPSEEK_BASE_URL` 配置兼容代理，模型列表从该地址下的 `/models` 读取。API Key 留在执行主机。[DeepSeek 模型列表](https://api-docs.deepseek.com/api/list-models/) · [Kimi 模型列表](https://platform.kimi.com/docs/api/list-models) · [Claude 模型列表](https://platform.claude.com/docs/en/api/http/models) · [Gemini 模型列表](https://ai.google.dev/api/models)

## Ollama、LM Studio 和兼容服务

- Ollama 默认使用 `http://localhost:11434/v1`。发现已安装模型时读取 `/api/tags` 和 `/api/show`，有明确的命名思考档位时才展示这些选项。可配置 `OLLAMA_BASE_URL` 和可选的 `OLLAMA_API_KEY`。[Ollama API](https://github.com/ollama/ollama/blob/main/docs/api.md)
- LM Studio 默认使用 `http://localhost:1234/v1`。开启本地服务器后读取其原生目录，旧版本可用兼容的 `/v1/models`。可配置 `LMSTUDIO_BASE_URL` 和可选的 `LMSTUDIO_API_KEY`。[LM Studio 模型列表](https://lmstudio.ai/docs/developer/rest/list)
- 自定义服务使用 `CUSTOM_OPENAI_BASE_URL` 与 `CUSTOM_OPENAI_API_KEY`，或 `CUSTOM_ANTHROPIC_BASE_URL` 与 `CUSTOM_ANTHROPIC_API_KEY`。服务支持模型列表时可自动发现，也可以指定精确模型 ID。多个自定义供应商可沿用 Pi 的 `~/.pi/agent/models.json`。[Pi 自定义模型配置](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md)

本地目录约每小时刷新一次。重新打开选择菜单会读取主机当前目录。初始化向导也会尝试从所选供应商获取模型，并提供手动输入。

## 固定可用模型和能力

设置 `STUPID_MODELS_FILE=./models.json` 可限制控制台的可选范围，并配置默认模型和回退。下面的示例给一个自定义兼容服务声明输入类型和实际档位。

```json
{
  "defaultModel": "custom-openai:my-model",
  "models": {
    "custom-openai:my-model": {
      "name": "团队模型",
      "input": ["text", "image"],
      "contextWindow": 32768,
      "maxTokens": 8192,
      "thinkingLevels": ["off", "high"],
      "thinkingLevel": "high"
    }
  }
}
```

`name`、`input`、`contextWindow`、`maxTokens` 和 `thinkingLevels` 可为 Ollama、LM Studio 和两种自定义兼容配置覆盖默认元数据。填写端点实际支持的能力即可。无显式清单时，控制台列出通过主机配置可用的聊天模型。

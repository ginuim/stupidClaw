# Veloce 第 25 期 · 模型切换与回退

执行主机可以维护一份 JSON 模型清单。Telegram、StupidIM 和定时任务从清单里的默认模型开始。控制台可以在同一个会话里为下一条消息选择其他模型和思考等级。

## 配置执行主机

在执行主机的启动目录复制模板。

```bash
cp models.example.json models.json
```

在执行主机的 `.env` 加入以下配置，并填写所用供应商的密钥。

```dotenv
STUPID_MODELS_FILE=./models.json
DEEPSEEK_API_KEY=你的密钥
```

`STUPID_MODELS_FILE` 的相对路径从进程启动目录解析。共用代码的多个实例可以在各自的 `.env` 里指定不同的绝对路径。修改清单、密钥或地址后重启对应执行主机。

```json
{
  "defaultModel": "deepseek:deepseek-flash",
  "models": {
    "deepseek:deepseek-flash": { "thinkingLevel": "high" },
    "ollama:qwen2.5-coder:7b": { "thinkingLevel": "off" }
  },
  "fallback": ["ollama:qwen2.5-coder:7b"]
}
```

- `models` 的键是 `provider:model_id`。模型 ID 可以带冒号，例如 Ollama 的模型标签。各模型可指定默认 `thinkingLevel`，省略时为 `off`。
- `defaultModel` 和 `fallback` 项都要在 `models` 里声明。回退项按数组顺序尝试。省略 `fallback` 或设成空数组即可关闭回退。
- API Key 和 Base URL 沿用各供应商的环境变量。示例里的 Ollama 备用模型需要事先在本机安装。每个内置自定义供应商可以配置多个模型 ID，并共用对应的 Base URL 和密钥。
- 没有设置 `STUPID_MODELS_FILE` 时，继续使用初始化向导生成的 `STUPID_MODEL` 与可选的 `STUPID_THINKING_LEVEL`。控制台还会展示从云供应商和本地端点发现的模型。参见[第 33 期 · 模型发现与思考档位](./StupidClaw-第33期-供应商与模型发现.md)。

## 在控制台切换

连接后，输入框下方显示可选模型及它支持的思考等级。选择作用于当前控制台标签页后续提交的消息。切换模型时，思考等级先恢复为该模型的配置值，再按需调整。同一个会话保留上下文。任务入队时会记录所选模型和思考等级，手动重试会沿用该记录。

本地控制台和远程控制台都向执行主机读取模型清单。远程使用时需要更新执行主机和提供控制台页面的 relay。清单响应仅包含模型标识、名称和思考等级。

## 回退时发生什么

遇到认证失败、额度或限流问题、网络故障或供应商服务错误时，Veloce 会在工具尚未开始执行的前提下尝试下一项，并把切换写进任务日志。备用模型使用自己的思考等级。工具一旦启动，本轮后续模型错误直接结束任务，以免重复执行已发出的操作。取消任务会停止继续尝试。

回退成功后会记住这次选中的模型，同一会话在 10 分钟内直接从它开始，不再先请求已知失效的首选模型，省掉每轮一次注定失败的调用。冷却期结束后重新从首选模型开始，首选恢复可用就自动回到它；用户手动选择模型则立即清除这条记忆。备用模型自己也失败时，链上仍保留首选模型作为下一站。冷却时长可用 `STUPID_FALLBACK_STICKY_MS` 调整（毫秒），设为 `0` 即关闭该行为，恢复每轮从头尝试。

回退可以跨供应商，备用供应商会收到当前会话上下文。模型调用失败时，控制台仍会显示最终错误。

参考 [Hermes Agent 的回退配置](https://hermes-agent.nousresearch.com/docs/user-guide/features/fallback-providers)。

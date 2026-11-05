# 第 13 期：升级 Pi SDK

本期从 0.57.1 升级至 1.4.0。上游已迁移包作用域，旧的 @mariozechner 包在 0.73.1 后停止发布；使用 @earendil-works/pi-coding-agent 和 @earendil-works/pi-ai。

## 安装与运行

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm dev
```

现有 .env 配置可继续使用；Ollama 的 STUPID_MODEL=ollama:qwen2.5-coder:7b 会保留完整模型 ID。

## 接口迁移

ModelRuntime.create() 是异步入口，替代 AuthStorage。运行时 API Key 设置需要 await。ModelRegistry 以同一 ModelRuntime 构建，createAgentSession 通过 modelRuntime 接收该实例，保证自定义 provider 与认证一致。

DefaultResourceLoader 显式设置 cwd 和 agentDir。createAgentSession 的 tools 改为工具名称列表；传入 read/bash/edit/write 和全部自定义技能名称，customTools 继续负责定义技能。

所有源码导入改为新的 npm 作用域，两个 Pi 依赖固定为 1.4.0，避免自动跨版本引入接口变化。ws 升级满足上游 OpenAI SDK 的 peer 依赖。

## 验证边界

类型检查、7 项现有测试和构建通过。临时目录中完成 ModelRuntime、模型注册、ResourceLoader 和内存会话创建，确认四个基础工具可用，测试后清理目录。此验证不调用供应商 API；真实模型请求、Telegram 和 StupidIM 仍需配置后端到端验收。

上游迁移说明：https://pi.dev/changelog/2026/5/7/pi-has-a-new-home

### DeepSeek Flash 的思考模式

`STUPID_MODEL=deepseek:deepseek-flash` 可选择 DeepSeek V4.1 Flash。默认 `STUPID_THINKING_LEVEL=off`，请求会明确关闭思考；也可设为 `low`、`high` 或 `max`。思考过程可能增加输出 token 用量。可选的 `DEEPSEEK_BASE_URL` 用于配置兼容代理地址；修改配置后重启服务。

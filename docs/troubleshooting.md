# StupidClaw 常见故障排查

---

## 启动即崩溃

**现象**：`pnpm dev` 后立即打印错误并退出。

**原因 1：缺少 `TELEGRAM_BOT_TOKEN`**

```
[fatal] Missing TELEGRAM_BOT_TOKEN
```

解法：`cp .env.example .env`，然后填入 BotFather 给你的 token。

**原因 2：真有另一个实例在跑**

```
[fatal] Another polling instance is already running (pid 12345, lock file: .stupidClaw/polling.lock)
```

同一个数据目录（默认 `.stupidClaw/`，可用 `STUPID_DATA_DIR` 改）同时只能跑一个实例。
先停掉旧进程；如果确认是残留锁（报错里的 pid 已经不存在），程序启动时会自动清理并打印
`[warn] 清理残留的单实例锁（pid ... 已不存在）`，不用手动干预。

想同时跑多个实例，就给每个实例配置不同的 `STUPID_DATA_DIR`（端口、Bot Token 也要分开）。

---

## Bot 收到消息但没有回复

**排查步骤：**

1. 确认日志里有 `[ok] chatId=... updateId=...`，如果没有说明请求到模型服务失败。
2. 检查 `STUPID_MODEL` 对应的 API Key 是否填写，以及账户是否有余额。
3. 开启详细日志：

```bash
DEBUG_STUPIDCLAW=1 pnpm dev
```

4. 查看 `[debug][engine]` 输出，确认 `selectedProvider` 和 `selectedModelId` 是否符合预期。

**API Key 未填写时的 fallback 行为：**

引擎会回显用户输入，而不是真正调用模型。这是刻意设计的 fallback，方便无 key 时验证传输层是否工作正常。

---

## Telegram Polling 报错 HTTP 409

**现象**：

```
[error] telegram polling failed: getUpdates failed: HTTP 409
```

**原因**：Telegram 规定同一 Bot 在同一时刻只能有一个 `getUpdates` 长轮询连接。409 Conflict 表示已有别的客户端在拉取该 Bot 的更新。

**常见场景：**

1. **多实例同时跑**：同一个 token 在多个终端、多台机器、或本机 + 服务器上同时跑 `pnpm dev`。
2. **Webhook 未清除**：Bot 已注册 Webhook，但你又用 Polling 模式启动。Telegram 会把更新推给 Webhook，Polling 拿不到，可能触发冲突。
3. **残留进程**：上次 `pnpm dev` 没正常退出，进程仍在后台运行，新的实例与之冲突。

**解法：**

1. 只保留一个 Polling 实例，关掉其余终端/进程。
2. 若曾用过 Webhook，切回 Polling 时会自动 `deleteWebhook`；若仍有问题，手动清除：

   ```bash
   curl "https://api.telegram.org/bot<TOKEN>/deleteWebhook"
   ```

3. 查杀残留进程：

   ```bash
   pkill -f "tsx src/index.ts"
   # 或按 PID
   kill <pid>
   ```

---

## Telegram 报 `fetch failed`（设置了代理却不生效）

**现象**：日志反复出现

```
[error] telegram polling failed: fetch failed
```

`curl https://api.telegram.org` 超时，但加上 `-x http://127.0.0.1:<port>` 后正常；Node 进程里仍然直连超时（底层是 `UND_ERR_CONNECT_TIMEOUT`，尝试连接的是 Telegram 的公网 IP）。

**原因**：`@earendil-works/pi-coding-agent` 依赖 `undici@8`。该模块首次加载时会把默认 `Agent` 写入全局 dispatcher（`Symbol.for('undici.globalDispatcher.1')`，经 `Dispatcher1Wrapper` 镜像），覆盖 Node `--use-env-proxy` 创建的 `EnvHttpProxyAgent`。此后所有 `fetch`（Telegram 轮询、模型请求）都不再走代理。

验证：

```bash
node --use-env-proxy -e "console.log(globalThis[Symbol.for('undici.globalDispatcher.1')].constructor.name)"
# 输出 EnvHttpProxyAgent；import @earendil-works/pi-coding-agent 之后会变成 Dispatcher1Wrapper
```

**解法**：在应用模块加载前重新安装代理 dispatcher。仓库自带 `scripts/proxy-preload.mjs`：

```bash
NODE_OPTIONS="--import file://$PWD/scripts/proxy-preload.mjs" \
HTTPS_PROXY=http://127.0.0.1:1235 \
HTTP_PROXY=http://127.0.0.1:1235 \
NO_PROXY=127.0.0.1,localhost \
pnpm dev
```

注意：

- 只设 `HTTPS_PROXY` 不生效；只加 `--use-env-proxy` 也会被 `undici@8` 覆盖。
- `NO_PROXY` 必须包含 `127.0.0.1,localhost`，否则本机 StupidIM / 任务台请求也会被送进代理。
- 代理端口按实际环境修改（示例 `1235` 是 HTTP 代理，SOCKS 常见 `1234`）。
- 不需要代理的网络环境不要加这些变量。

---

## Webhook 模式收不到消息

Webhook 需要公网 HTTPS 地址。本地开发建议优先用 Polling 模式（`TELEGRAM_MODE=polling`）。

如果你必须用 Webhook，排查清单：

1. `TELEGRAM_WEBHOOK_URL` 必须是 `https://` 开头的公网地址。
2. 该地址必须能被 Telegram 服务器访问（不能是 `localhost`）。
3. SSL 证书必须有效（自签名不行，除非上传给 Telegram）。
4. `PORT` 与实际监听端口一致。
5. 在 Telegram 控制台验证 webhook 是否设置成功：

```bash
curl "https://api.telegram.org/bot<TOKEN>/getWebhookInfo"
```

返回结果中 `url` 字段应为你的回调地址，`last_error_message` 应为空。

**从 Webhook 切回 Polling：**

```bash
TELEGRAM_MODE=polling pnpm dev
```

Polling 启动时会自动调用 `deleteWebhook` 清除已注册的回调地址。

---

## Cron 定时任务没有触发

1. 检查 `.stupidClaw/cron_jobs.json` 中任务是否存在，`enabled` 是否为 `true`。
2. 检查 `cronExpr` 格式，StupidClaw 使用标准 5 段 cron 表达式（分 时 日 月 周）：

   ```
   # 每天早上 8 点
   0 8 * * *
   
   # 每小时整点
   0 * * * *
   
   # 每 5 分钟
   */5 * * * *
   ```

3. 系统时区与你的预期是否一致？Cron 按本机时区执行。
4. 查看当日 history 文件确认是否有触发记录：

   ```bash
   cat .stupidClaw/history/$(date +%Y-%m-%d).jsonl
   ```

5. 开启调试日志查看调度器输出：

   ```bash
   DEBUG_STUPIDCLAW=1 pnpm dev
   ```

---

## 技能（Skill）调用失败

**现象**：模型声称执行了操作但实际没有发生。

1. 确认技能已注册：让 Bot 执行 `list_available_skills` 列出所有可用技能。
2. 检查参数格式是否正确：开启 `DEBUG_PROMPT=1` 查看完整 prompt，确认工具描述是否清晰。
3. 文件类技能（读写）只允许操作 `.stupidClaw/` 目录下的文件。访问 `../src/` 或绝对路径会被拒绝：

   ```
   路径越界：不允许访问沙盒外的路径
   ```

---

## Profile 记忆丢失

Profile 保存在 `.stupidClaw/profile.md`，该文件不在 git 追踪范围内（`.gitignore` 中排除）。

- 如果你清空了 `.stupidClaw/` 目录，profile 会丢失。
- 重启进程不会丢失 profile，它是文件持久化的。
- 备份方式：定期复制 `.stupidClaw/profile.md` 到安全位置。

---

## 环境变量速查表

| 变量 | 必填 | 说明 |
|------|------|------|
| `STUPID_MODEL` | 推荐 | 模型选择，格式 `provider:model_id`，如 `deepseek:deepseek-chat` |
| `TELEGRAM_BOT_TOKEN` | 否 | BotFather 提供的 Bot token，不填则只能用 StupidIM |
| `MINIMAX_CN_API_KEY` | 按需 | MiniMax 国内站 API Key |
| `OPENAI_API_KEY` | 按需 | OpenAI API Key |
| `ANTHROPIC_API_KEY` | 按需 | Anthropic API Key |
| `DEEPSEEK_API_KEY` | 按需 | DeepSeek 官方 API Key |
| `MOONSHOT_API_KEY` | 按需 | Kimi / Moonshot AI API Key |
| `DASHSCOPE_API_KEY` | 按需 | 阿里云 DashScope API Key |
| `ZHIPU_API_KEY` | 按需 | 智谱 bigmodel.cn API Key |
| `OPENROUTER_API_KEY` | 按需 | OpenRouter API Key |
| `GROQ_API_KEY` | 按需 | Groq API Key |
| `TELEGRAM_MODE` | 否 | `polling`（默认）或 `webhook` |
| `TELEGRAM_WEBHOOK_URL` | Webhook 时必填 | 公网 HTTPS 回调地址 |
| `TELEGRAM_WEBHOOK_SECRET` | 否 | Webhook 请求验签密钥 |
| `TELEGRAM_WEBHOOK_PATH` | 否 | 默认 `/telegram/webhook` |
| `PORT` | 否 | 服务端口，默认 `8080` |
| `STUPID_IM_TOKEN` | 否 | StupidIM 网页端访问密钥 |
| `DEBUG_STUPIDCLAW` | 否 | 设为 `1` 开启引擎调试日志 |
| `DEBUG_PROMPT` | 否 | 设为 `1` 打印每次发给模型的完整 prompt |

# 用 PM2 常驻运行（本机现状）

## 现在的架构

```
launchd (local.ginuim.pm2, 登录时触发)
   └─ pm2 resurrect  ← 读 ~/.pm2/dump.pm2
        └─ pm2 daemon
             └─ stupidclaw  (scripts/pm2-start.sh → node --import tsx src/index.ts)
                  ├─ 127.0.0.1:8788  任务台
                  └─ *:8081          StupidIM 网页端 / Telegram 轮询
```

- pm2 装在用户目录，不需要 sudo：`/Users/ginuim/.local/bin/pm2`（`npm i -g --prefix ~/.local pm2`）。
- 开机自启是**登录级**的 LaunchAgent：`~/Library/LaunchAgents/local.ginuim.pm2.plist`，登录后执行 `pm2 resurrect`。
- 代理：`HTTPS_PROXY/HTTP_PROXY=http://127.0.0.1:1235`（crown-cli 提供）；undici 的全局 dispatcher 由 `scripts/proxy-preload.mjs` 通过 `NODE_OPTIONS=--import ...` 提前接管，否则 pi-coding-agent 会把代理覆盖掉。
- 单实例锁：`.stupidClaw/polling.lock`。`scripts/pm2-start.sh` 只在锁里的 PID 已死时才删锁，避免 kill -9 / 断电后起不来。

## 常用命令

```bash
export PATH=/Users/ginuim/.local/bin:$PATH   # zsh 已包含则不用

pm2 ls                      # 当前进程
pm2 logs stupidclaw         # 实时日志（默认 ~/.pm2/logs/stupidclaw-*.log）
pm2 restart stupidclaw      # 重启（改了 .env 必须重启才生效）
pm2 stop stupidclaw
pm2 reload ecosystem.config.cjs   # 改了 ecosystem 之后
pm2 save                    # 把当前进程列表写进 dump.pm2，自启动靠它
pm2 monit                   # CPU/内存
```

新增/修改进程后一定要 `pm2 save`，否则重启后不会恢复。

## 再复制实例（给家人）

每个实例必须是**独立目录**：`.env`、`.stupidClaw/`（历史、锁、工作区）、端口都在目录内，同一个目录起两个会抢锁。

```bash
cd /Users/ginuim/Workspace/apps
rsync -a --exclude node_modules --exclude .git veloce_tao/ veloce_tao_family1/
cd veloce_tao_family1 && pnpm install --frozen-lockfile
```

然后改这个副本的 `.env`：

| 变量 | 主实例 | family1 示例 | 说明 |
| --- | --- | --- | --- |
| `PORT` | 8081 | 8082 | 网页端端口，不能撞 |
| `TELEGRAM_BOT_TOKEN` | 9093… | 另建一个 bot | **同一个 bot 不能两个实例同时轮询**，会 HTTP 409 |
| `TELEGRAM_ALLOWED_CHAT_IDS` | 8254533614 | 家人的 chat id | 白名单 |
| `STUPID_IM_TOKEN` | 585f… | 重新随机 | 网页端鉴权 |
| `STUPID_TASK_PORT` | 8788 | 8789 | 任务台端口 |
| `STUPID_RELAY_URL` | veloce.reaidea.com | 可共用 | WebRTC 信令 |

再在 `ecosystem.config.cjs` 的 `INSTANCES` 里加一行：

```js
{ name: "stupidclaw-family1", dir: "/Users/ginuim/Workspace/apps/veloce_tao_family1" },
```

最后：

```bash
pm2 start ecosystem.config.cjs
pm2 save
```

代理、NODE_OPTIONS、锁清理都由 ecosystem 自动按目录推导，不用重复配。

## 备注

- 真正的“开机”（未登录）启动需要 LaunchDaemon，得输一次密码：`sudo env PATH=$PATH pm2 startup launchd -u ginuim --hp /Users/ginuim`。当前用的是登录级 agent，个人 Mac 一般够用；两者同时存在会重复 resurrect，二选一。
- 卸载自启动：`launchctl bootout gui/$(id -u)/local.ginuim.pm2` 并删掉 plist。
- 日志没有轮转，跑久了可以装 `pm2 install pm2-logrotate`，或定期 `pm2 flush`。

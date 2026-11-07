# 用 PM2 常驻运行（本机现状）

## 现在的架构

```
launchd (local.ginuim.pm2, 登录时触发)
   └─ pm2 resurrect  ← 读 ~/.pm2/dump.pm2
        └─ pm2 daemon
             └─ stupidclaw  (scripts/pm2-start.sh → node --import tsx src/index.ts)
                  ├─ 数据目录（默认 <cwd>/.stupidClaw，可用 STUPID_DATA_DIR 改）
                  ├─ 127.0.0.1:8788  任务台
                  └─ *:8081          StupidIM 网页端 / Telegram 轮询
```

- pm2 装在用户目录，不需要 sudo：`/Users/ginuim/.local/bin/pm2`（`npm i -g --prefix ~/.local pm2`）。
- 开机自启是**登录级**的 LaunchAgent：`~/Library/LaunchAgents/local.ginuim.pm2.plist`，登录后执行 `pm2 resurrect`。
- 代理：`HTTPS_PROXY/HTTP_PROXY=http://127.0.0.1:1235`（crown-cli 提供）；undici 的全局 dispatcher 由 `scripts/proxy-preload.mjs` 通过 `NODE_OPTIONS=--import ...` 提前接管，否则 pi-coding-agent 会把代理覆盖掉。
- 单实例锁：`<数据目录>/polling.lock`。应用启动时会检查锁里的 PID，已死（kill -9 / 断电 / pm2 强杀）就自动清理，所以崩溃后能自己恢复；锁跟着数据目录走，不同实例互不干扰。

## 数据目录（STUPID_DATA_DIR）

`history/`、`workspace/`、`skills/`、`personas/`、`profile.md`、`cron_jobs.json`、`polling.lock` 都在这个目录里，默认 `<启动目录>/.stupidClaw`。

```bash
# .env 或实例 env 文件里
STUPID_DATA_DIR=/Users/ginuim/stupidclaw/data/family1
```

- 相对路径按启动目录（pm2 的 `cwd`）解析，支持 `~` 和 `~/xxx`。
- 路径在**运行时**解析，所以写进 `.env` 也能生效（不是启动命令的环境变量才行）。
- 锁跟着数据目录走：不同 `STUPID_DATA_DIR` = 不同实例，互不干扰；指向同一个目录时，第二个实例会被锁拦住（这是故意的，避免两份进程写同一份历史）。

## 常用命令

```bash
export PATH=/Users/ginuim/.local/bin:$PATH   # zsh 已包含则不用

pm2 ls                      # 当前进程
pm2 logs stupidclaw         # 实时日志（默认 ~/.pm2/logs/<name>-*.log）
pm2 restart stupidclaw      # 重启（改了 .env 必须重启才生效）
pm2 reload ecosystem.config.cjs   # 改了 ecosystem 之后
pm2 save                    # 把当前进程列表写进 dump.pm2，自启动靠它
pm2 monit                   # CPU/内存
```

新增/修改进程后一定要 `pm2 save`，否则重新登录后不会恢复。

## 加实例（同一份代码，给家人）

不用再复制整个仓库：代码共用，数据目录、端口、Bot 各自独立。

**1. 建实例目录**

```bash
mkdir -p ~/stupidclaw/instances ~/stupidclaw/data
cp /Users/ginuim/Workspace/apps/veloce_tao/.env ~/stupidclaw/instances/family1.env
```

**2. 改这份 env**

| 变量 | 主实例 | family1 示例 | 说明 |
| --- | --- | --- | --- |
| `PORT` | 8081 | 8082 | 网页端端口，不能撞 |
| `STUPID_IM_TOKEN` | 585f… | 重新随机 | 网页端鉴权 |
| `STUPID_TASK_PORT` | 8788 | 8789 | 任务台端口 |
| `STUPID_DATA_DIR` | 默认 `.stupidClaw` | `~/stupidclaw/data/family1` | 数据边界 |
| `TELEGRAM_BOT_TOKEN` | 9093… | 另建一个 bot | **同一个 bot 不能两个实例同时轮询**，会 HTTP 409 |
| `TELEGRAM_ALLOWED_CHAT_IDS` | 8254533614 | 家人的 chat id | 白名单 |

**3. ecosystem 里加一行**

```js
{
  name: "stupidclaw-family1",
  dir: "/Users/ginuim/Workspace/apps/veloce_tao",
  config: "/Users/ginuim/stupidclaw/instances/family1.env",
},
```

**4. 启动并固化**

```bash
pm2 start ecosystem.config.cjs
pm2 save
```

`--config` 会由 `scripts/pm2-start.sh` 转发给 `src/index.ts`；数据目录首次启动会自动创建。

> 也可以继续用「整目录复制」的老办法（数据目录默认就在各自目录里），适合想连代码一起隔离、单独升级的场景。

## 备注

- 真正的“开机”（未登录）启动需要 LaunchDaemon，得输一次密码：`sudo env PATH=$PATH pm2 startup launchd -u ginuim --hp /Users/ginuim`。当前用的是登录级 agent，个人 Mac 一般够用；两者同时存在会重复 resurrect，二选一。
- 卸载自启动：`launchctl bootout gui/$(id -u)/local.ginuim.pm2` 并删掉 plist。
- 日志没有轮转，跑久了可以装 `pm2 install pm2-logrotate`，或定期 `pm2 flush`。

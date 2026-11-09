# 给服务器 AI：部署 veloce.reaidea.com

## 目标与边界

把私有仓库 https://github.com/ginuim/veloce 的 WebRTC relay 部署到 veloce.reaidea.com。现有 reaidea.com 必须继续正常运行。已知旧部署脚本的服务器是 47.82.162.221，但应先确认当前服务器、Nginx 和 DNS，不能把历史配置当现状。不要执行旧网站 deploy.sh（有 rsync --delete）。

relay 提供网页和鉴权 WebSocket 信令，任务在用户本机执行。当前实现为 JSON 多用户、多实例；每个实例最多 1 个主机、4 个浏览器客户端。服务器用不同实例密钥分配信令房间。服务器不需要模型 API Key、Telegram token 或本机聊天数据。

## 本地已准备

- scripts/package-relay.sh：构建并生成 dist/deploy/veloce-relay.tar.gz。
- scripts/install-relay-dependencies.sh：在独立暂存目录中限制内存安装生产依赖。
- deploy/veloce/veloce-relay.service：systemd 常驻服务。
- deploy/veloce/nginx.conf：独立域名 HTTPS + WebSocket 反代模板。
- deploy/veloce/relay.env.example：服务器变量模板，不含真实密钥。

部署包可由用户上传，服务器不必获取私有 GitHub 权限。建议在开发机完成构建并上传部署包，避免服务器运行完整构建。不要把 GitHub token 写进 URL 或交接记录。

## 服务器执行步骤

1. 只读检查：发行版、现有站点、Nginx include 目录、80/443/8790 端口占用、证书管理方式、Node/pnpm 版本。保留现有 Nginx 配置备份。若实际使用宝塔/Caddy/Docker，按现有管理方式适配，不要另起服务抢占 80/443。
2. Node 至少 22.19.0（当前依赖要求）；建议使用系统级 Node，确认 `command -v node`，若不是 /usr/bin/node，修改 unit 的 ExecStart。安装与锁文件兼容的 pnpm。
3. 创建专用系统用户 veloce（禁止登录）、目录 /opt/veloce。已有部署先保存上一版完整目录（含 node_modules）用于回滚。将包解压至独立的暂存目录，不覆盖 /etc/veloce 和运行中的 /opt/veloce。在服务器运行 `sudo bash scripts/install-relay-dependencies.sh /opt/veloce-stage`，脚本通过 systemd 将整个安装进程组限制在 128 MiB，Node 堆限制为 64 MiB，下载和子进程并发均为 1，最长运行 10 分钟。脚本随部署包一起提供。安装失败或触及限制时保留运行中的服务和暂存目录，检查 systemd 日志后调整限制再重试。安装成功并验证后备份旧目录、切换目录并重启服务。此目录由 root 管理，veloce 用户只需读取。
4. 创建 /etc/veloce（root:root 0700），复制 relay.env.example 为 /etc/veloce/relay.env，权限 0600。配置 STUPID_RELAY_USERS_FILE=/var/lib/veloce/relay-users.json，用 relay-user 命令创建用户及实例权限；按第 23 期教程以 veloce 用户创建文件并确保服务可读取。用 `openssl rand -hex 32` 分别生成各实例密钥，将映射写入单行 JSON STUPID_RELAY_INSTANCES（参见模板），勿回传完整密钥到日志/聊天。STUPID_ICE_SERVERS 初期可为 []，但不代表跨网络可用。systemd 读取环境文件，不需要 shell source。
5. 复制 service 到 /etc/systemd/system/veloce-relay.service；执行 `systemd-analyze verify /etc/systemd/system/veloce-relay.service`、`systemctl daemon-reload`、`systemctl enable --now veloce-relay`。用 `systemctl status veloce-relay` 和 `journalctl -u veloce-relay -n 50 --no-pager` 排错。`curl -sS -D - -o /dev/null http://127.0.0.1:8790/` 应返回 `302` 并跳转到 `/login`，`/login` 应返回登录页 HTML。确认仅监听 127.0.0.1:8790，公网不开放此端口。
6. 用户负责 DNS：veloce.reaidea.com 的 A 指向当前 VPS 公网 IPv4；有 AAAA 才能保留有效 IPv6。初期建议 DNS only。确认解析后配置该域名独立 HTTP server，仅监听 80，webroot /var/www/letsencrypt 提供 /.well-known/acme-challenge/；不要提前启用引用不存在证书的完整模板。测试 nginx -t 后 reload。
7. 沿用服务器现有 ACME 工具签发证书。如果使用 certbot，可用 `certbot certonly --webroot -w /var/www/letsencrypt -d veloce.reaidea.com`（先创建 webroot）。配置自动续期并在续期成功后 nginx reload。无 DNS 时停在此处并记录阻塞，不用自签证书冒充完成。
8. 证书路径确认后安装 nginx.conf（按现有 include 布局），`nginx -t` 成功才 reload。开放安全组/防火墙 TCP 80/443；保留其他网站配置。验证 HTTPS 证书和登录页，登录后检查 /remote.js、/tasks.js 均正常。

## TURN：跨网络验收前需要完成

当前 relay 只转发 offer/answer，STUPID_ICE_SERVERS 会下发给双方。请部署或接入经过鉴权的 TURN（例如 coturn），不要开放匿名中继。TURN 不是 Nginx WebSocket 反代，需独立 UDP/TCP 监听和中继端口范围；根据服务器 NAT、现有端口占用和资源确定配置并同步云安全组/防火墙。若使用 Cloudflare DNS，TURN hostname 必须 DNS only。

在 relay.env 中以单行 JSON 配置，例如（所有值都需替换）：
STUPID_ICE_SERVERS=[{"urls":"stun:TURN_HOST:3478"},{"urls":["turn:TURN_HOST:3478?transport=udp","turn:TURN_HOST:3478?transport=tcp"],"username":"USER","credential":"SECRET"}]

该版本直接下发配置中的 TURN 凭证，尚未实现动态短期凭证签发。个人部署可使用专用、可轮换凭证并设置带宽/配额限制；不得把固定凭证方案描述为短期凭证。变更后重启 relay 并重连本机与浏览器。若不部署 TURN，明确记录“只验证直连，复杂 NAT/蜂窝网络未保障”。

## 用户本机配置（服务器 AI 无法代做）

在用户本机项目 .env 设置，保留现有模型配置：
```
STUPID_TASK_TOKEN=<与服务器完全相同的随机密钥>
STUPID_RELAY_URL=wss://veloce.reaidea.com/signal
```
重启本机 Agent（pnpm dev 或已构建版本）。浏览器打开 https://veloce.reaidea.com，先用网站账号密码登录，再输入该实例的访问密钥。每个目录使用自己的 STUPID_TASK_TOKEN，均连接同一个 STUPID_RELAY_URL；同机并行时为各目录配置不同 STUPID_TASK_PORT（如 8788、8789），并从各自目录启动。不要在 URL query 中传密钥。网站登录不依赖主机在线；对应实例离线时连接实例失败。

## 验收与交接回报

- HTTPS 正常；WebSocket /signal 经 Nginx 升级为 101。无鉴权连接约 5 秒关闭，错误密钥不能登录。
- 未登录访问 /tasks 被重定向至 /login；网站登录后输入实例密钥。两个实例同时上线且不能互相转发，退出账号后该会话的信令连接关闭。
- 本机上线、浏览器完成 WebRTC 连接，提交任务、进度、结果、文件下载都正常。
- 手机关闭 Wi-Fi 后验收；另外用浏览器 WebRTC 诊断确认 relay 候选实际被选中，才能声称 TURN 回退通过。
- 本机重启后可重连；systemd 服务重启/机器重启后可恢复。
- reaidea.com 原站点部署前后均可用。

请回报：部署目录、实际 Node 路径、服务状态、证书续期方式、DNS/HTTPS/WebSocket 验收、TURN 状态、尚需用户操作。仅页面可打开不能标记 WebRTC 端到端完成。

回滚：恢复上版 /opt/veloce 后重启服务；Nginx 恢复备份，nginx -t 成功后 reload。首次部署失败可停用 veloce-relay 并移除本域名单独的站点配置，勿改其他域名。

参考： https://nginx.org/en/docs/http/websocket.html （WebSocket Upgrade 转发）；https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html （EnvironmentFile 与服务隔离）。

## 第 23 期升级

relay 现在必须配置用户 JSON 文件，或保留旧单账号环境变量。用户文件配置优先，不会因文件错误回退到环境账号。旧单实例 STUPID_TASK_TOKEN 可继续使用（房间名 default）；配置 STUPID_RELAY_INSTANCES 后以映射为准。旧本机协议无需升级即可按密钥加入对应房间。增加或轮换实例需要修改服务器 env 并重启 relay，现有连接会断开重连。

Nginx 两个代理 location 都需设置 `proxy_set_header X-Forwarded-Proto $scheme;`，供 HTTPS 下签发 Secure Cookie。relay 应只监听 loopback，由可信 Nginx 代理。会话有效期 12 小时，保存在 relay 进程内，重启后需重新登录。退出账号仅撤销当前浏览器会话，不停止主机任务。登录失败按代理连接地址限流（当前 Nginx 下全站共享 20 次/分钟），用户 JSON 支持多账号及逐用户实例授权；修改文件后必须重启服务，撤销全部旧会话。

账号管理和文件权限步骤参见 [第 23 期教程](../../StupidClaw-第23期-多实例与网站登录.md) 的“Node.js + JSON 多用户管理”。运行 relay-user list 不会输出哈希；不要在交接日志回传真实用户文件、密码或实例密钥。

### 网页管理员升级

首次升级 JSON 时，第一个用户自动成为唯一管理员，env 实例映射迁入 JSON；之后实例与密钥以 JSON 为准。管理员在控制台右上角“管理”里维护用户和密钥，网页操作即时生效，无需重启。确保 JSON 目录归服务用户所有且可写（如 /var/lib/veloce）。上线前确认 admin 字段是预期管理员账号。普通用户无管理权限；唯一管理员不可被网页删除、禁用或改名。

## 2026-11-06 实际发布记录

- 服务器：47.82.162.221，Node /usr/bin/node v22.23.4；目录 /opt/veloce，veloce-relay 服务运行正常。
- 部署包 SHA-256：407418f373154980ad98b685650ac69787cf109f4dc0f1d8a322f17c87a5d26a。
- 旧程序、环境及 Nginx 配置备份于 /root/veloce-deploy/backup-phase23-20261106/。升级保留旧实例密钥和 ICE 配置，现有实例名为 default。
- 用户与实例配置：/var/lib/veloce/relay-users.json，veloce 用户持有，目录 0700、文件 0600。唯一管理员 admin 已初始化；初始随机密码通过本机私密文件交付，不写入仓库或日志。
- 已验证公网 /login 200，未登录 /tasks 302，登录签发 Secure Cookie；管理员页面与实际 JSON 创建/删除接口正常。验收临时实例已删除。
- ego 浏览器已用原实例密钥连接真实本机，任务台加载成功，线路显示 WebRTC 直连（P2P）。reaidea.com 主站仍返回 200。
- 仍待验收：两台/两个实际主机同时连接、手机蜂窝及强制 TURN 回退。此次未变更证书续期与 TURN 服务。

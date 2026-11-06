# 给服务器 AI：部署 veloce.reaidea.com

## 目标与边界

把私有仓库 https://github.com/ginuim/veloce 的 WebRTC relay 部署到 veloce.reaidea.com。现有 reaidea.com 必须继续正常运行。已知旧部署脚本的服务器是 47.82.162.221，但应先确认当前服务器、Nginx 和 DNS，不能把历史配置当现状。不要执行旧网站 deploy.sh（有 rsync --delete）。

relay 提供网页和鉴权 WebSocket 信令，任务在用户本机执行。当前实现为单用户、单本机 host，最多 4 个浏览器客户端。服务器不需要模型 API Key、Telegram token 或本机聊天数据。

## 本地已准备

- scripts/package-relay.sh：构建并生成 dist/deploy/veloce-relay.tar.gz。
- deploy/veloce/veloce-relay.service：systemd 常驻服务。
- deploy/veloce/nginx.conf：独立域名 HTTPS + WebSocket 反代模板。
- deploy/veloce/relay.env.example：服务器变量模板，不含真实密钥。

部署包可由用户上传，服务器不必获取私有 GitHub 权限。另一种方式是在服务器使用已有授权 clone 仓库并 pnpm install --frozen-lockfile && pnpm build。不要把 GitHub token 写进 URL 或交接记录。

## 服务器执行步骤

1. 只读检查：发行版、现有站点、Nginx include 目录、80/443/8790 端口占用、证书管理方式、Node/pnpm 版本。保留现有 Nginx 配置备份。若实际使用宝塔/Caddy/Docker，按现有管理方式适配，不要另起服务抢占 80/443。
2. Node 至少 22.19.0（当前依赖要求）；建议使用系统级 Node，确认 `command -v node`，若不是 /usr/bin/node，修改 unit 的 ExecStart。安装与锁文件兼容的 pnpm。
3. 创建专用系统用户 veloce（禁止登录）、目录 /opt/veloce。已有部署先保存上一版完整目录（含 node_modules）用于回滚。将包解压至 /opt/veloce，不覆盖 /etc/veloce。构建产物是本机生成的 JS；在服务器执行 `pnpm install --prod --frozen-lockfile`，安装服务器平台依赖。此目录由 root 管理，veloce 用户只需读取。
4. 创建 /etc/veloce（root:root 0700），复制 relay.env.example 为 /etc/veloce/relay.env，权限 0600。用 `openssl rand -hex 32` 生成真实 STUPID_TASK_TOKEN 并安全写入，勿回传完整密钥到日志/聊天。STUPID_ICE_SERVERS 初期可为 []，但不代表跨网络可用。systemd 读取环境文件，不需要 shell source。
5. 复制 service 到 /etc/systemd/system/veloce-relay.service；执行 `systemd-analyze verify /etc/systemd/system/veloce-relay.service`、`systemctl daemon-reload`、`systemctl enable --now veloce-relay`。用 `systemctl status veloce-relay` 和 `journalctl -u veloce-relay -n 50 --no-pager` 排错。`curl -fsS http://127.0.0.1:8790/` 应返回任务台 HTML。确认仅监听 127.0.0.1:8790，公网不开放此端口。
6. 用户负责 DNS：veloce.reaidea.com 的 A 指向当前 VPS 公网 IPv4；有 AAAA 才能保留有效 IPv6。初期建议 DNS only。确认解析后配置该域名独立 HTTP server，仅监听 80，webroot /var/www/letsencrypt 提供 /.well-known/acme-challenge/；不要提前启用引用不存在证书的完整模板。测试 nginx -t 后 reload。
7. 沿用服务器现有 ACME 工具签发证书。如果使用 certbot，可用 `certbot certonly --webroot -w /var/www/letsencrypt -d veloce.reaidea.com`（先创建 webroot）。配置自动续期并在续期成功后 nginx reload。无 DNS 时停在此处并记录阻塞，不用自签证书冒充完成。
8. 证书路径确认后安装 nginx.conf（按现有 include 布局），`nginx -t` 成功才 reload。开放安全组/防火墙 TCP 80/443；保留其他网站配置。验证 HTTPS 证书和网页资源 /remote.js、/tasks.js 均正常。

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
重启本机 Agent（pnpm dev 或已构建版本）。浏览器打开 https://veloce.reaidea.com，输入同一访问密钥。不要在 URL query 中传密钥。host 离线时浏览器登录会失败，这是当前预期行为。

## 验收与交接回报

- HTTPS 正常；WebSocket /signal 经 Nginx 升级为 101。无鉴权连接约 5 秒关闭，错误密钥不能登录。
- 本机上线、浏览器完成 WebRTC 连接，提交任务、进度、结果、文件下载都正常。
- 手机关闭 Wi-Fi 后验收；另外用浏览器 WebRTC 诊断确认 relay 候选实际被选中，才能声称 TURN 回退通过。
- 本机重启后可重连；systemd 服务重启/机器重启后可恢复。
- reaidea.com 原站点部署前后均可用。

请回报：部署目录、实际 Node 路径、服务状态、证书续期方式、DNS/HTTPS/WebSocket 验收、TURN 状态、尚需用户操作。仅页面可打开不能标记 WebRTC 端到端完成。

回滚：恢复上版 /opt/veloce 后重启服务；Nginx 恢复备份，nginx -t 成功后 reload。首次部署失败可停用 veloce-relay 并移除本域名单独的站点配置，勿改其他域名。

参考： https://nginx.org/en/docs/http/websocket.html （WebSocket Upgrade 转发）；https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html （EnvironmentFile 与服务隔离）。

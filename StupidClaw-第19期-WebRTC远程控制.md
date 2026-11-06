# 第 19 期：用 WebRTC 数据通道远程控制任务台

本期让手机或另一台电脑在公网连接本机 Agent：发送任务、查看结果与进度、取消和重试、下载制品和查看本机资源。不包含视频、音频、远程桌面、触控或远程 Shell。

## 连接路径

1. 本机保留 `127.0.0.1:8788` 的任务服务，主动通过 WSS 连接公网信令。
2. 手机打开公网 HTTPS 控制台，输入访问密钥。
3. 信令服务校验密钥并转发 SDP，双方建立 WebRTC DataChannel。
4. API 请求、文件和进度通过 DataChannel 传输。主机将限定的 `/api/tasks`、`/api/sessions`、`/api/system` 请求转给自己的任务服务，继续校验 Bearer 密钥，复用原有控制和文件沙盒边界。
5. STUN 帮助直连；直连失败时可通过配置的 TURN 转发加密数据。本机无需端口映射，但必须允许出站 WSS 和 ICE/TURN 网络连接。

信令服务是单所有者实例：一个本机、最多四个远端页面，共用访问密钥。请只在可信服务器上部署，它保存访问密钥并负责下发连接参数。这不是多租户服务。

## 先在本机验证

构建源码：

```bash
pnpm install
pnpm build
```

生成一个至少 16 位、无空白的随机密钥，例如 `openssl rand -hex 24`。将它安全地配置到两个独立的 env 文件中，避免提交到仓库。

信令服务器的 `relay.env`：

```dotenv
STUPID_TASK_TOKEN=替换为随机长密钥
STUPID_RELAY_HOST=127.0.0.1
STUPID_RELAY_PORT=8790
STUPID_ICE_SERVERS=[]
```

启动信令：

```bash
node dist/index.js relay --config relay.env
```

本机 Agent 的 `.env` 保留原有模型配置，再添加：

```dotenv
STUPID_TASK_TOKEN=与信令服务相同的随机长密钥
STUPID_TASK_HOST=127.0.0.1
STUPID_TASK_PORT=8788
STUPID_RELAY_URL=ws://127.0.0.1:8790/signal
```

启动 Agent 后打开 `http://localhost:8790/tasks`，输入密钥。连接状态显示「WebRTC 远程连接」。`8788` 的本地模式仍然使用 HTTP / WebSocket。`ws://` 仅允许回环地址用于开发。

## 部署到公网

将构建产物 `dist/`、`public/`、生产依赖和 `package.json` 部署到有公网地址的服务器，使用进程管理器启动上面的 relay 命令。npm 发布包含本期代码后也可使用 `npx stupid-claw relay --config relay.env`。

使用 Caddy 等反向代理提供 HTTPS；例如：

```caddyfile
claw.example.com {
    reverse_proxy 127.0.0.1:8790
}
```

域名解析到该服务器，允许代理的 443 入站，Caddy 自动处理 WebSocket 升级。本机改为：

```dotenv
STUPID_RELAY_URL=wss://claw.example.com/signal
```

手机打开 `https://claw.example.com/tasks`。公网使用 HTTPS / WSS，不需要公开本机的 8788 端口。

### STUN 与 TURN

只部署信令不能保证跨运营商或蜂窝网络直连。准备可用的 TURN 服务（例如自行部署 coturn），在**信令服务器**的 env 中配置后重启信令与 Agent：

```dotenv
STUPID_ICE_SERVERS=[{"urls":"stun:turn.example.com:3478"},{"urls":"turn:turn.example.com:3478","username":"your-user","credential":"your-password"}]
```

TURN 服务需单独配置凭证、证书（使用 TURNS 时）、公网地址、防火墙和中继端口范围。实际可用性由 TURN 部署决定；本项目不自动开通 TURN，不内置公共免费服务。配置会下发给持有访问密钥的浏览器，建议使用短期凭证并定期轮换；当前版本不自动签发临时凭证。ICE 配置为空时主要用于同一网络测试。

## 行为与边界

- 密钥在 WebSocket 首条消息中传递，不放入 URL。信令五秒内未鉴权会断开；API 在本机继续校验密钥。
- 断线自动重连，但不会自动重放控制指令。操作超时可能已经执行，请先刷新核对再决定是否重试。
- 远程单次响应最多 16MB，分块传输并限制发送缓冲；更大的结果请在本机查看。
- 远程页面未接入时不会请求摄像头、麦克风、屏幕或添加媒体轨道。
- 同一访问密钥具有与本地任务台相同的 Agent 控制权限；当前不提供多个用户的权限隔离。

## 验证

`src/tasks/remote.test.ts` 使用真实的两端 PeerConnection 与信令服务，覆盖信令鉴权、API 密钥校验、任务提交、取消/重试、结果读取、进度推送、文件分块与路径越界拒绝。运行 `pnpm test`、`pnpm typecheck` 和 `pnpm build`。

本地 ego 浏览器已验证远程页面登录、WebRTC 连接状态及提交指令后显示执行结果。

公网域名、真实手机蜂窝网络和 TURN 回退需在部署后验收；本地自动化通过不能替代这部分验证。


## veloce.reaidea.com 自部署

运行 `bash scripts/package-relay.sh` 生成不含密钥及本机数据的部署包 `dist/deploy/veloce-relay.tar.gz`。服务器安装步骤、DNS/HTTPS 配置、本机连接方式、TURN 限制及验收清单见 [服务器部署交接说明](deploy/veloce/SERVER_HANDOFF.md)。服务监听本机 8790，由 Nginx 暴露 HTTPS/WSS；当前仅完成本地准备，公网部署与跨网络验收待完成。

公网排错：若 HTTPS/WSS 正常但 ICE 701（STUN binding / TURN allocate timeout），需分别验证 3478 UDP/TCP 与中继端口；TCP 握手成功不代表 TURN Allocate 成功。本机新增协商阶段日志，werift 优先 TCP URL，但仍须实际取得 relay 候选才能完成验收。

### 控制台连接线路

控制台顶部与聊天连接状态会显示当前 WebRTC 线路：`直连（P2P）` 或 `服务器转发（TURN）`。线路依据实际选中的 ICE 候选判断，任一端使用 relay 候选即为 TURN 转发；无法取得统计信息时显示“线路未知”。信令经过公网服务器不代表业务数据经过 TURN。连接检查时会刷新线路。


## 第 23 期更新

公网 relay 已支持多实例与独立网站登录；旧版单主机与直接输入密钥的描述由 [第 23 期教程](StupidClaw-第23期-多实例与网站登录.md) 取代。升级服务器时必须添加网站账号密码配置，客户端实例仍以各自的 STUPID_TASK_TOKEN 接入。

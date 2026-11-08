# Veloce：在另一台电脑安装并连接

本指南适用于把另一台 Windows、macOS 或 Linux 电脑作为执行主机，连接已经部署好的 `veloce.reaidea.com`。任务在新电脑上运行；手机或其他电脑通过网页远程查看和操作。

## 一、准备

需要：

- 能访问私有仓库 `ginuim/veloce` 的 GitHub 账号或 SSH 权限。
- Git、Node.js **22.19.0 或更高版本**、pnpm。
- 一个模型供应商的 API Key，或者已运行的本地模型服务。
- Veloce 网站账号和密码，以及为新电脑准备的**实例访问密钥**。网站密码、实例密钥和模型 API Key 是三种不同的凭据。

检查安装：

```bash
git --version
node --version
pnpm --version
```

如果 `pnpm` 未安装，可先安装 Node.js 后执行 `npm install -g pnpm`。Windows 请在 PowerShell 或 Windows Terminal 中操作。

## 二、为新电脑创建实例

用管理员账号登录 [veloce.reaidea.com](https://veloce.reaidea.com)，点击顶部的**用户与密钥管理**图标。

1. 在“实例与密钥”中新建一个有辨识度的名称，例如 `office-pc`；名称只能使用英文字母、数字、下划线、点、`@` 和短横线。
2. 点击“生成新密钥”，再点击“保存实例”。点击实例名称及“显示密钥”，复制密钥，稍后填写到新电脑。
3. 在“用户管理”中创建或编辑使用者，勾选 `office-pc` 的访问权限并保存。新增用户时需要设置网站登录密码；修改已有用户时，密码留空表示不更改。

已有实例 `default` 是原电脑使用的实例。**想让两台电脑同时在线，请给新电脑创建独立实例和独立密钥。** 如果复用 `default`，先连上的主机占用该实例，后连上的主机会被拒绝并自动重试。

普通用户看不到管理入口，需要管理员创建账号、实例并授权。网站管理员自己的密码可在控制面板的锁形图标中修改。

## 三、克隆代码

在新电脑终端执行：

```bash
git clone -b phase-24-mobile-header https://github.com/ginuim/veloce.git
cd veloce
pnpm install --frozen-lockfile
```

仓库是私有的，GitHub 可能要求完成认证。也可以使用已配置好密钥的 SSH 地址：

```bash
git clone -b phase-24-mobile-header git@github.com:ginuim/veloce.git
cd veloce
pnpm install --frozen-lockfile
```

本指南使用已推送的 `phase-24-mobile-header` 分支，包含多用户管理、远程连接和手机界面更新。克隆时请指定该分支，不要假设默认 `main` 已包含这些更新。

## 四、配置新电脑

从示例复制配置文件：

macOS / Linux：

```bash
cp .env.example .env
```

Windows PowerShell：

```powershell
Copy-Item .env.example .env
```

用文本编辑器打开 `.env`，**修改文件里已有的对应项，取消前面的 `#`，不要重复添加同名项**。例如使用 DeepSeek：

```dotenv
STUPID_MODEL=deepseek:deepseek-chat
DEEPSEEK_API_KEY=填入这台电脑使用的模型API密钥

STUPID_TASK_TOKEN=填入office-pc实例访问密钥
STUPID_TASK_PORT=8788
STUPID_RELAY_URL=wss://veloce.reaidea.com/signal
```

模型和 API Key 可按实际供应商替换；其他模型的字段可参考仓库的 `.env.example`。`STUPID_TASK_TOKEN` 必须与管理页中 `office-pc` 的密钥完全一致，不是网站登录密码。`STUPID_TASK_PORT` 是新电脑本地任务台的端口；通常用默认 `8788` 即可，不需要在路由器上开放端口。

### 哪些 relay 参数需要填写？

`.env` 是当前电脑的实际配置，`.env.example` 是包含多种运行方式的模板，两者不需要每一项都一样。连接现有 `veloce.reaidea.com` 时，只启用“执行主机”部分即可。

| 参数 | 配置位置与用途 |
| --- | --- |
| `STUPID_TASK_TOKEN` | 新电脑 `.env`：填写管理员网页生成的实例密钥 |
| `STUPID_RELAY_URL` | 新电脑 `.env`：填写 `wss://veloce.reaidea.com/signal` |
| `STUPID_TASK_PORT` | 新电脑 `.env`：本地端口，默认 `8788`；同机多实例需不同 |
| `STUPID_TASK_HOST` | 新电脑 `.env`：默认 `127.0.0.1`，通过公网 relay 连接时无需改为 `0.0.0.0` |
| `STUPID_RELAY_HOST` / `STUPID_RELAY_PORT` | 仅信令服务器：监听地址和端口，新电脑不用填 |
| `STUPID_RELAY_USERS_FILE` | 仅信令服务器：网站用户与实例配置 JSON 路径，新电脑不用填 |
| `STUPID_RELAY_INSTANCES` | 仅信令服务器首次初始化：实例与密钥映射，新电脑不用填 |
| `STUPID_RELAY_USERNAME` / `STUPID_RELAY_PASSWORD` | 仅信令服务器的旧单账号模式，新电脑不用填 |
| `STUPID_ICE_SERVERS` | 仅信令服务器：STUN/TURN 配置，自动下发给两端，新电脑不用填 |

网站账号和密码只在网页登录时输入，不需要保存到执行主机的 `.env`。`STUPID_TASK_PORT` 与 `STUPID_RELAY_PORT` 是不同机器上不同服务的端口，不需要设成一样。

### 多实例部署

同一台电脑运行多套实例时，应分别放在不同目录、分别配置 `.env`，并使用不同本地端口，例如 `8788` 和 `8789`。每套使用不同的实例密钥，并从各自目录启动。各目录的 `.stupidClaw/` 会分别保存运行数据；系统账户、外部工具与部分用户级配置仍可能共享，需要强隔离时应使用独立系统用户或容器。

## 五、启动并连接

在新电脑的项目目录运行：

```bash
pnpm dev
```

保持进程和电脑运行，不要让电脑休眠。然后在手机或另一台电脑：

1. 打开 [veloce.reaidea.com](https://veloce.reaidea.com)，输入网站账号和密码登录。
2. 在访问密钥页面输入 `office-pc` 的实例密钥，点击“连接任务台”。
3. 连接成功后即可查看会话并提交任务。页面会显示 WebRTC 直连或 TURN 转发状态。

登录网站不要求新电脑在线；连接实例则要求新电脑上的进程在线。关闭终端或电脑休眠会使该主机离线。重新启动后它会尝试重新连接。

## 六、常见问题

**为什么 `.env` 与 `.env.example` 的 relay 参数不一样？** 模板同时展示执行主机与信令服务器两种运行方式。本机 `.env` 只需自己的模型配置、实例密钥和 relay 地址；不用补齐服务器专用参数。复制模板后，带 `#` 的配置默认不启用。

**网页提示访问密钥无效。** 确认输入的是实例密钥，而非网站密码或模型 API Key；确认管理员已给当前网站账号分配该实例权限。密钥在网页更新后，也要同步更新主机 `.env` 并重启进程。

**主机显示已连接，但网页连接超时。** 先确认访问的是正确实例、主机没有休眠，再检查双方网络。网页可打开只说明 HTTPS 可用，不代表 WebRTC 已连通；复杂 NAT 或蜂窝网络还依赖服务器 TURN 配置及相应端口可用。

**主机提示 `Host already connected`。** 该实例已有另一台主机在线。停止旧主机，或按第二节为新主机创建独立实例和密钥。

**本地端口被占用。** 修改 `.env` 的 `STUPID_TASK_PORT` 为未占用端口，例如 `8789`，然后重启；同机各实例必须使用不同端口。

**网页能连上，但模型调用失败。** 检查 `STUPID_MODEL` 和对应供应商的 API Key 是否匹配，并确认新电脑可以访问模型服务。本地模型的地址指的是新电脑自己的 `localhost`。

**账号被退出。** 网站会话有有效期，服务器重启后也需要重新登录；这不会自动停止主机上的任务。

更新仓库时，请先确认工作区状态再执行 `git pull`；不要覆盖本机 `.env` 和 `.stupidClaw/`。有关服务器部署、多用户和实例管理的详细说明，见 [第 23 期教程](StupidClaw-第23期-多实例与网站登录.md)及 [服务器交接说明](deploy/veloce/SERVER_HANDOFF.md)。

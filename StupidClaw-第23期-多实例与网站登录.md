# 第 23 期：多实例与网站登录

现在一台电脑可以在不同目录启动多套 Veloce，共享同一公网信令服务。打开网站先登录网站账号，登录成功后才能看到输入实例访问密钥的页面。输入哪个实例的密钥，就连接哪个实例；无需填写实例 ID。

## 服务器配置

在服务器 relay.env 中配置（以下均为占位符，独立生成真实随机值）：

```dotenv
STUPID_RELAY_USERS_FILE=/var/lib/veloce/relay-users.json
STUPID_RELAY_INSTANCES={"work":"独立的工作实例密钥_至少16字符","personal":"独立的个人实例密钥_至少16字符"}
STUPID_RELAY_HOST=127.0.0.1
STUPID_RELAY_PORT=8790
STUPID_ICE_SERVERS=[]
```

每个实例密钥必须唯一、至少 16 个非空白字符；最多配置 100 个实例。建议用 `openssl rand -hex 32` 生成各实例密钥，网站密码通过下方账号命令隐藏输入，勿提交真实 env 或用户 JSON。保留已有可用 STUN/TURN 配置；空数组不保证跨网络可用。

未设置 STUPID_RELAY_INSTANCES 时兼容原 STUPID_TASK_TOKEN，默认实例名为 default；设置后以实例映射为准。网站用户 JSON 为推荐配置；未配置用户文件时兼容 STUPID_RELAY_USERNAME / STUPID_RELAY_PASSWORD 单账号。指定用户文件时不会再回退到单账号，文件缺失或无效会拒绝启动。增加实例后重启 relay，已有连接会自动重连。服务器继续只转发 SDP 信令，任务、结果、文件通过 WebRTC DataChannel 传输。

Nginx 的普通 HTTP 代理和 /signal 代理都增加：

```nginx
proxy_set_header X-Forwarded-Proto $scheme;
```

HTTPS 下 Cookie 使用 Secure、HttpOnly、SameSite=Strict。必须经 HTTPS 使用公网服务。网站会话有效期 12 小时，仅存在内存，relay 重启后需重新登录。用户 JSON 支持多个账号及逐用户实例授权；登录成功还需要持有被授权实例的密钥才能连接。未开放网页注册，账号由服务器管理员维护。登录请求要求 JSON、检查 Origin，并按直接连接地址限制每分钟 20 次（Nginx 下共享此额度）。

## 同一电脑的两个目录

在工作目录 `.env` 中保留模型配置，并设置：

```dotenv
STUPID_TASK_TOKEN=与服务器work条目完全一致的密钥
STUPID_TASK_PORT=8788
STUPID_RELAY_URL=wss://veloce.reaidea.com/signal
```

个人目录则设置：

```dotenv
STUPID_TASK_TOKEN=与服务器personal条目完全一致的密钥
STUPID_TASK_PORT=8789
STUPID_RELAY_URL=wss://veloce.reaidea.com/signal
```

从各自目录执行 `pnpm dev`。两套各用自己的 `.env`、`.stupidClaw/`、历史和工作区，不要把两个目录的 `.stupidClaw` 链接到同一位置；Telegram 如需启用也应使用独立 Bot。同机端口必须不同。进程仍共享操作系统资源、用户级模型/工具配置及外部服务，代码执行工具可访问的系统资源并非独立容器，需要强隔离时使用独立系统用户或容器。

## 使用方式

1. 打开 https://veloce.reaidea.com，输入自己的网站账号和密码。
2. 登录后输入工作实例密钥，进入工作任务台。
3. 使用原有“退出任务台”返回密钥输入页，可切换个人实例；需要同时查看时可开两个标签页。
4. 页面右上角显示实例名称及“退出账号”。退出账号清除当前会话，关闭该会话的浏览器信令/WebRTC 连接；主机及正在运行的任务继续执行，其他登录会话不受影响。

同一实例仍只允许一个主机，重复主机被拒绝并自动重试；每个实例最多四个浏览器连接。一个实例离线只关闭该实例的客户端连接。主机回答只能发送给自己房间的客户端，无法通过其他房间的客户端 ID 越界转发。

## 验证

`src/tasks/relay-isolation.test.ts` 覆盖登录、未登录页面门禁、Cookie、Origin、双实例转发、跨房间回答、重复主机、单实例断线和账号退出隔离。`src/tasks/remote.test.ts` 保留真实 DataChannel 提交任务、取消/重试、文件读取的闭环。运行 `pnpm test`、`pnpm typecheck`、`pnpm build`。

本期本地实现不代表服务器已经升级；公网部署后还需用两个真实本机进程和跨网络浏览器验收。

## Node.js + JSON 多用户管理

账号保存为 JSON，密码使用 Node.js 内置 scrypt 加盐哈希，无数据库依赖。文件结构为：

```json
{
  "version": 1,
  "users": {
    "tao": { "passwordHash": "由命令生成的scrypt哈希", "instances": ["work", "personal"] },
    "alice": { "passwordHash": "由命令生成的scrypt哈希", "instances": ["personal"] }
  }
}
```

上面是结构示意，请用命令生成真实哈希，不能直接使用占位内容。instances 填服务器 STUPID_RELAY_INSTANCES 中的名称，服务器启动时会校验；不支持通配符。未授权的账号即使持有另一个实例密钥，也无法连接。

先执行 `pnpm build`，然后新增或更新用户（两次隐藏输入密码，至少 16 字符）：

```bash
node dist/index.js relay-user set tao --instances work,personal --users-file /path/to/relay-users.json
node dist/index.js relay-user set alice --instances personal --users-file /path/to/relay-users.json
node dist/index.js relay-user list --users-file /path/to/relay-users.json
node dist/index.js relay-user remove alice --users-file /path/to/relay-users.json
```

set 对已存在的用户同时更新密码与实例权限。list 只显示账号与权限，不输出密码哈希。也可通过 STUPID_RELAY_USERS_FILE 省略 --users-file。文件由命令以 0600 权限创建，写锁防止并发覆盖，临时文件加 rename 避免写入一半。relay 启动时读取快照，**每次修改后重启 relay 才生效**；重启也会撤销全部旧会话，因此被删除用户、旧密码和旧权限不能继续使用。

systemd 模板中的服务使用 veloce 用户，需要让它能读取用户文件。服务器首次配置可执行：

```bash
sudo install -d -o veloce -g veloce -m 700 /var/lib/veloce
sudo -u veloce node /opt/veloce/dist/index.js relay-user set tao --instances work,personal --users-file /var/lib/veloce/relay-users.json --no-env-file
sudo -u veloce node /opt/veloce/dist/index.js relay-user set alice --instances personal --users-file /var/lib/veloce/relay-users.json --no-env-file
sudo systemctl restart veloce-relay
```

后续管理也以 veloce 用户执行，避免产生服务无权读取的 root 私有文件。账号文件应保留在 /var/lib/veloce，不放进代码目录或部署压缩包。最多 1000 个账号、文件不超过 1MB，适用于个人或小团队自部署。

## 在控制面板修改密码

登录后，在实例密钥页或控制面板右上角点击“修改密码”，填写当前密码、新密码、确认新密码。新密码至少 16 字符且不能与当前密码相同。保存后即时更新用户 JSON，无需重启 relay；该账号所有登录会话会被撤销并返回登录页，其他用户不受影响，正在执行的主机任务继续运行。

此功能需要配置 STUPID_RELAY_USERS_FILE，并确保服务用户对用户文件所在目录有写权限（用于写锁及原子替换）。旧单账号环境变量模式会提示先配置 JSON。管理员通过 CLI 修改用户仍需重启 relay；在线改密仅修改当前用户的密码，不能修改账号或实例权限。

## 唯一管理员与网页管理

用户 JSON 现在同时保存 `admin`（唯一管理员账号名）和 `instances`（实例名到密钥的映射）。首次启动升级旧文件时，自动把第一个账号设为管理员，并把 env 中的实例映射写入 JSON。请在首次启动前确认第一个账号属于管理员。后续以 JSON 中的实例密钥为准；STUPID_RELAY_INSTANCES 仅用于首次初始化，不能覆盖网页保存的密钥。

管理员登录后，在右上角点击“管理”进入 `/admin`：

- 用户管理：新建用户、修改账号和显示名、重置密码、禁用/启用、分配实例权限、删除用户。
- 实例与密钥：创建实例、生成随机密钥或手动修改密钥、显示密钥、删除实例。保存后更新 JSON 和当前信令房间，不需要重启。
- 修改用户后会撤销该用户会话；改名后使用新账号登录，禁用用户不能再登录。其他用户不受影响。
- 更换实例密钥仅断开该实例主机与浏览器；请同步更新该主机 `.env` 的 STUPID_TASK_TOKEN 并重启本机进程。删除实例会清理相关用户授权。

普通用户不能访问管理页面或接口，只能修改自己的密码。管理员身份由顶层单个 admin 字段确定，界面和接口不能创建第二个管理员，也不能删除、禁用或改名唯一管理员。管理员自己的密码通过控制面板“修改密码”维护。

示例结构（哈希和密钥为占位符）：

```json
{
  "version": 1,
  "admin": "tao",
  "instances": { "work": "工作实例密钥", "personal": "个人实例密钥" },
  "users": {
    "tao": { "passwordHash": "scrypt哈希", "instances": ["work", "personal"] },
    "alice": { "passwordHash": "scrypt哈希", "displayName": "Alice", "disabled": false, "instances": ["personal"] }
  }
}
```

管理员列表接口仅向管理员返回实例密钥，不返回密码哈希。网页操作与在线改密均通过写锁和原子替换持久化；服务用户需要对 JSON 所在目录有写权限。仍按“单 relay 进程 + 本地 JSON”部署，不支持多个 relay 进程同时热更新同一文件。登录/改密分别限制每分钟 20 次，管理写操作每分钟 120 次（按直接连接地址，反向代理下共享额度）。

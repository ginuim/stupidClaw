# StupidClaw 开发待办

每次修改或开发代码后需更新本文件，勾选已完成项。

当前开发分支：`main`

## 第 36 期：控制台通用附件与 ZIP 解析

- [x] 上传多种文件到主机工作区的临时目录，并向 Agent 提供原件路径。
- [x] 安全展开 ZIP，验证 WebRTC 上传、展开文件读取、路径越界拒绝和任务重试，并同步第 36 期教程。

## 第 35 期：Celesto 独立桌面原型

- [x] Apple Silicon 真机创建持久化 Linux 桌面，Pi 工具以 VM 的 `agent` 用户写入并读取测试文件；停止和启动后文件仍存在。
- [x] 接入可选的 `celesto_bash` 和任务台只读预览；本机鉴权 HTTP 返回真实 1280×720 JPEG，ego 浏览器验证模拟帧的打开和关闭。
- [x] WebRTC DataChannel 验证模拟帧传输及拒绝无效密钥；127 项测试、类型检查和构建通过。
- [x] 同步第 35 期教程，记录 Celesto 0.1.13 停止再启动后恢复图形会话的方法。
- [x] 发布到 veloce.reaidea.com，接入独立的 Celesto 主机实例，ego 浏览器验证真实 1280×720 画面经 WebRTC P2P 显示并刷新。
- [x] 屏幕页显示实际桌面状态，增加右侧悬浮缩略图与窄屏入口；ego 浏览器在公网验证真实画面刷新、展开、关闭及 390px 布局，127 项测试与构建通过。
- [x] 上线 Celesto 键鼠接管、控制权交还和右上／右下箭头；公网 ego 浏览器触发的点击、滚轮、普通键和组合键已在 VM 收到，验证收起释放、拖动与双击。127 项测试与构建通过。
- [x] 在 Celesto 客体安装 Noto CJK 并刷新字体缓存，确认桌面用户的无衬线和等宽中文字体回退，补齐新实例安装步骤。
- [x] 上线桌面操作菜单与单行状态栏；本机验证 Chromium 和 Openbox 重启，公网验证确认后重启 Chromium、状态同一行。
- [x] 重新启动 Chromium 和 tint2，截图确认简繁中文正文、标签页和任务栏标题均正常。
- [x] 调整 Agent 桌面工具栏，使用三点操作菜单与「接管 Agent 桌面」按钮；ego 浏览器用模拟桌面验证菜单、接管、快捷键交还、收起和 320px 布局，并同步教程。
- [x] 2026-11-10 发布桌面工具栏静态文件至 veloce.reaidea.com，校验线上文件哈希及 relay 服务状态，登录页返回 200。
- [ ] 用手机蜂窝网验收真实桌面帧；按体验决定是否接入连续视频和键鼠接管。

## 第 25 期补充：回退后短期沿用备用模型

- [x] 回退成功后按会话记住备用模型，冷却期内（默认 10 分钟）直接从它开始，不再先请求首选模型；`STUPID_FALLBACK_STICKY_MS` 可调，设 0 关闭。
- [x] 冷却期结束或用户手动选择模型时清除记忆；备用模型自身失败时链上仍保留首选模型作为下一站。
- [x] 单元测试覆盖沿用、冷却恢复与手动切换；本机实测连续三轮：首轮回退，后两轮直接命中 DeepSeek。

## 第 34 期：部署内存限制

- [x] 合并网站账号登录与新版控制台，验证实例隔离及 WebRTC 任务闭环。
- [x] 默认沿用当前分支，并同步主干安装指南。

- [x] 增加 systemd 限内存的暂存目录依赖安装脚本
- [x] 更新服务器部署说明及第 34 期教程，安装失败时保留运行中的服务

## 第 33 期：主流供应商、局域网模型与思考档位

- [x] 降低模型目录刷新频率，云端每 24 小时、本地每小时，失败后每小时重试

- [x] 合并 DeepSeek 的兼容别名，保留旧配置和任务重试
- [x] 主机定时发现云、本地和自定义模型，保留离线目录和显式清单
- [x] 模拟供应商验证鉴权、发现和推理参数，ego 浏览器验证档位和模型搜索，123 项测试、类型检查与构建通过，已同步教程

## 第 32 期：快捷按钮图标

- [x] 将快捷按钮的 Emoji 换为 SVG 图标，并同步教程

## 第 31 期：模型菜单与对话附件

- [x] 将模型和思考等级整合为两级选择菜单
- [x] 在浏览器将文档转为 Markdown，原件、转换结果及图片随消息发送
- [x] ego 浏览器验证桌面和 390px 菜单、本地及 WebRTC 的 DOC/XLS/PDF 和图片上传；验证附件路径、重试、扫描 PDF 提示和发布包，122 项测试通过，已同步教程

## 第 30 期：登录按钮细节

- [x] 调整登录按钮回车图标至文字后、加载图标至文字前；发布并校验服务器文件

## 第 29 期：控制台阅读布局

- [x] 会话侧栏、长消息阅读和回到最新按钮
- [x] ego 浏览器模拟长消息验证：桌面侧栏不占用消息高度、回到最新、390px 无横向溢出；类型检查通过并同步教程

## 第 28 期：控制台追加消息与文件预览

- [x] 接入 Pi Steer，明确显示同会话 Follow-up 队列
- [x] 支持代码高亮及 MP3、M4A 音频预览
- [x] 修复 Pi 1.5.0 工具 schema 导入，恢复控制台启动和类型检查
- [x] ego-browser 验证追加指令送达、排队消息独立回复、代码高亮、MP3/M4A 播放与全屏预览
- [x] WebRTC DataChannel 验证追加接口和两种音频的 MIME 与内容；122 项测试、类型检查与构建通过，已同步教程

## 第 26 期：Pi 1.5.0 与 Code Mode

- [ ] 升级 Pi SDK 和锁文件
- [ ] 为 Veloce 会话启用 Code Mode，验证工具边界并同步教程

## 运维修复（2026-11-06）

- [x] 实例迁移到 `apps/veloce_tao`：`.env` 改 `PORT=8081`，history / profile / persona / skills / cron 全量迁移，cron 内绝对路径改写并校验
- [x] 定位 Telegram `fetch failed`：`pi-coding-agent` 依赖的 `undici@8` 覆盖全局 dispatcher，`--use-env-proxy` 失效
- [x] 新增 `scripts/proxy-preload.mjs`；`docs/troubleshooting.md` 记录原因、验证方法与启动命令
- [x] 真机验证：8081 收到 Telegram 消息并落盘 history，回复发送无报错

## 第 20 期：手动中止工具

- [x] 为文档预览补齐表格样式并发布到 Veloce；ego 浏览器验证窄屏侧栏和全屏预览，127 项测试通过，线上资源校验一致

- [x] 制品列表和预览提示仅展示文件元信息；JavaScript 语法检查与制品库测试通过

- [x] 修复全屏 Markdown 预览正文及标题对齐，限制正文宽度并整体居中

- [x] 预览标题保留文件名，来源信息移至悬停提示，元信息限制宽度并省略
- [x] 发布预览标题修复至 veloce.reaidea.com，公网资源校验与 ego 浏览器文件名、宽度验证通过

- [x] 右侧默认汇总当前会话制品，支持查看全部会话并独立选择文件
- [x] 验证同名文件、跨消息下载与 HTML 资源归属，更新教程；114 项测试、类型检查与构建通过
- [x] ego 浏览器验收：默认汇总早期制品、全部会话筛选、同名文件下载、发送新消息后保留预览、HTML 本地资源加载
- [x] WebRTC 主机 API 白名单加入制品库接口

- [x] 为工具增加独立取消信号，保留 Agent 回合继续执行
- [x] 任务台增加中止当前工具 API 和按钮，防止误中止后续调用
- [x] bash 默认 120 秒超时；补充取消及超时回归测试
- [x] 排查并修复制品目录与当前选中消息不一致的问题
- [x] 更新第 20 期教程；类型检查、113 项测试和构建通过
- [x] ego 浏览器本地验收：真实 bash 手动中止后任务继续、跨消息文件切换与 Markdown 预览

## veloce.reaidea.com 部署准备

- [x] 2026-11-06 发布第 20 期至 veloce.reaidea.com；公网 relay 和本机 Agent 均已更新，保留回滚备份；ego 真实 WebRTC 登录、文章预览、全部会话 24 个制品验证通过

- [x] 准备部署打包脚本、systemd/Nginx 模板与服务器 AI 交接说明
- [ ] DNS、服务器依赖/证书/服务安装与公网端到端验收
- [ ] TURN 配置及蜂窝网络回退验收

## 第 19 期：WebRTC 公网任务控制

- [x] 可自部署的鉴权信令服务与静态控制台
- [x] 本机出站连接、DataChannel API/文件/进度与重连
- [x] 浏览器远程连接，保留本地 HTTP 模式
- [x] 安全边界、真实 DataChannel 集成测试（鉴权、提交、进度、取消/重试、文件分块与路径拒绝），109 项全量测试、类型检查和构建通过
- [x] ego 浏览器验证远程登录、WebRTC 状态及发送指令/读取结果；同步第 19 期教程和 env 示例
- [ ] 域名/HTTPS 部署、手机蜂窝网络与 TURN 回退实测（待配置公网资源）

## 第 18 期：历史查询不再撑爆上下文

- [x] history 写入收口：`tool_result.result` ≤ 4000 字、`tool_call.args` ≤ 2000 字、`message.text` ≤ 20000 字，超限截断并标记 `truncated`；参数超限存成 `{ _truncated: true, preview }`
- [x] 重写 `query_history`：只返回 user/assistant 正文摘要，工具调用只给名字与成败，不再 `JSON.stringify(events, null, 2)`
- [x] 新增 `src/memory/history-search.ts`：NFKC 分词、中文二元组模糊评分、按命中位置截取摘要
- [x] 支持 `days` 跨天回溯、`chatId` 过滤、`query` 关键词检索、`before` 游标分页、`detail` 三档长度
- [x] 摘要输出硬上限 8000 字符，超预算优先保留最新消息并给出分页提示
- [x] 新增 `src/skills/output-budget.ts`：所有 skill 输出 12000 字符兜底
- [x] 新增 `src/model-errors.ts`：上下文超限错误转人话提示
- [x] 图片附件化：`tool_result` 里的 image base64 落盘 `workspace/.attachments/<日期>/<sha256前16位>.<ext>`，历史只存路径引用；sha256 去重、单张 20MB 上限、文本 data URL 同样替换；工具进度/任务台不再出现 base64
- [x] 查询分层：`include` 数组取代 `includeTools`，默认 `["qa"]` 只给用户与 AI 的问答对；`["qa","tools"]` 才附带工具名与图片路径，工具原始输出永不返回
- [x] 新增 `src/memory/history-compact.ts` + `pnpm run compact-history`：旧历史原地压缩（提取图片、按上限截断、丢弃损坏行、dry-run 默认、运行中应用保护）
- [x] 单测：`history-search` 分词/评分/摘录、`output-budget` 截断、`attachment-store`、`history-compact` 与分层查询；`pnpm test` 95 项全绿
- [x] 集成测试：`history-store` 写入截断与摘要/分页、图片附件化/旧格式提取、`query_history` 工具与分层、`model-errors` 归一化
- [x] 真实历史文件回归：90.2 MB / 283 行，默认查询 5090 字符（≤8000）、约 100ms；拷贝压缩 90.2 MB → 0.3 MB、8 张图、丢弃 14 行损坏 JSON
- [x] 跨渠道统一会话：Telegram / 网页任务台 / StupidIM 默认共享同一段 pi 会话上下文（`STUPID_SHARED_CONTEXT`，默认 `owner`，`0` 可关闭）；history 仍按渠道 chatId 记录
- [x] 修复网页任务会话 `ephemeral` 每轮 dispose 导致同会话上下文丢失；技能默认 chatId 跟随当前渠道轮次，避免共享会话里把回复/定时任务发错渠道
- [x] 启动日志与身份提示词补充跨渠道说明；`.env.example` 增加 `STUPID_SHARED_CONTEXT`
- [x] 提示词缓存优化：persona/profile 从每轮 user message 移入 system prompt（每轮少发 ~390 token 未命中缓存的重复内容），动态内容只留 runtime_context + 用户消息在尾部
- [x] 单测：`shared-context` 共享键解析、任务台不再 ephemeral；`pnpm test` 103 项全绿
- [x] 类型检查、构建通过
- [x] 任务台运行日志样式收口：工具参数/结果默认收起，点击行首箭头在原位展开到下方，去掉详情块固定高度；展开状态按事件 seq 记忆，轮询刷新与切换标签页后保持
- [x] 任务台右上角新增「本机资源」浮层：`GET /api/system` 返回 CPU（使用率 / 核数 / 负载）、内存（已用 / 可用）、硬盘（容量 + 实时读写吞吐与 IOPS），打开时 2 秒轮询、关闭即停；macOS 走 `iostat` / `vm_stat`、Linux 走 `/proc`，容量用 `fs.statfs`；解析器带单测
- [x] 同步第 18 期教程

## 第 17 期：任务台会话与工具详情

- [x] 任务台按会话（session）组织：一次会话内连续发言共用同一个 `chatId`，保留上下文
- [x] 新增「新建会话」按钮，可在会话之间切换，会话内显示完整对话流
- [x] IM / Telegram 任务按各自 chatId 归入会话，与网页会话并列展示
- [x] 工具调用卡片可展开查看完整参数与结果（存储时截断，界面提示已截断）
- [x] 运行日志同步展示工具参数摘要
- [x] TaskBoard 单测覆盖会话分组、继续运行与工具详情事件
- [x] 类型检查、12 项测试、构建通过；本地 mock 模型 + Playwright 核对会话切换、工具详情展开、日志与移动端渲染
- [x] 修复历史轮次只显示 user message：会话接口下发每轮回复/计划/工具摘要，前端完整渲染每一轮
- [x] 历史轮次的工具详情按需拉取，点击后自动展开参数与结果
- [x] 移除含义不清的「新任务」按钮，新建会话统一为单一入口
- [x] 修复刷新时整屏重播入场动画导致的闪烁
- [x] 同步教程（第 15 期补会话与工具详情）

## 第 15 期：局域网任务台

- [x] 更新任务台布局与品牌预览，默认使用 Veloce
- [x] 重做任务台界面：对话 / 路线图 / Cue 输入，工作区屏幕（省流遥测）、制品、文件、日志
- [x] 明暗主题、⌘K 命令面板、桌面 / Pad / 手机预览尺寸与品牌切换（Veloce 默认）
- [x] 移动端适配：底部五项导航、安全区、16px 输入字号、路线图默认收起、输入框贴底不被遮挡
- [x] 明确未接入能力：WebRTC 视频流与触控接管为禁用占位，日志只读，无上传、无远程 Shell、无模拟桌面
- [x] 修复真实数据渲染：任务列表标题、中止时工具状态、移动端聊天栏高度、预览缓存重复请求
- [x] 修复合规审计项：移动端 44px 触控目标、AA 对比度、stream aria-live、执行概览语义、焦点恢复、弹层 inert / combobox、矮屏（横屏）布局
- [x] 制品预览增强：Markdown 渲染/源码切换、HTML 沙盒渲染/源码切换、常见图片与 SVG 预览（≤15 MB）、文本源码 ≤1 MB、HTML 渲染 ≤2 MB，CSP 允许 blob 图片与沙盒 iframe
- [x] 沉浸预览：全屏查看、上一件/下一件（按钮 / ←→ / 手机滑动）、图片 1:1 与适应切换，Markdown、HTML 共用同一套预览与源码切换
- [x] 记录任务状态、Pi 事件与制品，支持取消、重试和重连
- [x] 提供独立鉴权的局域网任务台和文件预览下载
- [x] 支持 IM 低频进度与通知级别
- [x] 完成验证并同步教程（类型检查、9 项测试、构建，以及模拟模型的网页和 StupidIM 验收）

## 第 14 期：DeepSeek 模型兼容

- [x] 支持 Flash、思考强度与代理地址
- [x] 验证请求并更新教程
- [ ] npm 0.1.9 已提交发布，等待仓库处理并验证

## 全局硬约束（必须满足）

- [x] 所有核心会话与工具调用流程必须基于 `pi-mono`，禁止自造一套并行 Agent 内核
- [x] 每期开始前新建分支（`phase-N` 或 `phase-N-描述`）
- [x] 每次代码改动后都要维护本文件
- [x] 每期代码完成后同步更新教程文章

---

## 第 0 期（发刊词）

- [ ] 发刊词文章
- [ ] 项目空仓脚手架与目录草图

---

## 第 1 期：Polling 最小闭环（基于 pi-mono）

- [x] `src/transport/polling.ts`
- [x] `src/engine.ts`
- [x] `src/index.ts`
- [x] `src/engine.ts` 切换为 `pi-mono` 会话驱动（替换临时直调模型实现）
- [x] 接入 `pi-mono` 的最小 tool-call 循环（先支持常驻空工具集也行）
- [x] 第 1 期教程文章：`StupidClaw-第1期-先用Polling跑通消息闭环.md`
- [x] 验收：用户发消息 Bot 能回复
- [x] 验收：断开重连后 Polling 恢复
- [x] 验收：整条链路日志可追踪

---

## 第 2 期：Webhook 升级

- [x] `src/gateway.ts`
- [x] `src/transport/index.ts`（polling | webhook 切换）
- [x] `.env` 新增 `TELEGRAM_MODE`
- [x] 第 2 期教程文章：`StupidClaw-第2期-从Polling升级到Webhook.md`
- [ ] 验收：两种模式均正常（第二期先不做 webhook 公网验收，但 polling 已保持可用）

---

## 第 3 期：技能系统

- [x] `src/memory/history-store.ts`
- [x] `src/skills/contracts.ts`
- [x] `src/skills/registry.ts`
- [x] 技能：get_system_time、list_available_skills、query_history、skill_creator
- [x] 修复：接入 skills 后仍保留 pi-mono 内建基础工具（read/write/edit/bash）
- [x] 新增：Agent 文件工具工作目录固定为 `.stupidClaw/workspace`
- [x] 验收：渐进式披露、历史可按日期回溯
- [x] 第 3 期教程文章：`StupidClaw-第3期-Skills不是越多越好关键是按需披露.md`

---

## 第 4 期：长期记忆 profile.md

- [x] `src/memory/profile-store.ts`
- [x] update_profile Skill
- [x] 第 4 期教程文章：`StupidClaw-第4期-用profile做长期记忆让Agent记住你.md`
- [x] 优化身份提示词：设定模型身份为 StupidClaw，去掉“你是谁”硬编码分支
- [x] 抽取身份提示词模块：`src/prompt/identity.ts`
- [x] 修复回复重复：避免同时拼接 text_delta 与重复 text_end 内容
- [x] 增加提示词调试开关：`DEBUG_PROMPT=1` 时打印每次模型调用 prompt
- [x] 增加工具调试日志：打印会话可见工具名与自定义 skill 参数摘要
- [x] 加载 `.stupidClaw/skills` 文件技能到每次模型提示词，并输出 fileSkills 调试列表
- [ ] 验收：跨轮与重启后记忆保留

---

## 第 5 期：安全沙盒

- [x] `src/memory/workspace-path.ts`
- [x] 文件类 Skill 接入路径解析
- [x] 路径沙盒单测：`src/memory/workspace-path.test.ts`
- [x] 第 5 期教程文章：`StupidClaw-第5期-安全沙盒PathJailing防止越权读写.md`
- [x] 验收：越权路径被拒绝、合法路径正常

---

## 第 6 期：Cron 主动触发

- [x] `.stupidClaw/cron_jobs.json`
- [x] `src/cron.ts`
- [x] manage_cron_jobs Skill
- [x] 第 6 期增强：CronJob 增加 task 结构（mode/requirement/skillNames），支持 prompt 模式任务
- [x] 第 6 期增强：manage_cron_jobs 支持 update 动作（按 id 局部更新任务）
- [x] 第 6 期增强：身份提示词加入“定时任务意图 => 优先调用 manage_cron_jobs”规则
- [x] 第 6 期增强：manage_cron_jobs 支持 chatId 默认当前会话，不再强制用户手填
- [x] 第 6 期增强：每轮提示词顶层注入 runtime_context（chatId + 当前时间）
- [x] 第 6 期增强：mode=prompt 强制 skillNames 非空，执行时按技能名拼接调用提示词
- [x] 第 6 期增强：去掉 mode 字段，改用 toolName 是否存在区分执行路径，数据结构更简洁
- [x] 修复：manage_cron_jobs toolName/skillNames 描述不清，LLM 将 skill 名误填到 toolName 而非 skillNames
- [x] 第 6 期教程文章：`StupidClaw-第6期-Cron主动触发让Agent自己干活.md`
- [x] 验收：定时任务可触发并推送

---

## 第 7 期：发布与工程收口

- [x] README.md（5 分钟启动）
- [x] .env.example
- [x] Telegram 消息发送优化：markdown→HTML 渲染、typing indicator、超长消息切片
- [x] `public/troubleshooting.md` 常见故障排查文档
- [x] `public/getting-started.md` 快速上手指南
- [x] 第 7 期教程文章：`StupidClaw-第7期-发布与工程收口.md`
- [x] 优化：identity + file_skills 移入 system prompt，每轮 prompt 只传 runtime_context + profile + user_message
- [x] 修复：剥除回复中的 <think>...</think> 标签
- [x] 修复：typing indicator 持续刷新（每 4 秒），直到回复完成
- [x] 新增：制作并发布 `public/index.html` 项目介绍 Landing Page，集成文档中心入口
- [ ] 验收：新读者 clone 到跑通不超过 15 分钟

---

## 第 8 期：网页端简易 IM（StupidIM）

- [x] 新增：支持基于 WebSocket 的简易 IM（StupidIM）及其凭证校验
- [x] 优化：HTTP 与 WebSocket 端口复用
- [x] 优化：移除 STUPID_IM_PORT，统一使用 PORT（Webhook/Polling 均用同一端口）
- [x] 网页端：创建 `public/im.html` 作为独立的 IM 客户端
- [x] 体验：提供 npm run im 命令快速打开网页端并自动填充 Token 与参数
- [x] 优化：Landing Page 及 README / getting-started / 教程规划等 md 文案统一为「回归纯粹」
- [x] 优化：README 文档，完善链接与项目说明
- [x] 首次对话主动打招呼：StupidIM WebSocket 连接时检测 history 目录为空则主动打招呼
- [x] Telegram 首次对话检测：通用消息处理路径中检测首次对话，注入打招呼上下文
- [x] 统一检测逻辑：`isHistoryEmpty()` 函数，检查 `.stupidClaw/history/` 目录是否有 .jsonl 文件
- [ ] 撰写第 8 期教程文章

---

## 第 9 期：多模型支持与配置优化

- [x] 重构 `src/engine.ts`：从 `pickMiniMaxModel` 到更通用的 `pickModel`
- [x] 支持 `STUPID_MODEL=provider:model_id` 格式配置
- [x] 更新 `.env.example`：列出所有内置 provider，注释说明本地模型配置方式
- [x] 新增 `public/models.md`：完整模型配置指南，含供应商列表、本地模型、OpenAI/Anthropic 兼容配置
- [x] 更新 `public/getting-started.md`：简化模型配置说明，指向 models.md
- [x] 验收：支持 MiniMax、OpenAI、Groq 等模型切换
- [x] 修复：`OPENROUTER_API_KEY` 显式映射到 `openrouter` provider，避免错误回退到 `minimax-cn`
- [x] 优化：重写 API Key 缺失报错，优先按 `STUPID_MODEL` 给出可操作提示（避免误导为 minimax-cn）
- [x] 修复：`session.prompt` 阶段也统一重写 API Key 缺失错误，确保 StupidIM 日志提示一致
- [x] 修复：显式配置 `STUPID_MODEL=provider:model` 时禁止静默回退，改为直接报 provider/model 可用性错误
- [x] 新增 `ensureWorkspaceDirs()`：启动时统一创建所有 `.stupidClaw` 子目录
- [ ] 撰写第 9 期教程文章

---

## 第 10 期：更高级的分发方式 (NPX & CLI)

- [x] 分支：`phase-9-npx-support` (当前分支)
- [x] 支持 `npx stupid-claw` 一键运行 (配置 bin)
- [x] 支持通过 `--config` 指定配置文件，或默认从 `process.cwd()` 加载
- [x] 优化入口文件，增加 Shebang 和错误引导（如未检测到 .env）
- [x] 支持 `pnpm build` 将项目编译为独立的 JS 文件用于 CLI 分发
- [x] 更新 `README.md` 和 `getting-started.md` 说明新的安装/运行方式
- [x] 修复：Node ESM 要求相对导入带 .js 扩展名，统一添加
- [x] 新增 `init` 子命令：将包内 `.env.example` 复制到当前目录 `.env`，并打印下一步操作提示
- [x] 优化无 `.env` 时的 warn 提示，直接告知用户运行 `npx stupid-claw init`
- [x] 引入 `@inquirer/prompts` + `picocolors`，将 `init` 升级为交互式配置向导（src/init.ts）
- [x] init 向导：先配置 LLM 供应商与模型，后配 Telegram（可留空，仅用 StupidIM）
- [x] init 向导：API Key 脱敏输入时提示用户「输入不显示属正常」
- [x] init 向导：按供应商提供多模型选项（Hunter Alpha、Healer Alpha 等）
- [x] init 向导改造：先输入 API Key 再选模型，OpenRouter 基于 Key 拉取可用模型并优先展示国产 Agent 推荐
- [x] 修复：init 的 OpenRouter 模型列表改为基于 `ModelRegistry` 可用模型过滤（与运行时一致），并将文案改为“国产高性价比”
- [x] 增强：init 在输入 API Key 后先做在线校验，失败时提示重试或允许用户确认继续
- [x] 修复：API Key 校验改为真实最小模型请求（probe prompt），不再仅依赖 `/models` 或静态可用模型判断
- [x] 修复：API Key 校验改为原始 HTTP 探活（OpenAI/Anthropic 兼容请求），避免 Agent 会话层误判
- [x] 重构：API Key 校验改为按 provider 调官方免费端点（/models or /auth/key），彻底去掉通用探活猜测逻辑
- [x] OpenRouter 校验时同步拉取可用模型列表，直接用于模型选择，一次网络请求两用
- [x] chooseModelByProvider 接收 preloadedModelIds，OpenRouter 模型选择完全基于 Key 实际可用范围过滤
- [x] 修复：OpenRouter 探活端点从 /models 改为 /auth/key（Key 专用验证端点），再单独拉 /models
- [x] 修复：minimax-cn 探活改为 POST /text/chatcompletion_v2（最小 token 请求），不再依赖 GET /models
- [x] 去掉 init 向导的 API Key 在线探活（probeKey），validateProviderApiKey 仅保留空值检查
- [x] 新增 DashScope（阿里云）、bigmodel.cn（智谱）provider 支持，通过 registerProvider 注册
- [x] 新增 custom-openai / custom-anthropic：init 向导支持输入任意 baseUrl，engine 动态注册
- [x] 新增 Kimi（Moonshot AI）provider 支持，OpenAI 兼容，MOONSHOT_API_KEY
- [x] 新增 DeepSeek 官方 provider 支持，OpenAI 兼容，DEEPSEEK_API_KEY
- [x] 同步更新 models.md / getting-started.md / troubleshooting.md，反映新增 provider 和 init 向导自定义接口
- [x] 重写 AGENTS.md：合并使用说明（安装、配置、目录结构）与开发约定，供访问仓库的 LLM 快速上手
- [x] 新增 Ollama provider 支持：init 向导可选，无需 API Key，OLLAMA_BASE_URL 可选默认 localhost:11434
- [x] 新增 LM Studio provider 支持：LMSTUDIO_BASE_URL 可选默认 localhost:1234
- [x] 更新 .env.example：补充所有新增 provider 的注释，默认示例改为 deepseek
- [ ] 验收：在空目录下执行 `npx stupid-claw init` 能逐步引导用户完成 .env 配置
- [x] skill_creator 改造：参考 anthropic skill-creator，新增 operation read/create/update 三操作，去掉 overwrite 开关；create 时不允许覆盖，强制先 read 再 update；update 支持完整 content 替换或仅更新 description；修复 normalizeSkillName 不允许下划线（与 pi-coding-agent 验证器对齐）；升级 SKILL.md 模板（含 Steps/Examples/Notes sections）；工具 description 加入「访谈优先」指引和「description 是触发机制」说明；progressive disclosure 结构：skill 存入 skills/<name>/SKILL.md，references/ 子目录由 AI 按需创建

---

## 第 11 期：Web 搜索

- [x] 新增 `src/skills/web/web_search.ts`：调用 Brave Search API，返回 top N 条结果
- [x] 在 `src/skills/registry.ts` 注册 `web_search` skill（on_demand 暴露）
- [x] `.env.example` 新增 `BRAVE_SEARCH_API_KEY` 注释说明
- [x] 新增 `src/skills/web/get_weather.ts`：调用 wttr.in 免费接口，无需 API Key，支持中文城市名
- [x] 在 `src/skills/registry.ts` 注册 `get_weather` skill（on_demand 暴露）
- [x] 接入 agent-reach：新增 `builtin-skills/web_reach/SKILL.md`，随 npm 包分发，零代码让 AI 通过 bash 工具访问 Twitter、YouTube、B站、小红书、微信文章等 13+ 平台
- [x] 重构 `file-skills.ts`：新增 `BUILTIN_SKILLS_DIR`（`builtin-skills/`），用 `import.meta.url` 定位包内路径，与用户自定义 `.stupidClaw/skills/` 并列加载，用户技能优先（seen Set 去重）
- [x] `package.json` files 字段加入 `builtin-skills`，确保 npm 打包时内置 skill 随包发布
- [ ] 验收：配置 Key 后 Agent 能根据用户搜索请求主动调用并返回结果
- [ ] 验收：询问天气时 Agent 能正确调用并返回中文城市天气
- [ ] 验收：Agent 能通过 bash 工具调 xreach/yt-dlp/mcporter 等联网命令

---

## Claude Code 集成（临时需求）

- [x] 新增 `src/skills/coding/claude_code.ts`：调用本机 `claude --print` 子进程，让 pi 能把编程任务委托给 Claude Code 执行
- [x] 在 `src/skills/registry.ts` 注册 `claude_code` skill（on_demand 暴露）

---

## 第 12 期：Persona 与主动闲聊引擎

- [x] Persona 系统：动态加载 `.stupidClaw/personas/current.md` 作为 Agent 人设
- [x] Persona 存储模块：`src/memory/persona-store.ts`，文件不存在时自动创建默认模板
- [x] Anti-AI-Smell 身份提示词：重写 `src/prompt/identity.ts`，嵌入 5 条反 AI 味底线
- [x] 隐式画像更新规则：调用 update_profile 后禁止向用户暴露记录行为
- [x] skip_chat 技能：`src/skills/cron/skip_chat.ts`，Cron 场景下 AI 可选择跳过聊天
- [x] Cron 内心独白模式：改造 `buildCronPrompt()`，从定时发消息变为定时触发 AI 思考
- [x] Cron skip 检测：`tick()` 中检测 `[SKIP_CHAT]` 标记，跳过时不发送消息
- [ ] 撰写第 12 期教程文章

## Bugfix

- [x] 修复定时任务重复触发导致「Agent is already processing」报错：将 lastTriggeredAt 写盘提前到 triggerJob 调用之前（乐观写），防止 LLM 调用超 15s 时下一个 tick 重复触发同一 session

## 第 13 期：Pi SDK 最新版适配

- [x] 迁移至 @earendil-works/pi-coding-agent 与 pi-ai 1.4.0，锁定版本
- [x] 用异步 ModelRuntime 替换 AuthStorage，并向会话传入同一 runtime
- [x] ResourceLoader 显式指定 cwd/agentDir，工具改用名称 allowlist（包含自定义工具）
- [x] 修复 provider:model:tag 解析，保留模型 ID 内冒号
- [x] 升级 ws 满足新版 OpenAI SDK peer 依赖
- [x] 类型检查、7 项测试、构建以及离线会话创建验证通过
- [x] 补充第 13 期教程
- [ ] 真实供应商 API、Telegram 与 StupidIM 端到端验收

## 第 16 期：模型错误反馈

- [x] 将当前回合的模型错误返回给用户，避免回发历史回复
- [x] 用模拟模型接口验证成功、401、后续恢复和严格模式错误，并同步教程

- [x] 为远程信令协商失败补充异常原因，定位公网建连超时。
- [x] 本机 werift 优先 TURN TCP，避免仅选择第一个 UDP URL 导致公网协商等待。
- [x] 安全组放行后，ego 浏览器 WebRTC connected，成功读取本机任务与历史，并获取 srflx/relay 候选；手机蜂窝网络仍待验证。

## 第 20 期补充：Markdown 图片

- [x] 支持 Markdown 图片语法、制品相对路径与鉴权加载，补充回归和教程；图片回归与类型检查通过。

## 第 20 期补充：Markdown 标准渲染与连接反馈

- [x] 替换为 marked + DOMPurify，同源分发依赖并保留制品图片读取。
- [x] 连接页加入 loading、简短阶段提示、超时及安全失败提示。
- [x] 完成回归与 ego 浏览器验收，同步教程；115 项测试、类型检查和构建通过。
- [x] 第 23 期实现独立账号登录后再配置实例访问密钥，限制无关访客。

- [x] 发布 Markdown 与连接反馈至公网 relay，核对服务状态与线上静态文件。

- [x] 连接按钮加载时以转圈替换箭头，结束后恢复箭头。

## 第 21 期：Android 全屏控制台

- [x] 添加独立 Android WebView 工程，复用现有控制台登录和远程连接。
- [x] 支持地址保存、沉浸全屏、横屏、返回导航、文件上传和连接错误反馈。
- [x] 构建 Debug APK 并同步第 21 期教程；assembleDebug、lintDebug 通过（仅保留控制台必需的 JavaScript 提示）。
- [x] Debug APK 已安装至已连接 PLG110，冷启动成功，未发现 AndroidRuntime 崩溃。
- [ ] 真机验收公网连接、软键盘、文件上传和远程操作。

- [x] Android 品牌统一为 `veloce`、包名 `com.reaidea.veloce`，复用现有控制台紫底斜体 v 图标；构建、lint 通过，新包已安装至 PLG110。

## 第 22 期：连接线路显示

- [x] 控制台根据 WebRTC 当前选中 ICE 候选显示直连或 TURN 服务器转发，无法识别时显示未知。
- [x] 同步教程并检查浏览器脚本语法。

### 会话入口精简
- [x] 移除顶部及新对话空状态的重复新建按钮，会话列表旁改为紫色「新建」文字按钮。
- [x] 同步教程并完成脚本语法检查。

## 第 23 期：多实例信令与网站登录

- [x] 按独立实例密钥建立信令房间，隔离主机、客户端、协商与断线处理。
- [x] 增加网站账号登录、HttpOnly 会话、退出及过期处理，登录后才能输入实例密钥。
- [x] 更新配置模板、部署交接和教程，说明多目录与本地端口配置。
- [x] 双实例路由、登录边界及真实 DataChannel 回归通过；117 项测试、类型检查、构建通过，ego 浏览器验证登录失败/成功、退出门禁及手机布局。
- [x] 2026-11-06 公网 relay 升级至 JSON 多用户与唯一管理员版；HTTPS 登录、Secure Cookie、管理页与 JSON 写入/删除验证通过，原本机使用原密钥恢复 WebRTC P2P 连接。
- [ ] 两个实际本机实例同时接入及手机蜂窝/TURN 回退验收。

### 第 23 期补充：JSON 多用户管理

- [x] Node.js 读取用户 JSON，使用 scrypt 密码哈希和逐用户实例授权。
- [x] 提供 relay-user set/list/remove 命令，隐藏输入密码、原子写入及写锁。
- [x] 验证多用户越权拦截、密码哈希校验、文件更新/删除/写锁；119 项测试、类型检查、构建通过，交互 CLI 创建/列出/删除验证通过，同步教程与部署说明。

### 控制面板修改密码

- [x] 右上角增加修改密码弹窗，校验当前密码、新密码及确认密码。
- [x] 原子更新 JSON 并立即生效，撤销该账号全部会话，保留其他用户会话。
- [x] 改密接口回归与 ego 浏览器弹窗、新密码重新登录验收通过，同步教程。

### 唯一管理员与界面管理

- [x] 单一管理员配置与服务端权限校验，管理员不能被禁用、删除或改名。
- [x] 管理页维护用户账号、显示名、禁用、密码和实例权限，生成/修改/删除实例密钥。
- [x] 用户与密钥管理持久化 JSON 并即时更新，密钥轮换仅断开对应实例。
- [x] 119 项测试、类型检查和构建通过；ego 浏览器验证用户创建、密钥生成保存、手机布局与普通用户管理权限隔离，更新教程。

## 第 24 期：手机头部适配

- [x] 移除设备预览切换，账号操作使用带可访问名称的图标，限制头部收缩及新建按钮换行。
- [x] 已发布到公网；ego 浏览器验证 390px 宽度下头部高 56px、无横向溢出，设备切换按钮已移除，WebRTC 正常连接。

- [x] 补充另一台电脑安装、实例授权、配置与连接指南，并核对实际已推送分支。

- [x] 将 .env.example 的执行主机与信令服务器参数分开，改用实际公网地址，并纠正旧版共用密钥与 TURN 凭证说明；本机私密 .env 保持不变。

- [x] 同步安装连接指南：区分执行主机和服务器 relay 参数，说明 .env 与模板差异，并将克隆分支更新为已推送的 phase-24-mobile-header。

## 第 25 期：模型切换与回退

- [x] 支持 JSON 模型清单、默认模型与有序回退，兼容已有环境变量配置。
- [x] 控制台按消息选择模型和思考等级，覆盖本地和远程。
- [x] 验证模型错误回退、会话上下文、取消和工具执行后停止回退，更新配置说明及教程。

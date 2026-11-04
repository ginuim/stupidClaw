# StupidClaw 第 18 期 · 历史查询不再撑爆上下文

有人问「今天都聊了什么」，模型也老实调了 `query_history`，这一轮直接失败：

```
400 invalid params, context window exceeds limit
```

查历史本来是为了省上下文，结果比整段回放还费。

## 两个问题撞在一起

**写入没有上限。** `src/engine.ts` 收到工具结果后，把 `JSON.stringify(event.result)` 原样写进 `.stupidClaw/history/YYYY-MM-DD.jsonl`。一次 `bash` 输出几十万字、一次 `read` 读进整份文件，都原样落盘。出问题那天，`2026-11-05.jsonl` 是 280 行 / 63 MB，单行最大约 15 MB（之后还在涨，现在是 90 MB）；带 `tool_result` 的行有 113 行、合计约 5830 万字符，占 63 MB 的绝大部分。其中 14 行是历史损坏 JSON（大行并发写入被截断），新实现解析时会跳过。

**读取整段回放。** 旧 `query_history` 把当天最后 200 行记录解析后整体 `JSON.stringify(events, null, 2)` 塞回工具结果。这 200 行里 186 行能解析，序列化后约 2790 万字符；里面嵌着 bash 输出、read 全文，甚至上一次查询结果的嵌套 JSON——查过一次，下一次更大。

TACO 的会话检索是反着做的。`sessionSearch.mjs` 只索引 user/assistant 正文，命中后返回 snippet，`SESSION_SEARCH_OUTPUT_LIMIT` 把输出封在 6000 字符；要细节再用 `Memory` 工具 view。它的假设很明确：历史检索的产物是「摘要 + 定位」，不是原始数据搬运。

只加截断不够。200 条哪怕每条截到 4000 字仍是 80 万字，而工具输出对「我们之前聊过什么」几乎没有信息价值。要改的是取数据的形状。

## 三层防线

### 一、写入时收口

`appendHistoryEvent` 落盘前归一化三个最容易膨胀的字段，超限就截并留标记：

| 常量 | 上限 | 字段 |
| :--- | ---: | :--- |
| `HISTORY_TOOL_RESULT_MAX` | 4000 | `tool_result.result` |
| `HISTORY_TOOL_ARGS_MAX` | 2000 | `tool_call.args` |
| `HISTORY_MESSAGE_TEXT_MAX` | 20000 | `message.text` |

截断处追加 `…（已截断，原文 N 字）`，并在事件上置 `truncated: true`，事后能看出哪条不是原文。工具参数超限时保留对象结构，压成 `{ _truncated: true, preview: "…" }`，既不丢「调过什么」的线索，也不让参数自己把文件撑爆。

这一层只管新写入。仓库里已经存在的旧历史（本机 90 MB）不会自动缩小，查询时照旧逐行读、跳过损坏的大行，结果不受影响；从这之后写进来的事件才受 4000 字上限约束。

### 二、图片落盘，历史只留路径

只截断还不够。`read` 工具的返回值里常带整张图的 base64：旧文件里 8 次读图就贡献了 6.9 MB 的 base64，单条 `tool_result` 0.8–1.4 MB，截到 4000 字也只是一段没用的乱码。TACO 的做法是把临时文件存到专门目录、用路径引用，这里照办：

- `src/memory/attachment-store.ts` 在写历史前递归扫描工具结果，把 `{ type: "image", data, mimeType }` 里的图片解码落盘到 `workspace/.attachments/<YYYY-MM-DD>/<sha256 前 16 位>.<ext>`（相对 `.stupidClaw`，也就是 `.stupidClaw/workspace/.attachments/...`），历史里只留 `{"type":"image","path":"workspace/.attachments/...","mimeType":...,"bytes":...}` 引用；文本里的 `data:image/...;base64,...` 也替换成 `[图片: <路径>]`。
- 按内容 sha256 去重，同一张图只落一个文件；单张超过 20 MB 不落盘，记 `omitted`；扩展名按 mimeType 推断。
- 附件放在 AI 工作区里，所以后续会话可以用 `read` 按路径重新打开，而不是重新读一遍 base64。
- `src/engine.ts` 在写进度事件和历史之前就做替换，任务台里也不会再出现 base64。

### 三、读取时摘要化

`src/memory/history-search.ts` 是三个纯函数：`tokenizeQuery` 做 NFKC + 小写 + 最多 8 个词；`scoreHistoryText` 完整子串命中记 1 分，中文词长 ≥ 3 时按二元组命中率给分（容忍措辞略有不同）；`makeExcerpt` 围绕命中位置截片段、压平空白。

`query_history` 现在只返回 user/assistant 正文的紧凑摘要，工具调用最多给个名字：

```
2026-11-05（最近 1 天） · 42 条消息（本页 20 条，更早的还有 22 条）
[14:19] web:d59e0c94 我: 你能看到之前的对话么？
[14:19] web:d59e0c94 Claw: 我这边只能看到当前会话的上下文…
[14:20] web:d59e0c94 Claw: 翻一下今天的记录，稍等。[工具: query_history]
```

参数：

| 参数 | 说明 |
| :--- | :--- |
| `date` | 日期 `YYYY-MM-DD`，默认今天 |
| `days` | 向前回溯天数，默认 1，最大 14 |
| `chatId` | 会话过滤，不传查所有会话 |
| `query` | 关键词，空格分隔；不传就按时间返回最近几条 |
| `limit` | 返回消息条数，默认 20，夹到 1~50 |
| `detail` | 单条摘要长度：`brief` 120 / `normal` 400 / `full` 2000 字 |
| `before` | 分页游标，填上一页 `[分页]` 提示里给的时间戳 |
| `include` | 返回哪些层，默认 `["qa"]`；加 `"tools"` 才附带工具调用名与图片路径 |

默认只给用户与 AI 的问答对，这正是「之前聊过什么」要的信息。`include: ["qa", "tools"]` 时工具名和图片路径挂在紧邻的消息后面，失败的加 `!` 前缀，比如 `!bash`；`[图片: workspace/.attachments/...]` 只是路径，工具原始输出永远不返回。

格式化输出硬上限 8000 字符（`HISTORY_DIGEST_OUTPUT_MAX`）。超预算时从最新一条往前累加，放不下就停：头部写实际显示条数，末尾给 `[分页] 还有更早的 N 条：再调 query_history，before=<ts>`，被预算截断时再补一句 `[提示]` 让模型换关键词或缩小范围。结果为空就一句人话，比如 `2026-11-05（最近 1 天） 没有找到对话。`

读取时逐行 `JSON.parse`，坏行直接跳过，所以已经损坏的历史不会让查询直接失败。

### 四、全局兜底

其他工具也可能吐大结果。`src/skills/output-budget.ts` 的 `withOutputBudget` 在 registry 里包住所有 skill：text 块总长超过 `SKILL_OUTPUT_MAX_CHARS = 12000` 时保留头部、尽量在换行处切，末尾注明原字数，图片等非 text 块保留。这是兜底，不是主要手段。

最后是错误本身。`src/model-errors.ts` 的 `normalizeModelError` 识别上下文超限，把裸 400 换成人话：

> 本轮上下文超出模型上限（原始错误：…）。可以新开一个会话继续，或让我用 query_history 按关键词检索历史，而不是整段回放。

## 验证

`pnpm test` 现在跑 103 项：`history-search`、`history-store`（写入截断、摘要、分页、分层）、`query-history`、`attachment-store`、`history-compact`、`output-budget`、`model-errors`。拿真实的 90 MB 文件拷到工作区后，可以这样再验一遍：

```bash
node --import tsx --input-type=module -e '
import { queryHistory, formatHistoryDigest } from "./src/memory/history-store.ts";
const input = { date: "2026-11-05", limit: 200 };
const result = await queryHistory(input);
console.log(formatHistoryDigest(result, input).length, result.total, result.hasMore);
'
```

本机这份文件上（当时 90.2 MB / 283 行），默认查询 5090 字符 / 41 条消息 / 约 100 毫秒，`limit: 200` 被夹到 50 也没关系，消息本来就没那么多。同一份数据，旧实现要序列化 2790 万字符。最后回到原来那个老会话，再问一次「今天的所有对话」：应该收到摘要，失败的那一轮不再出现。

### 旧历史怎么办

新代码只保证以后写入不再膨胀，旧文件不会自己变小（本机这份已经 90 MB）。所以加了一个一次性压缩脚本：

```bash
pnpm run compact-history                 # dry-run，只统计不写
pnpm run compact-history -- --write      # 原地压缩 .stupidClaw/history/*.jsonl
```

它会把旧行里的图片抽到附件目录、按当前上限截断结果与正文、丢掉无法解析的损坏行（这些行本来也读不出来）。本机实测：283 行 / 90.2 MB 压到 269 行 / 0.3 MB，抽出 8 张图，丢弃 14 行损坏 JSON；压缩后默认查询仍能返回全部 41 条问答，`include: ["tools"]` 也能看到 `[图片: workspace/.attachments/...]`。

应用在跑的时候不要压：脚本会读 `.stupidClaw/polling.lock` 里的 pid，检测到进程存活就拒绝写入（除非 `--force`）；压缩途中文件被改动也会中止。

## 跨渠道统一会话（增补）

上面解决的是「查历史」，但用户真正想要的是「在 Telegram 说过的，网页也记得」。原来的实现是每个 chatId 一个独立 pi 会话：Telegram 是 `im:<telegram chat id>`，网页任务台是 `web:<uuid>`，各聊各的；网页任务还带 `ephemeral: true`，一轮跑完就把会话 dispose 掉，连同一个网页会话里的上一轮都不记得。

现在默认把这些渠道映射到同一个共享上下文键（`src/memory/shared-context.ts`，默认 `owner`）：

- `STUPID_SHARED_CONTEXT` 不设置 / `1` / `true`：所有渠道共用一个 pi 会话；
- 设为 `0` / `off` / `false`：恢复每个 chatId 独立会话；
- 设为 `tao` 这类字符串：用自定义共享键。

history 仍然按真实 chatId 记录（`.stupidClaw/history/*.jsonl` 里依旧能分清 Telegram / web / task），任务台的会话分组、URL 里的 `session=` / `task=` 也不变；变的只是模型上下文。`src/engine.ts` 把「会话缓存键」和「历史 chatId」拆开了：会话按共享键取，历史记真实渠道；技能默认 chatId 跟着当前轮走，所以定时任务/回复不会发错渠道。网页任务不再 `ephemeral`，同一会话跨轮保留上下文。定时任务的 prompt 显式传自己的 `contextKey`，不并入普通对话。

代价与边界：

- 任务台的「新建会话」现在只影响界面分组，不再重置模型记忆；
- 上下文只存在进程内存里，重启 StupidClaw 就清空（history 里的记录还在，可用 query_history 找回）；
- pi SDK 自带上下文压缩，长会话会按模型阈值自动 compact；
- 想回到「每个渠道互不干扰」，把 `STUPID_SHARED_CONTEXT` 设为 `0` 即可。

提醒：当前这台机器的 Telegram polling 一直 `fetch failed`（`api.telegram.org` 超时，需要代理或换网络），所以代码层的共享已经就绪，但 Telegram 消息要等网络通了才会真正进来；网页任务台和 StupidIM 不受影响。

## 顺带做的提示词瘦身

统计了一下每轮请求的固定开销（以当前 MiniMax-M3.1-Flash 为例，CJK 粗估）：

| 部分 | 体积 | 说明 |
| :--- | ---: | :--- |
| system prompt | 3,224 字符 ≈ 1.5k token | identity + file_skills + persona + profile，会话内固定 |
| 工具 schema | 9,947 字符 ≈ 2.8k token | 10 个自定义 skill + 内建 read/bash/edit/write |
| 每轮尾部 | 182 字符 ≈ 69 token | runtime_context，之后才是用户消息 |
| 首轮基线 | ≈ 4.4k token | 不含历史；之后随对话增长 |

之前 persona 和 profile 是拼在**每一条** user message 里的，每轮都要重新发约 460 token（其中 persona/profile 约 390 token 不会命中缓存）。现在把它们移进 system prompt：会话内只发一次，之后命中前缀缓存；每轮新增的用户消息从 766 字符降到 182 字符。

MiniMax 的 Anthropic 兼容接口会由 pi-ai 自动在 system prompt、最后一个工具定义、最后一条消息上打 `cache_control`，缓存读价格是输入的 1/10（0.0149 vs 0.1494 /M token），写缓存免费。当前结构是「稳定前缀 + 只追加历史 + 动态内容在尾部」，对缓存是友好的；跨渠道统一会话后也只有一条缓存链，比原来每个渠道各自冷启动更好。

注意：默认缓存 TTL 是 5 分钟，隔得久再聊会整段重新计费；需要的话启动时加 `PI_CACHE_RETENTION=long`（1 小时）。system prompt 变化（改 persona/profile/file skills）和上下文压缩会让前缀缓存失效，属于一次性成本。

## 为什么这么设计

这一期没有做「完整、忠实地回放历史」。历史的用途是找回上下文，不是把上下文原样搬回来；一次查询能不能塞进模型，比它是否完整重要得多。少了信息可以让模型再查一次、换个关键词，撑爆了整轮对话就没了。

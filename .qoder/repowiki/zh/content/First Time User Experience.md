# 首次用户体验

<cite>
**本文档引用的文件**
- [README.md](file://README.md)
- [package.json](file://package.json)
- [src/index.ts](file://src/index.ts)
- [src/init.ts](file://src/init.ts)
- [docs/getting-started.md](file://docs/getting-started.md)
- [src/engine.ts](file://src/engine.ts)
- [src/transport/index.ts](file://src/transport/index.ts)
- [src/transport/polling.ts](file://src/transport/polling.ts)
- [src/transport/webhook.ts](file://src/transport/webhook.ts)
- [src/memory/workspace-path.ts](file://src/memory/workspace-path.ts)
- [src/memory/persona-store.ts](file://src/memory/persona-store.ts)
- [src/memory/profile-store.ts](file://src/memory/profile-store.ts)
- [src/skills/registry.ts](file://src/skills/registry.ts)
- [public/im.html](file://public/im.html)
- [install.sh](file://install.sh)
</cite>

## 目录
1. [简介](#简介)
2. [项目结构](#项目结构)
3. [核心组件](#核心组件)
4. [架构概览](#架构概览)
5. [详细组件分析](#详细组件分析)
6. [依赖关系分析](#依赖关系分析)
7. [性能考虑](#性能考虑)
8. [故障排除指南](#故障排除指南)
9. [结论](#结论)
10. [附录](#附录)

## 简介

StupidClaw 是一个基于 pi-mono 底座的极简本地 Agent 系统。该项目的核心理念是"回归纯粹"，严格限制在指定目录内，以纯文本格式读写记忆，不引入数据库和向量库，只有你能完全掌控的代码。

### 主要特性

- **极简设计**：基于 pi-mono 底座，专注于核心功能
- **本地运行**：所有数据存储在本地文件系统中
- **多平台支持**：支持 Telegram 和内置网页端 IM
- **灵活配置**：支持多种 AI 模型供应商
- **安全沙盒**：严格的路径限制和权限控制

**章节来源**
- [README.md:1-95](file://README.md#L1-L95)

## 项目结构

项目采用模块化的组织方式，主要分为以下几个核心部分：

```mermaid
graph TB
subgraph "核心入口"
A[src/index.ts]
B[src/init.ts]
end
subgraph "引擎层"
C[src/engine.ts]
D[src/skills/registry.ts]
end
subgraph "传输层"
E[src/transport/index.ts]
F[src/transport/polling.ts]
G[src/transport/webhook.ts]
end
subgraph "内存管理"
H[src/memory/workspace-path.ts]
I[src/memory/persona-store.ts]
J[src/memory/profile-store.ts]
end
subgraph "前端资源"
K[public/im.html]
L[public/*.css]
end
A --> C
A --> E
A --> H
C --> D
E --> F
E --> G
C --> I
C --> J
K --> E
```

**图表来源**
- [src/index.ts:1-255](file://src/index.ts#L1-L255)
- [src/engine.ts:1-713](file://src/engine.ts#L1-L713)
- [src/transport/index.ts:1-72](file://src/transport/index.ts#L1-L72)

### 目录结构说明

- **src/**: 核心源代码目录
- **public/**: 前端静态资源
- **docs/**: 项目文档
- **.stupidClaw/**: AI 沙盒区（运行时自动创建）

**章节来源**
- [README.md:22-52](file://README.md#L22-L52)

## 核心组件

### 启动流程组件

系统启动时会执行以下关键步骤：

1. **配置初始化**：解析命令行参数和 .env 配置文件
2. **工作空间设置**：创建必要的目录结构
3. **传输层启动**：初始化 Telegram 轮询或 Webhook
4. **引擎初始化**：建立 AI 会话和技能注册表

```mermaid
sequenceDiagram
participant CLI as "命令行"
participant Index as "index.ts"
participant Init as "init.ts"
participant Engine as "engine.ts"
participant Transport as "transport"
CLI->>Index : 启动应用
Index->>Index : 解析配置参数
Index->>Init : runInit() (如需)
Init-->>Index : 配置完成
Index->>Engine : 创建会话
Engine-->>Index : 会话就绪
Index->>Transport : 启动传输层
Transport-->>Index : 传输就绪
Index->>Index : 等待消息
```

**图表来源**
- [src/index.ts:117-248](file://src/index.ts#L117-L248)
- [src/init.ts:270-396](file://src/init.ts#L270-L396)

### 首次对话体验

系统特别优化了首次对话的用户体验：

```mermaid
flowchart TD
Start([用户发送第一条消息]) --> CheckHistory["检查历史记录"]
CheckHistory --> IsEmpty{"历史记录为空?"}
IsEmpty --> |是| InjectGreeting["注入打招呼上下文"]
IsEmpty --> |否| NormalChat["正常对话处理"]
InjectGreeting --> BuildPrompt["构建包含打招呼的提示词"]
BuildPrompt --> SendToEngine["发送到 AI 引擎"]
SendToEngine --> GetResponse["获取 AI 响应"]
GetResponse --> FirstGreeting["发送首次问候"]
NormalChat --> SendToEngine
FirstGreeting --> End([对话开始])
End --> Wait([等待下一条消息])
```

**图表来源**
- [src/index.ts:200-225](file://src/index.ts#L200-L225)
- [src/index.ts:226-247](file://src/index.ts#L226-L247)

**章节来源**
- [src/index.ts:117-248](file://src/index.ts#L117-L248)

## 架构概览

StupidClaw 采用了分层架构设计，确保各组件职责清晰、耦合度低：

```mermaid
graph TB
subgraph "表现层"
UI[用户界面<br/>Telegram + Web IM]
end
subgraph "传输层"
Polling[轮询模式]
Webhook[Webhook模式]
Gateway[网关服务]
end
subgraph "业务逻辑层"
Engine[AI引擎]
Skills[技能系统]
Memory[内存管理]
end
subgraph "数据持久层"
FileSystem[文件系统]
Workspace[工作空间]
Sandbox[沙盒隔离]
end
UI --> Polling
UI --> Webhook
Polling --> Engine
Webhook --> Gateway
Gateway --> Engine
Engine --> Skills
Engine --> Memory
Memory --> FileSystem
FileSystem --> Workspace
Workspace --> Sandbox
```

**图表来源**
- [src/transport/index.ts:19-71](file://src/transport/index.ts#L19-L71)
- [src/engine.ts:393-476](file://src/engine.ts#L393-L476)

### 组件间交互

系统中的主要组件交互关系如下：

```mermaid
classDiagram
class Index {
+main() Promise~void~
+acquireSingleInstanceLock() void
+registerShutdownHooks() void
}
class Engine {
+chat(input) Promise~ChatOutput~
+createChatSession() Promise~ChatSession~
+getChatSession() Promise~ChatSession~
}
class Transport {
+startTransport() Promise~void~
+runPollingMode() Promise~void~
+runWebhookMode() Promise~void~
}
class SkillRegistry {
+all : SkillDefinition[]
+always : SkillDefinition[]
+onDemand : SkillDefinition[]
+createSkillRegistry() SkillRegistry
}
class MemoryManager {
+ensureWorkspaceDirs() void
+resolveSafePath() string
+readPersona() string
+readProfileMarkdown() string
}
Index --> Engine : "使用"
Index --> Transport : "使用"
Index --> MemoryManager : "使用"
Engine --> SkillRegistry : "依赖"
Transport --> Engine : "回调"
```

**图表来源**
- [src/index.ts:117-248](file://src/index.ts#L117-L248)
- [src/engine.ts:393-476](file://src/engine.ts#L393-L476)
- [src/transport/index.ts:47-71](file://src/transport/index.ts#L47-L71)

**章节来源**
- [src/index.ts:117-248](file://src/index.ts#L117-L248)
- [src/engine.ts:393-476](file://src/engine.ts#L393-L476)

## 详细组件分析

### 初始化向导组件

初始化向导提供了完整的配置流程，确保新用户能够快速上手：

```mermaid
sequenceDiagram
participant User as "用户"
participant Init as "初始化向导"
participant Provider as "供应商选择"
participant APIKey as "API密钥"
participant Model as "模型选择"
participant Config as "配置生成"
User->>Init : 运行 init 命令
Init->>Init : 检查 .env 文件
Init->>User : 选择人设
User->>Provider : 选择 AI 供应商
Provider->>APIKey : 输入 API 密钥
APIKey->>Model : 选择具体模型
Model->>Config : 生成 .env 配置
Config->>User : 显示配置完成
```

**图表来源**
- [src/init.ts:270-396](file://src/init.ts#L270-L396)

#### 配置流程详解

初始化向导包含以下关键步骤：

1. **人设选择**：提供内置人设和自定义人设选项
2. **供应商选择**：支持多种 AI 供应商（OpenAI、Anthropic、DeepSeek 等）
3. **API 密钥配置**：安全地收集和验证 API 密钥
4. **模型选择**：根据供应商提供合适的模型选项
5. **其他配置**：设置 Telegram Token、StupidIM Token、端口等

**章节来源**
- [src/init.ts:270-396](file://src/init.ts#L270-L396)

### 传输层组件

传输层负责处理用户消息的接收和发送，支持两种模式：

#### 轮询模式

```mermaid
flowchart TD
Start([启动轮询]) --> SetOffset["设置 offset"]
SetOffset --> FetchUpdates["获取更新"]
FetchUpdates --> HasMessages{"有新消息?"}
HasMessages --> |是| ProcessMessage["处理消息"]
HasMessages --> |否| Sleep["等待1秒"]
ProcessMessage --> UpdateOffset["更新 offset"]
UpdateOffset --> FetchUpdates
Sleep --> FetchUpdates
```

**图表来源**
- [src/transport/polling.ts:52-89](file://src/transport/polling.ts#L52-L89)

#### Webhook 模式

Webhook 模式提供了更实时的消息传递机制：

```mermaid
sequenceDiagram
participant Telegram as "Telegram API"
participant Gateway as "网关服务"
participant Handler as "消息处理器"
participant Engine as "AI引擎"
Telegram->>Gateway : POST /telegram/webhook
Gateway->>Handler : 触发消息处理
Handler->>Engine : 调用 chat()
Engine-->>Handler : 返回 AI 响应
Handler->>Telegram : 发送响应消息
```

**图表来源**
- [src/transport/webhook.ts:41-85](file://src/transport/webhook.ts#L41-L85)

**章节来源**
- [src/transport/index.ts:19-71](file://src/transport/index.ts#L19-L71)
- [src/transport/polling.ts:52-89](file://src/transport/polling.ts#L52-L89)
- [src/transport/webhook.ts:41-85](file://src/transport/webhook.ts#L41-L85)

### 内存管理系统

内存管理系统确保数据的安全存储和高效访问：

```mermaid
graph LR
subgraph "沙盒区域"
A[.stupidClaw/]
B[workspace/]
C[history/]
D[personas/]
E[skills/]
F[profile.md]
end
subgraph "安全控制"
G[路径规范化]
H[相对路径限制]
I[禁止穿越 .. ]
end
A --> G
G --> H
H --> I
I --> B
I --> C
I --> D
I --> E
I --> F
```

**图表来源**
- [src/memory/workspace-path.ts:6-35](file://src/memory/workspace-path.ts#L6-L35)

#### 数据持久化策略

系统采用纯文本文件进行数据存储，确保数据的可读性和可控性：

1. **历史记录**：按日期存储对话历史
2. **人设管理**：独立的人设文件
3. **长期记忆**：profile.md 文件存储稳定事实
4. **工作空间**：代码和文件操作的隔离区域

**章节来源**
- [src/memory/workspace-path.ts:37-42](file://src/memory/workspace-path.ts#L37-L42)
- [src/memory/persona-store.ts:138-157](file://src/memory/persona-store.ts#L138-L157)
- [src/memory/profile-store.ts:112-131](file://src/memory/profile-store.ts#L112-L131)

## 依赖关系分析

### 外部依赖

项目的主要外部依赖包括：

```mermaid
graph TB
subgraph "核心依赖"
A[@mariozechner/pi-ai]
B[@mariozechner/pi-coding-agent]
C[dotenv]
D[picocolors]
end
subgraph "交互依赖"
E[@inquirer/prompts]
F[ws]
end
subgraph "开发依赖"
G[typescript]
H[tsx]
I[bun]
end
A --> Engine
B --> Engine
C --> Config
D --> UI
E --> Init
F --> Transport
```

**图表来源**
- [package.json:30-38](file://package.json#L30-L38)

### 内部模块依赖

```mermaid
graph TD
Index[src/index.ts] --> Engine[src/engine.ts]
Index --> Transport[src/transport/index.ts]
Index --> Memory[src/memory/workspace-path.ts]
Engine --> Skills[src/skills/registry.ts]
Engine --> Persona[src/memory/persona-store.ts]
Engine --> Profile[src/memory/profile-store.ts]
Transport --> Polling[src/transport/polling.ts]
Transport --> Webhook[src/transport/webhook.ts]
Transport --> IM[public/im.html]
```

**图表来源**
- [src/index.ts:1-12](file://src/index.ts#L1-L12)
- [src/engine.ts:1-18](file://src/engine.ts#L1-L18)

**章节来源**
- [package.json:14-22](file://package.json#L14-L22)

## 性能考虑

### 启动性能优化

1. **延迟初始化**：组件按需初始化，减少启动时间
2. **缓存机制**：会话和技能注册表缓存
3. **异步处理**：非阻塞的文件操作和网络请求

### 运行时性能

1. **流式响应**：支持 AI 模型的流式输出
2. **内存管理**：合理的对象生命周期管理
3. **并发控制**：消息处理的并发限制

## 故障排除指南

### 常见启动问题

#### 缺少配置文件

**症状**：启动时提示缺少 .env 配置文件

**解决方案**：
1. 运行 `npx stupid-claw init` 启动初始化向导
2. 或者手动创建 .env 文件并填写必要配置

#### API 密钥错误

**症状**：出现 API Key 无效或未配置的错误

**解决方案**：
1. 检查 .env 文件中的 API 密钥配置
2. 确认供应商名称和密钥格式正确
3. 验证网络连接和代理设置

#### Telegram 连接问题

**症状**：Telegram 轮询或 Webhook 无法正常工作

**解决方案**：
1. 检查 TELEGRAM_BOT_TOKEN 配置
2. 验证网络可达性和防火墙设置
3. 确认 Telegram API 可用性

**章节来源**
- [src/index.ts:40-45](file://src/index.ts#L40-L45)
- [src/engine.ts:163-187](file://src/engine.ts#L163-L187)

## 结论

StupidClaw 通过精心设计的架构和友好的用户体验，为用户提供了简单易用的本地 AI Agent 解决方案。其核心优势包括：

1. **极简设计**：专注于核心功能，避免复杂性
2. **安全可靠**：严格的沙盒机制和权限控制
3. **易于使用**：完善的初始化向导和文档
4. **灵活配置**：支持多种 AI 供应商和部署方式

对于首次用户，建议按照初始化向导的步骤逐步配置，这样可以确保获得最佳的使用体验。

## 附录

### 快速开始指南

1. **安装依赖**：`pnpm install`
2. **初始化配置**：`npx stupid-claw init`
3. **启动应用**：`pnpm dev`
4. **开始对话**：在 Telegram 或网页端与 AI 交互

### 支持的 AI 供应商

- OpenAI (GPT 系列)
- Anthropic (Claude 系列)
- DeepSeek (DeepSeek 系列)
- Moonshot AI (Kimi 系列)
- 阿里云 DashScope (Qwen 系列)
- 智谱 (GLM 系列)
- MiniMax (MiniMax 系列)
- OpenRouter (统一接入)

**章节来源**
- [docs/getting-started.md:21-36](file://docs/getting-started.md#L21-L36)
- [src/init.ts:21-58](file://src/init.ts#L21-L58)
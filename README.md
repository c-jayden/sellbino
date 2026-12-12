# SellBino · 企业级电商 AI Agent Harness 与 Generative UI 运营工作台

> **LLM 是 CPU，Agent Harness 才是操作系统。**  
> SellBino 是一个面向跨境电商（Amazon）运营场景构建的轻量级 **Agent Harness 运行时底座与 Generative UI 工作台**，演示如何用确定性工程架构解决大模型在生产落地中的算术幻觉、死循环失控、高危写操作越权、动态代码渲染崩溃等核心难题。

---

## 核心工程架构（Agent Harness Architecture）

```mermaid
flowchart TB
    subgraph Client["前端工作台层 (Next.js 16 + React 19 + shadcn/ui + AI Elements)"]
        Hook["useHarnessSession<br/>(SSE 状态机 / Checkpoint 快照 / localStorage 持久化)"]
        GenUI["Generative UI 组件注册表<br/>(ACOS 归因大盘 / 断货预警雷达 / 变更回执)"]
        HITL["批量 HITL 审批队列<br/>(逐条批准或拒绝 / 入参微调 / resumeToken 续传)"]
        Sandbox["隔离代码沙盒 (iframe sandbox)<br/>(window.onerror 探针 + postMessage 自动自愈)"]
    end

    subgraph Harness["服务端 Agent Harness 运行时 (/api/harness SSE)"]
        Loop["ReAct 多步控制环 (llm-loop.ts)<br/>标准 ModelMessage 协议 + 输入预估与自动精简"]
        Guard["Guardrails 运行态护栏<br/>(MaxSteps / TokenBudget / LoopDetection)"]
        Suspend["SuspendStore 断点挂起仓库<br/>(D1 持久化上下文快照 + resumeToken 恢复)"]
        Gateway["Tool Gateway 工具权限网关<br/>(Zod 强校验 / safe_read vs require_approval)"]
        RAG["Agentic RAG 检索层 (lib/rag)<br/>(D1 FTS5 中英分词 + 向量 + RRF + 重排 + 4级降级)"]
    end

    subgraph Patrol["主动定时早检 (lib/patrol)"]
        Scanner["RuleScanner 确定性规则引擎<br/>(0-Token 先筛异常，命中再唤醒 Agent)"]
        Notify["企业微信 Webhook 推送"]
    end

    subgraph Connector["电商平台连接器层 (AmazonConnector Adapter)"]
        Mock["MockConnector<br/>(零门槛在线演示)"]
        Live["LiveAmazonConnector<br/>(SP-API FBA 库存 + Ads API v3 + DRY_RUN 安全锁)"]
    end

    Hook <-->|"SSE 结构化事件流 (AG-UI)"| Loop
    Loop --> Guard
    Loop --> Gateway
    Gateway -->|"search_knowledge"| RAG
    Gateway -->|"require_approval 批量挂起"| Suspend
    Suspend -->|"approvals_required"| HITL
    HITL -->|"approvalBatch + resumeToken"| Loop
    Gateway --> Connector
    Gateway -->|"sandbox_artifact"| Sandbox
    Sandbox -->|"Runtime Error 堆栈回传 (Self-Healing)"| Loop
    Scanner -->|"仅异常店铺进入推理"| Loop
    Scanner --> Notify
```

---

## 七大核心亮点

1. **受控 ReAct 控制环与三重安全护栏（Guardrails）**
   - 手写 `while` 多步推理循环，严格遵循 `assistant (tool-call)` + `tool (tool-result)` 标准消息协议；将 ACOS、盈亏平衡点、FBA 可售天数等算术逻辑下沉至确定性代码工具，避免大模型算术幻觉。
   - 内置 **最大步数 (`MAX_STEPS`)、Token 预算 (`TOKEN_BUDGET`)、参数签名去重死循环检测 (`LOOP_DETECTED`)** 三重熔断防线。
2. **Tool Gateway 与批量 HITL 断点续传（Batch Human-in-the-Loop）**
   - 所有工具通过 `Zod` 进行确定性入参校验，并硬编码风险等级 `riskLevel: 'safe_read' | 'require_approval'`。
   - 支持单轮推理并发拦截多个高危写操作（如同时下调高 ACOS 活动竞价 + 暂停高断货风险广告），打包生成 `resumeToken` 持久化挂起上下文；运营在前端逐条批准/拒绝并微调参数后，后端无缝断点续传恢复推理，并将已批准操作自动沉淀入知识库供后续复盘。
3. **Agentic RAG 混合检索与离线消融评测（D1 FTS5 + 向量 + RRF + 重排）**
   - 基于 Cloudflare D1（**FTS5 自研中英 2-gram 分词**）与 512d **向量检索**构建运营 SOP、历史早检与审批复盘知识库，结合 **RRF (`k=60`) 融合 + 3 级重排**，解决纯向量检索容易混淆精确 SKU 编码（如 `KRAFT-BAG-02` vs `KRAFT-BAG-01`）的问题。
   - 针对不同模型服务商（OpenAI / DeepSeek / Kimi / Claude / 兼容网关）的接口差异内置 **4 级自动降级**（无 Embedding 接口自动 0ms 跳过退化至 FTS5、不支持 `dimensions` 参数自动剥离重试、重排支持原生 Rerank API / 轻量模型 Listwise / RRF 兜底）。
   - `pnpm eval:rag` 包含 18 道有依据题与 4 道无依据题。下表为历史评测，不作为当前线上表现。当前脚本还报告有依据题中的低置信率；未配置 API Key 时使用模拟向量，不评估真实重排与生成。

   | 检索策略 | Top-1 命中率 | Recall@3 | Recall@5 | MRR | 无依据拒答率 |
   | :--- | :---: | :---: | :---: | :---: | :---: |
   | 1. 仅 FTS5 (BM25) | 66.7% | 88.9% | 88.9% | 0.769 | 50.0% |
   | 2. 仅向量 (512d) | 77.8% | 100.0% | 100.0% | 0.880 | 75.0% |
   | 3. 混合检索 + RRF (`k=60`) | 88.9% | 94.4% | 100.0% | 0.928 | 25.0% |
   | 4. **混合 + RRF + Rerank** | **94.4%** | **100.0%** | **100.0%** | **0.963** | **100.0%** |

4. **渐进式上下文治理与 0-Token 规则早检**
   - 定时早检先执行规则扫描。过期数据不参与对应维度的预警。巡检只读，模型缺失或失败时生成规则报告。模拟店铺不自动向群机器人发送早报，也不写入真实店铺历史。
   - 模型的上下文窗口与单次任务预算可分别配置。窗口限制一次请求的输入与输出，旧配置默认按 60,000 Tokens 估算。任务预算累计多次调用和摘要消耗，审批续跑继承原进度，压缩不返还预算。
   - 请求前估算系统提示、工具定义和对话用量，结合上一步实际输入校正。预计输入接近可用空间的 85% 时，优先压缩历史，必要时精简本步报表副本；剩余预算或步数紧张时只汇总已取得的证据。明确的模型超窗错误最多再试一次，不自动追加任务预算。
   - 输入框按保留的会话内容估算占用，不含系统提示和工具定义。实际用量以服务商返回为准，估算误差可能使单次调用超出预期。
5. **Generative UI 动态组件注册表（Component Registry）**
   - 摒弃不安全的 `dangerouslySetInnerHTML`，通过 Tool Calling 约束结构化 JSON 契约，前端按 `uiComponent` 渐进式渲染交互式 ACOS 归因大盘、FBA 断货风险雷达、知识库引用与变更回执（执行中自动呈现 Skeleton 骨架屏）。
6. **隔离代码沙盒与运行时报错自愈（Sandbox & Self-Healing）**
   - 使用无同源权限的 `<iframe sandbox="allow-scripts">` 隔离执行 AI 生成的动态利润模拟器。
   - 在 `<head>` 顶部注入 `window.onerror` / `unhandledrejection` 异常探针，捕获崩溃后通过 `postMessage` 自动将错误堆栈回传 Harness 触发 LLM 二次修复与热替换（带最大自愈次数熔断）。
7. **时间旅行快照（Checkpoint Time-Travel）与三态平台适配器**
   - 关键节点自动保存不可变状态快照，支持一键回滚到历史任意步骤。
   - 底层通过 `AmazonConnector` 接口彻底解耦：默认 `Mock` 模式免 Key 演示，配置 `.env.local` 即可无缝切换为真实 **Amazon SP-API（LWA 自动续期）+ Amazon Ads API v3（默认 `AMAZON_DRY_RUN=true` 安全锁）**，并支持多级子账号权限与移动端响应式适配。

---

## 目录结构（高内聚模块化分层）

```text
migrations/
└── 0003_knowledge_rag.sql         # D1 FTS5 + 向量知识库与切片 Schema
scripts/
└── eval-rag.ts                    # Agentic RAG 4 路消融评测脚本（pnpm eval:rag）
src/
├── lib/
│   ├── harness/
│   │   ├── protocol.ts            # SSE 事件流协议、Tool 风险分级、Checkpoint 类型
│   │   ├── guardrails.ts          # 步数 / Token 预算 / 死循环熔断器
│   │   ├── suspend-store.ts       # HITL 批量审批断点挂起上下文仓库（D1）
│   │   ├── tools/                 # 独立工具模块（Zod 校验 + 权限分级 + search_knowledge）
│   │   └── engine/                # ReAct 控制环、工具裁剪、上下文治理、审批恢复、自愈处理器
│   ├── rag/                       # 中英 2-gram 分词、结构化切片、RRF、重排与多服务商 4 级降级
│   ├── patrol/                    # 0-Token 确定性规则早检扫描器与企业微信 Webhook 通知
│   └── amazon/                    # SP-API / Ads API v3 / LWA 自动续期适配器
├── hooks/
│   ├── useHarnessSession.ts       # 前端 SSE 状态机、Checkpoint 与 localStorage 持久化
│   └── useTheme.ts                # 通过 data-theme 同步明暗主题
└── components/
    ├── ui/                        # shadcn/ui 基础组件（Base UI + Nova）
    ├── chat/                      # AI Elements 消息、提示词输入、模型选择与上下文
    ├── GenerativeUI.tsx           # 动态组件注册表
    ├── generative/                # 归因大盘、断货预警、变更回执子卡片
    ├── ApprovalCard.tsx           # 批量 HITL 审批队列与参数微调卡片
    ├── SandboxPreview.tsx         # 隔离沙盒与运行时异常捕获探针
    └── TracePanel.tsx             # 执行轨迹时间轴与快照回滚面板
```

---

## 前端组件约定

在 [components.json](components.json) 中配置 shadcn/ui，新增通用控件用 `pnpm exec shadcn add <组件名>`。先检查 `src/components/ui` 是否已有实现。浅色和深色共用 [globals.css](src/app/globals.css) 的语义变量。

[shadcn AI Elements](https://ui.shadcn.com/docs/ai-elements) 使用可直接组合的源码模式。组件消费现有的 `HarnessMessage`、`TraceStep` 与 `PendingApprovalBatch`，会话和审批仍由 Harness 管理。

| 交互 | 接入位置 | 使用的组件 |
| --- | --- | --- |
| Chat、Message、Suggestion | [ChatPanel](src/components/ChatPanel.tsx)、[MessageItem](src/components/chat/MessageItem.tsx) | MessageScroller、Message、Bubble、Marker、Button |
| Prompt Input、Model Selector、Context | [ChatComposer](src/components/chat/ChatComposer.tsx)、[ComposerPopovers](src/components/chat/ComposerPopovers.tsx)、[ContextUsage](src/components/chat/ContextUsage.tsx) | InputGroup、DropdownMenu、Command、Popover、Progress |
| Tool、Checkpoint | [TracePanel](src/components/TracePanel.tsx) | Trace、CodeBlock、Marker、AlertDialog |
| Confirmation | [ApprovalCard](src/components/ApprovalCard.tsx) | Item、ToggleGroup、Field、InputGroup、Button |

## Agent 运行边界

| 场景 | 服务端约束 |
| --- | --- |
| [业务对话](src/lib/harness/engine/llm-loop.ts) | 系统规则和店铺资料分开传入。只读账号不开放变更提案，工具调用须通过本步白名单和参数校验。 |
| [审批](src/lib/harness/engine/approval-handler.ts) | 先校验工作区、站点、授权与整批决策，再领取断点。复盘阶段不再开放工具。模型总结失败时返回逐项回执。 |
| [巡检](src/lib/patrol/patrol-briefing.ts) | 禁用提案、会话改名及看板工具。缺少有效数据时说明检查范围。 |
| [检索](src/lib/rag/kb-search-repo.ts) | 审批和巡检资料按站点与连接指纹筛选。没有可核对来源的旧档案仍保存在数据库，但不作为当前站点证据。手册、SOP 和成员反馈按工作区共享。 |
| [看板修复](src/lib/harness/engine/self-heal-handler.ts) | 最多两次自动修复。模型未生成完整文档时保留原看板，演示代码只用于演示流程。 |

离线运行 `pnpm eval:outcomes` 可检查模型协议、审批、巡检与跨站点边界。请勿将模拟回执当作真实店铺验证。

## 快速开始

```bash
# 1. 安装依赖
pnpm install

# 2. 启动开发服务器（内置 Demo 引擎免 Key 即可体验全流程）
pnpm dev

# 3. 运行 RAG 离线评测（默认本地 FTS5；配置 OPENAI_API_KEY 后自动跑完整 4 路混合+重排消融）
pnpm eval:rag
```

`pnpm dev` 使用 Node 内置环境代理（Node 24.5+ 或 22.21+），对外 HTTP 和 HTTPS 请求默认经过 `http://127.0.0.1:7890`，本机回环地址直连。请先启动本地代理；生产启动和部署不受影响。

打开 `http://localhost:3000`：
- **免 Key 体验**：选择「进入演示店铺」，点击「开始店铺早检」体验批量审批。「技术演示」内可查看沙盒自愈和循环拦截。
- **真实大模型模式**：登录主账号，在系统设置中配置模型，然后从输入框下方的模型菜单切换。
- **接入真实亚马逊店铺**：复制 `.env.example` 为 `.env.local`，填入 SP-API 与 Ads API 的 LWA 凭证，将 `AMAZON_CONNECTOR_MODE=live`（首次联调请保持 `AMAZON_DRY_RUN=true`）。

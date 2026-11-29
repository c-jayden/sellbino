# 更新日志

本文件记录 **SellBino** 的重要版本变更。发版前在顶部新增 `## <版本号>` 小节，GitHub Release 工作流会自动提取对应版本说明。

## [Unreleased]

### ⚡ 优化
- 新增 Windows / macOS / Linux 三平台 CI 检查（TypeScript 类型检查、ESLint、离线 RAG 评测与 Next.js 构建）。
- 新增自动化 GitHub Release 工作流与统一排版模板。

## 0.1.0 - 2026-11-28

### ✨ 新增
- **可控多步 Agent Harness**：手写 ReAct 控制环，内置最大步数、Token 预算、参数签名死循环检测三道熔断。
- **批量 HITL 人工审批与断点续传**：Zod 强校验与读写权限分级，高危写操作挂起至 D1 并生成 `resumeToken`，确认或微调后无缝续跑。
- **Agentic RAG 混合检索与评测**：基于 Cloudflare D1 FTS5（中英 2-gram 分词）与 512d 向量检索，结合 RRF (`k=60`)、3 级重排与 4 级服务商自动降级；内置 `pnpm eval:rag` 消融评测集（Top-1 命中率 66.7% → 94.4%，无依据拒答率 100%）。
- **0-Token 规则早检与渐进式上下文治理**：定时早检先跑纯代码规则，异常再唤醒模型并推送企业微信；支持工具输出裁剪、请求前两级剪枝与 85% Token 预算中途语义压缩。
- **Generative UI 与隔离沙盒自愈**：支持动态卡片渲染、`<iframe sandbox>` 异常捕获回传自愈与步骤快照回滚。
- **真实亚马逊店铺适配**：支持 Mock / Live 双模式，接入 SP-API（LWA 自动续期）与 Ads API v3，默认开启 `AMAZON_DRY_RUN` 安全锁。

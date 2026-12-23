# Design

## Context

桌面 `common-logs-columns.tsx` 和移动端 `common-log-mobile-card.tsx` 独立渲染缓存读写。现有日志可能带有归一化的 `input_tokens_total`、`cache_write_tokens` 及 `usage_semantic: anthropic`；不能一律用 `prompt_tokens` 作分母。展示口径见同一变更的规格。

## Goals / Non-Goals

**Goals:** 共享一套只读的单条请求命中率计算与显示契约，保持两端一致。

**Non-Goals:** 不更改账单计算、上游用量、日志持久化或既有输入、输出、写入展示。

## Decisions

1. 在 usage-logs 内共享计算逻辑。先使用有效的显式总输入；无显式总输入时，对明确使用互斥输入口径的记录（如 `usage_semantic: anthropic`）合计未缓存输入、读取和写入，对可确认输入已含缓存的记录直接使用 `prompt_tokens`。写入优先取可靠的归一化总数，其次按现有字段语义使用总数或不重叠的分项，不能两者相加。日志写入器只为 Anthropic 语义写 `usage_semantic`，它缺失且无 `claude: true` 标记时按默认 OpenAI 口径取 `prompt_tokens`；显式未知值仍只保留读取量。不按模型名称猜测旧日志口径。
2. 桌面和移动端在原读取位置共享紧凑数量和小徽标，复用项目已有徽标、紧凑数值格式化与语言转换；以整数百分比展示，标签采用本地化插值，不依赖颜色传达数据。相比独立列或只放详情，这能在现有布局内直接扫描。
3. 明确的零值与缺失分开处理；总输入必须大于零，读取量必须在 0 到总输入之间，字段不可信时不强行钳制为 0% 或 100%。允许输入和输出均为零但缓存数据足以恢复总输入的行进入缓存显示。

## Risks / Trade-offs

- 显式标记为未知输入口径的日志只显示读取量；缺失 `usage_semantic` 的日志按 OpenAI 默认口径计算。无法确定时宁可只显示读取量，也不重复计数或展示错误命中率。
- 缓存行可能变长；窄屏允许缓存组换行，保留值和徽标的对应关系，不压缩或截断关键数字。

## Migration Plan

仅 Web 展示变更，无迁移、回填或新增依赖。回退 Web 变更即可恢复原展示。

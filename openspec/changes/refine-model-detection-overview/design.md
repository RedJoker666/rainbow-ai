# Design

## Context

当前「全部检测」页在 `web/src/features/model-detection/dashboard-overview.tsx` 一次 `useInfiniteQuery` 里取 overview（30 秒重拉）。`DashboardOverview` 先用 `window.rankings` 渲染整张「模型指纹一览」卡（含轮询状态、轮询间隔和 `DrawingPrompts` 入口），下方才是按目标排列的 `TargetCard`；每个目标的 `HistoryLane` 用 `flex-row-reverse` 画 48 个点，并补 48 的左侧空位，点只有原生 `title`。

服务端 `controller/model_detection_history.go:296` 的 `GetModelDetectionOverview` 除 `ModelDetectionOverview` 的 `items`、`groups` 外还串行执行 `LatestModelDetectionReportSnapshots` 并返回 `rankings`、`polling`、`interval_minutes`。`model/model_detection_overview.go:65` 的 `ModelDetectionOverview` 每个目标两类 lane 各 `Limit(48)` 后按 `created_at, id` 升序返回。`ModelDetectionSummary`（`model/model_detection_round.go:53`）没有报告内容；报告细节在 `GET /api/user/model-detection/history/:id` 的 `snapshot.report` 里。`reportSchema`（`web/src/features/model-detection/api.ts:20`）的候选只有 probability，缺少 SDK `lmfpd.AnalysisResult` 已带的 `score`。`detectionSnapshot` 不保存指纹挑战（`lmfpd.GenerateChallenges(3)` 只经 SSE 下发），因此「入参」不可回补；检测人也没有公开投影。

## Goals / Non-Goals

**Goals:**

- 删除「模型指纹一览」整块及只供它使用的 `rankings`、`polling`、`interval_minutes` 和 `LatestModelDetectionReportSnapshots` 查询（连同轮询状态/轮询间隔/题库入口）。
- 每类时间带只取两个类型各最近 20 轮，从最左格开始按时间旧 → 新排列，不补左侧空位。
- 检测点悬停/键盘聚焦时显示有报告轮次的摘要；无报告只显示基础状态。字段范围以规格为准。
- 目标卡在宽屏每行两张（约半宽），窄屏回退单列；补候选 `score`，让「相似度」有数据可显。

**Non-Goals:**

- 不改检测算法、题面/核对项、轮询设置、计费或权限；不写数据库迁移。
- 不重建指纹「入参」或添加检测人字段，不在摘要显示提示词/回复原文。
- 不重做已有历史详情弹窗或精选作品卡组。

## Decisions

- **直接删筛选专用响应字段，而不是留着不读。** 从 `GetModelDetectionOverview` 的 `gin.H` 和 `detectionOverviewRanking` 去掉 `rankings`/`polling`/`interval_minutes`，并删除只服务它的 `LatestModelDetectionReportSnapshots` 调用（它是 overview 最慢的一段相关子查询）和 `GetLatestSystemTask` 的轮询状态分支。`groups`（分组导航计数）、`since`、`until` 留给页面。`history-api.ts` 的 overview zod 同步删字段。该改动是响应的 BREAKING 变更：一次搜索确认无其他调用者，并更新 controller 响应测试和前端 fixture。考虑过保留字段后不管，但这会让查询继续付费且契约不清。
- **20 轮在服务端截断。** 给 lane 的 `Limit(48)` 换成命名常量 20，删前端 `Array.from(48 - length)` 的左侧补空位及 `Latest 48 rounds per type` 文案（用已有多语言流程改为 20）。按现有 `created_at, id` 升序：把 `HistoryLane` 的 `flex-row-reverse` 去掉，DOM 顺序就是旧 → 新、从左到右。不在前端截断：别的话术/客户端也拿同一分页语义。周统计（7 天 totals）继续用原查询，不受 20 轮影响。
- **悬停摘要按需复用现有详情接口，不把报告灌进 overview。** 概览的 `ModelDetectionSummary` 不含报告，若为了 hover 给 20×2×N 条摘要加 snapshot，会放大已经偏重的 overview。悬停某个点（或键盘聚焦）时用 TanStack `useQuery`，queryKey 以 `historyKey` + `'detail'` + round.id 为唯一键，queryFn 复用现有 `getDetectionDetail`，只在打开且 `has_report` 时 enabled；其余字段（时间、类型、检测模型、检测结果）先用 `DetectionRound` 项即时显示，详情到后再填「封闭集概率 = report.candidates[0].probability」「有效样本 = report.used」「前 3 候选 = candidates 的前 3 项（按现有顺序，含显示名）」。每个 round.id 只查一次，后续悬浮走缓存。失败/取消/无报告轮不发起报告查询，只显示基础状态。
- **在 `reportSchema` 候选上补 `score: z.number().nullish()`。** 服务端 `lmfpd.AnalysisResult` 已有 JSON 字段 `score`（float），当前 zod 会丢掉。摘要的相似度用 `score`（两位小数），概率与「封闭集概率」复用现有 percent 格式；值为空显示占位符，不伪造。此改动作为 `reportSchema` 的后向兼容扩展，报告详情也同时获得该字段。
- **交互用项目已有的 `HoverCard` 基础组件。** 触发元素仍是 `HistoryLane` 的检测点按钮（不改点击；点击仍走 `onDetail`）。用受控的 open 状态绑 `onPointerEnter`/`onFocus` 与关闭（离点或弹层、失焦）实现同一摘要复用；移除对检测点的原生 `title`，保留原 `aria-label` 并让摘要内容可读。非鼠标输入和键盘聚焦同样可显示，不受 hover 限制。
- **布局用容器查询切换两列。** 目标容器保持现有 `@container`，`items` 的 grid 改为 `grid-cols-1 @4xl:grid-cols-2`（宽屏两张，窄屏一张）；`TargetCard` 内沿用其 `@container/target` 的窄列布局并对 padding 略收，`HistoryLane` 的 `@3xl/target` 列标签在卡片变窄时自然回退为上下排版。宽屏下卡片约原宽度一半，不改变数据量。

## Risks / Trade-offs

- **悬停详情第一次要等接口（本地 DB 往返慢）** → 先用 round 已有字段立刻画摘要，报告字段到达再填；每次 round 缓存；只在 `has_report` 时请求。键盘聚焦同样触发。
- **删 `rankings` 可能破坏依赖该字段的测试/客户端** → 同次改 controller 测试与 `history-api` schema；这是内部响应，在 proposal 中标注 BREAKING。
- **20 轮改后窄屏初始从最旧开始看不到最新点** → 这是「旧 → 新、最左开始」的验收语义；不保留反向滚动，按规格验收。
- **`LatestModelDetectionReportSnapshots` 删除可能影响其它调用** → 先 grep 确认只有 `GetModelDetectionOverview` 调用；编译和测试验证。
- **无报告轮 hover 显示不完整** → 只显示「时间、类型、执行状态、检测结果」，不显示空概率/候选（规格 Scenario）。

## Migration Plan

只改前后端代码、测试和多语言文案，无数据/表结构迁移，无 feature flag。发布后请求旧响应的客户端将看到 `rankings` 等字段缺失（BREAKING）；回滚直接 revert 本次提交。实施后按现有命令跑 Go 测试、前端 model-detection 测试、typecheck/lint/format 和构建。

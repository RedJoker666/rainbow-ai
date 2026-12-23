# Tasks

## 1. 后端概览契约收缩

- [x] 1.1 从 `GetModelDetectionOverview` 的响应中删除 `rankings`、`polling`、`interval_minutes`，并移除 `detectionOverviewRanking` 及只服务它们的聚合代码；`groups`、`since`、`until` 保留。验证：`go test ./controller -run ModelDetection -count=1` 通过，且 `rg 'rankings|polling|interval_minutes' controller/model_detection_history.go` 无命中。
- [x] 1.2 删除 `model.LatestModelDetectionReportSnapshots` 及只供它使用的类型/查询，删除 `GetLatestSystemTask` 的轮询状态分支与相应 import。验证：`go build ./...` 与 `go vet ./controller ./model` 通过，`rg LatestModelDetectionReportSnapshots` 无命中。
- [x] 1.3 更新 controller 的 overview 响应测试与 fixture：断言新响应不含 `rankings`、`polling`、`interval_minutes`，仍返回 `items`、`groups`、`since`、`until`；验证：上述 `go test ./controller -run ModelDetection -count=1` 通过。

## 2. 最近 20 轮与时间带方向

- [x] 2.1 将 `model/model_detection_overview.go` 的每类 lane `Limit(48)` 改为命名常量 20（两类一致），保持 `created_at, id` 升序。验证：新增/更新测试断言某目标 25 轮两类历史只返回最近 20 轮且旧→新；`go test ./model -run ModelDetectionOverview -count=1` 通过。
- [x] 2.2 前端 `HistoryLane` 的 `48` 占位改为 20 并去掉左侧补空位；删 `flex-row-reverse` 使 DOM 顺序（旧→新）即视觉从左到右；`Latest 48 rounds per type` 文案改 20。验证：`bun x vitest run src/features/model-detection/__tests__/dashboard.test.tsx` 通过，并覆盖 20 点顺序与空位。
- [x] 2.3 更新相关 i18n 文案与七语言文件（含 20 轮文案）；验证：`bun run i18n:sync` 后 `rg` 无旧 48 轮文案，测试通过。

## 3. 报告摘要数据与 schema

- [x] 3.1 在 `web/src/features/model-detection/api.ts` 的 `reportSchema` candidates 中补 `score: z.number().nullish()`，并补测试：带 `score` 的报告能解析，缺省不失败。验证：`bun x vitest run src/features/model-detection` 通过。
- [x] 3.2 写一个从 `DetectionRound` + `detail.snapshot.report` 推导摘要的函数：封闭集概率取 top candidate 的 probability，有效样本取 report.used，候选取前 3 的显示名、相似度 score、probability；空值显示占位符。验证：对该纯函数的单元测试覆盖有报告、无报告、probability 为空。
- [x] 3.3 不改变 `GetModelDetectionHistoryDetail` 接口即可提供上述数据（确认 detail 响应现有字段；冲突时只按其响应模型处理）。验证：详情接口测试回归通过。

## 4. 删除模型指纹一览前端

- [x] 4.1 从 `dashboard-overview.tsx` 删除 `Model fingerprint overview` 整张 `Card`（含轮询状态、轮询间隔）、`DrawingPrompts` 及其 import，并删除只在其中使用的 ranking 排序/calibrated/modelCount 变量与 `DetectedOverview` zod 中 `rankings`/`polling`/`interval_minutes` 字段。验证：`bun x vitest run src/features/model-detection` 通过，`rg 'Model fingerprint overview|Model fingerprint overview' src/features/model-detection` 无渲染引用。
- [x] 4.2 更新 `dashboard.test.tsx` 中关于概览、table 的断言和 fixture（不再期待上述字段），补一条「页面不渲染模型指纹一览/轮询状态/题库入口」的回归断言。验证：该测试文件通过。

## 5. 检测点悬停摘要

- [x] 5.1 用项目现有 `HoverCard` 基础组件实现 `HistoryLane` 检测点的受控摘要：hover（pointer enter/leave）与键盘 focus 均能打开；显示 检测时间、类型、检测模型、检测结果；有报告时按需调用现有 `getDetectionDetail`（带唯一 queryKey、enabled 只在打开且 `has_report`）、显示封闭集概率、有效样本、前 3 候选（显示名、score、probability）；不显示检测人、入参、提示词或回复原文。验证：新增 `dashboard.test.tsx` 用例覆盖有报告悬停、离开关闭、无报告只显示基础、键盘 focus 四种场景通过。
- [x] 5.2 移除检测点原生 `title`，保留/更新 `aria-label` 并让 hover 摘要键盘可达；验证：相关可访问性断言通过、屏幕阅读器名称不含被禁字段。
- [x] 5.3 补新增摘要文案的七语言 key（如 Detection model、Detection result、Closed-set probability、Usable samples、Candidate similarity），验证：`bun run i18n:sync` 后七语言无缺键，`bun x vitest run src/features/model-detection` 通过。

## 6. 结果卡缩半与双列布局

- [x] 6.1 将 `DashboardOverview` 的 targets grid 改为宽屏两列（容器 `grid-cols-1` + 适配现有容器断点的两列类），窄屏回退单列；`TargetCard` 的内距/字体按半宽收紧但保持 `@container/target` 布局。验证：`dashboard.test.tsx` 覆盖宽屏双列类与窄屏单列的回退契约。
- [x] 6.2 检查 `HistoryLane` 在双列窄卡片下标签/时间带的 `@container/target` 行为不溢出；验证：已有布局测试与新增断言通过。

## 7. 集成验证

- [x] 7.1 后端：`go test ./controller ./model -run 'ModelDetection' -count=1`、`go vet ./controller ./model` 全过；`gofmt` 已应用。
- [x] 7.2 前端：`bun x vitest run src/features/model-detection`（9 files）通过；`bun check -b`（1,567 files）、涉及文件 oxlint、oxfmt --check 通过；`bun run build` 成功。
- [x] 7.3 用临时断言/`rg` 确认：响应无 `rankings` 等旧字段、每类默认 20 点、页面无指纹一览和轮询入口、摘要不出现检测人/入参。

## Workflow follow-up

- 完成实现并经审查后，再按项目流程归档本 change。

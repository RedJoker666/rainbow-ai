# Proposal

## Why

「全部检测」的模型指纹一览占用首屏，却与下方时间带重复，还挤走了轮询状态、轮询间隔和题库入口的位置；每类 48 轮的密集时间带和单列大卡留不下扫视空间，检测点悬浮也只有浏览器原生提示，看不到该轮结论。需要把全部检测页收敛到每个目标的检测结果本身。

## What Changes

- 删除「全部检测」的「模型指纹一览」整块，随该块一起移除轮询状态、轮询间隔和题库入口。只被这一块使用的 `rankings` 概览字段和 `LatestModelDetectionReportSnapshots` 查询一并删除。**BREAKING**
- 每类时间带从最近 48 轮改为最近 20 轮：从最左格开始，按检测时间旧 → 新排列，不补左侧空位；相关统计文案同步改为 20 轮。
- 检测点悬浮时显示该轮摘要：检测时间、检测类型、检测模型、检测结果、封闭集概率、有效样本，以及前 3 名候选的相似度和概率。摘要不显示检测人、指纹入参、提示词或回复原文；失败或没有报告的轮次只显示时间、类型、状态和结果。
- 目标检测结果卡整体缩到约原来一半，宽屏每行排两张，窄屏回退单列。
- 补充 hover 摘要需要的候选 `score` 等现有报告字段，并更新相关规格与七语言文案。

## Capabilities

### New Capabilities

无新增能力。

### Modified Capabilities

- `model-detection-dashboard`：调整全部检测页的分组聚合与最近检测时间带要求，删除模型指纹一览，补充检测点悬浮摘要和结果卡双列布局。该能力的基线在尚未归档的 `add-model-detection-dashboard`，并已由 `add-featured-artwork-gallery` 修改；沿用 `model-detection-dashboard` 的完整路径和现行基线。

## Impact

- Web：`web/src/features/model-detection/dashboard-overview.tsx`、`history-api.ts`、`api.ts`、`report.tsx`、相关组件测试与七语言 locale。
- 服务端：`controller/model_detection_history.go` 的概览响应与测试；`model/model_detection_overview.go` 的每个目标时间带 limit 与 `rankings` 专用查询。统一删除只供该块使用的输出。
- 兼容性：`GET /api/user/model-detection/overview` 的 `rankings`、`polling`、`interval_minutes` 不再使用；不改数据库、检测执行、计费、轮询策略或历史权限。

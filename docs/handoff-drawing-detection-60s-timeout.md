# 交接：绘图检测 60s「已取消」排查结论与修复方案

> 目标会话：`session-0b828885-0052-4c7e-84a5-6007a661c642`
> 来源：lead 会话（mat-flow 工作区）；仓库 `rainbow-ai`（new-api fork），分支 `master`，功能提交 `5ad4db2`。
> 状态：仅完成定位分析，**未改任何代码**；等目标会话决定走哪条修复路线（A/B/C）。

## 一、现象

用户"发布"一次绘图检测（模型 `gpt-6.2-sol`，题目「火烈鸟 · 双人自行车 · 版本 2」），检测历史里状态为 **已取消**、**耗时 · 60 s**、详情底部显示 **检测失败**；连续 4 次（16:38 / 16:39 / 16:51 / 17:24，`gpt-6.2-astra` 与 `gpt-6.2-sol` 都有）全部卡在 60s。

## 二、结论

**不是应用在 60s 自动取消，而是这条长连接在 60s 被上游反向代理/负载均衡掐断，后端据此记成"已取消"。**

依据：
- `controller/model_detection_drawing.go:24` `drawingSampleTimeout = 165 * time.Second`（单次取样上限）
- `controller/model_detection_drawing.go:71` `context.WithTimeout(ctx, detectionRoundTimeout)`，`detectionRoundTimeout` = **400s**（`controller/model_detection.go:30`）
- `controller/model_detection.go:31` `detectionSampleTimeout = 120s`
- `web/src/features/model-detection/history-api.ts:212` 前端 `timeout: 200_000`
- "已取消" 只在父请求上下文被中断时写入：
  ```go
  // controller/model_detection_drawing.go:141-144
  if parent.Err() != nil {
      round.Execution, round.Result, round.Failure = model.DetectionCancelled, "", "cancelled"
  ```
- 服务器未设 `http.Server` 的 `WriteTimeout`（`main.go:241` 仅 `Addr/Handler`），排除 Go 进程自身。
- 后台清理按 `deadline(=415s)` 判 `interrupted`（`model/model_detection_round.go:127`），既不是 60s 也不叫"已取消"。
- 详情里的"检测失败"是前端对失败码 `cancelled` 的兜底文案（`web/src/features/model-detection/history-presentation.ts` 的 `failureLabel` default），**显示假象，非真实判定**。

60s 来源：绘图检测是同步长请求（最长 165s 才返回），而常见网关默认 60s —— Nginx `proxy_read_timeout` 默认 60s、AWS ALB/ELB 空闲超时默认 60s、多款网关/隧道也是 60s。

## 三、修复方案（待选）

- **A. 改仓库代码：绘图检测改异步** — `POST /drawing/run` 立即返回 `id`，前端轮询 `history/:id`（复用 `controller/model_detection_poll.go` 轮询框架），彻底不怕网关 60s。**（根治，推荐）**
- **B. 调入口网关超时** — Nginx `proxy_read_timeout 300s; proxy_send_timeout 300s;`；ALB idle timeout 改 300s（须 > 200s）。需用户提供线上反代配置。
- **C. 先加"取消原因"埋点** — 在 `parent.Err()` 分支记录取消来源/时间，先确认是哪一跳断的，再做 A/B。

## 四、关键文件

- `controller/model_detection_drawing.go`（StartModelDetectionDrawing / executeDrawing）
- `controller/model_detection.go`（超时常量、指纹检测评分）
- `web/src/features/model-detection/drawing-workbench.tsx`（发起/停止 UI）
- `web/src/features/model-detection/history-api.ts`（runDrawing 200s timeout）
- `web/src/features/model-detection/history-presentation.ts`（状态/失败文案映射）
- `model/model_detection_round.go`（状态常量与 Recover 清理）

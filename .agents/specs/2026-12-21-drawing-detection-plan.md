# Drawing Detection Reliability and Prompt Bank Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 保留绘图检测的失败详情，并让管理员维护用户可选的绘图题库。

**Architecture:** 两个可独立验证的工作包：A 修工作台并增加绘图专用诊断，B 将默认题与管理员题统一为持久化题库，发起时读取当前题目并把具体内容写入已有历史快照。沿用异步 Chat Completions、非流式、当前思考强度、4096 输出预算和 165 秒样本超时，不改指纹、不新增模型请求或重试，不改预览隔离。

**Tech Stack:** Go 1.26、Gin、GORM、SQLite/MySQL/PostgreSQL、React、TanStack Query、Zod、Bun、Vitest。

---

规格：同目录 `2026-12-21-drawing-detection-design.md`（`6f35c5e82`）。线上原始失败为 125.86 秒的 `upstream_failed`；本次诊断只保证下一次故障可归类，不能宣称已经知道上一笔故障的根因。

### 0. 执行前准备

- [x] 核对 `git status --short`；不覆盖既有 `makefile` 和 `web/src/features/model-detection/__tests__/api.test.ts` 改动，不使用 `git add .`。前端读 `web/AGENTS.md`，加载 `shadcn-ui`、`vercel-react-best-practices`，翻译工作加载 `i18n-translate`。查找并复用 `@/components/dialog`、`@/components/ui/{button,input,textarea,switch}` 和现有检测设置调用方式。
- [x] 查 `go version`、`bun --version`。当前会话 PATH 无这两个工具，但 Docker 有 `golang:1.26.10-alpine` 与 `oven/bun:1.4.4`；需要时在隔离容器运行，Go 模块和前端依赖分别使用容器卷，避免 Linux 二进制覆盖宿主 `node_modules`。后端编译前确认嵌入产物目录满足现有构建要求，不改已有 makefile。

### A1. 失败、取消及状态查询错误保持可区分

**文件：** `web/src/features/model-detection/drawing-workbench.tsx`、`web/src/features/model-detection/history-presentation.ts`、`web/src/features/model-detection/__tests__/dashboard.test.tsx`、`web/src/i18n/locales/{en,zh,zh-TW,fr,ru,ja,vi}.json`。

- [x] 参照同测试文件中 `keeps drawing selections localized and displays the completed sample inline` 驱动真实界面，mock 发起得到固定 ID，历史 GET 返回 `execution: 'failed', failure: 'upstream_failed', has_artwork: false`。在 `Drawing sample` 区域断言 `findByRole('alert')` 显示 `The request failed.`，并断言 `getByRole('button', { name: 'View details' })` 点击后仍以原 ID 打开。再覆盖：前一轮 GET 拒绝、下一轮 GET 返回 `completed`，没有出现终态失败；取消后保留详情；POST 拒绝没有详情入口。用 Vitest 假定时器推进轮询（不 sleep）。
- [x] 运行 `cd web && bun run test src/features/model-detection/__tests__/dashboard.test.tsx -t 'drawing'`；旧行为应败在失败文案或详情按钮。
- [x] 让已排队状态持有 ID；后端终态直接保存轮询已收到的 detail，不在卡片二次读取。建议用下列互斥类型，并让 `DrawingSampleCard` 在 `id` 存在时显示详情入口。在 `terminal` 分支按 `detail.round.execution` 显示完成、失败、取消、中断，只有失败/中断才调用 `failureLabel`；`running` 期间的查询错误继续监控，轮询窗口用尽显示「无法确认结果，请查看历史详情」，不写后端失败，也不主动重发。

  ```ts
  type DrawingRun = { prompt: string } & (
    | { state: 'running'; id?: string }
    | { state: 'terminal'; id: string; detail: Awaited<ReturnType<typeof getDetectionDetail>> }
    | { state: 'monitor-unavailable'; id: string }
    | { state: 'submit-failed' }
  )
  // 紧接过 running 判断，不丢弃 queued.id。
  setRun({ prompt, state: 'terminal', id: queued.id, detail })
  ```

  轮询拥有 AbortController；在等待周期完成或取消后移除该周期的 abort 监听，不改变现有主动停止和卸载语义。只显示安全的翻译文案，保留现有 `HtmlArtworkPreview`。
- [x] 重跑上面的测试，确认通过后按工作包提交 `fix(model-detection): preserve drawing failure details`。

### A2. 为绘图记录安全的故障阶段

**文件：** 新建 `relay/common/model_detection_diagnostics.go`；修改 `constant/context_key.go`、`relay/compatible_handler.go`、`controller/model_detection_relay.go`、`controller/model_detection_drawing.go`，复用 `controller/model_detection_test.go`。

- [x] 补充 `TestModelDetectionDrawingFailureDiagnostics`：沿用 `TestModelDetectionPinnedRelayAccounting` 的实际测试中继，使用 `httptest` 上游。案例一返回 `http.StatusGatewayTimeout` 和可识别的假错误正文；案例二返回 `200` 并声明大于实际写出数据的 `Content-Length`，使响应读取明确失败；案例三返回有内容且 `finish_reason: length` 的合法 JSON。分别断言 `upstream_failed/upstream_status/504`、`upstream_failed/response_read/200`、`budget_truncated/reply_validation/200`；诊断请求 ID 非空，普通用户响应、历史详情和新增日志不含假错误正文。通过临时同步日志接收器或对内部 sample result 断言结构，禁止解析或输出上游正文作为诊断。
- [x] 运行 `go test ./controller -run '^TestModelDetection(DrawingFailureDiagnostics|PinnedRelayAccounting)$' -count=1`；新契约先失败。
- [x] `detectionSampleOptions` 增加仅绘图打开的 `diagnostics bool`；沿用 `modelDetectionSampleCall.writer`，用 `constant.ContextKeyModelDetectionDiagnostics` 在内部 Gin 绑定一个绘图诊断记录，保存已生成的 request ID。`TextHelper` 从 `adaptor.DoRequest` 取得实际 `resp` 后在重映射前记录状态；`DoRequest` 报错为 `request_transport`，`resp.StatusCode != 200` 为 `upstream_status`，`DoResponse` 返回 `ErrorCodeReadResponseBodyFailed` 为 `response_read`。`BadResponseBody` 或本地空文本/协议终态不合规则标记 `reply_validation`；本地超时、显式取消优先，未触达这些边界为 `unknown`。不把状态写入公开 JSON，不改 `controller/relay.go` 的公开失败映射。

  ```go
  type ModelDetectionDiagnostics struct {
      RequestID      string
      Stage          string
      UpstreamStatus int // 0 means no HTTP status was observed.
  }
  // 在绘图调用者接收结果后记录一次，仅允许稳定枚举和内部 ID。
  logger.LogWarn(ctx, "drawing detection failed: round=%s request=%s stage=%s upstream_status=%d code=%s",
      roundID, diag.RequestID, diag.Stage, diag.UpstreamStatus, failure)
  ```

  在 `relay/common/model_detection_diagnostics.go` 定义诊断类型，仅从绘图请求上下文取指针；后端 goroutine 直接用已有接受 `context.Context` 的日志入口。不要使用映射后的 502 作为上游状态；保留结算、响应限长和已有拒绝校验。如果改动将超过 5 个生产文件，先收窄落点，不做公共中继重构。
- [x] 重跑上述测试及 `go test ./controller -run '^TestModelDetection' -count=1`，验证指纹和计费聚焦回归。按工作包提交 `fix(model-detection): record safe drawing failure diagnostics`。

### B1. 题库持久化、管理 API 与历史快照

**文件：** 新建 `model/model_detection_drawing_presets.go` 和 `controller/model_detection_drawing_presets.go`；修改 `controller/model_detection_drawing.go`、`controller/model_detection_history.go`、`controller/option.go`、`router/api-router.go`，复用 `controller/model_detection_test.go`。不新增 DB 列或表。

- [x] 在 `controller/model_detection_test.go` 写 `TestModelDetectionDrawingPresetDatabase`，用 `openTaskDialectDatabase(t, &model.Option{}, ...)`；复用已存在的 authenticated drawing 请求 fixture，保留真实管理中间件。固定输入：默认 `flamingo-bike` 版本 `2`，新题 `title: Ring, prompt: Draw one animated ring, checks: [Ring rotates], enabled: true`。验证：默认列表 4 条；按合法管理会话新增生成 ID/版本；非管理员、无会话、过期/撤销和跨来源请求拒绝写入；通用 `/api/option` 不提供该键的读写；改变题目内容版本更新且旧快照保留；只变 `enabled` 时版本不变；停用/不存在的 ID 和附带 `prompt` 的 run 请求被拒且未发起上游；全部停用返回 `[]`；写入损坏配置返回错误而非默认列表。表驱动边界：重复 ID、未知/超长 ID、非法 UTF-8、空标题、4001 字节提示词、33 题、13 条核对项、超限核对项、未知 JSON 字段、控制字符经序列化后导致中继体积超限。
- [x] 运行 `go test ./controller -run '^TestModelDetectionDrawingPresetDatabase$' -count=1 -v`；新端点和规则先失败。
- [x] 采用下列契约；`GET/PUT /api/option/model-detection/drawing/presets` 分开管理读写与现有看板设置；后端继续支持 `GET /api/user/model-detection/drawing/presets` 的 `prompt`、`request_prompt` 和 `checks` 字段，加可选 `title` 和 `custom_review`；当 `custom_review: true` 时将核对项当作管理员正文而非翻译键。普通 GET 不返回停用题；启动之前以请求 Context 从数据库重读，不从前端载荷或本地缓存取 prompt。

  ```go
  const ModelDetectionDrawingPresetsOption = "ModelDetectionDrawingPresets"

  type ModelDetectionDrawingPreset struct {
      ID      string   `json:"id"`
      Version string   `json:"version"`
      Title   string   `json:"title"`
      Prompt  string   `json:"prompt"`
      Checks  []string `json:"checks"`
      Enabled bool     `json:"enabled"`
      CustomReview bool `json:"custom_review,omitempty"`
  }

  type drawingPresetInput struct {
      ID      string   `json:"id,omitempty"` // 空为新增
      Title   string   `json:"title"`
      Prompt  string   `json:"prompt"`
      Checks  []string `json:"checks"`
      Enabled *bool    `json:"enabled"`
  }
  // 管理 GET/PUT 数据包都为 {"presets": [...]}; PUT 不接受 version。
  // 快照扩展：PresetTitle string `json:"preset_title,omitempty"`；CustomReview bool `json:"custom_review,omitempty"`。
  ```

  `ReadModelDetectionDrawingPresets(ctx)` 以 `Take` 读 `Option`；仅 `gorm.ErrRecordNotFound` 回退源于现有四题的默认副本；空字符串、`null`、无效记录报错。写用 `UpdateOptionsBulk` 并在发送成功前检查错误，确保共用配置同步；`controller/option.go` 在普通 GET 过滤与普通 PUT 分支同时隔离新 key。管理 PUT 输入限制 256 KiB、拒绝非 JSON，沿用管理路由 `AdminAuth`、实际已验证登录会话和现有跨站写保护；若路由未覆盖，同入口使用 Go 标准库 `http.NewCrossOriginProtection().Check(c.Request)`，不放行不可信来源。保留登录会话/权限机制，不引入新认证。安全清单见 [OWASP Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)、[Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)、[CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)。仅审计题数、启用数，不记录请求正文和密钥。

  先核对非空 ID 都来自当前题库、不得重复，不能通过省略已有题实现删除；用 `common.GetUUID()` 新增 ID；更新只在标题、提示词或核对项变化时生成新内容版本（现有数据库列 24 字符；用服务器生成的唯一版本值，避免跨并发写发生同号）。校验每个字段的实际 UTF-8 字节/字符数量和最终请求 JSON 限制，校验已保存结构和版本。内置核对项保留旧翻译；自定义题和编辑题保存文字核对项并用快照标记文字模式，旧历史仍按旧检查键翻译。不要让编辑者传入或覆写旧版号。`newDrawingRound` 复制标题、提示词、核对项与文字模式，沿用 ID、版本字段；后台 goroutine 接收已解析值，不在执行时重读题库。
- [x] 检查真实 SQLite、MySQL、PostgreSQL。现有 Docker 镜像 `mysql:8.0.36`、`postgres:16-alpine` 可用于隔离实例；临时库和独立 Docker 网络，不连线上；测试复用 `openTaskDialectDatabase` 的临时表隔离和版本输出。运行以下三条（DSN 从本地临时实例注入，不进日志或仓库）。本变更没有 schema 修改，无需旧版迁移；应验证持久化重新读取、默认/全部停用区分和可存储最大合法题库。

  ```bash
  TEST_TASK_DB_DIALECT=sqlite go test ./controller -run '^TestModelDetectionDrawingPresetDatabase$' -count=1 -v
  TEST_TASK_DB_DIALECT=mysql go test ./controller -run '^TestModelDetectionDrawingPresetDatabase$' -count=1 -v
  TEST_TASK_DB_DIALECT=postgres go test ./controller -run '^TestModelDetectionDrawingPresetDatabase$' -count=1 -v
  ```

  三种都应有实际版本及 PASS，再运行 `go test ./controller ./router -run 'ModelDetection|DrawingPreset' -count=1`。任一引擎不能运行，明确报告未验证范围。按工作包提交 `feat(model-detection): persist administrator drawing presets`。

### B2. 管理编辑器与普通用户选题

**文件：** 新建 `web/src/features/model-detection/drawing-preset-settings.tsx`；修改 `web/src/features/model-detection/{dashboard,drawing-workbench,history-detail,detection-history,dashboard-overview}.tsx`、`web/src/features/model-detection/{history-api,history-presentation}.ts`、`web/src/features/model-detection/__tests__/dashboard.test.tsx` 及 7 个 locale。

- [x] 写测试：普通用户没有 `Drawing prompt bank` 管理按钮；管理员打开现有风格对话框，新增题并保存，PUT 只有可编辑字段（无 version、无 prompt 以外的任意 payload），返回后用户只看到启用题。两层分别验证：编辑后工作台选择/显示新标题；历史详情仍显示测试 fixture 旧标题和旧核对项；无启用题显示明确空态且不能发起；管理加载/保存失败保留现有数据或者草稿，不伪装成功。运行 `cd web && bun run test src/features/model-detection/__tests__/dashboard.test.tsx`，先看到新行为缺失。
- [x] 在 `history-api.ts` 补充数据契约。普通题库的 query 不再永久新鲜，保存后同时 invalidate 管理题库和普通题库；已选 ID 不存在时清除或让有效选择衍生为空，不允许借旧缓存绕过权限。管理员界面用 `useQuery` / `useMutation`、现有 `Dialog`/`Button`/表单组件；编辑标题输入、提示词多行、核对项逐行、启用开关。出错用 `handleServerError`；校验友好提示但依赖后端拦截，不使用 `dangerouslySetInnerHTML` 渲染配置。

  ```ts
  const drawingPresetSchema = z.object({
    id: z.string(), version: z.string(), title: z.string().optional(),
    prompt: z.string().optional(), request_prompt: z.string().optional(),
    checks: z.array(z.string()).default([]), custom_review: z.boolean().optional(),
  })
  const managePresetSchema = drawingPresetSchema.extend({
    title: z.string(), prompt: z.string(), enabled: z.boolean(),
  })
  const managedDrawingPresetsKey = [...historyKey, 'managed-drawing-presets'] as const
  const drawingPresetsKey = [...historyKey, 'presets'] as const
  // PUT 映射草稿，空 id 的新增题可以省略 id；不要发送 version。
  const input = presets.map(({ id, title, prompt, checks, enabled }) => ({ id, title, prompt, checks, enabled }))
  ```

  展示优先使用题目当前标题（选题）或当次快照标题（详情），旧内置题继续用 `presetLabel`；历史列表可用记录已有 ID，不能用当前题库的标题把旧作业重命名。如果列表已有可用快照摘要则优先用摘要，不能为每条历史新增一次网络请求。停用题仍可按已有 ID 查历史。新增文案同步七语言。
- [x] `cd web && bun run test src/features/model-detection/__tests__`、`bun check -b`、`bun run lint` 及必要时 `bun run build`。检查真实管理员/普通用户角色的交互（若能部署隔离测试实例；不用生产 Key，不启替代 DSH 服务）。按工作包提交 `feat(model-detection): manage drawing presets in the dashboard`。

### 交付与线上对照

- [x] 逐一核对与规格的对应关系：A1 工作台展示和轮询，A2 故障定位与日志隐私，B1 协议权限、选题权威和旧快照，B2 管理员与用户交互。`git diff --check`，并确认预先存在的未提交改动没有被收入。
- [x] 报告各数据库版本、命令和实际结果，记录未验证的环境。线上后续用 round ID + gateway request ID 对照上游，用相同渠道、题目和实际请求参数重测；只有日志证据支持时再讨论流式或思考强度，当前项目不改这些参数。

### 2026-12-21 验收记录

- A1 `e777e8953`；A2 `6f02bcfa3`；B1 `56bf0548e`；B2 `0d3325301`。未纳入原有工作区改动。
- 用 Go 1.26.10 在隔离 Docker 网络执行上述三条 `TestModelDetectionDrawingPresetDatabase` 命令：SQLite 3.50.4、MySQL 8.0.36、PostgreSQL 16.15 均通过。覆盖真实会话、数据库回读、32 题持久化、后台绘图及旧快照；无 schema 变更。`go test ./controller ./router -run 'ModelDetection|DrawingPreset|TestAccessTokenRouteRulesCoverEveryDashboardRoute' -count=1` 与 `go test ./model ./middleware ./router -count=1` 通过。
- Bun 1.4.4：`bun run test src/features/model-detection/__tests__` 45 项通过；`bun check -b`、改动文件 lint、`bun run i18n:sync`、隔离目录生产构建和 `git diff --check` 通过。全仓 `bun run lint` 基线与最终均为 143 errors / 65 warnings；未扩大范围修改。未部署测试站做真实浏览器角色验收；管理员/普通用户交互由组件测试覆盖，会话和权限由后端集成测试覆盖。
- 安全核对按 [OWASP ASVS 5.0.0](https://github.com/OWASP/ASVS/tree/v5.0.0/5.0/en) 的 7.2.1、7.4.1、8.2.1、8.3.1、3.5.1–3.5.3：复用服务器会话校验与管理员权限、限制 JSON PUT 并拒绝跨来源写入，覆盖匿名、普通用户、过期/撤销会话和跨来源；审计仅记录题数与启用数。本次不改变登录流程。
- 未发布线上，也未重现原先 125.86 秒的上游失败；本次只是给下一次同类故障提供可对照的诊断证据。

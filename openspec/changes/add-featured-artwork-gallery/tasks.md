# Tasks

## 1. 作品来源与发布资格

- [x] 1.1 在手动绘图与站方轮询创建轮次时写入可信来源，保留到终态并从普通详情中剔除。扩展 `controller/model_detection_test.go`，验证两种入口、客户端不能指定来源、旧快照可读且不被猜测为轮询。
- [x] 1.2 实现统一的精选资格判定及绘图历史当前页的批量管理状态。用两名管理员和一名普通用户验证：本人旧作、明确的跨管理员站方轮询可选；他人手动或来源不明、近似组名、其他组、非绘图、失败、过期、缺少内容均不可选，普通列表不返回管理字段。
- [x] 1.3 提取发布版正文并生成待确认的内容版本。以带说明和代码围栏的 HTML、SVG、旧 PNG/GIF、空内容、格式不符和超限样例验证提取，断言不复制私人快照、附言、题面或内部绑定。

## 2. 精选存储与一致性

- [x] 2.1 在 `model/main.go` 主库迁移注册精选作品和卡组配置，加入独立展示 ID、来源唯一约束及幂等初始化。分别在真实 SQLite、MySQL 和 PostgreSQL 上做新装及最近发行版升级，每条路径连续启动两次，核对历史、索引、唯一约束和已配置的默认项，记录引擎版本、命令和结果。
- [x] 2.2 事务内重读并复核资格与内容版本，复制展示内容、校验并保存静帧。用真实三库验证重复发布至多一份，确认前内容改变、空载荷或清理竞争不会产生残缺卡片；调用普通 30 天清理后原快照清空而发布版仍可用。
- [x] 2.3 实现带修订号的上下架、改名、重排和设默认。三库用例覆盖首次上架、排序不改默认、撤下默认及最后一件、原记录过期后凭保留版重新上架、重复或遗漏项、并发过期写入整批回滚和来源资格复核。

## 3. 展示与管理接口

- [x] 3.1 在 `router/api-router.go` 分开注册登录态读取与管理员操作，在 `middleware/access_token_routes.go` 声明仅会话访问。沿用现有会话复核、管理员校验和跨站写保护；运行 `go test ./router -run TestAccessTokenRouteRulesCoverEveryDashboardRoute -count=1`，并验证未登录、失效会话、非会话令牌、撤权和跨站写均被拒绝。
- [x] 3.2 实现管理员列表、预览、确认发布、修改和布局接口及最小审计。用接口测试验证只接受允许字段，拒绝伪造来源、作品代码、空白或超长名称、错误版本、非法封面与无效排序，冲突有明确反馈且审计无正文和凭据。
- [x] 3.3 实现展示列表、封面和单件内容的独立读取。扩展历史权限回归：无企业组权限且无本人记录的登录用户可看已上架作品，但拿不到他人原记录、内部标识或快照；列表不含正文，资源类型与私有缓存头正确，撤下后旧地址不可读，HTML 不作为同源页面执行。

## 4. 共享预览与精选管理界面

- [x] 4.1 在 `web/src/features/model-detection` 增加精选数据契约、按会话区分的查询与修改操作。模块测试覆盖空列表、字段无效、过期响应、保存后刷新和退出切换账号时清理数据，确认不借用私人详情查询键。
- [x] 4.2 复用作品比例和沙箱显示层，分离历史取数与精选内容渲染。扩展 `__tests__/history-detail.test.tsx` 及相关行为用例，验证 Three.js 资源限制、脚本隔离、图标不影响视口、旧栅格兼容、静帧消息来源和版本校验、取帧失败可降级，保留原历史详情能力。
- [x] 4.3 在绘图历史增加管理员「设为精选」入口和发布确认，展示实际作品、名称、模型、分组、封面和可见范围。用交互测试验证普通用户无管理入口，合格项能确认，取消不发布，失败保留草稿且不会误报成功；同步七语言文案。
- [x] 4.4 用共享弹窗、表单和确认控件实现上架与下架列表、改名、调整顺序和设置默认。验证键盘可完成排序、默认项回退、过期编辑冲突、重新加载和原记录清理后仍能管理，覆盖七语言及提交中的禁用状态。

## 5. 全部检测顶部卡组与下方看板

- [x] 5.1 在 `DashboardOverview` 顶部独立加载精选，组合现有轮播与层叠封面。用组件测试验证默认居中、两侧逐级后退、紫色模型与蓝色分组标签、无自动轮播、空列表收起、单件无多余控件、长标题和列表异常不阻塞检测区；补全七语言名称与提示。
- [x] 5.2 实现悬浮短停后整组移位、左右按钮、拖动、方向键和触屏滑动。用可控计时器及交互测试验证快速掠过不切换、拖动不误打开、焦点和选中态同步、首尾居中、减少动态效果及刷新后按展示 ID 保持选择。
- [x] 5.3 只运行激活且可见的中央精选预览，侧卡用静态封面。测试快速切换、隐藏页签、离开视口、当前项下架和预览失败，确认不会串图或同时运行多个精选帧，资源被释放且能继续选择。
- [x] 5.4 实现独立全屏查看器与页面内最大化回退。验证点击和键盘打开的内容匹配、游戏按键不切卡、退出和关闭控件可达，关闭后恢复原卡、焦点和滚动位置，失权后停止预览且不打开私人详情。
- [x] 5.5 将分组导航与模型数移至左侧，右侧保留指纹一览、轮询与题库、近 7 天统计、两类最近 48 轮和最近成果入口，移除模型预览列；窄屏改为上方分组。扩展 `__tests__/dashboard.test.tsx` 验证筛选、翻页、最新失败仍可回看成果、位置恢复、原历史缩略图保留与精选互不干扰。

## 6. 联合验收

- [x] 6.1 在隔离环境运行 `go test ./controller ./model ./router -run 'ModelDetection|FeaturedArtwork|AccessTokenRouteRulesCoverEveryDashboardRoute' -count=1` 和受影响包的 `go vet`，核对三库记录及 `gofmt`；在 `web/` 执行 `bun run test src/features/model-detection/__tests__`、`bun run typecheck`、`bun run lint`、`bun run format:check`、`bun run i18n:sync` 及 `bun run build`，检查七语言完整性并记录结果。
- [x] 6.2 用管理员、无企业组权限的普通账号和未登录状态走通发布、重排、体验、下架、原轮次清理与重新上架。对比上下游请求数和历史记录，确认观看与管理不触发新检测或扣费，原检测访问权限不变，回退后普通历史可用。
- [x] 6.3 在桌面和触屏窄屏实测明暗主题下的多卡组、真实 Three.js 作品和旧图片。确认宽屏 5–7 张形成同一层叠卡组，悬浮居中不抖动、游戏可操作、全屏可退出，手机滑动不妨碍页面滚动；留存关键状态验收结果。

## Workflow follow-up

- 同步或归档前先接纳 `add-model-detection-dashboard` 的 `model-detection-dashboard` 基线及其前置能力，再核对本增量的三个修改块；不要用旧草案的匿名全站历史覆盖现行隐私限制。

## 验收记录（2026-12-23，隔离环境）

- **主库迁移**：SQLite 3.50.4、MySQL 8.0.36、PostgreSQL 16.15。隔离夹具执行 `bash matrix.sh fresh legacy`、`bash release.sh && bash matrix.sh release`，分别覆盖新装、当前仓库基线 `d02f43cf4` 和 [官方 v1.0.0-rc.53](https://github.com/QuantumNous/new-api/releases/tag/v1.0.0-rc.53) Linux arm64 二进制创建的库。各路径启动 `model.InitDB()` 至少四次，36/36 通过；核对空配置初始化、重复插入拒绝、原索引、旧历史、默认项及修订号 17、HTML 和图片逐字节一致。`bash rollback.sh legacy` 和 `bash rollback.sh release` 回退再升级 6/6 通过。旧仓库程序能读取普通历史；官方基线没有该检测功能。上述脚本为临时验收夹具，已随隔离库清理。
- **权限和持久化**：三库执行 `go test ./model -count=1 -run '^TestFeaturedArtwork' -v`（9/9，`-count=5` 为 45/45）和 `go test ./controller -run '^TestFeaturedArtworkGallery$' -count=2`，包含独立日志库。管理员、普通用户、未登录及撤权场景符合预期；管理与观看的上游调用数为 0，未新增检测、扣费或扩大分组权限。安全参考：[OWASP ASVS 5.0.0 V7](https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/en/0x16-V7-Session-Management.md) 7.2.1、7.4.1，[V8](https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/en/0x17-V8-Authorization.md) 8.2.1–8.2.3、8.3.1–8.3.2，以及 [Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)、[Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)、[CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)。仅验证本变更涉及的控制，不是全站合规认证。
- **后端**：Go 1.26.10 执行 6.1 指定测试，三个包通过；`go vet ./controller ./model ./router ./middleware`、受影响 Go 文件 `gofmt -l`、`git diff --check` 通过。
- **前端**：Bun 1.4.4 执行 6.1 所列全部命令。9 个文件 131 项测试通过，类型检查 1,567 个文件无错误，七种语言同步后逐字节不变，生产构建成功（约 70 MiB）。改动范围 `oxlint` 21 个文件 0 错误、0 警告，`oxfmt --check` 22 个文件通过。全站 lint、格式检查仍非零：对比 `d02f43cf4`，lint 同为 143 错误、65 警告，格式问题文件 24 → 21，没有新增。
- **浏览器**：右栏 Chrome 156，使用实际 `DashboardOverview` 组件、隔离接口夹具、Three.js r169 WebGL 作品与 PNG/GIF。明暗主题下 1,280 px 宽显示 5/6/7 张不同卡片；修复原生滚动叠加的 128 px 偏移后，居中误差小于 1 px，指针保持不动只切换一次。拖动不误打开；离开视口时精选帧与封面从 1/7 降至 0/0，返回后恢复。点击和方向键令游戏计数由 0 增至 2，选中项未变。嵌套页及顶层页均被浏览器拒绝原生全屏（`not granted`），实测页面内最大化、缩回、关闭、Esc 及焦点和原滚动位置恢复，原生允许分支由组件测试覆盖。360/390 px 窄屏用 Chrome 触摸事件模拟，横滑切卡、纵滑 10 次移动均未被阻止，滚轮滚动 424 px 正常，无页面横向溢出；未使用实体手机。

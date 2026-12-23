# Tasks

## 1. 记录当前加载表现

- [x] 1.1 在隔离环境准备含七张封面、HTML 动态作品和旧 PNG/GIF 的卡组。固定浏览器、网络、视口和默认项，记录首次进入和普通刷新的请求时间线、传输字节，以及从导航开始到卡片标题、中央封面、实际预览画面各自出现的时间。留存可重复的测量条件和基线结果。

## 2. 服务端展示缓存

- [x] 2.1 在 `model/model_detection_featured.go` 增加媒体可见性轻量查询。扩展 `model_detection_featured_test.go`，覆盖精确 ID、已上架、有无封面、下架及重新上架，验证可见性检查和实际可读取资源一致。
- [x] 2.2 在用户列表读取路径接入按主库修订号区分的 Redis 缓存。扩展 `controller/model_detection_test.go` 的精选夹具，验证冷读、命中、空列表、改名、上下架、排序及默认项变化。模拟旧请求迟到回填和事务回滚，断言后续读取得到同一已提交版本，管理字段及私人历史始终隔离。
- [x] 2.3 按展示 ID 和资源种类缓存独立发布副本，限制缓存操作时间和有效期。用现有 Redis 测试依赖验证命中时省去主库大字段读取，关闭、过期、内容损坏、超时、读写失败时仍返回正确结果。主库无法核实可见性时验证请求失败，日志中无媒体内容和凭据。

## 3. 封面与正文的条件请求

- [x] 3.1 在现有封面、正文 GET 中先校验会话和可见性，再判定 ETag。扩展精选接口用例，覆盖无条件、弱匹配、多标签、通配符、版本不符和跨资源标记，验证匹配时跳过媒体读取并返回空体 304，普通请求返回原 PNG 或正文 JSON。
- [x] 3.2 仅给成功封面响应设置私有逐次复核策略。用生产路由的 `DisableCache`、gzip 和会话中间件检查 200/304 的头与响应体、普通正文压缩及列表、正文和错误的 `no-store`。验证无图、未登录、失效会话、下架及旧地址携带匹配标记时均拒绝复用。
- [x] 3.3 在隔离的真实 SQLite、MySQL、PostgreSQL 上运行 `rtk go test ./model -run '^TestFeaturedArtwork' -count=1 -v` 及 `rtk go test ./controller -run '^TestFeaturedArtwork' -count=1 -v`。使用专用空库配置 `TEST_FEATURED_MYSQL_DSN`、`TEST_FEATURED_POSTGRES_DSN` 和各方言的 `TEST_RESPONSES_SQL_DSN`，核对无跳过，记录实际版本、命令和结果。

## 4. 列表预取和浏览器复用

- [x] 4.1 在模型检测路由和 `featured-api.ts` 共享列表查询与会话作用域。先扩展 `featured-api.test.tsx` 和看板用例，验证预取进行中和刚完成时挂载均只请求一次，登录前、仅悬停、进入其他页签均跳过。确认预取失败可局部重试，分组、分页、30 秒轮询和前台复核各自行为正确。
- [x] 4.2 只对精选封面 GET 覆盖 Axios 默认缓存头，保留原有会话请求和 Blob 校验。沿用 `http-cache.test.ts` 的适配器测试方式，验证封面走浏览器复核，其他接口仍发送默认禁止存储指令。
- [x] 4.3 为正文保留按会话与展示 ID 区分的限时、限量内存副本及 ETag。扩展精选 API 用例验证切回卡片、打开查看器均先复核，304 配对复用、配对缺失时仅重取一次、旧服务端返回 200、过期和容量淘汰均符合契约。
- [x] 4.4 扩展现有失效与取消处理。用可控请求验证管理保存、列表撤下、401/403/404、换号和退出均清除相关数据并丢弃迟到响应，同一会话凭据正常续期时仍保留当前选择。

## 5. 卡组调度与预览过渡

- [x] 5.1 复用现有轮播和可见性判断，按距选中项的距离调度媒体。在 `featured-gallery.test.tsx` 验证首尾及中间默认项、中央优先、最多七张封面、侧卡转正复用、缺图与慢图，连续滑过时只有停稳的当前项启动正文。
- [x] 5.2 在 `FeaturedPlayer` 和现有预览组件间传递本次加载的就绪状态。用 `featured-gallery.test.tsx` 和 `featured-preview.test.tsx` 验证图片解码和 HTML 加载期间封面可见，失败或超时可降级，旧事件被忽略，离屏及查看器切换时只运行一个隔离帧并释放对象 URL。
- [x] 5.3 将 `featured-gallery.css` 的入场效果缩至约 200 毫秒，调小侧卡延时并实现预览平滑接替。更新已有入场测试，检查减少动态效果、键盘焦点、触摸切换、空列表和重排保留选择。沿用现有状态组件与文案，如有新增文案则验证七种语言。

## 6. 联合验收

- [x] 6.1 使用真实 Redis 与共享同一主库的两个实例交叉读写，核对冷读、命中、管理提交后立即可见、下架后旧地址失效和运行中缓存故障回源。验证新旧前后端组合均可正常取得获准作品。
- [x] 6.2 使用开启缓存的真实浏览器重复基线场景，核对封面首次 200、普通刷新复核命中 304 且图片正文传输为零、页面重载后正文重新获取、同页重开正文复用以及退出后拒绝旧图。对比三个阶段的可见时间、请求顺序和流量，检查慢速 Three.js 启动期间的画面，记录差异并复查任何退化。
- [x] 6.3 运行 `rtk go test ./controller ./model ./router -run 'ModelDetection|FeaturedArtwork|AccessTokenRouteRulesCoverEveryDashboardRoute' -count=1` 和受影响包的 `rtk go vet`，检查修改文件的 gofmt 结果。在 `web/` 运行 `rtk bun run test src/features/model-detection/__tests__ src/lib/__tests__/http-cache.test.ts`、`rtk bun run typecheck`、`rtk bun run lint`、`rtk bun run format:check` 和 `rtk bun run build`，记录结果及基线差异。

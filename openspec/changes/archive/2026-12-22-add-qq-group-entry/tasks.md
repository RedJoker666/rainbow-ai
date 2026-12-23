# Tasks

## 1. 后端通用设置与状态

- [x] 1.1 在 `setting/operation_setting/general_setting.go` 的 `GeneralSetting` 添加 `QQGroupShareURL` 字段（json tag `qq_group_share_url`，默认空），并在 `controller/misc.go` 的 `GetStatus` data 中返回 `qq_group_share_url`；补测试断言未配置时返回空串、设置后返回新值，运行对应 `go test ./controller` 通过。
- [x] 1.2 在 `controller/option.go` 的 `UpdateOption` 为 `general_setting.qq_group_share_url` 加服务端校验：仅允许绝对 HTTPS、host 为 `qm.qq.com`（`/q/<字母数字>` 短链）或 `qun.qq.com`（`/universal-share/share` 长链）的链接，空串允许，其余用 `ApiError` 拒绝；补表驱动测试覆盖合法链接、http、别的 host、别的 path、带凭据的 URL 和空串，运行 `go test ./controller` 通过。

## 2. 系统设置表单与状态联动

- [x] 2.1 在 `web/src/features/system-settings/general/system-info-section.tsx` 加 `general_setting.qq_group_share_url` 的 zod 字段（同样只接受 HTTPS 的 `qm.qq.com/q/...` 短链或 `qun.qq.com/universal-share/share` 长链）、`normalizedDefaults` 和「QQ群分享链接」`FormField`（含从 QQ 群资料卡 → 分享 → 复制链接获取的说明）；同步 `web/src/features/system-settings/types.ts`、`site/index.tsx`、`site/section-registry.tsx` 的类型与默认值；补组件测试覆盖回显、合法保存、非法链接字段报错和清空保存，运行对应 Vitest 通过。
- [x] 2.2 把 `general_setting.qq_group_share_url` 加入 `web/src/features/system-settings/hooks/use-update-option.ts` 的 `STATUS_RELATED_KEYS`，并在 `web/src/features/auth/types.ts` 的 `SystemStatus` 加可选 `qq_group_share_url`；补测试确认保存后 invalidate `['status']`，且 `useStatus()` 能读出字段，运行对应 Vitest 通过。

## 3. 侧边栏群组与 /qq-group 页面

- [x] 3.1 在 `web/src/hooks/use-sidebar-data.ts` 的 personal 与 admin 之间添加「群组」分组（id `group`）和唯一「QQ群」菜单（`/qq-group`），仅当 `useStatus()` 的 `qq_group_share_url` 非空时加入；在 `web/src/hooks/use-sidebar-config.ts` 的 `DEFAULT_SIDEBAR_MODULES` 加 `group: { enabled: true, qq: true }`，并在 `URL_TO_CONFIG_MAP` 加 `/qq-group → { section: 'group', module: 'qq' }`；扩展现有 `web/src/hooks/__tests__/sidebar-config.test.tsx`：配置链接后分组位于 personal 之后且可关闭、无链接时整组隐藏，运行该测试通过。
- [x] 3.2 新增 `web/src/routes/_authenticated/qq-group/index.tsx`（`createFileRoute('/_authenticated/qq-group/')`）和 `web/src/features/qq-group/` 页面：有链接时用占满内容区的 `<iframe src={url} title=...>` 嵌入官方分享页并在下方提供 `target="_blank" rel="noopener noreferrer"` 的「在新窗口打开」链接；无链接时用现有 `EmptyState` 显示「暂未配置 QQ 群」、不渲染 iframe；补子组件测试断言 iframe 的 src/title、兜底链接的 rel、无配置空状态，运行对应 Vitest 通过。
- [x] 3.3 为新增文案补齐 7 个 `web/src/i18n/locales/{en,zh,zh-TW,fr,ru,ja,vi}.json` 键（Group、QQ Group、QQ Group Share Link 及提示/空状态等），运行 `bun run i18n:sync` 并检查无缺失键；测试语言切换后页面标题、字段标签和空状态随之更新。

## 4. 整体验证

- [x] 4.1 在 `web/` 运行受影响 Vitest 测试、`bun run typecheck`、涉及文件的 lint/format 检查和 `bun run build`；在仓库根运行 `gofmt` 检查及受影响的 `go test ./controller ./setting/...`，确认全部通过。
- [x] 4.2 在有可用运行实例时验证：管理员保存合法链接后侧边栏出现「群组 → QQ群」、`/qq-group` 的 iframe 加载官方分享页且「在新窗口打开」可用；清空后分组与 iframe 消失并显示「暂未配置 QQ 群」；非法链接被拒；逐项记录结果。没有运行实例时写明仅完成静态验证。

## 5. 反馈修复

- [x] 5.1 修复 `/qq-group` 页面 iframe 的 `sandbox`：增加 `allow-same-origin`。已用浏览器复现并确认缺少它时 QQ 官方分享页的二维码为空，加上后正常显示；在 `qq-group-page.test.tsx` 断言 sandbox。
- [x] 5.2 将侧边栏「QQ群」的 lucide `Users` 图标换成 QQ 企鹅品牌图标 `IconQQ`（`web/src/assets/brand-icons/icon-qq.tsx`），并更新 `sidebar-config.test.tsx` 断言图标。
- [x] 5.3 运行受影响 Vitest、typecheck、lint、format、build，重跑 `openspec validate` 并记录结果。

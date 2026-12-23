# Design

## Context

侧边栏根导航由 `web/src/hooks/use-sidebar-data.ts:52` 的 `useSidebarData()` 返回，当前依次是 chat / general / personal / admin 四个分组（personal 在 116–136 行）。`web/src/hooks/use-sidebar-view.ts:52` 会把结果交给 `useSidebarConfig()`，后者按 `DEFAULT_SIDEBAR_MODULES`、`URL_TO_CONFIG_MAP` 和 `isModuleEnabled()` 过滤，并在 `web/src/hooks/use-sidebar-config.ts:310` 丢掉 items 为空的分组。没有映射的 URL 默认可见。

系统设置「站点设置 → 系统信息」已有 `general_setting.docs_link` 的表单示例：`web/src/features/system-settings/general/system-info-section.tsx:49` 的 zod schema、默认值归一化、`FormField`，以及 `web/src/features/system-settings/site/section-registry.tsx:47`、`web/src/features/system-settings/site/index.tsx:36`、`web/src/features/system-settings/types.ts:152` 的平铺键都齐备。通用设置经 `setting/operation_setting/general_setting.go:13` 的 `GeneralSetting` 注册（`config.GlobalConfig.Register("general_setting", &generalSetting)`），`controller/misc.go:42` 的 `GetStatus` 第 74 行把 `docs_link` 返回到 `data`。`controller/option.go:187` 的 `UpdateOption` 是保存入口，可在其中做服务端校验；`web/src/features/system-settings/hooks/use-update-option.ts:30` 的 `STATUS_RELATED_KEYS` 决定保存后是否刷新 `['status']`。

已实测 QQ 官方「分享群」页 `https://admin.qun.qq.com/create/share/index.html?groupUin=<群号>` 无需登录即可打开，其 JS 会调 `https://admin.qun.qq.com/cgi-bin/qun_admin/get_join_link`（参数 `gc`、`type`、`bkn` 等）；无 QQ 网页登录 cookie 时返回 `{"ec":1,"errcode":0,"em":"no login"}`，伪造 cookie 也无效，必须有真实 `uin` + `skey`，且 `bkn` 由 skey 哈希得出。已登录成员点「复制加群链接」得到的 `https://qun.qq.com/universal-share/share?...` 链接（带 `authKey` / `busi_data` 签名票据）打开后显示群名、群号、二维码和电脑端「申请加群」按钮，响应没有 `X-Frame-Options` / CSP `frame-ancestors`，可 iframe。仅凭群号无法拼出该链接。用户实际从 QQ 复制得到的是 `https://qm.qq.com/q/<字母数字>` 短链（实测 GET 302 到上述长链，HEAD 405），两种形式都接受。

## Goals / Non-Goals

**Goals:** 管理员维护一条 QQ 官方分享链接；配置后侧边栏出现「群组 → QQ群」并在 `/qq-group` 直接嵌入官方分享页；未配置时整组隐藏并给出直接访问的提示；输入错误链接会被前后端拒绝；保存后无需刷新重启即可生效。

**Non-Goals:** 不做自动刷新、定时任务或服务端 QQ 登录抓取；不存二维码图片、不调用 QQ 私有接口；不生成新的分享链接，不需要群号；不改现有侧边栏和其他系统设置行为。

## Decisions

### 用 QQ 官方分享链接 + iframe，而不是存二维码图片

- 管理员把 QQ 群里「分享 → 复制链接」的会话链接填进后台即可。链接内的 `busi_data`（base64）含 groupCode、token、分享人 uin 等，是 QQ 发出的签名票据；打开后官方页只是「分享群」展示页，由其自己提供群名、群号、二维码和「申请加群」按钮，二维码永远是该链接对应的当前内容。
- 备选「上传二维码截图」仍在 7 天后失效，还要存储；「按群号生成」没有官方公开接口（上面实测 `get_join_link` 必须 QQ 登录 cookie，服务端定时抓取要保存用户 QQ 登录态，有风控和稳定性风险，不做）；第三方活码只是把换码搬家。故采用管理员可随时改的分享链接。
- 只把链接作为值保存，不转存/代理页面；页面里直接 iframe 官方来源。既有的 `useStatus` 共享缓存就是配置的下发通道。

### 配置项与校验

- `GeneralSetting` 加 `QQGroupShareURL` 字段（json tag `qq_group_share_url`），零值默认空；`GetStatus` 的 `data` 加 `"qq_group_share_url": operation_setting.GetGeneralSetting().QQGroupShareURL`，`web/src/features/auth/types.ts` 的 `SystemStatus` 补可选字段（内层 `data` 与外层同名）。
- 系统信息表单加 `general_setting.qq_group_share_url`：`system-info-section.tsx` 的两处 zod schema、`normalizedDefaults` 与一个 `FormField`（`Input` 加说明「从 QQ 群资料卡 → 分享 → 复制链接获取」）；`types.ts` 的 `SiteSettings`、`site/index.tsx` 的默认值、`section-registry.tsx` 的 `defaultValues.general_setting` 都要带它；并把该键加入 `use-update-option.ts:30` 的 `STATUS_RELATED_KEYS`，保存后 `['status']` 与本地 `status` 缓存一起失效，侧边栏和页面立刻用上新链接。
- 链接仅接受绝对 HTTPS 的 QQ 官方分享链接：`https://qm.qq.com/q/<字母数字>` 短链（用户从 QQ 复制的格式），兼容 `https://qun.qq.com/universal-share/share?...` 长链；其他 host/path、带用户名密码（用 `URL` 解析后比对，不用字符串包含）都拒绝。前端 zod refine 给字段级错误；后端在 `controller/option.go` 的 `UpdateOption` 里对 `general_setting.qq_group_share_url` 同样校验并用 `ApiError` 拒绝，不把非法值写入配置。空值允许（表示未配置）。

### 侧边栏接线

- 在 `use-sidebar-data.ts` 的 personal 与 admin 之间插入分组：`id: 'group'`、`title: t('Group Section')`，唯一 item 为 `title: t('QQ Group')`、`url: '/qq-group'`、QQ 企鹅品牌图标 `IconQQ`（`web/src/assets/brand-icons/icon-qq.tsx`）。该分组仅在 `useStatus()` 的 `qq_group_share_url` 非空（且通过同一校验）时加入 `navGroups`——这样未配置时整组自然不渲染。
- 把 `group: { enabled: true, qq: true }` 加进 `DEFAULT_SIDEBAR_MODULES`（`use-sidebar-config.ts:39`），把 `'/qq-group': { section: 'group', module: 'qq' }` 加进 `URL_TO_CONFIG_MAP`（:99）。`mergeWithDefaultSidebarModules` 会给旧配置补上默认值；`filterNavItems` 禁止该模块后 item 被滤掉，`.filter((group) => group.items.length > 0)` 自动隐藏空组，无需额外特判；直接访问仍可用。

### `/qq-group` 页面

- 新增 `web/src/routes/_authenticated/qq-group/index.tsx`，`createFileRoute('/_authenticated/qq-group/')`；`_authenticated` 的 `beforeLoad` 已是现有登录守卫。页面组件放 `web/src/features/qq-group/`，沿用 `Main` + 可滚动内容区 + 卡片布局。
- 有链接时：主内容区放一个占满宽度的 `<iframe src={url} title={t('QQ Group')} ... />`（足够高、带边框，窄屏也不横向溢出），并在下方常驻一个 `target='_blank' rel='noopener noreferrer'` 的「在新窗口打开」链接。iframe 的 `sandbox` 必须同时含 `allow-scripts` 与 `allow-same-origin`——实测缺少 `allow-same-origin` 时 QQ 官方页的二维码为空；源站与本站跨域，不会读取本站上下文。还要保留 `allow-top-navigation-by-user-activation` 让用户点击「申请加群」可跳到 QQ。不要依赖 iframe 的跨域 load/error 检测（拿不到）；链接始终保留作为兜底。
- 无链接时：复用现有 `EmptyState` 显示「暂未配置 QQ 群」，不渲染 iframe；用户从侧边栏进不来时直接访问也能看到清晰的空状态。没有任何 `dangerouslySetInnerHTML`，iframe 的 `src` 只取经校验的 HTTPS `qm.qq.com` / `qun.qq.com` 链接。
- 新增七种 locale 的文案键（Group、QQ Group、QQ Group Share Link、提示/空状态等），英文原文为 key，中文可用「群组」「QQ群」「QQ群分享链接」等。

## Risks / Trade-offs

- QQ 官方分享链接可能过期或被收回（没有公开有效期）→ 作为管理员可随时更换的普通配置；不做假「自动刷新」承诺。若接口失效，链接报错也仍有兜底链接可点，管理员重新复制即可。
- QQ 官方页以后可能加 frame 限制或改版 → 永远显示「在新窗口打开」链接；不改 iframe 之外的业务逻辑。
- 链接里的 `busi_data` 带分享人的 QQ 号（uin）→ 建议管理员用自己账号的链接；不写日志、不额外存储或分析该值。
- 旧站点的 `SidebarModulesAdmin` JSON 不含 `group` → `mergeWithDefaultSidebarModules` 已为所有旧配置补默认；验证旧配置加载后新字段存在。
- 在 iframe 中打开第三方页面有取证/点击劫持风险 → 只允许严格校验的 `https://qm.qq.com/q/...` 短链或 `https://qun.qq.com/universal-share/share` 长链；其他 URL 前后端都拒绝。iframe 的 sandbox 只给 QQ 分享页正常显示所需的权限（含 allow-same-origin 与用户触发的顶层跳转）。

## Migration Plan

新增配置默认空：部署后「群组」分组隐藏，现有功能不受影响；管理员保存链接后即刻生效。无数据库迁移、无新增依赖。回滚恢复上一版前后端即可，新配置行留下也无害。

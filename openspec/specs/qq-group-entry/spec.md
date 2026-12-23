# qq-group-entry Specification

## Purpose

在侧边栏提供「群组 → QQ群」入口，打开 `/qq-group` 展示管理员配置的 QQ 官方「分享群」页面，让用户查看群资料、二维码并申请加群。

## Requirements

### Requirement: Sidebar QQ group entry
已登录用户的侧边栏 SHALL 在「个人」分组之后、管理分组之前显示「群组」分组，其中仅包含指向 `/qq-group` 的「QQ群」菜单项；仅在管理员配置了 QQ群分享链接时显示，未配置时整个「群组」分组不渲染。

#### Scenario: Configured entry placement
- **WHEN** 管理员已配置 QQ群分享链接且已登录用户打开站点侧边栏
- **THEN** 「个人」之后、「管理」之前显示「群组」分组及「QQ群」菜单项，点击后打开 `/qq-group`

#### Scenario: Unconfigured hides the group
- **WHEN** QQ群分享链接为空
- **THEN** 侧边栏不显示「群组」分组和 QQ群 菜单项

### Requirement: QQ group page
`/qq-group` SHALL 在登录后可用：配置了 QQ群分享链接时，主内容区用 iframe 嵌入该链接的 QQ 官方分享页并占满内容区宽度，同时提供新窗口打开的兜底链接；未配置时显示「暂未配置 QQ 群」且不加载 iframe。

#### Scenario: Configured page embeds official share page
- **WHEN** 已登录用户访问 `/qq-group` 且 QQ群分享链接已配置
- **THEN** 页面在 iframe 中加载该 QQ 官方分享页，并提供一个 `target="_blank"` 的「在新窗口打开」链接

#### Scenario: Unconfigured page
- **WHEN** 已登录用户直接访问 `/qq-group` 且 QQ群分享链接为空
- **THEN** 页面显示「暂未配置 QQ 群」提示，不渲染 iframe

#### Scenario: Sign-in required
- **WHEN** 未登录用户直接访问 `/qq-group`
- **THEN** 按现有认证规则跳转到登录页

### Requirement: Admin-configurable QQ group share link
「系统设置 → 站点设置 → 系统信息」SHALL 提供「QQ群分享链接」输入项并读写 `general_setting.qq_group_share_url`；默认值为空，保存后无需重启即可在站点和 `/qq-group` 生效。

#### Scenario: Save a valid link
- **WHEN** 管理员填入合法的 QQ 官方分享链接并保存
- **THEN** `general_setting.qq_group_share_url` 更新，状态接口返回新链接，侧边栏「群组」分组立即出现，`/qq-group` 立即嵌入新链接

#### Scenario: Clear the link
- **WHEN** 管理员清空「QQ群分享链接」并保存
- **THEN** 配置恢复空值，侧边栏「群组」分组消失，`/qq-group` 显示「暂未配置 QQ 群」

### Requirement: QQ group share link validation
QQ群分享链接 MUST 为 HTTPS 的 QQ 官方分享链接：`https://qm.qq.com/q/<字母数字>` 短链（302 到长链）或 `https://qun.qq.com/universal-share/share?...` 长链；其他值 MUST 被拒绝并提示错误，前后端均须校验。

#### Scenario: Reject a non-QQ link
- **WHEN** 管理员提交非 HTTPS、host 不是 `qm.qq.com` / `qun.qq.com` 或 path 不是 `/q/<字母数字>` / `/universal-share/share` 的链接
- **THEN** 保存被拒绝并显示校验错误，配置不改变

#### Scenario: Accept official share link
- **WHEN** 管理员提交 `https://qun.qq.com/universal-share/share?...` 的链接
- **THEN** 校验通过并保存

#### Scenario: Accept official short share link
- **WHEN** 管理员提交 `https://qm.qq.com/q/y3q2PsdHuo` 形式的链接
- **THEN** 校验通过并保存

### Requirement: QQ group module toggle
侧边栏模块配置 SHALL 包含「群组 / QQ群」的模块开关并默认启用；管理员关闭该模块后侧边栏不显示 QQ群入口，但 `/qq-group` 仍可直接访问。

#### Scenario: Disable QQ group module
- **WHEN** 管理员在侧边栏模块配置中关闭 QQ群 模块
- **THEN** 侧边栏不再显示「群组」分组，直接访问 `/qq-group` 仍展示配置的分享页

#### Scenario: Default enabled
- **WHEN** 管理员未修改侧边栏模块设置
- **THEN** 配置了链接后 QQ群入口默认可见

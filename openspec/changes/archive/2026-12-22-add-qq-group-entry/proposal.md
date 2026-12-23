# Proposal

## Why

个人菜单下缺少一个进入 QQ 群交流的固定入口。QQ 群二维码只有 7 天有效期，把图片地址写死在后台会很快失效；QQ 官方的「分享群」页面已经包含群资料、二维码和电脑端「申请加群」按钮，管理员只需维护一条 QQ 分享链接，就能长期展示当前可用的加群入口。

## What Changes

- 在侧边栏「个人」分组之后、管理之前新增「群组」分组，下设「QQ群」菜单，指向 `/qq-group`；未配置 QQ 群分享链接时隐藏整个分组，直接访问 `/qq-group` 时提示「暂未配置 QQ 群」。
- 在「系统设置 → 站点设置 → 系统信息」新增「QQ群分享链接」配置，保存到通用设置 `general_setting.qq_group_share_url`，默认空；只接受 HTTPS 的 QQ 官方分享链接（`https://qm.qq.com/q/<字母数字>` 短链，或 `https://qun.qq.com/universal-share/share?...` 长链），前后端都校验；保存后状态接口立即返回新值。
- `/qq-group` 页面在现有主内容区布局中以 iframe 嵌入 QQ 官方分享页，复用其群名、群号、二维码和申请加群按钮，并在下方提供「在新窗口打开」的兜底链接。
- 在侧边栏模块配置中为新的「群组 / QQ群」入口注册模块开关，默认启用；关闭后菜单隐藏，但 `/qq-group` 仍可直接访问。

## Capabilities

### New Capabilities

- `qq-group-entry`: 侧边栏的群组 / QQ群入口、QQ群官方分享页展示，以及管理员配置 QQ群分享链接的行为。

### Modified Capabilities

## Impact

- 主要涉及 Web 侧边栏数据与模块配置、`/qq-group` 路由和页面、系统设置站点信息表单，以及 `setting/operation_setting/general_setting.go` 和 `controller/misc.go` 的通用设置 / 状态接口。
- 新增 `general_setting.qq_group_share_url` 配置项和 7 种语言的文案键；无数据库迁移、无新增依赖。页面嵌入的分享页由 QQ 官方 `qun.qq.com` 提供（管理员复制得到的是 `qm.qq.com/q/...` 短链，302 到该页面）。

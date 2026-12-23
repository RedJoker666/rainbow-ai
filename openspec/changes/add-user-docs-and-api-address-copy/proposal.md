# Proposal

## Why

新用户缺少一条从兑换额度到 Agent 成功调用的站内指引，尤其容易把 Codex 和 Claude Code 的 Base URL 填反。文档需要跟当前站点的界面和功能一起维护，而不是另设一份容易过时的外部教程。

## What Changes

- 第一阶段增加公开、只读的 `/docs` 用户文档页，直接用 React 维护和呈现，不使用 Markdown。桌面左侧章节目录、右侧正文，窄屏把目录移到正文上方并可折叠。
- 快速开始按「登录 → 钱包兑换额度 → 创建 API 密钥 → 接入 Agent → 查看使用日志」展开。接入教程先 Codex、后 Claude Code，分别介绍 Magpie 和 CC Switch，并提供自建 Agent 的最小配置示例。
- 首版交付可浏览的页面框架、各章的基础说明、协议速查卡和截图位置。用户后续提供截图；缺图时文字指引仍完整可用。
- 第一阶段只做文档。API 密钥页按协议复制地址的改造保留为后续阶段，不在本阶段修改该弹窗、原有复制行为或 CC Switch 导入行为。

## Capabilities

### New Capabilities

- `user-onboarding-docs`: 站内用户快速开始、Agent 接入说明、接口协议和地址填写速查。

### Modified Capabilities

## Impact

- 涉及 Web 公共路由、内置文档资源，以及默认文档入口；保留管理员配置外部文档链接的能力。
- 无新增后端业务接口、数据库或后台文档编辑器；不改变现有 API 接入契约。

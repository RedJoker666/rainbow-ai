# Spec Delta

## Purpose

让新用户在站内完成从登录、钱包兑换额度到 Agent 成功调用的首次接入，并通过协议速查区分不同客户端的 Base URL 与请求端点。

## ADDED Requirements

### Requirement: Public user guide
站点 SHALL 在 `/docs` 提供公开、只读的用户指南，即使没有登录也可以直接阅读。

#### Scenario: Anonymous visit
- **WHEN** 未登录用户直接访问或刷新 `/docs`
- **THEN** 站点展示指南正文，不重定向至登录页

### Requirement: Discoverable guide entry
首页和顶部导航的文档入口 SHALL 默认指向站内用户指南，并保留管理员配置自定义文档链接和控制顶部导航可见性的能力。

#### Scenario: Default documentation destination
- **WHEN** 站点文档目标未配置或为原有内置官方默认值，且顶部导航文档模块开启
- **THEN** 首页和顶部导航的文档入口均指向 `/docs`，内置指南仍提供官方文档链接

#### Scenario: Custom documentation destination
- **WHEN** 管理员配置了自定义外部文档链接
- **THEN** 现有文档入口使用该链接，用户仍可直接访问 `/docs`

#### Scenario: Disabled documentation navigation
- **WHEN** 管理员关闭顶部导航的文档模块
- **THEN** 顶部导航不显示文档入口，但 `/docs` 仍能直接访问

### Requirement: Responsive and linkable sections
指南 SHALL 在桌面呈现左侧目录和右侧正文，窄屏呈现正文上方的可折叠目录；每个目录项都应链接至对应的可直接访问章节。

#### Scenario: Desktop reading and chapter navigation
- **WHEN** 用户在桌面阅读指南并以鼠标或键盘激活目录项
- **THEN** 页面跳到对应正文标题且标题不被固定页头遮挡，地址包含可分享的章节锚点

#### Scenario: Narrow-screen reading
- **WHEN** 用户在窄屏打开指南
- **THEN** 「本页目录」可通过键盘展开和使用，正文与协议卡按单栏阅读且页面不横向溢出

#### Scenario: Direct chapter link
- **WHEN** 用户打开带有效章节锚点的 `/docs` 链接
- **THEN** 页面定位到对应章节，标题可见

### Requirement: Guided first request
指南 SHALL 按「登录 → 钱包兑换额度 → 创建 API 密钥 → 接入 Agent → 查看使用日志」的顺序指导用户完成首次请求。

#### Scenario: Wallet redemption before key creation
- **WHEN** 用户阅读快速开始
- **THEN** 钱包兑换步骤在创建密钥之前，说明在站点开放兑换时如何打开兑换码入口、输入兑换码并确认余额更新

#### Scenario: Verify a real request
- **WHEN** 用户完成 Agent 配置
- **THEN** 指南引导用户发出实际测试请求，再到使用日志核对记录；不把客户端连通性测试或命令行验证作为必经步骤

### Requirement: Client and custom Agent setup
指南 SHALL 先介绍 Codex、再介绍 Claude Code，分别给出 Magpie 与 CC Switch 的接入操作，并提供不依赖这两个工具的自建 Agent 配置示例。

#### Scenario: Magpie and CC Switch setup
- **WHEN** 用户阅读 Codex 或 Claude Code 章节
- **THEN** 可找到服务供应商的 Base URL、API Key 和模型设置说明，以及启用供应商或在 Agent 中选择模型后的测试步骤

#### Scenario: Direct Agent configuration
- **WHEN** 用户接入自建 Agent
- **THEN** 指南区分 Base URL、模型 ID、API Key 与协议，使用示例值或环境变量说明密钥配置，不暴露真实凭据

### Requirement: Protocol quick reference
指南 SHALL 分别提供 Codex/GPT、Claude Code/Claude、Grok、DeepSeek/GLM/Kimi/Qwen 等模型的协议卡，并区分 Base URL 与完整请求端点。

#### Scenario: Codex and Claude base addresses
- **WHEN** 用户对照示例网关根地址 `https://api.example.com/gateway` 查看接入地址
- **THEN** Codex 示例使用 `https://api.example.com/gateway/v1` 和 `POST /v1/responses`，Claude Code 示例使用 `https://api.example.com/gateway` 和 `POST /v1/messages`，两者都保留网关路径前缀

#### Scenario: Model-specific protocol selection
- **WHEN** 用户查看 Grok 或其他厂商的协议卡
- **THEN** 指南说明按模型实际支持的接口选择协议，而不是按品牌假定兼容；取地址步骤与当前 API 密钥页按线路原样复制的行为一致

### Requirement: Guide remains usable without screenshots
指南 SHALL 为关键操作预留具有明确图注的截图位置，且整个操作步骤不依赖截图才能理解。

#### Scenario: Screenshots not supplied yet
- **WHEN** 站点发布未附截图的第一版指南
- **THEN** 登录、兑换、建密钥、配置客户端和日志验证步骤都可独立阅读，页面不显示破损图片

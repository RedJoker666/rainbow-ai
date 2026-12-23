# Proposal

## Why

通用日志目前只显示缓存读取量，用户需要对照输入 Token 才能判断单次请求的缓存利用程度。

## What Changes

- 在现有 Token 区域用紧凑数量和「命中 75%」小徽标替代旧的缓存读取表示；桌面表格和移动端卡片一致。
- 保留输入、输出和缓存写入量的展示，不新增列。数据不足时保留可用的缓存读取量，不展示推测的百分比。

## Capabilities

### New Capabilities

- `common-log-token-display`: 通用日志中单条请求的 Token 和缓存利用情况展示。

### Modified Capabilities

无。

## Impact

影响 Web 通用日志的桌面列、移动卡片、相关数值格式化、翻译和回归测试。沿用现有日志字段，不修改后端接口、数据库、计费、导出或日志详情。

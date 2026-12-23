# Validation — compact-model-detection-status-lights

日期：2026-12-23

## 可复验结果

- `web/node_modules/.bin/vitest run src/features/model-detection`：10 个测试文件、149 个测试全部通过（`dashboard.test.tsx` 26，`detection-summary.test.ts` 6）。
- TypeScript：`tsc -p web/tsconfig.app.json --noEmit`（临时 `typescript@5.9.3`）退出 0。
- `oxlint -c .oxlintrc.json`（6 个改动文件）：0 warning、0 error。
- `oxfmt -c .oxfmtrc.json --check`（6 个改动文件）：通过。
- `web/node_modules/.bin/rsbuild build`：退出 0，产物 Total 69362.1 kB。
- `node web/scripts/sync-i18n.mjs`：七语言 `missingCount` 全为 0；5 个新 key 在 7 个 locale 均有译文（剩余 `untranslatedCount` 为既有旧 key）。
- `openspec validate compact-model-detection-status-lights --strict`：valid；apply progress 11/11。

## 覆盖与未验证项

- 请求断言：`dashboard.test.tsx` 的智商摘要用例断言首屏与展开后 0 次 `/history/` 请求，hover 后才请求详情；无报告/失败灯不请求 detail。
- 样式/布局：`dashboard.test.tsx` 的 geometry 用例覆盖 0/1/14/20/21 轮、216/7×20 px、4 px gap、空灯无交互、键盘顺序；样式审计确认无旧 `grow`，含深色空灯与 `motion-safe`/`motion-reduce` 类。
- 权限/失败降级：沿用现有 `getDetectionDetail`/`getDetectionArtwork` 路由与取消信号，查询 `retry:false`、`meta.errorToast:false`，错误以局部 `role=alert` 展示；无权/过期不渲染旧快照。
- 未验证项：本机无 `bun` 可执行文件，未直接执行 `bun x vitest`、`bun check -b`、`bun run build`，以对应 `node_modules/.bin` 命令和 `tsc` 代替；未开浏览器做预览（按用户要求），未做真机/截图级跨视口与主题视觉回归。

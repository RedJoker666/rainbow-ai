# Tasks

## 1. Validate and establish the server-side relay seam

- [x] 1.1 Trace the existing relay request lifecycle and implement a detector-scoped pinned-target invocation seam; verify with focused tests that three independent sample requests use the same concrete group, channel, mapped model and key, preserve existing pre-consume/settlement/refund, do not retry/fallback/rotate keys, suppress asynchronous report hooks while preserving mutating/blocking plugin checks, and do not mutate normal route affinity or channel health state. If the shared accounting path cannot be safely reused, stop and revise design before proceeding.
- [x] 1.2 Implement eligibility and reply handling for validated OpenAI-compatible Chat Completions routes. Test unsupported routes, complete replies and progressive streaming. In relaxed streaming mode, freeze the evidence at the target count of complete integers and continue processing upstream usage.

## 2. Integrate the pinned detector and reference data

- [x] 2.1 Add a reviewed, pinned Dubias Go SDK version compatible with the root Go toolchain; preserve its MIT notice and verify `go test` or focused SDK adapter tests plus the root module build.
- [x] 2.2 Package a reviewed, versioned reference-data bundle locally and verify its manifest/hash at startup; test valid loading, mismatch and missing/corrupt bundle failure without silently downloading a different bank.
- [x] 2.3 Implement challenge generation, per-reply numeric parsing and scoring adapter; tests verify three independent challenges, exact expected-count association, one/two-sample partial analysis, three-sample analysis, insufficient evidence and zero-usable-sample behavior against the pinned bank.

## 3. Implement the authenticated detection endpoint

- [x] 3.1 Add authenticated endpoints for challenge preview, round start, and manual verification. Start accepts only group, model, signed preview and four boolean settings. Reject unauthorized targets, unexpected fields, and modified previews. Verify completed signed samples locally without a model call; reject modified evidence.
- [ ] 3.2 Add the authenticated group-scoped model options endpoint using the same eligibility predicate as start and target selection. Resolve and snapshot the pinned target once. Run up to three parallel or sequential calls with shared billing and admission. Test per-call authorization, target and limit checks, request and round deadlines, and that cancellation or target loss leaves later samples undispatched without switching target.
- [x] 3.3 Integrate each dispatched sample with the existing request validation, pre-consume, settlement/refund, usage and safe-error path; focused tests verify per-call charges/refunds and that detection errors do not write channel/key auto-disable or affinity changes.
- [x] 3.4 Stream typed, index-stable sample progress plus a terminal analysis event to the authenticated caller; tests verify progressive reply delivery, safe error redaction, disconnect cancellation, duplicate-round prevention and no detector-specific persistence of prompt/reply/report content.

## 4. Build the user-side page and sample/report UI

- [ ] 4.1 Add the authenticated standalone route and user-side navigation entry; reuse the existing authorized group query and selection components, and use the detector-specific model options endpoint. Clear the model on group change; test navigation, late responses from the previous group, empty model lists and unauthorized route behavior.
- [ ] 4.2 Implement the theme-following responsive page and three fixed sample cards; reuse shared copy/collapsible/select/card components. Add module-local interaction tests for accessible sample labels/states, prompt expand/copy, progressive per-card updates, reply counts, failure/stopped states, narrow-screen stacking and light/dark/system themes.
- [x] 4.3 Implement the report panel from SDK output with candidate ordering, effective sample count, reference build and evidence caveat; tests cover complete, partial, unscorable and failed scoring without presenting a candidate as verified identity.
- [x] 4.4 Add all new UI keys to `en`, `zh`, `zh-TW`, `fr`, `ja`, `ru` and `vi` through the sanctioned locale script; verify no missing keys and run `bun run i18n:sync`.

## 5. Verify integration and release behavior

- [x] 5.1 Run affected backend and frontend regression tests, `bun check -b`, lint on changed frontend files and the frontend production build; report exact results and resolve failures.
- [ ] 5.2 Exercise an authenticated end-to-end round on a staging configuration: an authorized user selects a concrete group/model, sees three progressively updated sample cards and the report; verify unauthorized input, insufficient quota, upstream failure, cancellation and unchanged normal Relay/Playground behavior.
- [ ] 5.3 Verify deployment/rollback of the pinned local detector data and SDK notice; confirm no schema migration, no external reference-data fetch during requests, and stable results for the same pinned bank build.

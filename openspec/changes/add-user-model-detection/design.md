# Design

## Context

See `proposal.md` for motivation and `specs/user-model-detection/spec.md` for user-visible behavior. The authenticated web app already has user-side routes and group/model option APIs. `service.IsUserSelectableGroup` rejects `auto` and checks current access. The Playground forwards through Relay but creates a synthetic token and uses ordinary channel selection/retry semantics; Relay records policy failures and may auto-disable channels. That behavior cannot be reused unmodified for a diagnostic round which must keep one target and avoid diagnosis-driven routing side effects.

Dubias Go SDK exposes `GenerateChallenges`, `Analyze`, `BuiltAt`, and parsing/progress types. Its SDK README documents that reference data is external to the module and default sources are remote; `Load` can instead read a local data directory. `Analyze` scores one to three saved replies and reports a calibrated ranking only for three valid replies; one or two valid replies are partial. The current holdout report says all complete cases carry insufficient evidence and the probability is closed-set over 81 identities, so the UI must report the SDK's evidence and avoid identity guarantees.

## Goals / Non-Goals

**Goals:**
- Provide an authenticated user workflow constrained to currently authorized in-product groups/models.
- Capture three challenge replies through Rainbow AI's own relay, billing and quota controls, keeping all samples on one immutable upstream target.
- Make each completed response visible in its own sample card and present the SDK's actual ranking/evidence semantics.
- Reuse existing frontend theme, navigation, group/model selection, copy and disclosure controls where suitable.

**Non-Goals:**
- Direct external API credentials, endpoints, manual replies, channel-admin configuration, automatic model-identity attestation, detection-history persistence, or cross-page run recovery.
- Changing the behavior of normal Relay/Playground, or creating a second billing model.

## Decisions

### Use the SDK as a local generator and scorer, not as the upstream client

Pin a reviewed Dubias Go SDK version. Generate three challenges with its challenge generator and use its parser/analyzer on replies captured from Rainbow AI Relay. Do not configure `Detect` to send direct upstream requests: that route would use a separate HTTP client and provider credentials outside the gateway's standard authorization, billing, and quota path. Load a versioned reference-data bundle from a controlled local directory, verify its manifest/hash at startup, and load it once for concurrent use. Do not make user input select a data URL or directory. Preserve the required Dubias MIT notice with redistributed SDK code and reference artifacts as applicable.

Alternative considered: allow the SDK to fetch its default public reference URLs on demand. Rejected for the first release because remote availability and content changes would affect scores and introduce an uncontrolled network dependency into a user-triggered request.

### Add a detector-specific relay executor around existing accounting

Add an authenticated endpoint scoped to one user's group/model selection. Revalidate the session user, concrete selectable group, enabled model and current access at start. Resolve a single eligible channel using existing route policy, then snapshot the concrete group, channel, mapped model, channel configuration and chosen enabled key for the round. Each challenge runs through the shared request validation, pre-consume, relay, settlement and refund behavior using that immutable snapshot; it must not re-run channel/key selection, fall back, or modify user route affinity. A target that becomes unusable ends further dispatch. Keep the implementation boundary narrow: first trace and test how to invoke/factor the shared Relay pipeline with an explicit pinned route/key. If doing that would duplicate billing or provider logic, stop and revise the design instead of implementing a direct SDK upstream call or an unbilled bypass.

Each sample uses a separate context, standard request admission, billing lifecycle and response capture. Recheck authorization and the pinned target before each dispatch. Parallel mode starts up to three calls and makes the first quota, rate-limit or target rejection stop further dispatch, with already-dispatched calls handled by the established billing path. Use serial mode for a configured Redis successful-request limit because that limiter counts completed calls and does not reserve slots. Surface this choice in the round events. Use per-call and per-round deadlines. Serialize browser events and send only allowlisted text, index and status fields. Retain ingress, outbound, egress, reply and response-policy checks. Detector diagnostics exclude raw payloads and the detector skips asynchronous report hooks.

For live replies, consume text deltas from the shared Chat Completions output after reply-policy checks. Keep transport frame and accumulated text bounds, and redact raw detector stream data from diagnostics. In relaxed mode retain the first target count of complete integers in the scoring sequence and stop updating the card once that count is available. Continue consuming upstream usage and terminal events through shared accounting. Strict collection requires a normal text completion. Detector stream mode is fixed before admission and verified after request overrides.

Alternative considered: reuse `/playground` or ordinary `/v1/chat/completions`. Rejected because their current route selection and retry behavior do not guarantee a single channel/key for all samples; the UI's existing stream controller is a useful frontend reference but does not fix server-side affinity.

### Keep the flow in one authenticated, event-streamed page

Add a TanStack Router route under the authenticated tree and a user-side sidebar item, separate from admin navigation. Reuse the existing authorized group query. Add a detector-specific model options endpoint limited to the selected concrete group because the generic model query does not filter for detector-compatible routes. Share the eligibility predicate with the start endpoint and target selection. The initial adapter supports streaming and non-streaming OpenAI-compatible Chat Completions routes. Omit models without an eligible text route. The authenticated preview endpoint generates three prompts without calling upstream and issues a one-hour, session-bound signed preview. The start body accepts group, model, the signed preview and four boolean options with strict decoding and server-side revalidation. Streaming, parallel execution, relaxed collection and automatic verification default to on in the page. Send sample updates by stable index, followed by a terminal report or completion event. With automatic verification off, sign completed samples for the current session and round. The manual verification endpoint verifies these signatures and scores the replies locally without another upstream call. Associate the stream with the current authenticated request; never put a reusable token or credential in its URL. If the browser closes the stream, cancel the request context. The page retains state only in memory for the current visit.

For UI, use the existing theme provider and current CSS variables rather than hard-coded dark colors. Compose existing selection controls, `CopyButton`, collapsible, card and status components after confirming their public APIs. On wide screens show three stable columns; stack them on narrow screens. A subtle pixel-grid idle background, restrained progress line, and tabular/monospaced digit display provide the technology-forward accent while retaining sufficient contrast and text state for accessibility. Avoid custom controls where the existing UI primitives cover the behavior.

### Treat results as ranking, not verified identity

Call SDK `Analyze` with only responses meeting its per-challenge numeric threshold; one or two usable samples yield its partial analysis, and three yield the three-sample analysis. The report includes SDK decision, candidate order, reference-bank build/version, and evidence status. Show parsed/expected counts per card and reasons for excluded outputs. Never convert the top candidate's closed-set probability into a certainty indicator or assert that the configured model name is the model identity. A zero-usable-sample round returns no candidate conclusion.

## Risks / Trade-offs

- **The standard Relay path selects and loads channel/key state internally.** → Make an explicit pinned route/key Relay executor a prerequisite spike; prove existing pre-consume, settlement, refunds and safe no-retry/no-auto-ban behavior before endpoint/UI work. Do not duplicate billing.
- **Three long completions increase wait time and upstream load.** → Bound each round to three dispatch slots, enforce server-side duplicate-round protection and existing user/group limits, and disclose the possible three-call charge before start.
- **Reference data may be stale or change calibration.** → Pin SDK and reference-data build, verify local data integrity, expose build ID, and review model-bank updates as explicit releases.
- **Scores are closed-set and can produce a nearest candidate for an unseen model.** → Display evidence state and the limitation adjacent to the ranking; never use the result for routing, access, billing, or automated identity decisions.
- **Large replies and SSE buffering could consume memory or delay sample cards.** → Set explicit request/response limits, stream sample updates without buffering the full round at the HTTP boundary, and test cancellation and response-limit behavior before release.
- **Sensitive prompt/reply material could leak through logs or configured report hooks.** → Keep card data in the requesting session only; suppress asynchronous report hooks for detector requests while retaining mutating/blocking checks; avoid persistent detector records and raw-body diagnostics; verify relay error/audit output with secret-bearing fixtures.

## Migration Plan

No schema migration or historical data conversion is expected. Deploy the server with the pinned SDK and verified local data bundle before enabling the user route. Roll back by disabling/removing the route and endpoint; already completed calls remain subject to normal settlement. Existing Relay and Playground behavior must remain unchanged.

## Open Questions

None affecting the agreed scope. The relay-executor feasibility check is a required implementation gate, not a deferred product choice.
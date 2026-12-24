# Tasks

## 1. Brand presentation

- [x] 1.1 Extend the trusted wallet payment presentation data so recognized built-in providers have paired surface, border, foreground, hover, and focus treatments while unknown providers resolve to a neutral treatment; verify the mapping and fallback with the existing wallet payment-icon tests.
- [x] 1.2 Update the recharge payment-method buttons to use the existing button component with centered, larger provider marks and centered names, applying the resolved brand treatment without changing the responsive grid; verify recognized and custom providers render their intended treatment in `web/src/features/wallet/__tests__/recharge-payment-methods.test.tsx`.
- [x] 1.3 Add visible hover, active, focus, disabled, and provider-specific loading treatments without checkbox, radio, `aria-checked`, or persistent selected semantics; verify normal pointer activation, keyboard activation, visible focus state, and direct callback behavior with the wallet payment-method tests.

## 2. Resilient states and layouts

- [x] 2.1 Preserve minimum-amount disabling and its translated reason while keeping the provider name, icon, and disabled state distinguishable; verify an unavailable provider cannot start payment and exposes the minimum-amount explanation in the wallet payment-method tests.
- [x] 2.2 Preserve the loading key and prevent duplicate activation while showing loading feedback on the provider being prepared; verify only the active provider shows loading and repeated activation does not start another payment in the wallet payment-method tests.
- [x] 2.3 Make long localized provider names wrap without clipping the provider mark or state indicator while preserving the existing two-column and wider grid behavior; verify representative long names at narrow and wide application viewports.
- [x] 2.4 Validate the branded treatments in light and dark themes for readable provider labels, distinguishable borders, visible keyboard focus, and clear disabled states; record the viewport sizes, themes, providers, and observed results during implementation.

## 3. Verification

- [x] 3.1 Run the wallet payment presentation and component regression tests and verify all cases pass.
- [x] 3.2 From `web/`, run TypeScript checks, lint the modified frontend files, and run the production build; verify all commands complete without errors.
- [x] 3.3 Review the final frontend diff against the existing shared component rules and verify there is no duplicated button, dialog, tooltip, or selection-control implementation.

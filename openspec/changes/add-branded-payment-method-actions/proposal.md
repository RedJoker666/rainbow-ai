# Proposal

## Why

Wallet payment methods currently look like ordinary outline controls beside amount presets, so users can miss the action that starts payment. Alipay's small, left-aligned mark is especially easy to overlook, while changing only Alipay would make it appear preselected when several methods are available.

## What Changes

- Present configured wallet payment methods as prominently branded action buttons rather than neutral secondary controls.
- Use Alipay's blue treatment as the reference: a strong brand-colored border and tinted surface, a larger centered icon, and a clear centered label.
- Apply the same visual structure to other recognized providers with their own brand colors, while keeping custom or unknown methods neutral.
- Preserve the existing responsive payment-method grid, click-to-pay behavior, amount validation, disabled reasons, loading feedback, and keyboard accessibility.
- Add regression coverage for brand differentiation, custom-method fallback, disabled/loading behavior, and keyboard focus.

## Capabilities

### New Capabilities

- `wallet-payment-methods`: Presentation, interaction states, and accessibility of wallet top-up payment-method actions.

### Modified Capabilities

None.

## Impact

- Wallet recharge interface and its payment-method presentation helpers.
- Frontend regression tests for wallet payment-method actions.
- No payment API, provider integration, billing, or wallet data-model changes.

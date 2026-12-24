# Design

## Context

See `proposal.md` for motivation and `specs/wallet-payment-methods/spec.md` for the behavior contract.

Wallet payment methods are rendered as ordinary outline buttons by the recharge form. Built-in icons and brand colors already exist for several payment types, but the buttons do not use the brand color beyond the small icon. Activating a method starts its confirmation or payment flow immediately, so the UI has no persistent selected state to style.

## Goals / Non-Goals

**Goals:**

- Make payment-method actions the strongest action hierarchy in the recharge form.
- Give recognized providers a shared branded structure without implying that one provider is selected.
- Keep provider configuration and payment dispatch unchanged.

**Non-Goals:**

- Adding provider-specific checkout behavior or changing minimum top-up rules.
- Changing the amount presets, recharge layout, or payment confirmation dialogs.
- Accepting arbitrary administrator-provided CSS colors as wallet theme values.
- Converting direct payment actions into a two-step select-then-pay interaction.

## Decisions

### Reuse the existing button and payment method structure

Keep the existing button component, payment-method grid, click handler, loading key, disabled calculation, and tooltip. Change the button's visual composition and state styling rather than introducing a new card primitive. This preserves keyboard behavior and avoids duplicating an existing control.

The button content becomes centered, with a larger non-shrinking provider mark beside the provider name. The label may wrap within the cell so localized names are not lost; loading replaces the mark with a spinner while retaining the provider name.

### Add trusted brand presentation tokens

Resolve presentation from the built-in payment type rather than from the backend-provided legacy color field. Each recognized provider receives paired light/dark tokens for surface, border, foreground, hover, and focus treatment. Unknown types and custom providers receive the same prominent structure using neutral design-system tokens.

This avoids duplicating color values across components, keeps custom colors from injecting arbitrary styles, and lets all recognized providers use the same visual language. Using Alipay's blue treatment as a one-off class was rejected because it would make Alipay look preselected when other providers are present.

### Treat emphasis as an action style, not selection

Branded buttons remain ordinary action buttons with hover, active, disabled, loading, and focus states. They do not use radio semantics, `aria-checked`, or a persistent selected treatment. Hover and keyboard focus strengthen the existing brand border and surface; disabled controls retain enough brand and label information to explain which provider is unavailable.

All state text and accessible names continue to come from the existing configured provider name and translation keys. Decorative brand marks remain hidden from the accessibility tree when the provider name already labels the control; configured icon alternatives retain their existing behavior.

### Verify behavior together with visual states

Add a focused wallet component regression suite for provider treatment categories, direct callback behavior, minimum-amount disabling, loading, and keyboard activation. Extend the existing payment icon presentation coverage where the shared brand mapping is unit-testable. Validate light and dark contrast, focus visibility, long translated names, and narrow responsive layouts in the application because the unit test environment does not render Tailwind layout or color reliably.

## Risks / Trade-offs

- Bright recognition colors could still look like a selected option. → Apply the same treatment to every recognized provider and omit selection-only cues such as checkmarks or radio indicators.
- Brand colors can lose contrast on light or disabled surfaces. → Use paired theme tokens and validate text, border, and focus contrast in both themes.
- Larger centered content can overflow narrow payment-method cells. → Keep the icon fixed, allow the provider label to wrap, preserve minimum height, and validate translated long names.
- More color tokens can drift from the existing icon colors. → Maintain one trusted payment-brand presentation source and cover it with the existing wallet icon tests.

## Migration Plan

No data migration or feature flag is required. The change is confined to frontend presentation and can be rolled back with the affected wallet component and its tests.

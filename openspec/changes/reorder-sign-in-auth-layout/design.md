# Design

## Context

The sign-in page is split between `SignIn`, which owns the heading and registration link, and `UserAuthForm`, which owns the credential fields, submit action, Turnstile, legal consent, and alternative authentication. `OAuthProviders` already owns its divider and provider button layout. The shared `Turnstile` wrapper currently forwards only callbacks and site key, so it renders Cloudflare's default fixed-size widget.

## Goals / Non-Goals

**Goals:**

- Make the sign-in page read from primary credentials through verification to alternative methods.
- Keep conditional registration, password-login, legal-consent, passkey, WeChat, OAuth, loading, and error behavior intact.
- Support a flexible-width Turnstile configuration without changing the default behavior of other authentication forms.
- Add regression coverage for the observable order and flexible-width configuration.

**Non-Goals:**

- Changing login requests, server validation, provider availability, or authentication state transitions.
- Reordering or restyling sign-up, forgot-password, or other authentication pages.
- Changing Cloudflare site keys, challenge mode, theme, or server-side Turnstile verification.

## Decisions

1. **Move the registration prompt into the sign-in form flow.**
   The prompt currently lives beside the heading, which prevents it from participating in the requested sequence. Render it after the submit action in the sign-in form, passing the existing registration eligibility from `SignIn`. This keeps the existing self-use and `register_enabled` conditions and preserves the existing route and translations.

2. **Render the credential block before alternative methods.**
   Keep the existing `alternativeLoginMethods` fragment and conditionally render it after the password-login block when password login is enabled. When password login is disabled, render it through the existing fallback path so alternative authentication remains usable.

3. **Add an optional Turnstile size prop and use `flexible` on sign-in.**
   Extend the shared wrapper's render options with a typed size value. Sign-in passes `flexible`, while sign-up and forgot-password omit the prop and retain the current default. Cloudflare's flexible mode uses the container width with a 300px minimum, so the existing full-width form container supplies the alignment boundary.

4. **Keep legal consent adjacent to the primary form.**
   Legal consent remains after the login-specific controls and before fallback alternative methods in the form DOM. It continues to gate password and alternative authentication through the existing state and handlers.

5. **Test behavior through accessible content and provider configuration.**
   Add focused sign-in component coverage for the order under enabled and conditional states. Mock the Turnstile render API and assert that the sign-in instance receives `size: 'flexible'`, without coupling tests to Cloudflare's iframe markup or pixel measurements.

## Risks / Trade-offs

- **[Risk]** Moving the registration prompt into `UserAuthForm` adds a page-level condition to a form component. **Mitigation**: pass a small eligibility prop and keep the condition in `SignIn`, where status is already loaded.
- **[Risk]** Cloudflare may render a minimum-width widget that cannot fit on very narrow screens. **Mitigation**: use the documented flexible mode and retain the existing form container's responsive width. The 300px minimum is an external widget constraint.
- **[Risk]** Existing tests may assume the old provider-first DOM order. **Mitigation**: update only tests that encode the sign-in layout contract and preserve all interaction assertions.

## Migration Plan

No data or API migration is required. Deploy the frontend changes together. Rollback is a frontend revert that restores the current component order and leaves authentication requests unchanged.

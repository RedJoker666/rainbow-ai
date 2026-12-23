# Proposal

## Why

The sign-in page currently places alternative sign-in methods before the username and password form, while the registration prompt appears below the page title. This differs from the requested primary-authentication-first flow and makes the Cloudflare Turnstile widget visibly narrower than the form controls.

## What Changes

- Place the username or email field, password field, and sign-in button first.
- Move the registration prompt below the sign-in button and before Turnstile.
- Place Turnstile after the registration prompt and configure it to adapt to the sign-in form width.
- Place available alternative sign-in methods after Turnstile, retaining the existing OAuth divider and provider buttons.
- Preserve password recovery, legal consent, authentication behavior, and configuration-based visibility of registration, password login, and alternative methods.

## Capabilities

### New Capabilities

- `sign-in-experience`: Defines the order and responsive width of authentication controls on the sign-in page.

### Modified Capabilities

None.

## Impact

- `web/src/features/auth/sign-in/index.tsx` and `web/src/features/auth/sign-in/components/user-auth-form.tsx` for sign-in page content and ordering.
- `web/src/components/turnstile.tsx` for an optional widget size setting, used as flexible width on sign-in while retaining existing size defaults elsewhere.
- Sign-in layout regression tests. No API, server, or authentication protocol changes.

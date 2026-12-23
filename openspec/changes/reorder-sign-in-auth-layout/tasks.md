# Tasks

## 1. Reorder the sign-in experience

- [x] 1.1 Update `SignIn` and `UserAuthForm` so the existing registration eligibility condition is passed into the form and the registration prompt renders after the password-login submit button, verifying the prompt still links to `/sign-up` and remains hidden for self-use mode or disabled registration.
- [x] 1.2 Reorder the sign-in form's credential block, Turnstile, legal-consent block, and alternative-login fragment so enabled controls follow the specified primary-authentication-first sequence, verifying password-login-disabled mode still exposes configured alternative methods.
- [x] 1.3 Extend the shared `Turnstile` wrapper with an optional typed size setting and pass `size: 'flexible'` from sign-in, verifying sign-up and forgot-password callers retain the existing default configuration.

## 2. Protect the layout contract

- [x] 2.1 Add focused sign-in component regression tests under the sign-in feature's `__tests__/` directory that assert accessible control order for enabled and conditional registration/password-login states, verifying the tests use user-visible elements rather than implementation-only DOM details.
- [x] 2.2 Mock the Turnstile render boundary in the sign-in tests and assert the sign-in widget receives flexible sizing, verifying the callback and token flow remain usable.

## 3. Verify the frontend change

- [x] 3.1 Run the focused Vitest layout tests from `web/` and verify the new order and Turnstile sizing cases pass.
- [x] 3.2 Run `bun run typecheck` and the required lint check from `web/`, verifying no TypeScript or lint errors remain in the changed files.
- [x] 3.3 Run `bun run build:check` from `web/`, verifying the production bundle still builds after the sign-in layout change.

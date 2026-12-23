# Spec Delta

## Purpose

Defines the order and responsive presentation of primary credentials, registration, bot verification, and alternative authentication on the sign-in page.

## ADDED Requirements

### Requirement: Sign-in controls follow the primary-authentication-first order

The sign-in page SHALL present available username or email and password fields, followed by the sign-in button, the registration prompt when registration is available, the Turnstile challenge when enabled, and available alternative sign-in methods.

#### Scenario: Password login and registration are available
- **WHEN** a user opens the sign-in page with password login, registration, Turnstile, and alternative sign-in methods enabled
- **THEN** the username or email field, password field, sign-in button, registration prompt, Turnstile challenge, and alternative sign-in methods appear in that order

#### Scenario: Registration is unavailable
- **WHEN** a user opens the sign-in page while self-use mode is enabled or registration is disabled
- **THEN** the registration prompt is omitted and the remaining sign-in controls retain their relative order

#### Scenario: Password login is unavailable
- **WHEN** a user opens the sign-in page with password login disabled
- **THEN** the credential fields and sign-in button are omitted while configured alternative sign-in methods remain available

### Requirement: Sign-in Turnstile matches the form width

When a visible Turnstile challenge is enabled on the sign-in page, it SHALL adapt to the available form width and align with the full-width credential controls and sign-in button wherever the available width meets Cloudflare's 300px minimum.

#### Scenario: Responsive sign-in form width
- **WHEN** the sign-in form is displayed at a width of at least 300px and its Turnstile challenge is visible
- **THEN** the challenge expands to the available form width and aligns with the credential fields and sign-in button

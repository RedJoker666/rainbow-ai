# Spec Delta

## Purpose

Define how wallet top-up payment methods are presented as clear, branded actions while preserving provider configuration, payment dispatch, and accessible interaction behavior.

## ADDED Requirements

### Requirement: Recognized payment methods are visually distinct actions
The wallet recharge form SHALL present each recognized payment provider with a prominent brand-colored surface and border, a larger centered provider mark, and a centered provider name so payment-method actions are visually distinct from neutral amount controls.

#### Scenario: Alipay is available
- **WHEN** the configured payment methods include Alipay
- **THEN** the Alipay action uses an emphasized blue treatment with a larger centered Alipay mark and centered label

#### Scenario: Multiple recognized providers are available
- **WHEN** the configured payment methods include multiple recognized providers
- **THEN** each provider action uses the same visual structure with its own recognizable brand color rather than making Alipay alone appear selected

### Requirement: Unknown payment methods retain a neutral treatment
The wallet recharge form SHALL render configured payment methods without a recognized brand treatment using a neutral emphasized style that preserves their icon, name, and action prominence.

#### Scenario: Administrator configures a custom method
- **WHEN** the configured payment methods include an unknown or custom provider
- **THEN** its action remains clearly actionable without receiving another provider's brand color or treatment

### Requirement: Payment-method presentation preserves direct payment behavior
Payment-method actions SHALL continue to initiate the configured payment flow immediately without becoming persistent single-choice selection controls.

#### Scenario: User activates an available payment method
- **WHEN** the user activates an available payment-method action
- **THEN** the same confirmation or payment flow starts for that provider without changing the interaction into a separate selection step

### Requirement: Payment-method states remain unambiguous and accessible
Payment-method actions SHALL expose visible keyboard focus, preserve their provider identity and minimum-amount reason when unavailable, and show a loading indicator for the provider whose payment is being prepared.

#### Scenario: Keyboard user navigates to a payment method
- **WHEN** the user focuses an available payment-method action with the keyboard
- **THEN** a visible focus indicator identifies the action and the control can be activated from the keyboard

#### Scenario: Selected amount is below a provider minimum
- **WHEN** the entered amount is below a provider's minimum top-up amount
- **THEN** that provider action is visibly disabled, retains its name and minimum requirement, and cannot start payment

#### Scenario: Payment is being prepared
- **WHEN** the user starts payment with a provider
- **THEN** that provider action displays loading feedback while duplicate payment activation is prevented

### Requirement: Brand treatment preserves the responsive layout
The wallet recharge form SHALL retain the existing responsive payment-method arrangement without clipping provider names, icons, disabled reasons, or loading indicators across supported viewport widths.

#### Scenario: Payment methods render in a narrow viewport
- **WHEN** the recharge form is displayed in a narrow layout with long or localized provider names
- **THEN** each branded action remains within its grid cell and its required icon, label, or state indicator remains readable

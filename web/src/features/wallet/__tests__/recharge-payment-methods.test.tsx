/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance } from 'i18next'
import type { ComponentProps } from 'react'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import zh from '@/i18n/locales/zh.json'

import { RechargeFormCard } from '../components/recharge-form-card'
import { PAYMENT_TYPES } from '../constants'
import type { PaymentMethod, TopupInfo } from '../types'

const i18n = createInstance()

beforeEach(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: false,
    nsSeparator: false,
    resources: { en, zh },
    interpolation: { escapeValue: false },
  })
})

function makeTopupInfo(payMethods: PaymentMethod[]): TopupInfo {
  return {
    enable_online_topup: true,
    enable_stripe_topup: false,
    pay_methods: payMethods,
    min_topup: 1,
    stripe_min_topup: 1,
    amount_options: [10, 50],
    discount: {},
  }
}

const alipay: PaymentMethod = {
  name: 'Alipay',
  type: PAYMENT_TYPES.ALIPAY,
}

const stripe: PaymentMethod = {
  name: 'Stripe',
  type: PAYMENT_TYPES.STRIPE,
}

type CardProps = ComponentProps<typeof RechargeFormCard>

function renderCard(overrides: Partial<CardProps> = {}) {
  const props: CardProps = {
    topupInfo: makeTopupInfo([alipay]),
    presetAmounts: [],
    selectedPreset: null,
    topupAmount: 10,
    paymentAmount: 10,
    calculating: false,
    paymentLoading: null,
    redemptionCode: '',
    redeeming: false,
    onSelectPreset: vi.fn(),
    onTopupAmountChange: vi.fn(),
    onPaymentMethodSelect: vi.fn(),
    onRedemptionCodeChange: vi.fn(),
    onRedeem: vi.fn(),
    ...overrides,
  }
  render(
    <I18nextProvider i18n={i18n}>
      <RechargeFormCard {...props} />
    </I18nextProvider>
  )
  return props
}

describe('wallet payment actions', () => {
  it('distinguishes built-in brands and gives custom providers a neutral treatment', () => {
    const custom = {
      name: 'Community Credits',
      type: 'custom',
      color: '#ff0000',
    }
    renderCard({ topupInfo: makeTopupInfo([alipay, stripe, custom]) })

    expect(screen.getByRole('button', { name: 'Alipay' })).toHaveAttribute(
      'data-payment-brand',
      'alipay'
    )
    expect(screen.getByRole('button', { name: 'Stripe' })).toHaveAttribute(
      'data-payment-brand',
      'stripe'
    )
    const customButton = screen.getByRole('button', { name: custom.name })
    expect(customButton).toHaveAttribute('data-payment-brand', 'neutral')
    expect(customButton.style.getPropertyValue('--payment-brand-color')).toBe(
      ''
    )
  })

  it('starts confirmation directly when activated by pointer or keyboard', async () => {
    const user = userEvent.setup()
    const props = renderCard()
    const button = screen.getByRole('button', { name: alipay.name })

    await user.tab()
    await user.tab()
    expect(button).toHaveFocus()
    await user.keyboard('{Enter}')
    await user.click(button)

    expect(props.onPaymentMethodSelect).toHaveBeenNthCalledWith(1, alipay)
    expect(props.onPaymentMethodSelect).toHaveBeenNthCalledWith(2, alipay)
    expect(button).not.toHaveAttribute('aria-pressed')
    expect(button).not.toHaveAttribute('aria-checked')
  })

  it('exposes the translated minimum and blocks activation below it', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    await i18n.changeLanguage('zh')
    const props = renderCard({
      topupInfo: makeTopupInfo([{ ...alipay, min_topup: 20 }, stripe]),
    })
    const reason = i18n.t('Minimum topup amount: {{amount}}', { amount: 20 })
    const button = screen.getByRole('button', {
      name: `${alipay.name}. ${reason}`,
    })
    expect(button).toBeDisabled()
    expect(
      within(button).getByText(alipay.name, { ignore: 'title' })
    ).toBeVisible()
    expect(within(button).getByText(`${i18n.t('Minimum:')} 20`)).toBeVisible()
    await user.click(button)
    expect(props.onPaymentMethodSelect).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: stripe.name })).toBeEnabled()
  })

  it('shows which provider is preparing payment and blocks further activation', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const props = renderCard({
      topupInfo: makeTopupInfo([alipay, stripe]),
      paymentLoading: alipay.type,
    })
    const loadingButton = screen.getByRole('button', {
      name: alipay.name,
      busy: true,
    })
    const otherButton = screen.getByRole('button', {
      name: stripe.name,
      busy: false,
    })
    expect(loadingButton).toBeDisabled()
    expect(otherButton).toBeDisabled()
    expect(loadingButton.querySelector('svg')?.getAttribute('class')).toContain(
      'animate-spin'
    )
    expect(
      otherButton.querySelector('svg')?.getAttribute('class')
    ).not.toContain('animate-spin')
    await user.click(loadingButton)
    await user.click(otherButton)
    expect(props.onPaymentMethodSelect).not.toHaveBeenCalled()
  })

  it('matches Waffo loading feedback to the method index', () => {
    renderCard({
      enableWaffoTopup: true,
      waffoPayMethods: [{ name: 'Waffo Card' }, { name: 'Waffo Wallet' }],
      onWaffoMethodSelect: vi.fn(),
      paymentLoading: 'waffo-0',
    })

    const loadingButton = screen.getByRole('button', {
      name: 'Waffo Card',
      busy: true,
    })
    expect(loadingButton).toBeDisabled()
    expect(loadingButton.querySelector('svg')?.getAttribute('class')).toContain(
      'animate-spin'
    )
    expect(
      screen.getByRole('button', { name: 'Waffo Wallet', busy: false })
    ).toBeDisabled()
  })
})

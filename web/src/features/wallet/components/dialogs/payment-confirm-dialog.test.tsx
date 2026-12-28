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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { usePayment } from '../../hooks/use-payment'
import { PaymentConfirmDialog } from './payment-confirm-dialog'

function CheckoutFixture({ onPaid }: { onPaid: () => void }) {
  const { checkout, processing, processPayment } = usePayment()
  const [open, setOpen] = useState(true)
  return (
    <PaymentConfirmDialog
      open={open}
      onOpenChange={setOpen}
      onConfirm={() => void processPayment(2, 'alipay')}
      paymentMethod={{ name: 'Alipay', type: 'alipay' }}
      topupAmount={2}
      paymentAmount={2.5}
      calculating={false}
      processing={processing}
      checkout={checkout}
      onPaid={onPaid}
    />
  )
}

async function openCheckout(qrcode: string, payurl: string) {
  const onPaid = vi.fn()
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  const submit = vi
    .spyOn(HTMLFormElement.prototype, 'submit')
    .mockImplementation(() => {})
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValueOnce({
      data: {
        message: 'success',
        checkout: { trade_no: 'SHAP123', money: '2.50', qrcode, payurl },
      },
    })
    .mockResolvedValue({ data: { success: true, data: { status: 'pending' } } })
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CheckoutFixture onPaid={onPaid} />
    </QueryClientProvider>
  )
  await user.click(screen.getByRole('button', { name: 'Confirm Payment' }))
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Check payment status' })
    ).toBeEnabled()
  )
  expect(post.mock.calls[0].slice(0, 2)).toEqual([
    '/api/user/pay',
    { amount: 2, payment_method: 'alipay', device: 'pc' },
  ])
  expect(post.mock.calls[1].slice(0, 2)).toEqual([
    '/api/user/topup/status',
    { trade_no: 'SHAP123' },
  ])
  expect(open).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
  expect(onPaid).not.toHaveBeenCalled()
  return { user, post, onPaid }
}

afterEach(() => vi.restoreAllMocks())

it('shows the Alipay QR code in place and confirms only after credit', async () => {
  const { user, post, onPaid } = await openCheckout(
    'https://qr.alipay.com/test',
    ''
  )
  expect(screen.getByTitle('Scan with Alipay to pay')).toBeInTheDocument()
  expect(screen.getByText('¥2.5')).toBeVisible()
  post.mockResolvedValueOnce({
    data: { success: true, data: { status: 'success' } },
  })
  await user.click(screen.getByRole('button', { name: 'Check payment status' }))
  await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1))
})

it('requires an explicit click for link-only checkout and can be closed', async () => {
  const { user } = await openCheckout('', 'https://pay.example.com/mobile')
  expect(screen.getByRole('link', { name: 'Pay with Alipay' })).toHaveAttribute(
    'href',
    'https://pay.example.com/mobile'
  )
  await user.click(screen.getByRole('button', { name: 'Close' }))
  await waitFor(() =>
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  )
})

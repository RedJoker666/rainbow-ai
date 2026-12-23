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
import { act, render, screen } from '@testing-library/react'
import { createInstance, type i18n } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { beforeEach, expect, test } from 'vitest'

import en from '@/i18n/locales/en.json'
import zh from '@/i18n/locales/zh.json'

import { QQGroupPage } from '..'

const shareURL = 'https://qun.qq.com/universal-share/share?ac=1&authKey=test'

let testI18n: i18n

beforeEach(async () => {
  testI18n = createInstance()
  await testI18n.init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en, zh },
    interpolation: { escapeValue: false },
  })
})

function renderPage(qqGroupShareURL?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(['status'], { qq_group_share_url: qqGroupShareURL })
  render(
    <I18nextProvider i18n={testI18n}>
      <QueryClientProvider client={client}>
        <QQGroupPage />
      </QueryClientProvider>
    </I18nextProvider>
  )
}

test('renders the share page iframe and a safe new-window fallback link', () => {
  renderPage(shareURL)

  const iframe = screen.getByTitle('QQ Group')
  expect(iframe.tagName).toBe('IFRAME')
  expect(iframe).toHaveAttribute('src', shareURL)
  expect(iframe).toHaveAttribute(
    'sandbox',
    'allow-forms allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-scripts allow-top-navigation-by-user-activation'
  )

  const link = screen.getByRole('link', { name: 'Open in new window' })
  expect(link).toHaveAttribute('href', shareURL)
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noopener noreferrer')
})

test('shows the empty state without an iframe when no share link is configured', () => {
  renderPage()

  expect(screen.getByText('QQ group is not configured')).toBeInTheDocument()
  expect(screen.queryByTitle('QQ Group')).not.toBeInTheDocument()
})

test('treats an invalid share link as not configured', () => {
  renderPage('https://example.com/universal-share/share')

  expect(screen.getByText('QQ group is not configured')).toBeInTheDocument()
  expect(screen.queryByTitle('QQ Group')).not.toBeInTheDocument()
})

test('updates the page heading and empty state after an interface language switch', async () => {
  renderPage(shareURL)
  expect(screen.getByRole('heading', { name: 'QQ Group' })).toBeInTheDocument()

  await act(() => testI18n.changeLanguage('zh'))
  expect(screen.getByRole('heading', { name: 'QQ群' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '在新窗口打开' })).toBeInTheDocument()
})

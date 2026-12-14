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
import { act, render, screen } from '@testing-library/react'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import zh from '@/i18n/locales/zh.json'

import { CacheTokenDisplay } from '../cache-token-display'

const i18n = createInstance()

beforeEach(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en, zhCN: zh },
    interpolation: { escapeValue: false },
  })
})

afterEach(async () => {
  await act(() => i18n.changeLanguage('en'))
})

it('updates the cache hit badge when the interface language changes', async () => {
  render(
    <I18nextProvider i18n={i18n}>
      <CacheTokenDisplay
        cacheReadTokens={24_600}
        cacheWriteTokens={200}
        hitRate={75}
      />
    </I18nextProvider>
  )

  expect(screen.getByText('24.6K')).toBeVisible()
  expect(screen.getByText('Hit 75%')).toBeVisible()
  expect(screen.getByText('↑ 200')).toBeVisible()
  expect(screen.getByRole('img', { name: 'Cache Read' })).toBeVisible()

  await act(() => i18n.changeLanguage('zhCN'))
  expect(screen.getByText('命中 75%')).toBeVisible()
  expect(screen.getByRole('img', { name: '缓存读取' })).toBeVisible()

  await act(() => i18n.changeLanguage('en'))
  expect(screen.getByText('Hit 75%')).toBeVisible()
  expect(screen.getByRole('img', { name: 'Cache Read' })).toBeVisible()
})

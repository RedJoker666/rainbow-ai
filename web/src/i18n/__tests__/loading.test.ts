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
import { afterEach, expect, test, vi } from 'vitest'

// The shared test setup has already initialized the default instance in English.
vi.mock('i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('i18next')>()
  return { ...actual, default: actual.createInstance() }
})

afterEach(() => {
  localStorage.removeItem('i18nextLng')
  vi.resetModules()
})

test('loads the selected locale and English fallback before loading other languages on demand', async () => {
  localStorage.setItem('i18nextLng', 'zh-TW')
  const { default: i18n } = await import('../config')
  if (!i18n.isInitialized) {
    await new Promise<void>((resolve) =>
      i18n.on('initialized', () => resolve())
    )
  }
  expect(i18n.t('Change language')).toBe('更改語言')
  expect(i18n.hasResourceBundle('en', 'translation')).toBe(true)
  for (const [language, label] of [
    ['zhCN', '更改语言'],
    ['fr', 'Changer de langue'],
    ['ja', '言語を変更'],
    ['ru', 'Изменить язык'],
    ['vi', 'Đổi ngôn ngữ'],
  ]) {
    expect(i18n.hasResourceBundle(language, 'translation')).toBe(false)
    await i18n.changeLanguage(language)
    expect(i18n.t('Change language')).toBe(label)
  }
  await i18n.changeLanguage('en')
  expect(i18n.t('Change language')).toBe('Change language')
})

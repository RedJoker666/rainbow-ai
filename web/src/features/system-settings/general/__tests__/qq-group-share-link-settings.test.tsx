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
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance, type i18n } from 'i18next'
import { useState, type ComponentProps } from 'react'
import { I18nextProvider } from 'react-i18next'
import { beforeEach, expect, test, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import zh from '@/i18n/locales/zh.json'
import { api } from '@/lib/api'

import { SettingsPageProvider } from '../../components/settings-page-context'
import { SystemInfoSection } from '../system-info-section'

const defaults: ComponentProps<typeof SystemInfoSection>['defaultValues'] = {
  SystemName: 'New API',
  TaskPublicAddress: '',
  general_setting: { docs_link: '', qq_group_share_url: '' },
  legal: {},
}

let testI18n: i18n

function Fixture(props: { qqGroupShareURL?: string }) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  return (
    <I18nextProvider i18n={testI18n}>
      <div ref={setContainer} />
      <SettingsPageProvider actionsContainer={container}>
        <SystemInfoSection
          defaultValues={{
            ...defaults,
            general_setting: {
              ...defaults.general_setting,
              qq_group_share_url: props.qqGroupShareURL ?? '',
            },
          }}
        />
      </SettingsPageProvider>
    </I18nextProvider>
  )
}

async function renderSettings(qqGroupShareURL?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <Fixture qqGroupShareURL={qqGroupShareURL} />,
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  return screen.findByRole('textbox', { name: 'QQ Group Share Link' })
}

beforeEach(async () => {
  testI18n = createInstance()
  await testI18n.init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en, zh },
    interpolation: { escapeValue: false },
  })
  vi.spyOn(api, 'put').mockResolvedValue({ data: { success: true } })
})

test('shows the saved share link and saves a valid change', async () => {
  const user = userEvent.setup()
  const savedURL = 'https://qun.qq.com/universal-share/share?ac=1&authKey=saved'
  const input = await renderSettings(savedURL)
  expect(input).toHaveValue(savedURL)

  const newURL = 'https://qun.qq.com/universal-share/share?ac=1&authKey=new'
  await user.clear(input)
  await user.type(input, newURL)
  await user.click(screen.getByRole('button', { name: 'Save Changes' }))

  await waitFor(() =>
    expect(api.put).toHaveBeenCalledWith('/api/option/', {
      key: 'general_setting.qq_group_share_url',
      value: newURL,
    })
  )
})

test('shows a field error and prevents saving for an invalid share link', async () => {
  const user = userEvent.setup()
  const input = await renderSettings()
  await user.type(input, 'http://qun.qq.com/universal-share/share')
  await user.click(screen.getByRole('button', { name: 'Save Changes' }))

  await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'))
  expect(
    screen.getByText(
      'QQ group share link must be an HTTPS qm.qq.com/q/... or qun.qq.com/universal-share/share URL'
    )
  ).toBeInTheDocument()
  expect(api.put).not.toHaveBeenCalled()
})

test('allows clearing the share link and saves an empty string', async () => {
  const user = userEvent.setup()
  const input = await renderSettings(
    'https://qun.qq.com/universal-share/share?ac=1&authKey=saved'
  )
  await user.clear(input)
  await user.click(screen.getByRole('button', { name: 'Save Changes' }))

  await waitFor(() =>
    expect(api.put).toHaveBeenCalledWith('/api/option/', {
      key: 'general_setting.qq_group_share_url',
      value: '',
    })
  )
})

test('updates the field label after an interface language switch', async () => {
  await renderSettings()
  expect(
    screen.getByRole('textbox', { name: 'QQ Group Share Link' })
  ).toBeInTheDocument()

  await act(() => testI18n.changeLanguage('zh'))
  expect(
    screen.getByRole('textbox', { name: 'QQ群分享链接' })
  ).toBeInTheDocument()
})

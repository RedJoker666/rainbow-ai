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
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next, { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { beforeEach, expect, test, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import zh from '@/i18n/locales/zh.json'
import { STATUS_QUERY_KEY, type StatusData } from '@/lib/status-query'

import { DocsPage } from '..'

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
})

function renderGuide(path: string, i18n = i18next, status: StatusData = {}) {
  const root = createRootRoute()
  const docs = createRoute({
    getParentRoute: () => root,
    path: '/docs',
    component: DocsPage,
  })
  const router = createRouter({
    routeTree: root.addChildren([docs]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  })
  client.setQueryData(STATUS_QUERY_KEY, status)
  client.setQueryData(['notice'], {})
  render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    </QueryClientProvider>
  )
  return router
}

test('a guest sees only the active guide chapters in order', async () => {
  renderGuide('/docs')
  const main = await screen.findByRole('main')
  expect(within(main).getByRole('heading', { level: 1 })).toHaveAccessibleName(
    'Connect your first agent'
  )
  expect(
    within(main)
      .getAllByRole('heading', { level: 2 })
      .map((node) => node.id)
  ).toEqual(['quick-start', 'protocols', 'faq'])
})

test('the guide does not show an official documentation link', async () => {
  renderGuide('/docs')
  const main = await screen.findByRole('main')
  expect(
    within(main).queryByRole('link', { name: 'Official documentation' })
  ).not.toBeInTheDocument()
})

test('the quick start links directly to registration and login when registration is enabled', async () => {
  renderGuide('/docs', i18next, { register_enabled: true })

  const guide = within(
    await screen.findByRole('region', { name: 'Quick start' })
  )
  expect(guide.getByRole('link', { name: 'Sign up' })).toHaveAttribute(
    'href',
    '/sign-up'
  )
  expect(guide.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
    'href',
    '/sign-in'
  )
})

test.each([{ register_enabled: false }, { self_use_mode_enabled: true }])(
  'the quick start keeps login but hides registration under %j',
  async (status) => {
    renderGuide('/docs', i18next, status)

    const guide = within(
      await screen.findByRole('region', { name: 'Quick start' })
    )
    expect(
      guide.queryByRole('link', { name: 'Sign up' })
    ).not.toBeInTheDocument()
    expect(guide.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/sign-in'
    )
  }
)

test('keyboard users can expand the mobile table of contents and open a chapter', async () => {
  const router = renderGuide('/docs')
  const user = userEvent.setup()
  const toggle = await screen.findByRole('button', { name: 'On this page' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')

  toggle.focus()
  await user.keyboard('{Enter}')
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const panel = document.querySelector<HTMLElement>(
    `[id=${JSON.stringify(toggle.getAttribute('aria-controls'))}]`
  )
  if (!panel) throw new Error('No directory panel controlled by toggle')
  const protocols = within(panel).getByRole('link', {
    name: 'Protocol reference',
  })
  expect(protocols).toHaveAttribute('href', '/docs#protocols')
  protocols.focus()
  await user.keyboard('{Enter}')

  expect(router.state.location.hash).toBe('protocols')
  expect(protocols).toHaveAttribute('aria-current', 'page')
})

test('a shared chapter URL selects the matching heading in the guide', async () => {
  renderGuide('/docs#faq')
  expect(await screen.findByRole('heading', { name: 'FAQ' })).toHaveAttribute(
    'id',
    'faq'
  )
  const directory = screen.getByRole('navigation', { name: 'On this page' })
  expect(within(directory).getByRole('link', { name: 'FAQ' })).toHaveAttribute(
    'aria-current',
    'page'
  )
  expect(
    within(directory).getByRole('link', { name: 'Quick start' })
  ).not.toHaveAttribute('aria-current')
})

test('switching languages updates the guide while keeping protocol literals unchanged', async () => {
  const i18n = createInstance()
  await i18n.init({ lng: 'en', fallbackLng: 'en', resources: { en, zhCN: zh } })
  renderGuide('/docs', i18n)
  const user = userEvent.setup()

  await user.click(
    await screen.findByRole('button', { name: 'Change language' })
  )
  await user.click(await screen.findByRole('menuitem', { name: '简体中文' }))

  const main = screen.getByRole('main')
  expect(within(main).getByRole('heading', { level: 1 })).toHaveAccessibleName(
    '接入你的第一个 Agent'
  )
  expect(within(main).getByRole('button', { name: '本页目录' })).toBeVisible()
  const protocols = within(main).getByRole('region', {
    name: zh.translation['Protocol reference'],
  })
  expect(within(protocols).getByText('wire_api = "responses"')).toBeVisible()
  expect(
    within(main).getByRole('heading', {
      level: 3,
      name: zh.translation['Redeem wallet credits'],
    })
  ).toBeVisible()
  expect(
    within(main).queryByRole('heading', { name: 'Redeem wallet credits' })
  ).not.toBeInTheDocument()
})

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
  createRootRoute,
  createRouter,
  createMemoryHistory,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'

import { PublicLayout } from '@/components/layout/components/public-layout'
import { STATUS_QUERY_KEY, type StatusData } from '@/lib/status-query'

import { Hero } from '../components/sections/hero'

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
})

function renderHome(status: StatusData) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  })
  client.setQueryData(STATUS_QUERY_KEY, status)
  client.setQueryData(['notice'], {})
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <PublicLayout>
          <Hero />
        </PublicLayout>
      ),
    }),
    history: createMemoryHistory(),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}

test.each([undefined, 'https://docs.newapi.pro'])(
  'home and top navigation open the built-in guide in a new tab with the default docs setting %s',
  async (docs_link) => {
    renderHome({ docs_link })

    const main = await screen.findByRole('main')
    const top = screen.getByRole('banner')
    for (const area of [main, top]) {
      const link = within(area).getByRole('link', { name: 'Docs' })
      expect(link).toHaveAttribute('href', '/docs')
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    }
    expect(within(top).getByRole('link', { name: 'Home' })).not.toHaveAttribute(
      'target',
      '_blank'
    )
  }
)

test('opening the mobile navigation exposes a docs link that opens a new tab', async () => {
  renderHome({})
  const user = userEvent.setup()
  await user.click(
    await screen.findByRole('button', { name: 'Toggle navigation menu' })
  )

  const mobileDocs = screen
    .getAllByRole('link', { name: 'Docs' })
    .filter((link) => !link.closest('header, main'))
  expect(mobileDocs).toHaveLength(1)
  expect(mobileDocs[0]).toHaveAttribute('href', '/docs')
  expect(mobileDocs[0]).toHaveAttribute('target', '_blank')
  expect(mobileDocs[0]).toHaveAttribute('rel', 'noopener noreferrer')
})

test('both documentation links keep the configured external URL', async () => {
  const docs_link = 'https://help.example.com/gateway/start?lang=en#setup'
  renderHome({ docs_link })

  const main = await screen.findByRole('main')
  const top = screen.getByRole('banner')
  for (const area of [main, top]) {
    const link = within(area).getByRole('link', { name: 'Docs' })
    expect(link).toHaveAttribute('href', docs_link)
    expect(link).toHaveAttribute('target', '_blank')
  }
})

test('disabling the top navigation module leaves the home docs link available', async () => {
  renderHome({ HeaderNavModules: '{"docs":false}' })

  const main = await screen.findByRole('main')
  expect(within(main).getByRole('link', { name: 'Docs' })).toHaveAttribute(
    'href',
    '/docs'
  )
  expect(
    within(screen.getByRole('banner')).queryByRole('link', { name: 'Docs' })
  ).not.toBeInTheDocument()
})

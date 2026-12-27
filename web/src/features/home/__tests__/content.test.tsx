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
import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import { api } from '@/lib/api'
import { createAppQueryClient } from '@/lib/query-client'

import { homePageContentQueryOptions } from '../api'
import { useHomePageContent } from '../hooks'

const client = createAppQueryClient()

afterEach(() => {
  cleanup()
  client.clear()
  onlineManager.setOnline(true)
  vi.unstubAllGlobals()
  localStorage.removeItem('home_page_content')
})

function renderContent() {
  return renderHook(useHomePageContent, {
    wrapper: (props) => (
      <QueryClientProvider client={client}>
        {props.children}
      </QueryClientProvider>
    ),
  }).result
}

test.each(['', 'https://example.com/', '# Welcome'])(
  'uses prefetched content %j immediately without a second request',
  async (content) => {
    localStorage.setItem('home_page_content', 'old page')
    const request = vi
      .spyOn(api, 'get')
      .mockResolvedValue({ data: { success: true, data: content } })
    await client.prefetchQuery(homePageContentQueryOptions)
    const result = renderContent()
    expect(result.current).toEqual({
      content,
      isLoaded: true,
      isUrl: content === 'https://example.com/',
    })
    expect(request).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('home_page_content')).toBe(content || null)
  }
)

test('uses the last custom home page when the request fails', async () => {
  onlineManager.setOnline(false)
  localStorage.setItem('home_page_content', '# Welcome')
  vi.spyOn(api, 'get').mockRejectedValue(new Error('offline'))
  const result = renderContent()
  await waitFor(() => expect(result.current.isLoaded).toBe(true))
  expect(result.current.content).toBe('# Welcome')
})

test.each([true, false])(
  'finishes loading without browser storage when request success is %s',
  async (success) => {
    vi.stubGlobal('localStorage', undefined)
    const request = vi.spyOn(api, 'get')
    if (success) {
      request.mockResolvedValue({ data: { success, data: '# Welcome' } })
    } else request.mockRejectedValue(new Error('offline'))
    const result = renderContent()
    await waitFor(() => expect(result.current.isLoaded).toBe(true))
    expect(result.current.content).toBe(success ? '# Welcome' : '')
  }
)

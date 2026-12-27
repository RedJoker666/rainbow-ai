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
import { queryOptions } from '@tanstack/react-query'
import i18next from 'i18next'

import { api } from '@/lib/api'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'

import type { HomePageContentResponse } from './types'

// ============================================================================
// Home Page APIs
// ============================================================================

/**
 * Get custom home page content
 * Returns Markdown/HTML content or iframe URL
 */
export async function getHomePageContent(): Promise<HomePageContentResponse> {
  // See getNotice in @/lib/api: the global `Cache-Control: no-store` is dropped
  // so the browser can hold an ETag and revalidate, letting the server answer
  // 304 when revalidating the public page.
  const res = await api.get('/api/home_page_content', {
    headers: { 'Cache-Control': null },
  })
  return res.data
}

const STORAGE_KEY = 'home_page_content'

export const homePageContentQueryOptions = queryOptions({
  queryKey: ['home-page-content'],
  // Let the request reach its local fallback even when the browser is offline.
  networkMode: 'offlineFirst',
  queryFn: async (): Promise<string> => {
    let content: string
    try {
      const response = requireServerSuccess(await getHomePageContent())
      content = response.data || ''
    } catch (error) {
      // A custom homepage is optional. Keep the public page usable on errors.
      handleServerError(error, i18next.t('Failed to load home page content'))
      try {
        return localStorage.getItem(STORAGE_KEY) || ''
      } catch {
        return ''
      }
    }

    try {
      if (content) localStorage.setItem(STORAGE_KEY, content)
      else localStorage.removeItem(STORAGE_KEY)
    } catch {
      // Storage may be disabled or full. The network response is still valid.
    }
    return content
  },
  // Reuse a completed startup prefetch on mount, including an empty response.
  staleTime: 10_000,
})

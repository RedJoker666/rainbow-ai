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
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'

import { useStatus } from '@/hooks/use-status'
import { api } from '@/lib/api'

import { useUpdateOption } from '../use-update-option'

const shareURL = 'https://qun.qq.com/universal-share/share?ac=1&authKey=test'

test('saving the QQ group share link invalidates the status query', async () => {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })
  vi.spyOn(api, 'put').mockResolvedValue({ data: { success: true } })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const wrapper = (props: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
  )
  const { result, unmount } = renderHook(() => useUpdateOption(), { wrapper })

  await act(async () => {
    await result.current.mutateAsync({
      key: 'general_setting.qq_group_share_url',
      value: shareURL,
    })
  })

  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['status'] })
  unmount()
  client.clear()
})

test('useStatus reads qq_group_share_url from the shared status cache', () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(['status'], { qq_group_share_url: shareURL })
  const wrapper = (props: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
  )
  const { result, unmount } = renderHook(() => useStatus(), { wrapper })

  expect(result.current.status?.qq_group_share_url).toBe(shareURL)
  unmount()
  client.clear()
})

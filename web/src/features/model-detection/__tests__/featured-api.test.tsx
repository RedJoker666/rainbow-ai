import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/http-client'
import { ROLE } from '@/lib/roles'
import { getServerErrorStatus } from '@/lib/server-error-message'
import { Route } from '@/routes/_authenticated/model-detection/index'
import { useAuthStore, type AuthBundle } from '@/stores/auth-store'

import {
  prefetchFeaturedGallery,
  useFeaturedContent,
  useFeaturedCover,
  useFeaturedGallery,
  useFeaturedPreview,
  useFeaturedScope,
  useLayoutFeatured,
  useManagedFeaturedGallery,
  usePublishFeatured,
  useUpdateFeatured,
} from '../featured-api'
import { getDetectionHistory, historyKey } from '../history-api'

const endpoint = '/api/user/model-detection/featured'
const manage = '/api/option/model-detection/featured'
const roundID = 'c'.repeat(32)
const item = {
  id: 'a'.repeat(32),
  title: 'Sunset',
  model: 'model-a',
  group: 'GPT-PRO 企业组',
  format: 'html',
  has_cover: true,
} as const
const gallery = { items: [item], default_id: item.id }
const empty = { items: [], default_id: '' }
const artwork = { format: 'html', content: '<canvas></canvas>' }
const managed = {
  ...gallery,
  items: [{ ...item, published: true, can_publish: false }],
  revision: 6,
}
const preview = {
  ...artwork,
  revision: 6,
  version: 'preview-version',
  group: item.group,
  model: item.model,
  title: item.title,
}
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const cover = new Blob([Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0))], {
  type: 'image/png',
})
const bundle: AuthBundle = {
  access_token: 'test-bearer',
  access_expires_at: 9999999999,
  token_type: 'Bearer',
  user: { id: 7, username: 'reader', role: ROLE.USER },
  session: {
    sid: 'test-session',
    current: true,
    login_method: 'password',
    ip: '',
    user_agent: '',
    created_at: 1,
    last_active_at: 1,
    expires_at: 9999999999,
  },
}

let client: QueryClient

function wrapper(props: { children: ReactNode }) {
  return (
    <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
  )
}

function success(data: unknown) {
  return { data: { success: true, data } }
}

function contentResponse(data: unknown, etag: string, status = 200): never {
  return {
    status,
    data: status === 304 ? '' : { success: true, data },
    headers: { etag },
  } as never
}

function ifNoneMatch(headers: unknown): string | undefined {
  if (!headers || typeof headers !== 'object') return
  const value = (headers as Record<string, unknown>)['If-None-Match']
  return typeof value === 'string' ? value : undefined
}

function signInAdmin(id = 7) {
  useAuthStore.getState().auth.setBundle({
    ...bundle,
    user: { id, username: 'editor', role: ROLE.ADMIN },
    session: { ...bundle.session, sid: `editor-session-${id}` },
  })
}

function pendingResponse() {
  let resolve!: (value: ReturnType<typeof success>) => void
  const promise = new Promise<ReturnType<typeof success>>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

beforeEach(() => {
  client = new QueryClient()
  useAuthStore.getState().auth.setBundle(bundle)
})

afterEach(() => {
  cleanup()
  client.clear()
  focusManager.setFocused(undefined)
  vi.useRealTimers()
  useAuthStore.getState().auth.reset()
})

it('waits for an active signed-in viewer, then accepts an empty gallery', async () => {
  useAuthStore.getState().auth.reset()
  useAuthStore.getState().auth.setUser(bundle.user)
  const get = vi.spyOn(api, 'get').mockResolvedValue(success(empty))
  const view = renderHook((active) => useFeaturedGallery(active), {
    initialProps: true,
    wrapper,
  })
  view.rerender(false)
  act(() => useAuthStore.getState().auth.setBundle(bundle))
  expect(get).not.toHaveBeenCalled()
  view.rerender(true)
  await waitFor(() => expect(view.result.current.data).toEqual(empty))
  expect(get).toHaveBeenCalledWith(
    endpoint,
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  )
})

it('shares one route prefetch with a dashboard mounting during or just after it', async () => {
  const pending = pendingResponse()
  const get = vi.spyOn(api, 'get').mockReturnValue(pending.promise)
  void prefetchFeaturedGallery(client)
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1))

  const during = renderHook(() => useFeaturedGallery(true), { wrapper })
  await act(async () => {
    pending.resolve(success(gallery))
    await pending.promise
  })
  await waitFor(() => expect(during.result.current.data).toEqual(gallery))
  expect(get).toHaveBeenCalledTimes(1)
  during.unmount()

  client.clear()
  get.mockResolvedValueOnce(success({ items: [], default_id: '' }))
  await prefetchFeaturedGallery(client)
  const after = renderHook(() => useFeaturedGallery(true), { wrapper })
  await waitFor(() =>
    expect(after.result.current.data).toEqual({ items: [], default_id: '' })
  )
  expect(get).toHaveBeenCalledTimes(2)
})

it('prefetches only after sign-in when the router actually enters the all-detections tab', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue(success(gallery))
  const beforeLoad = Route.options.beforeLoad
  if (!beforeLoad) throw new Error('Missing model detection route guard')
  expect(Route.options.preload).toBe(false)

  useAuthStore.getState().auth.reset()
  void prefetchFeaturedGallery(client)
  expect(get).not.toHaveBeenCalled()

  useAuthStore.getState().auth.setBundle(bundle)
  const load = (tab: 'all' | 'drawing' | undefined, preload: boolean) =>
    beforeLoad({
      abortController: new AbortController(),
      preload,
      search: tab ? { tab } : {},
      context: { queryClient: client },
    } as never)

  load('all', true)
  load('drawing', false)
  expect(get).not.toHaveBeenCalled()

  await load('all', false)
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
})

it('rechecks on foreground and while visible, and cancels polling in an inactive tab', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const pending = pendingResponse()
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValueOnce(success(gallery))
    .mockResolvedValueOnce(success(empty))
    .mockReturnValueOnce(pending.promise)
  const view = renderHook((active) => useFeaturedGallery(active), {
    initialProps: true,
    wrapper,
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000)
  })
  expect(get).toHaveBeenCalledTimes(2)
  await act(async () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })
  expect(get).toHaveBeenCalledTimes(3)
  view.rerender(false)
  expect(get.mock.calls[2][1]?.signal?.aborted).toBe(true)
  await act(async () => {
    pending.resolve(success(gallery))
    await vi.advanceTimersByTimeAsync(30_000)
  })
  expect(get).toHaveBeenCalledTimes(3)
  expect(view.result.current.data).toEqual(empty)
})

it('caches only presentation fields in server order, without credentials in the keys', async () => {
  const second = { ...item, id: 'b'.repeat(32), title: '🌄'.repeat(80) }
  vi.spyOn(api, 'get').mockResolvedValue(
    success({
      items: [{ ...item, prompt: 'private' }, second],
      default_id: second.id,
      revision: 5,
    })
  )
  const { result } = renderHook(() => useFeaturedGallery(true), { wrapper })
  await waitFor(() =>
    expect(result.current.data).toEqual({
      items: [item, second],
      default_id: second.id,
    })
  )
  const cache = JSON.stringify(client.getQueriesData({}))
  expect(cache).not.toContain(bundle.session.sid)
  expect(cache).not.toContain(bundle.access_token)
  expect(cache).not.toContain('private')
})

it.each([
  { ...gallery, default_id: 'b'.repeat(32) },
  { ...gallery, items: [item, item] },
  { ...gallery, items: [{ ...item, title: '🌄'.repeat(81) }] },
  { ...gallery, items: [{ ...item, format: 'svg' }] },
  { ...gallery, items: [{ ...item, has_cover: 'true' }] },
  { items: [{ ...item, id: '../history' }], default_id: '../history' },
])(
  'rejects an invalid list or default instead of rendering it (#%#)',
  async (payload) => {
    vi.spyOn(api, 'get').mockResolvedValue(success(payload))
    const { result } = renderHook(() => useFeaturedGallery(true), { wrapper })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.data).toBeUndefined()
  }
)

it('fetches PNG and content independently of private artwork with the same ID', async () => {
  const privateKey = [...historyKey, 'artwork', item.id]
  client.setQueryData(privateKey, 'unrelated private artwork')
  const get = vi
    .spyOn(api, 'get')
    .mockImplementation(async (url) =>
      url.endsWith('/cover')
        ? { data: cover }
        : success({ ...artwork, reply: 'private' })
    )
  const { result } = renderHook(
    () => ({
      cover: useFeaturedCover(item.id, true),
      content: useFeaturedContent(item.id, true),
    }),
    { wrapper }
  )
  await waitFor(() => expect(result.current.cover.data).toBe(cover))
  expect(result.current.content.data).toEqual(artwork)
  expect(get).toHaveBeenCalledWith(
    `${endpoint}/${item.id}/cover`,
    expect.objectContaining({ responseType: 'blob' })
  )
  expect(get).toHaveBeenCalledWith(
    `${endpoint}/${item.id}/content`,
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  )
  expect(client.getQueriesData({ queryKey: historyKey })).toEqual([
    [privateKey, 'unrelated private artwork'],
  ])
})

it('cancels old selections and hidden previews even if the transport resolves later', async () => {
  const first = pendingResponse()
  const next = pendingResponse()
  const get = vi
    .spyOn(api, 'get')
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(next.promise)
    .mockResolvedValue(success({ format: 'png', content: png }))
  const view = renderHook(
    ({ id, enabled }) => useFeaturedContent(id, enabled),
    {
      wrapper,
      initialProps: { id: String(item.id), enabled: true },
    }
  )
  const id = 'b'.repeat(32)
  view.rerender({ id, enabled: true })
  expect(get.mock.calls[0][1]?.signal?.aborted).toBe(true)
  view.rerender({ id, enabled: false })
  expect(get.mock.calls[1][1]?.signal?.aborted).toBe(true)
  await act(async () => {
    first.resolve(success(artwork))
    next.resolve(success(artwork))
    await Promise.all([first.promise, next.promise])
  })
  expect(view.result.current.data).toBeUndefined()
  view.rerender({ id, enabled: true })
  await waitFor(() =>
    expect(view.result.current.data).toEqual({ format: 'png', content: png })
  )
})

it('revalidates content on every mount and reuses only a paired 304 body', async () => {
  const etag = '"content-v1"'
  const requests: Array<string | undefined> = []
  vi.spyOn(api, 'get').mockImplementation(async (_url, config) => {
    const sent = ifNoneMatch(config?.headers)
    requests.push(sent)
    return sent === etag
      ? contentResponse(undefined, etag, 304)
      : contentResponse(artwork, etag)
  })

  const card = renderHook(() => useFeaturedContent(item.id, true), { wrapper })
  await waitFor(() => expect(card.result.current.data).toEqual(artwork))
  card.unmount()
  const viewer = renderHook(() => useFeaturedContent(item.id, true), {
    wrapper,
  })
  await waitFor(() => expect(viewer.result.current.data).toEqual(artwork))

  expect(requests).toEqual([undefined, etag])
})

it('retries a 304 without its retained body once and rejects a repeated 304', async () => {
  const etag = '"content-v1"'
  const get = vi
    .spyOn(api, 'get')
    .mockReturnValueOnce(contentResponse(undefined, etag, 304))
    .mockResolvedValueOnce(contentResponse(artwork, etag))
  const first = renderHook(() => useFeaturedContent(item.id, true), { wrapper })
  await waitFor(() => expect(first.result.current.data).toEqual(artwork))
  expect(get).toHaveBeenCalledTimes(2)

  first.unmount()
  const freshID = 'b'.repeat(32)
  get
    .mockResolvedValueOnce(contentResponse(undefined, etag, 304))
    .mockResolvedValueOnce(contentResponse(undefined, etag, 304))
  const second = renderHook(() => useFeaturedContent(freshID, true), {
    wrapper,
  })
  await waitFor(() => expect(second.result.current.isError).toBe(true))
  expect(get).toHaveBeenCalledTimes(4)
})

it('accepts a changed 200 from an older server and sends its new ETag next time', async () => {
  const firstTag = '"content-v1"'
  const secondTag = '"content-v2"'
  const updated = { format: 'html', content: '<main>Updated</main>' } as const
  const requests: Array<string | undefined> = []
  vi.spyOn(api, 'get').mockImplementation(async (_url, config) => {
    const sent = ifNoneMatch(config?.headers)
    requests.push(sent)
    if (sent === secondTag) return contentResponse(undefined, secondTag, 304)
    if (sent === firstTag) return contentResponse(updated, secondTag)
    return contentResponse(artwork, firstTag)
  })

  for (const expected of [artwork, updated, updated]) {
    const view = renderHook(() => useFeaturedContent(item.id, true), {
      wrapper,
    })
    await waitFor(() => expect(view.result.current.data).toEqual(expected))
    view.unmount()
  }
  expect(requests).toEqual([undefined, firstTag, secondTag])
})

it('drops expired and least-recently-used content copies before conditional requests', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const now = Date.now()
  const requests: Array<[string, string | undefined]> = []
  vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
    const id = url.split('/').at(-2) ?? ''
    const sent = ifNoneMatch(config?.headers)
    requests.push([id, sent])
    const etag = `"${id}"`
    return sent === etag
      ? contentResponse(undefined, etag, 304)
      : contentResponse({ format: 'html', content: `<main>${id}</main>` }, etag)
  })
  const open = async (id: string) => {
    const view = renderHook(() => useFeaturedContent(id, true), { wrapper })
    await waitFor(() => expect(view.result.current.isSuccess).toBe(true))
    view.unmount()
  }

  await open(item.id)
  vi.setSystemTime(now + 30_001)
  await open(item.id)
  expect(requests.at(-1)).toEqual([item.id, undefined])

  vi.setSystemTime(now + 31_000)
  const ids = ['b', 'c', 'd', 'e'].map((character) => character.repeat(32))
  for (const id of ids) await open(id)
  await open(ids[1])
  expect(requests.at(-1)).toEqual([ids[1], `"${ids[1]}"`])
  await open(ids[0])
  expect(requests.at(-1)).toEqual([ids[0], undefined])
})

it('checks availability again on viewer mount and clears previously cached bytes on 404', async () => {
  const etag = '"content-v1"'
  const requests: Array<string | undefined> = []
  let denied = false
  vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
    if (url.endsWith('/cover')) return { data: cover }
    const sent = ifNoneMatch(config?.headers)
    requests.push(sent)
    if (denied) throw { response: { status: 404 } }
    return sent === etag
      ? contentResponse(undefined, etag, 304)
      : contentResponse(artwork, etag)
  })
  const preview = renderHook(() => useFeaturedContent(item.id, true), {
    wrapper,
  })
  const image = renderHook(() => useFeaturedCover(item.id, true), { wrapper })
  await waitFor(() => expect(preview.result.current.data).toEqual(artwork))
  await waitFor(() => expect(image.result.current.data).toBe(cover))
  denied = true
  const viewer = renderHook(() => useFeaturedContent(item.id, true), {
    wrapper,
  })
  await waitFor(() => expect(viewer.result.current.isError).toBe(true))
  expect(preview.result.current.data).toBeUndefined()
  expect(image.result.current.data).toBeUndefined()

  preview.unmount()
  viewer.unmount()
  image.unmount()
  denied = false
  const reopened = renderHook(() => useFeaturedContent(item.id, true), {
    wrapper,
  })
  await waitFor(() => expect(reopened.result.current.data).toEqual(artwork))
  expect(requests).toEqual([undefined, etag, undefined])
})

it.each(['unpublish', 401, 403])(
  'purges the old preview and validator when a gallery refresh reports %s',
  async (change) => {
    const etag = '"content-v1"'
    const contentRequests: Array<string | undefined> = []
    const requestedFailure = typeof change === 'number' ? change : 0
    let listResponse: 'gallery' | 'empty' = 'gallery'
    let failure = 0
    vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
      if (url === endpoint) {
        if (failure) throw { response: { status: failure } }
        return success(listResponse === 'empty' ? empty : gallery)
      }
      const sent = ifNoneMatch(config?.headers)
      contentRequests.push(sent)
      return sent === etag
        ? contentResponse(undefined, etag, 304)
        : contentResponse(artwork, etag)
    })
    const { result } = renderHook(
      () => ({
        list: useFeaturedGallery(true),
        content: useFeaturedContent(item.id, true),
      }),
      { wrapper }
    )
    await waitFor(() => expect(result.current.content.data).toEqual(artwork))
    if (change === 'unpublish') {
      listResponse = 'empty'
    } else {
      failure = requestedFailure
    }
    await act(async () => {
      await result.current.list.refetch()
    })
    await waitFor(() => expect(result.current.content.data).toBeUndefined())
    expect(result.current.list.data).toEqual(
      change === 'unpublish' ? empty : undefined
    )
    failure = 0
    listResponse = 'gallery'
    await act(async () => {
      await result.current.content.refetch()
    })
    expect(contentRequests.at(-1)).toBeUndefined()
  }
)

it('keeps content validators on token rotation but clears them on session switch and logout', async () => {
  const etag = '"content-v1"'
  const requests: Array<string | undefined> = []
  vi.spyOn(api, 'get').mockImplementation(async (_url, config) => {
    const sent = ifNoneMatch(config?.headers)
    requests.push(sent)
    return sent === etag
      ? contentResponse(undefined, etag, 304)
      : contentResponse(artwork, etag)
  })
  const open = async () => {
    const view = renderHook(() => useFeaturedContent(item.id, true), {
      wrapper,
    })
    await waitFor(() => expect(view.result.current.data).toEqual(artwork))
    view.unmount()
  }

  await open()
  act(() =>
    useAuthStore.getState().auth.setBundle({
      ...bundle,
      access_token: 'renewed',
      session: { ...bundle.session },
    })
  )
  await open()
  act(() =>
    useAuthStore.getState().auth.setBundle({
      ...bundle,
      session: { ...bundle.session, sid: 'new-session' },
    })
  )
  await open()
  act(() => useAuthStore.getState().auth.reset())
  act(() => useAuthStore.getState().auth.setBundle(bundle))
  await open()

  expect(requests).toEqual([undefined, etag, undefined, undefined])
})

it('keeps the scope on token refresh but purges data on relogin and logout', async () => {
  const pending = pendingResponse()
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValueOnce(success(artwork))
    .mockReturnValue(pending.promise)
  const { result } = renderHook(
    () => ({
      scope: useFeaturedScope(),
      content: useFeaturedContent(item.id, true),
    }),
    { wrapper }
  )
  await waitFor(() => expect(result.current.content.data).toEqual(artwork))
  const initial = result.current.scope
  act(() =>
    useAuthStore.getState().auth.setBundle({
      ...bundle,
      access_token: 'renewed',
      session: { ...bundle.session },
    })
  )
  expect(result.current.scope).toBe(initial)
  expect(get).toHaveBeenCalledTimes(1)
  act(() =>
    useAuthStore.getState().auth.setBundle({
      ...bundle,
      session: { ...bundle.session, sid: 'new-session' },
    })
  )
  expect(result.current.scope).not.toBe(initial)
  expect(result.current.content.data).toBeUndefined()
  act(() => useAuthStore.getState().auth.reset())
  expect(result.current.scope).toBe(0)
  expect(get.mock.calls[1][1]?.signal?.aborted).toBe(true)
  await act(async () => {
    pending.resolve(success(artwork))
    await pending.promise
  })
  await waitFor(() =>
    expect(
      client.getQueriesData({}).every(([, data]) => data === undefined)
    ).toBe(true)
  )
})

it.each([
  { format: 'html', content: ' ' },
  { format: 'gif', content: png },
  { format: 'png', content: `data:image/png;base64,${png}` },
])(
  'rejects malformed $format content instead of exposing it to the viewer',
  async (content) => {
    vi.spyOn(api, 'get').mockResolvedValue(success(content))
    const { result } = renderHook(() => useFeaturedContent(item.id, true), {
      wrapper,
    })
    await waitFor(() => expect(result.current.isError).toBe(true))
  }
)

it('keeps eligibility on drawing history and accepts older rows without it', async () => {
  const row = {
    kind: 'drawing',
    group: item.group,
    model: item.model,
    created_at: 1,
    ended_at: 2,
    execution: 'completed',
    result: '',
    has_report: false,
    has_artwork: true,
  }
  const feature = { eligible: false, featured_id: item.id }
  const items = [
    { ...row, id: roundID, feature },
    { ...row, id: 'd'.repeat(32) },
  ]
  vi.spyOn(api, 'get').mockResolvedValue(success({ items, next: '' }))
  await expect(
    getDetectionHistory('drawing', 'mine', '', '', new AbortController().signal)
  ).resolves.toEqual({ items, next: '' })
})

it('only fetches management data for admins and drops the preview on role loss', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue(success(managed))
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue(success({ ...preview, reply: 'private' }))
  const { result } = renderHook(
    () => ({
      list: useManagedFeaturedGallery(true),
      preview: useFeaturedPreview(roundID, true),
      publish: usePublishFeatured(),
    }),
    { wrapper }
  )
  await act(async () => {
    await expect(
      result.current.publish.mutateAsync({
        round_id: roundID,
        title: 'T',
        revision: 6,
        version: preview.version,
      })
    ).rejects.toThrow()
  })
  expect(get).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
  act(() => signInAdmin())
  await waitFor(() => expect(result.current.preview.data).toEqual(preview))
  expect(result.current.list.data).toEqual(managed)
  expect(get).toHaveBeenCalledWith(
    manage,
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  )
  expect(post).toHaveBeenCalledWith(
    `${manage}/preview`,
    { round_id: roundID },
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  )
  act(() => useAuthStore.getState().auth.setUser(bundle.user))
  expect(result.current.preview.data).toBeUndefined()
  expect(result.current.list.data).toBeUndefined()
  await waitFor(() =>
    expect(JSON.stringify(client.getQueriesData({}))).not.toContain(
      preview.version
    )
  )
})

it('rejects a managed default pointing at a withdrawn item', async () => {
  signInAdmin()
  vi.spyOn(api, 'get').mockResolvedValue(
    success({ ...managed, items: [{ ...managed.items[0], published: false }] })
  )
  const { result } = renderHook(() => useManagedFeaturedGallery(true), {
    wrapper,
  })
  await waitFor(() => expect(result.current.isError).toBe(true))
})

it('stops showing a withdrawn item even when no list is currently observing it', async () => {
  signInAdmin()
  vi.spyOn(api, 'get').mockResolvedValue(success(artwork))
  vi.spyOn(api, 'put').mockResolvedValue(success(null))
  const { result } = renderHook(
    () => ({
      content: useFeaturedContent(item.id, true),
      update: useUpdateFeatured(),
    }),
    { wrapper }
  )
  await waitFor(() => expect(result.current.content.data).toEqual(artwork))
  await act(async () => {
    await result.current.update.mutateAsync({
      id: item.id,
      revision: 6,
      published: false,
    })
  })
  await waitFor(() => expect(result.current.content.data).toBeUndefined())
  expect(getServerErrorStatus(result.current.content.error)).toBe(404)
})

it('clears the current admin preview on denial without revoking published reads', async () => {
  signInAdmin()
  vi.spyOn(api, 'get').mockResolvedValue(success(gallery))
  vi.spyOn(api, 'post')
    .mockResolvedValueOnce(success(preview))
    .mockRejectedValueOnce({ response: { status: 403 } })
  const { result } = renderHook(
    () => ({
      list: useFeaturedGallery(true),
      preview: useFeaturedPreview(roundID, true),
      publish: usePublishFeatured(),
    }),
    { wrapper }
  )
  await waitFor(() => expect(result.current.preview.data).toEqual(preview))
  await act(async () => {
    await expect(
      result.current.publish.mutateAsync({
        round_id: roundID,
        revision: 6,
        title: item.title,
        version: preview.version,
      })
    ).rejects.toMatchObject({ response: { status: 403 } })
  })
  await waitFor(() => expect(result.current.preview.data).toBeUndefined())
  expect(result.current.list.data).toEqual(gallery)
})

it('publishes the confirmed version and refreshes both lists and drawing history, not private detail or preview', async () => {
  signInAdmin()
  const get = vi
    .spyOn(api, 'get')
    .mockImplementation(async (url) =>
      success(url === endpoint ? empty : { ...empty, revision: 6 })
    )
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValueOnce(success(preview))
    .mockResolvedValueOnce(success(null))
  const drawing = [...historyKey, 'list', 'drawing', 'mine', '']
  const detail = [...historyKey, 'detail', roundID]
  client.setQueryData(drawing, 'drawing list')
  client.setQueryData(detail, 'private detail')
  const { result } = renderHook(
    () => ({
      list: useFeaturedGallery(true),
      managed: useManagedFeaturedGallery(true),
      preview: useFeaturedPreview(roundID, true),
      publish: usePublishFeatured(),
    }),
    { wrapper }
  )
  await waitFor(() => expect(result.current.preview.data).toEqual(preview))
  const input = {
    round_id: roundID,
    revision: 6,
    version: preview.version,
    title: item.title,
    cover: png,
  }
  get.mockImplementation(async (url) =>
    success(url === endpoint ? gallery : { ...managed, revision: 7 })
  )
  await act(async () => {
    await result.current.publish.mutateAsync(input)
  })
  await waitFor(() => expect(result.current.managed.data?.revision).toBe(7))
  expect(result.current.list.data).toEqual(gallery)
  expect(post).toHaveBeenLastCalledWith(
    manage,
    input,
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  )
  expect(post).toHaveBeenCalledTimes(2)
  expect(client.getQueryState(drawing)?.isInvalidated).toBe(true)
  expect(client.getQueryState(detail)?.isInvalidated).toBe(false)
})

it('cancels and discards an in-flight list refresh when an admin save commits', async () => {
  signInAdmin()
  const stale = pendingResponse()
  const saved = {
    ...gallery,
    items: [{ ...item, title: 'Saved' }],
  }
  let reads = 0
  const get = vi.spyOn(api, 'get').mockImplementation(async () => {
    reads++
    if (reads === 2) return stale.promise
    return success(reads === 1 ? gallery : saved)
  })
  const put = vi.spyOn(api, 'put').mockResolvedValue(success(null) as never)
  const { result } = renderHook(
    () => ({
      list: useFeaturedGallery(true),
      update: useUpdateFeatured(),
    }),
    { wrapper }
  )
  await waitFor(() => expect(result.current.list.data).toEqual(gallery))
  const refresh = result.current.list.refetch()
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  const staleSignal = get.mock.calls[1][1]?.signal

  await act(async () => {
    await result.current.update.mutateAsync({
      id: item.id,
      revision: 6,
      title: 'Saved',
    })
  })
  expect(staleSignal?.aborted).toBe(true)
  await waitFor(() => expect(result.current.list.data).toEqual(saved))
  expect(put).toHaveBeenCalledTimes(1)

  await act(async () => {
    stale.resolve(success(empty))
    await refresh
  })
  expect(result.current.list.data).toEqual(saved)
})

it('sends only editable fields on update and preserves conflict and business failures', async () => {
  signInAdmin()
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValueOnce(success(null))
    .mockRejectedValueOnce({ response: { status: 409 } })
    .mockResolvedValueOnce({
      data: { success: false, message: 'Not eligible' },
    })
  const { result } = renderHook(
    () => ({ update: useUpdateFeatured(), layout: useLayoutFeatured() }),
    { wrapper }
  )
  const layout = { revision: 7, ids: [item.id], default_id: item.id }
  await act(async () => {
    await result.current.update.mutateAsync({
      id: item.id,
      revision: 6,
      title: '  Sunset  ',
      published: false,
    })
    const conflict = await result.current.layout
      .mutateAsync(layout)
      .catch((error: unknown) => error)
    expect(getServerErrorStatus(conflict)).toBe(409)
    await expect(
      result.current.update.mutateAsync({
        id: item.id,
        revision: 7,
        published: true,
      })
    ).rejects.toThrow('Not eligible')
  })
  expect(put).toHaveBeenNthCalledWith(
    1,
    `${manage}/${item.id}`,
    { revision: 6, title: item.title, published: false },
    expect.anything()
  )
  expect(put).toHaveBeenNthCalledWith(
    2,
    `${manage}/layout`,
    layout,
    expect.anything()
  )
})

it('does not report a late save as successful or refresh the next account', async () => {
  signInAdmin()
  const pending = pendingResponse()
  const put = vi.spyOn(api, 'put').mockReturnValue(pending.promise)
  const { result } = renderHook(() => useUpdateFeatured(), { wrapper })
  const save = result.current.mutateAsync({
    id: item.id,
    revision: 6,
    published: false,
  })
  await waitFor(() => expect(put).toHaveBeenCalledOnce())
  act(() => signInAdmin(9))
  expect(put.mock.calls[0][2]?.signal?.aborted).toBe(true)
  const drawing = [...historyKey, 'list', 'drawing', 'mine', '']
  client.setQueryData(drawing, 'next account')
  await act(async () => {
    pending.resolve(success(null))
    await expect(save).rejects.toMatchObject({ name: 'AbortError' })
  })
  expect(client.getQueryState(drawing)?.isInvalidated).toBe(false)
})

it('does not complete a save into another session during its list refresh', async () => {
  signInAdmin()
  const pending = pendingResponse()
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValueOnce(success(managed))
    .mockReturnValueOnce(pending.promise)
  vi.spyOn(api, 'put').mockResolvedValue(success(null))
  const { result } = renderHook(
    () => ({
      list: useManagedFeaturedGallery(true),
      update: useUpdateFeatured(),
    }),
    { wrapper }
  )
  await waitFor(() => expect(result.current.list.data).toEqual(managed))
  const save = result.current.update.mutateAsync({
    id: item.id,
    revision: 6,
    title: 'New',
  })
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  await act(async () => {
    useAuthStore.getState().auth.reset()
    pending.resolve(success(managed))
    await expect(save).rejects.toMatchObject({ name: 'AbortError' })
  })
  expect(result.current.list.data).toBeUndefined()
})

it('never submits a publish with source overrides, unsupported cover or invalid title', async () => {
  signInAdmin()
  const post = vi.spyOn(api, 'post')
  const { result } = renderHook(() => usePublishFeatured(), { wrapper })
  const input = {
    round_id: roundID,
    revision: 6,
    title: item.title,
    version: preview.version,
  }
  await act(async () => {
    for (const extra of [
      { model: 'override' },
      { content: 'untrusted' },
      { title: '  ' },
      { cover: `data:image/png;base64,${png}` },
    ]) {
      await expect(
        result.current.mutateAsync({ ...input, ...extra })
      ).rejects.toThrow()
    }
  })
  expect(post).not.toHaveBeenCalled()
})

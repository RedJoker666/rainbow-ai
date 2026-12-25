import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/http-client'
import { ROLE } from '@/lib/roles'
import { createServerError } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import type { FeaturedItem } from '../featured-api'
import { StaticCover } from '../featured-carousel'
import { FeaturedGallery } from '../featured-gallery'

const endpoint = '/api/user/model-detection/featured'
const dawn: FeaturedItem = {
  id: 'a'.repeat(32),
  title: 'Dawn',
  model: 'model-a',
  group: 'GPT-PRO 企业组',
  format: 'html',
  has_cover: true,
}
const tide = { ...dawn, id: 'b'.repeat(32), title: 'Tide', model: 'model-b' }
const orbit = { ...dawn, id: 'c'.repeat(32), title: 'Orbit', group: 'studio' }
const cards = [dawn, tide, orbit]
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const cover = new Blob([Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0))], {
  type: 'image/png',
})
let client: QueryClient
beforeEach(() => {
  client = new QueryClient()
  useAuthStore.getState().auth.setBundle({
    access_token: 'test',
    access_expires_at: 9999999999,
    token_type: 'Bearer',
    user: { id: 1, username: 'reader', role: ROLE.USER },
    session: {
      sid: 'reader-session',
      current: true,
      login_method: 'password',
      ip: '',
      user_agent: '',
      created_at: 1,
      last_active_at: 1,
      expires_at: 9999999999,
    },
  })
  vi.stubGlobal('IntersectionObserver', undefined)
  let nextUrl = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(
    () => `blob:cover-${++nextUrl}`
  )
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()

  client.clear()
  useAuthStore.getState().auth.reset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen')
  Reflect.deleteProperty(document, 'fullscreenElement')
  Reflect.deleteProperty(document, 'exitFullscreen')
})

function success(data: unknown) {
  return { data: { success: true, data } }
}

function serve(items = cards, selected = tide) {
  const list = { items, default_id: selected.id }
  const get = vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path === endpoint) return success(list)
    const item = list.items.find(({ id }) =>
      path.startsWith(`${endpoint}/${id}/`)
    )
    if (!item) throw createServerError({ status: 404 })
    if (path.endsWith('/cover')) return { data: cover }
    if (path.endsWith('/content')) {
      return success({
        format: item.format,
        content: item.format === 'png' ? png : `<main>${item.title}</main>`,
      })
    }
    throw new Error(`Unexpected request: ${path}`)
  })
  return { get, list }
}

function mount(active = true) {
  const gallery = (enabled: boolean) => (
    <QueryClientProvider client={client}>
      <FeaturedGallery active={enabled} />
    </QueryClientProvider>
  )
  const view = render(gallery(active))
  return {
    ...view,
    setActive: (enabled: boolean) => view.rerender(gallery(enabled)),
  }
}

function current() {
  return screen.getByRole('button', { current: true })
}

it('collapses the loading region completely when nothing is published', async () => {
  vi.spyOn(api, 'get').mockResolvedValue(success({ items: [], default_id: '' }))
  const { container } = mount()
  expect(screen.getByRole('status')).toHaveTextContent('Loading...')
  await waitFor(() => expect(container).toBeEmptyDOMElement())
})

it('retries a failed list locally and shows a single long title without paging controls', async () => {
  const item = { ...tide, title: '海'.repeat(80), has_cover: false }
  const { get } = serve([item])
  get.mockRejectedValueOnce(new Error('offline'))
  mount()
  const error = await screen.findByRole('alert')
  await userEvent
    .setup()
    .click(within(error).getByRole('button', { name: 'Retry' }))
  await screen.findByRole('button', { current: true })
  expect(screen.queryByRole('button', { name: 'Next' })).toBeNull()
  expect(current()).toHaveAccessibleName(
    new RegExp(`${item.title}.*model-b.*GPT-PRO 企业组`)
  )
  expect(
    within(current()).getByText(item.title, { selector: 'strong' })
  ).toHaveClass('truncate')
  expect(get.mock.calls.some(([path]) => path.endsWith('/cover'))).toBe(false)
})

it('opens the clicked side artwork in the default dialog, enters host fullscreen on request, then restores the same card, focus and position', async () => {
  const user = userEvent.setup()
  const enter = vi.fn(async function (this: HTMLElement) {
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      value: this,
    })
    document.dispatchEvent(new Event('fullscreenchange'))
  })
  const exit = vi.fn(async () => {
    Reflect.deleteProperty(document, 'fullscreenElement')
    document.dispatchEvent(new Event('fullscreenchange'))
  })
  Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
    configurable: true,
    value: enter,
  })
  Object.defineProperty(document, 'exitFullscreen', {
    configurable: true,
    value: exit,
  })
  const { get } = serve()
  const { container } = mount()
  await screen.findByRole('button', { current: true })
  container.scrollTop = 156
  const side = screen.getByRole('button', { name: /Orbit/ })
  await user.click(side)
  const popup = await screen.findByRole('dialog', { name: 'Orbit' })
  const game = await within(popup).findByTitle('Interactive drawing preview')
  expect(document.fullscreenElement).toBeUndefined()
  expect(enter).not.toHaveBeenCalled()
  expect(popup).toHaveClass('h-[80dvh]')
  expect(within(popup).getByTitle('Interactive drawing preview')).toBe(game)
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
  expect(decodeURIComponent(game.getAttribute('src') ?? '')).toContain(
    '<main>Orbit</main>'
  )
  fireEvent.keyDown(game, { key: 'ArrowLeft' })
  expect(side).toHaveAttribute('aria-current', 'true')
  await user.click(
    within(popup).getByRole('button', { name: 'Enter fullscreen' })
  )
  expect(enter).toHaveBeenCalledOnce()
  expect(document.fullscreenElement).toBe(popup)
  await user.click(
    within(popup).getByRole('button', { name: 'Exit fullscreen' })
  )
  expect(exit).toHaveBeenCalledOnce()
  await user.click(
    within(popup).getByRole('button', { name: 'Enter fullscreen' })
  )
  expect(enter).toHaveBeenCalledTimes(2)
  await user.click(within(popup).getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(side).toHaveFocus())
  expect(exit).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(game).not.toBeInTheDocument()
  expect(current()).toBe(side)
  expect(container.scrollTop).toBe(156)
  expect(document.querySelector('iframe')).toBeNull()
  expect(get.mock.calls.every(([path]) => path.startsWith(endpoint))).toBe(true)
})

it('waits for a fresh authorization on Enter and keeps working at viewport size when fullscreen is denied', async () => {
  const user = userEvent.setup()
  const denied = vi.fn().mockRejectedValue(new DOMException('denied'))
  Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
    configurable: true,
    value: denied,
  })
  const { get } = serve()
  mount()
  await screen.findByRole('button', { current: true })
  await waitFor(() =>
    expect(
      get.mock.calls.filter(([path]) => path.endsWith('/cover'))
    ).toHaveLength(3)
  )
  let release!: (value: ReturnType<typeof success>) => void
  get.mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve
    })
  )
  current().focus()
  await user.keyboard('{Enter}')
  const popup = await screen.findByRole('dialog', { name: 'Tide' })
  expect(get.mock.calls.at(-1)?.[0]).toBe(`${endpoint}/${tide.id}/content`)
  expect(document.querySelectorAll('iframe')).toHaveLength(0)
  expect(denied).not.toHaveBeenCalled()
  expect(popup).toHaveClass('h-[80dvh]')
  await user.click(
    within(popup).getByRole('button', { name: 'Enter fullscreen' })
  )
  expect(denied).toHaveBeenCalledOnce()
  expect(popup).toHaveClass('h-dvh', 'max-w-none')
  await act(async () =>
    release(
      success({ format: 'html', content: '<main>Authorized Tide</main>' })
    )
  )
  const game = await within(popup).findByTitle('Interactive drawing preview')
  expect(decodeURIComponent(game.getAttribute('src') ?? '')).toContain(
    'Authorized Tide'
  )
  await user.click(
    within(popup).getByRole('button', { name: 'Exit fullscreen' })
  )
  expect(popup).not.toHaveClass('h-dvh')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(current()).toHaveFocus())
  expect(current()).toHaveAccessibleName(/Tide/)
})

it('shows a host-owned unavailable notice without replaying cached content when opening a withdrawn artwork', async () => {
  const { get } = serve()
  mount()
  await screen.findByRole('button', { current: true })
  await waitFor(() =>
    expect(
      get.mock.calls.filter(([path]) => path.endsWith('/cover'))
    ).toHaveLength(3)
  )
  get.mockRejectedValueOnce({ response: { status: 404 } })
  fireEvent.click(current())
  const popup = await screen.findByRole('dialog')
  expect(await within(popup).findByRole('alert')).toHaveTextContent(
    'This artwork is no longer available.'
  )
  expect(document.querySelectorAll('iframe')).toHaveLength(0)
  expect(within(popup).getByRole('button', { name: 'Close' })).toBeEnabled()
})

it('tears down the interactive frame when its item is removed and returns to the replacement default', async () => {
  const { list } = serve()
  mount()
  await screen.findByRole('button', { current: true })
  fireEvent.click(current())
  const popup = await screen.findByRole('dialog')
  const game = await within(popup).findByTitle('Interactive drawing preview')
  list.items = [orbit, dawn]
  list.default_id = dawn.id
  await act(() => client.refetchQueries({ type: 'active' }))
  expect(await within(popup).findByRole('alert')).toHaveTextContent(
    'This artwork is no longer available.'
  )
  expect(game).not.toBeInTheDocument()
  fireEvent.click(within(popup).getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(current()).toHaveAccessibleName(/Dawn/))
  await waitFor(() => expect(current()).toHaveFocus())
})

it('drops the viewer and all featured bytes after a permission denial instead of opening private details', async () => {
  const { get } = serve()
  mount()
  await screen.findByRole('button', { current: true })
  fireEvent.click(current())
  await screen.findByTitle('Interactive drawing preview')
  get.mockRejectedValue({ response: { status: 403 } })
  await act(() => client.refetchQueries({ type: 'active' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.querySelectorAll('img, iframe')).toHaveLength(0)
  expect(screen.queryByRole('region', { name: 'Featured artwork' })).toBeNull()
  expect(get.mock.calls.every(([path]) => path.startsWith(endpoint))).toBe(true)
})

it('reuses the gallery cover when the same work appears in a detection summary', async () => {
  const { get } = serve([tide])
  mount()
  const tile = await screen.findByRole('button', { name: /Tide/ })
  const image = await within(tile).findByRole('presentation')
  const summary = render(
    <QueryClientProvider client={client}>
      <StaticCover id={tide.id} />
    </QueryClientProvider>
  )
  expect(within(summary.container).getByRole('presentation')).toBeVisible()
  expect(
    get.mock.calls.filter(([path]) => path.endsWith('/cover'))
  ).toHaveLength(1)
  summary.unmount()
  expect(within(tile).getByRole('presentation')).toBe(image)
})

it('retains the same loaded cover when scrolling away and back', async () => {
  let intersect!: (visible: boolean) => void
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        intersect = (isIntersecting) => callback([{ isIntersecting }])
      }
      observe() {}
      disconnect() {}
    }
  )
  const { get } = serve([tide])
  mount()
  const tile = await screen.findByRole('button', { name: /Tide/ })
  act(() => intersect(true))
  const image = await within(tile).findByRole('presentation')
  const src = image.getAttribute('src')
  act(() => intersect(false))
  act(() => intersect(true))
  expect(within(tile).getByRole('presentation')).toBe(image)
  expect(image).toHaveAttribute('src', src)
  expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(src)
  expect(
    get.mock.calls.filter(([path]) => path.endsWith('/cover'))
  ).toHaveLength(1)
})

it('autoplays visible artwork silently and shows its masked credit, timestamp and badges', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    media: query,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }))
  const item = { ...tide, author: 'm***o', created_at: 1761111100 }
  const { get } = serve([item])
  const view = mount()
  const tile = await screen.findByRole('button', { name: /Tide/ })
  expect(within(tile).getByText('m***o')).toBeVisible()
  expect(tile.querySelector('time')).toHaveAttribute(
    'datetime',
    new Date(item.created_at * 1000).toISOString()
  )
  expect(within(tile).getByText(item.model)).toBeVisible()
  expect(within(tile).getByText(item.group)).toBeVisible()
  const player = await within(tile).findByTitle('Drawing thumbnail')
  expect(player).toHaveAttribute('inert')
  view.setActive(false)
  view.setActive(true)
  expect(within(tile).getByTitle('Drawing thumbnail')).toBe(player)
  expect(
    get.mock.calls.filter(([path]) => path.endsWith('/content'))
  ).toHaveLength(1)
  fireEvent.click(tile)
  expect(await screen.findByTitle('Interactive drawing preview')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(await within(tile).findByTitle('Drawing thumbnail')).toBe(player)
  expect(
    get.mock.calls.filter(([path]) => path.endsWith('/content'))
  ).toHaveLength(2)
})

it('keeps static covers across tabs and waits for a click with reduced motion', async () => {
  const { get } = serve()
  const view = mount()
  const tile = await screen.findByRole('button', { name: /Tide/ })
  const image = await waitFor(() => {
    const image = tile.querySelector('img')
    expect(image).toHaveAttribute('src')
    return image
  })
  view.setActive(false)
  view.setActive(true)
  expect(tile.querySelector('img')).toBe(image)
  expect(view.container.querySelector('iframe')).toBeNull()
  expect(
    get.mock.calls.filter(([path]) => path.endsWith('/content'))
  ).toHaveLength(0)
  fireEvent.click(tile)
  await waitFor(() =>
    expect(document.querySelectorAll('iframe')).toHaveLength(1)
  )
})

it('filters the gallery without autoplay with reduced motion', async () => {
  const { get } = serve()
  mount()
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'View all' }))
  const search = screen.getByRole('searchbox')
  await user.type(search, 'model-b')
  expect(current()).toHaveAccessibleName(/Tide/)
  expect(screen.queryByRole('button', { name: /Dawn/ })).toBeNull()
  await user.clear(search)
  await user.type(search, 'absent')
  expect(screen.getByText('No results found')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Collapse' }))
  expect(screen.getByRole('button', { name: /Dawn/ })).toBeVisible()
  expect(get.mock.calls.some(([path]) => path.endsWith('/content'))).toBe(false)
})
it('does not reopen a player after closing during loading', async () => {
  const { get } = serve([{ ...tide, has_cover: false }])
  mount()
  const tile = await screen.findByRole('button', { current: true })
  let finish!: (item: ReturnType<typeof success>) => void
  get.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    })
  )
  fireEvent.click(tile)
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
  await act(async () =>
    finish(success({ format: 'html', content: '<main>late</main>' }))
  )
  expect(document.querySelector('iframe')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
})

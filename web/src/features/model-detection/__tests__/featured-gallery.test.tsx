import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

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
import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/http-client'
import { ROLE } from '@/lib/roles'
import { createServerError } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import type { FeaturedItem } from '../featured-api'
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
// Vitest strips stylesheet imports. Load the real layering and sizing rules.
const css = document.createElement('style')
css.textContent = readFileSync(
  resolve('src/styles/featured-gallery.css'),
  'utf8'
)
let client: QueryClient
let visible: (inView: boolean) => void

beforeEach(() => {
  document.head.append(css)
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
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe: (target: Element) => void
      constructor(
        notify: (
          entries: { target: Element; isIntersecting: boolean }[]
        ) => void,
        options?: IntersectionObserverInit
      ) {
        this.observe = (target) => {
          if (options?.root) return
          visible = (isIntersecting) => notify([{ target, isIntersecting }])
          visible(true)
        }
      }
      disconnect() {}
    }
  )
  // jsdom doesn't lay out slides. Give the real carousel a 900px viewport
  // with 120px snap points and a rendered offset parent to attach drag events.
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(
    function (this: HTMLElement) {
      return this.parentElement
    }
  )
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(
    function (this: HTMLElement) {
      // The inner stage leaves room for Embla to move the actual end slide
      // around the back. The clipping viewport still measures 900px.
      if (this.dataset.window) {
        const slots = getComputedStyle(this).getPropertyValue('--slots')
        return slots ? Number(slots) * 120 : 900
      }
      return this.dataset.slot === 'carousel-item' ? 120 : 900
    }
  )
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(
    function (this: HTMLElement) {
      if (!this.parentElement || this.dataset.slot !== 'carousel-item') return 0
      return [...this.parentElement.children].indexOf(this) * 120
    }
  )
  let nextUrl = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(
    () => `blob:cover-${++nextUrl}`
  )
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  css.remove()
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

function previewLayer(frame: HTMLElement) {
  const layer = frame.parentElement?.parentElement
  if (!layer) throw new Error('Missing preview layer')
  return layer
}

it('collapses the loading region completely when nothing is published', async () => {
  vi.spyOn(api, 'get').mockResolvedValue(success({ items: [], default_id: '' }))
  const { container } = mount()
  expect(screen.getByRole('status')).toHaveTextContent('Loading...')
  await waitFor(() => expect(container).toBeEmptyDOMElement())
})

it('retries a failed list locally and centres a single long title without paging controls', async () => {
  const item = { ...tide, title: '海'.repeat(80), has_cover: false }
  const { get } = serve([item])
  get.mockRejectedValueOnce(new Error('offline'))
  mount()
  const error = await screen.findByRole('alert')
  await userEvent
    .setup()
    .click(within(error).getByRole('button', { name: 'Retry' }))
  await screen.findByTitle('Drawing thumbnail')
  expect(screen.getAllByRole('button')).toEqual([current()])
  expect(current()).toHaveAccessibleName(
    new RegExp(`${item.title}.*model-b.*GPT-PRO 企业组`)
  )
  expect(within(current()).getByText(item.title)).toHaveClass('truncate')
  expect(get.mock.calls.some(([path]) => path.endsWith('/cover'))).toBe(false)
})

it('layers three progressively smaller covers per side of the default with one live preview and source badges', async () => {
  const items = ['a', 'b', 'c', 'd', 'e', 'f', '0'].map((char) => ({
    ...dawn,
    id: char.repeat(32),
    title: `Cover ${char}`,
  }))
  const { get } = serve(items, items[3])
  mount()
  const thumbnail = await screen.findByTitle('Drawing thumbnail')
  expect(decodeURIComponent(thumbnail.getAttribute('src') ?? '')).toContain(
    '<main>Cover d</main>'
  )
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
  expect(
    get.mock.calls.filter(([path]) => path.endsWith('/content'))
  ).toHaveLength(1)
  expect(current()).toHaveAccessibleName(/Cover d.*model-a.*GPT-PRO 企业组/)
  const slides = screen.getAllByRole('group')
  expect(slides.map((slide) => slide.dataset.depth)).toEqual([
    '3',
    '2',
    '1',
    '0',
    '1',
    '2',
    '3',
  ])
  expect(slides.map((slide) => slide.dataset.side)).toEqual([
    '-1',
    '-1',
    '-1',
    '0',
    '1',
    '1',
    '1',
  ])
  expect(slides.map((slide) => Number(getComputedStyle(slide).zIndex))).toEqual(
    [1, 2, 3, 4, 3, 2, 1]
  )
  const scales = slides.map((slide) =>
    Number(getComputedStyle(slide).getPropertyValue('--scale'))
  )
  expect(scales[0]).toBeLessThan(scales[1])
  expect(scales[1]).toBeLessThan(scales[2])
  expect(scales[2]).toBeLessThan(scales[3])
  const model = within(current()).getByTitle(dawn.model)
  const group = within(current()).getByTitle(dawn.group)
  expect(model).toHaveStyle('background-color: #6633c9; color: #fff')
  expect(group).toHaveStyle('background-color: #1252b1; color: #fff')
})

it.each([0, 4, 9])(
  'loads the selected cover first, then six neighbours by circular distance at default %i',
  async (selected) => {
    const items = [...'0123456789'].map((character) => ({
      ...dawn,
      id: character.repeat(32),
      title: `Cover ${character}`,
    }))
    const { get } = serve(items, items[selected])
    mount()
    await waitFor(() =>
      expect(
        get.mock.calls.filter(([path]) => path.endsWith('/cover'))
      ).toHaveLength(7)
    )
    const loaded = get.mock.calls
      .filter(([path]) => path.endsWith('/cover'))
      .map(([path]) => path.split('/').at(-2))
    expect(loaded[0]).toBe(items[selected].id)
    expect(loaded).toHaveLength(
      Math.min(7, items.filter((item) => item.has_cover).length)
    )
    expect(
      loaded.map((id) =>
        Math.min(
          Math.abs(items.findIndex((item) => item.id === id) - selected),
          items.length -
            Math.abs(items.findIndex((item) => item.id === id) - selected)
        )
      )
    ).toEqual([0, 1, 1, 2, 2, 3, 3])
  }
)

it('skips missing covers without delaying the selected preview or the available neighbours', async () => {
  const heading = { ...dawn, title: 'No cover', has_cover: false }
  const { get } = serve([heading, tide, orbit], heading)
  mount()

  expect(await screen.findByTitle('Drawing thumbnail')).toBeInTheDocument()
  expect(current()).toHaveAccessibleName(/No cover/)
  await waitFor(() =>
    expect(
      get.mock.calls.some(([path]) => path === `${endpoint}/${tide.id}/cover`)
    ).toBe(true)
  )
  expect(
    get.mock.calls.some(([path]) => path === `${endpoint}/${heading.id}/cover`)
  ).toBe(false)
})

it('reuses the same side cover and object URL when that card becomes selected', async () => {
  const { get } = serve(cards, tide)
  mount()
  await screen.findByTitle('Drawing thumbnail')
  await waitFor(() =>
    expect(
      get.mock.calls.filter(([path]) => path.endsWith('/cover'))
    ).toHaveLength(3)
  )
  const tideSlide = screen
    .getByRole('button', { name: /Tide/ })
    .closest<HTMLElement>('[data-depth]')
  if (!tideSlide) throw new Error('Missing Tide slide')
  const image = tideSlide.querySelector('img')
  if (!image) throw new Error('Missing Tide cover')
  const source = image.src

  fireEvent.click(screen.getByRole('button', { name: 'Next artwork' }))
  await waitFor(() => expect(current()).toHaveAccessibleName(/Orbit/))
  fireEvent.click(screen.getByRole('button', { name: 'Previous artwork' }))
  await waitFor(() => expect(current()).toHaveAccessibleName(/Tide/))

  expect(current().closest('[data-depth]')?.querySelector('img')).toBe(image)
  expect(image.src).toBe(source)
  expect(
    get.mock.calls.filter(([path]) => path === `${endpoint}/${tide.id}/cover`)
  ).toHaveLength(1)
})

it('starts the selected preview even while a slower side cover is pending', async () => {
  const { get } = serve(cards, tide)
  const normal = get.getMockImplementation()
  if (!normal) throw new Error('Missing gallery server')
  let releaseCover!: (value: { data: Blob }) => void
  const pendingCover = new Promise<{ data: Blob }>((resolve) => {
    releaseCover = resolve
  })
  get.mockImplementation(async (path, config) => {
    if (path === `${endpoint}/${orbit.id}/cover`) return pendingCover
    return normal(path, config)
  })
  mount()

  expect(await screen.findByTitle('Drawing thumbnail')).toBeInTheDocument()
  expect(current()).toHaveAccessibleName(/Tide/)
  await waitFor(() =>
    expect(get).toHaveBeenCalledWith(
      `${endpoint}/${orbit.id}/cover`,
      expect.anything()
    )
  )
  await act(async () => releaseCover({ data: cover }))
})

it('keeps the selected cover and caption visible until the preview is ready', async () => {
  serve(cards, tide)
  mount()
  const frame = await screen.findByTitle('Drawing thumbnail')
  const cover = current().closest('[data-depth="0"]')?.querySelector('img')
  expect(cover).toBeInTheDocument()
  expect(previewLayer(frame)).toHaveClass('opacity-0')
  expect(previewLayer(frame)).toHaveClass(
    'transition-opacity',
    'duration-50',
    'motion-reduce:transition-none'
  )
  expect(current()).toHaveTextContent('Tide')

  fireEvent.load(frame)
  await waitFor(() => expect(previewLayer(frame)).toHaveClass('opacity-100'))
  expect(cover).toBeInTheDocument()
  expect(current()).toHaveTextContent('Tide')
})

it('removes a failed HTML preview and keeps the selected cover and controls available', async () => {
  serve(cards, tide)
  mount()
  const frame = await screen.findByTitle('Drawing thumbnail')
  const cover = current().closest('[data-depth="0"]')?.querySelector('img')

  fireEvent.error(frame)

  expect(screen.getByRole('status')).toHaveTextContent('Preview unavailable')
  expect(screen.queryByTitle('Drawing thumbnail')).toBeNull()
  expect(cover).toBeInTheDocument()
  expect(current()).toBeEnabled()
})

it('times out a pending preview without hiding its cover and removes the faulty frame', async () => {
  const nativeSetTimeout = window.setTimeout
  const longTimers: {
    hasPreviewFrame: boolean
    run: () => void
  }[] = []
  let timerID = 0
  vi.spyOn(window, 'setTimeout').mockImplementation(
    (callback, delay = 0, ...args) => {
      if (typeof callback === 'function' && delay > 1_000) {
        const id = --timerID
        longTimers.push({
          hasPreviewFrame: Boolean(document.querySelector('iframe')),
          run: () => callback(...args),
        })
        return id as unknown as ReturnType<typeof window.setTimeout>
      }
      return nativeSetTimeout(
        callback,
        delay,
        ...args
      ) as unknown as ReturnType<typeof window.setTimeout>
    }
  )
  serve(cards, tide)
  mount()
  const frame = await screen.findByTitle('Drawing thumbnail')
  const cover = current().closest('[data-depth="0"]')?.querySelector('img')

  const previewTimeout = longTimers.find((timer) => timer.hasPreviewFrame)
  if (!previewTimeout) throw new Error('Missing preview timeout')
  await act(async () => previewTimeout.run())

  expect(screen.getByRole('status')).toHaveTextContent('Preview unavailable')
  expect(frame).not.toBeInTheDocument()
  expect(cover).toBeInTheDocument()
})

it('ignores an old paint and frame load after switching away and back to the same work', async () => {
  serve(cards, tide)
  mount()
  const oldFrame = await screen.findByTitle('Drawing thumbnail')
  fireEvent.load(oldFrame)

  fireEvent.click(screen.getByRole('button', { name: 'Next artwork' }))
  await waitFor(() => expect(current()).toHaveAccessibleName(/Orbit/))
  fireEvent.click(screen.getByRole('button', { name: 'Previous artwork' }))
  await waitFor(() => expect(current()).toHaveAccessibleName(/Tide/))
  const currentFrame = await screen.findByTitle('Drawing thumbnail')
  expect(currentFrame).not.toBe(oldFrame)

  fireEvent.load(oldFrame)
  await act(() => new Promise((resolve) => window.setTimeout(resolve, 30)))
  expect(previewLayer(currentFrame)).toHaveClass('opacity-0')

  fireEvent.load(currentFrame)
  await waitFor(() =>
    expect(previewLayer(currentFrame)).toHaveClass('opacity-100')
  )
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
})

it.each([5, 6, 7, 10])(
  'shows distinct covers on both sides even with the first or last of %i works selected',
  async (size) => {
    const items = [...'0123456789'].slice(0, size).map((char) => ({
      ...dawn,
      id: char.repeat(32),
      title: `Cover ${char}`,
    }))
    serve(items, items[0])
    mount()
    await screen.findByTitle('Drawing thumbnail')
    expect(current()).toHaveAccessibleName(/Cover 0/)
    const track = screen.getAllByRole('group')[0].parentElement
    assert(track)
    const shift = (node: HTMLElement) =>
      Number(node.style.transform.match(/translate3d\((-?[\d.]+)px/)?.[1] ?? 0)
    // Use the real snap and slide transforms, not the labels alone: a row can
    // claim to be the left wing while actually sitting offscreen on the right.
    const checkWings = () => {
      const slides = screen.getAllByRole('group')
      const labels = slides.map((slide) =>
        within(slide).getByRole('button').getAttribute('aria-label')
      )
      expect(new Set(labels).size).toBe(Math.min(7, size))
      const positions = slides.map((slide) => {
        const x =
          slide.offsetLeft +
          slide.offsetWidth / 2 +
          shift(slide) +
          shift(track) -
          track.offsetWidth / 2
        expect(Math.sign(x)).toBe(Number(slide.dataset.side))
        return x
      })
      expect(positions).toEqual(
        expect.arrayContaining([-240, -120, 0, 120, 240])
      )
    }
    checkWings()
    fireEvent.keyDown(current(), { key: 'ArrowLeft' })
    expect(current()).toHaveAccessibleName(new RegExp(`Cover ${size - 1}`))
    checkWings()
    fireEvent.click(screen.getByRole('button', { name: 'Next artwork' }))
    expect(current()).toHaveAccessibleName(/Cover 0/)
  }
)

it('loops four works with visible covers on both sides of the first selection', async () => {
  const items = [...'0123'].map((char) => ({
    ...dawn,
    id: char.repeat(32),
    title: `Cover ${char}`,
  }))
  serve(items, items[0])
  mount()
  await screen.findByTitle('Drawing thumbnail')
  expect(current()).toHaveAccessibleName(/Cover 0/)
  const slides = screen.getAllByRole('group')
  expect(slides.map((slide) => slide.dataset.side).sort()).toEqual([
    '-1',
    '0',
    '1',
    '1',
  ])
  expect(slides.some((slide) => slide.dataset.side === '-1')).toBe(true)
  const track = slides[0].parentElement
  assert(track)
  const shift = (node: HTMLElement) =>
    Number(node.style.transform.match(/translate3d\((-?[\d.]+)px/)?.[1] ?? 0)
  const positions = slides.map(
    (slide) =>
      slide.offsetLeft +
      slide.offsetWidth / 2 +
      shift(slide) +
      shift(track) -
      track.offsetWidth / 2
  )
  expect(positions).toEqual(expect.arrayContaining([-120, 0, 120]))
  fireEvent.keyDown(current(), { key: 'ArrowLeft' })
  expect(current()).toHaveAccessibleName(/Cover 3/)
  expect(
    screen.getAllByRole('group').some((slide) => slide.dataset.side === '1')
  ).toBe(true)
})

it('staggers an entrance from the centre after the track becomes ready in full motion', async () => {
  const normal = window.matchMedia('(prefers-reduced-motion: no-preference)')
  vi.spyOn(window, 'matchMedia').mockReturnValue(normal)
  serve()
  mount()
  await screen.findByTitle('Drawing thumbnail')
  const slides = screen.getAllByRole('group')
  const track = slides[0].parentElement
  assert(track)
  expect(track).toHaveAttribute('data-entering')
  expect(
    slides.map((slide) => slide.style.getPropertyValue('--enter-delay'))
  ).toEqual(['30ms', '0ms', '30ms'])
  expect(css.textContent).toContain('featured-cover-enter 200ms')
})

it('skips the entrance animation when the reader prefers reduced motion', async () => {
  serve()
  mount()
  await screen.findByTitle('Drawing thumbnail')
  const track = screen.getAllByRole('group')[0].parentElement
  assert(track)
  expect(track).not.toHaveAttribute('data-entering')
})

it('immediately centres both endpoints and follows keyboard selection with focus under reduced motion', async () => {
  serve()
  mount()
  await screen.findByTitle('Drawing thumbnail')
  const prev = screen.getByRole('button', { name: 'Previous artwork' })
  const next = screen.getByRole('button', { name: 'Next artwork' })
  const track = screen.getAllByRole('group')[0].parentElement
  assert(track)
  current().focus()
  fireEvent.keyDown(current(), { key: 'ArrowLeft' })
  expect(current()).toHaveFocus()
  expect(current()).toHaveAccessibleName(/Dawn.*model-a/)
  expect(prev).toBeDisabled()
  expect(track.style.transform).toContain('390px')
  fireEvent.click(next)
  expect(current()).toHaveAccessibleName(/Tide.*model-b/)
  fireEvent.keyDown(current(), { key: 'ArrowRight' })
  expect(current()).toHaveFocus()
  expect(current()).toHaveAccessibleName(/Orbit.*studio/)
  expect(track.style.transform).toContain('150px')
  expect(next).toBeDisabled()
  fireEvent.click(prev)
  expect(current()).toHaveAccessibleName(/Tide/)
})

it('cancels a pass over a side cover, then shifts once on dwell without auto-advancing under a stationary mouse', async () => {
  serve()
  mount()
  await screen.findByTitle('Drawing thumbnail')
  vi.useFakeTimers()
  const left = screen.getByRole('button', { name: /Dawn/ })
  const right = screen.getByRole('button', { name: /Orbit/ })
  fireEvent.pointerOver(left, { pointerType: 'mouse' })
  await act(() => vi.advanceTimersByTimeAsync(185))
  fireEvent.pointerOut(left, { pointerType: 'mouse' })
  fireEvent.pointerOver(right, { pointerType: 'mouse' })
  await act(() => vi.advanceTimersByTimeAsync(185))
  expect(current()).toHaveAccessibleName(/Tide/)
  fireEvent.pointerMove(right, { pointerType: 'mouse', movementX: 1 })
  await act(() => vi.advanceTimersByTimeAsync(15))
  expect(current()).toBe(right)
  // A native scroll into view must not offset the centred Embla track.
  expect(right.closest('[data-slot="carousel-content"]')).toHaveStyle({
    overflow: 'clip',
  })
  fireEvent.pointerOver(left, { pointerType: 'mouse' })
  await act(() => vi.advanceTimersByTimeAsync(15_000))
  expect(current()).toBe(right)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('queues a hover that lands during the previous shift and moves after settle', async () => {
  const normal = window.matchMedia('(prefers-reduced-motion: no-preference)')
  vi.spyOn(window, 'matchMedia').mockReturnValue(normal)
  serve(cards, dawn)
  mount()
  await screen.findByTitle('Drawing thumbnail')
  vi.useFakeTimers()
  fireEvent.click(screen.getByRole('button', { name: 'Next artwork' }))
  expect(current()).toHaveAccessibleName(/Tide/)
  fireEvent.pointerMove(screen.getByRole('button', { name: /Orbit/ }), {
    pointerType: 'mouse',
    movementX: 1,
  })
  await act(() => vi.advanceTimersByTimeAsync(2000))
  expect(current()).toHaveAccessibleName(/Orbit/)
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(current()).toHaveAccessibleName(/Orbit/)
})

it('waits for animated movement to settle before requesting the last selection', async () => {
  const normal = window.matchMedia('(prefers-reduced-motion: no-preference)')
  vi.spyOn(window, 'matchMedia').mockReturnValue(normal)
  const { get } = serve(cards, dawn)
  mount()
  const initial = await screen.findByTitle('Drawing thumbnail')
  vi.useFakeTimers()
  const next = screen.getByRole('button', { name: 'Next artwork' })
  fireEvent.click(next)
  expect(initial).not.toBeInTheDocument()
  await act(() => vi.advanceTimersByTimeAsync(50))
  fireEvent.click(next)
  expect(current()).toHaveAccessibleName(/Orbit/)
  expect(document.querySelectorAll('iframe')).toHaveLength(0)
  await act(() => vi.advanceTimersByTimeAsync(2000))
  // Flush the query notification scheduled by the newly settled player.
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(get.mock.calls.at(-1)?.[0]).toBe(`${endpoint}/${orbit.id}/content`)
  vi.useRealTimers()
  const preview = await screen.findByTitle('Drawing thumbnail')
  expect(decodeURIComponent(preview.getAttribute('src') ?? '')).toContain(
    '<main>Orbit</main>'
  )
  expect(
    get.mock.calls
      .filter(([path]) => path.endsWith('/content'))
      .map(([path]) => path)
  ).toEqual([
    `${endpoint}/${dawn.id}/content`,
    `${endpoint}/${orbit.id}/content`,
  ])
})

it('suppresses the trailing click after a drag and lets horizontal swipes select without trapping vertical scrolling', async () => {
  serve()
  mount()
  await screen.findByTitle('Drawing thumbnail')
  const first = current()
  fireEvent.mouseDown(first, { clientX: 350, buttons: 1 })
  fireEvent.mouseMove(document, { clientX: 210, buttons: 1 })
  fireEvent.mouseUp(document, { clientX: 210 })
  fireEvent.click(first)
  expect(current()).toHaveAccessibleName(/Orbit/)
  expect(screen.queryByRole('dialog')).toBeNull()
  const track = screen.getAllByRole('group')[0].parentElement
  assert(track)
  await waitFor(() => expect(track.style.transform).toContain('150px'))
  fireEvent.touchStart(current(), { touches: [{ clientX: 10, clientY: 40 }] })
  expect(
    fireEvent.touchMove(current(), { touches: [{ clientX: 13, clientY: 120 }] })
  ).toBe(true)
  fireEvent.touchEnd(current())
  expect(current()).toHaveAccessibleName(/Orbit/)
  fireEvent.touchStart(current(), { touches: [{ clientX: 10, clientY: 40 }] })
  expect(
    fireEvent.touchMove(current(), { touches: [{ clientX: 135, clientY: 41 }] })
  ).toBe(false)
  fireEvent.touchEnd(current())
  fireEvent.click(current())
  expect(current()).toHaveAccessibleName(/Tide/)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps the current ID after reordering and uses the new default only when that ID is withdrawn', async () => {
  const { list } = serve()
  mount()
  await screen.findByTitle('Drawing thumbnail')
  fireEvent.click(screen.getByRole('button', { name: 'Next artwork' }))
  const orbitFrame = await screen.findByTitle('Drawing thumbnail')
  list.items = [orbit, tide, dawn]
  list.default_id = dawn.id
  await act(() => client.refetchQueries({ type: 'active' }))
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Previous artwork' })
    ).toBeDisabled()
  )
  expect(current()).toHaveAccessibleName(/Orbit/)
  list.items = [tide, dawn]
  await act(() => client.refetchQueries({ type: 'active' }))
  await waitFor(() => expect(current()).toHaveAccessibleName(/Dawn/))
  expect(orbitFrame).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Orbit/ })).toBeNull()
  expect(screen.getByRole('button', { name: 'Next artwork' })).toBeDisabled()
})

it('keeps the selected card and its preview when the bearer token rotates in the same login', async () => {
  const { get } = serve()
  mount()
  await screen.findByTitle('Drawing thumbnail')
  fireEvent.click(screen.getByRole('button', { name: 'Next artwork' }))
  await waitFor(() => expect(current()).toHaveAccessibleName(/Orbit/))
  const preview = await screen.findByTitle('Drawing thumbnail')
  const contentRequests = get.mock.calls.filter(([path]) =>
    path.endsWith('/content')
  ).length
  const auth = useAuthStore.getState().auth
  const user = auth.user
  const session = auth.session
  if (!user || !session) throw new Error('Missing test session')

  act(() =>
    auth.setBundle({
      access_token: 'renewed-access-token',
      access_expires_at: 9999999999,
      token_type: 'Bearer',
      user,
      session: { ...session },
    })
  )

  expect(current()).toHaveAccessibleName(/Orbit/)
  expect(preview).toBeInTheDocument()
  expect(
    get.mock.calls.filter(([path]) => path.endsWith('/content'))
  ).toHaveLength(contentRequests)
})

it('preserves the current snap across a refresh from a short row to a full deck', async () => {
  const { list } = serve()
  mount()
  await screen.findByTitle('Drawing thumbnail')
  fireEvent.click(screen.getByRole('button', { name: 'Next artwork' }))
  expect(current()).toHaveAccessibleName(/Orbit/)
  const harbor = { ...tide, title: 'Harbor', id: 'd'.repeat(32) }
  const dusk = { ...tide, title: 'Dusk', id: 'e'.repeat(32) }
  list.items = [...cards, harbor, dusk]
  await act(() => client.refetchQueries({ type: 'active' }))
  await screen.findByRole('button', { name: /Harbor/ })
  expect(current()).toHaveAccessibleName(/Orbit/)
  fireEvent.keyDown(current(), { key: 'ArrowRight' })
  expect(current()).toHaveAccessibleName(/Harbor/)
})

it('releases covers and the only preview outside the viewport, in a hidden document or on an inactive tab', async () => {
  const { get } = serve()
  const view = mount(false)
  expect(get).not.toHaveBeenCalled()
  view.setActive(true)
  const frame = await screen.findByTitle('Drawing thumbnail')
  await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(3))
  act(() => visible(false))
  expect(frame).not.toBeInTheDocument()
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3)
  act(() => visible(true))
  const resumed = await screen.findByTitle('Drawing thumbnail')
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(resumed).not.toBeInTheDocument()
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  await screen.findByTitle('Drawing thumbnail')
  view.setActive(false)
  expect(view.container).toBeEmptyDOMElement()
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(
    vi.mocked(URL.createObjectURL).mock.calls.length
  )
})

it('cancels pending content on a rapid change and never replaces the current work with the late response', async () => {
  const { get } = serve(cards.map((item) => ({ ...item, has_cover: false })))
  mount()
  await screen.findByTitle('Drawing thumbnail')
  let finish!: (value: ReturnType<typeof success>) => void
  get.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    })
  )
  fireEvent.click(screen.getByRole('button', { name: 'Previous artwork' }))
  expect(screen.queryByTitle('Drawing thumbnail')).toBeNull()
  const pending = get.mock.calls.at(-1)
  assert(pending)
  expect(pending[0]).toBe(`${endpoint}/${dawn.id}/content`)
  fireEvent.click(screen.getByRole('button', { name: 'Next artwork' }))
  expect(pending[1]?.signal?.aborted).toBe(true)
  const frame = await screen.findByTitle('Drawing thumbnail')
  await act(async () =>
    finish(success({ format: 'html', content: '<main>Dawn</main>' }))
  )
  expect(decodeURIComponent(frame.getAttribute('src') ?? '')).toContain(
    '<main>Tide</main>'
  )
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
})

it('retains the fallback cover on a broken raster and can still select another artwork', async () => {
  serve([dawn, { ...tide, format: 'png' }])
  const { container } = mount()
  await waitFor(() =>
    expect(
      container.querySelector('img[src^="data:image/png"]')
    ).toBeInTheDocument()
  )
  const raster = container.querySelector('img[src^="data:image/png"]')
  assert(raster)
  fireEvent.error(raster)
  expect(screen.getByRole('status')).toHaveTextContent('Preview unavailable')
  expect(current()).toHaveAccessibleName(/Tide/)
  fireEvent.click(screen.getByRole('button', { name: 'Previous artwork' }))
  expect(await screen.findByTitle('Drawing thumbnail')).toBeInTheDocument()
  expect(current()).toHaveAccessibleName(/Dawn/)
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
  const frame = await screen.findByTitle('Drawing thumbnail')
  container.scrollTop = 156
  const side = screen.getByRole('button', { name: /Orbit/ })
  await user.click(side)
  const popup = await screen.findByRole('dialog', { name: 'Orbit' })
  const game = await within(popup).findByTitle('Interactive drawing preview')
  expect(document.fullscreenElement).toBeUndefined()
  expect(enter).not.toHaveBeenCalled()
  expect(popup).toHaveClass('h-[80dvh]')
  expect(frame).not.toBeInTheDocument()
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
  expect(await screen.findByTitle('Drawing thumbnail')).toBeInTheDocument()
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
  await screen.findByTitle('Drawing thumbnail')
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
  await screen.findByTitle('Drawing thumbnail')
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
  await screen.findByTitle('Drawing thumbnail')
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
  await screen.findByTitle('Drawing thumbnail')
  fireEvent.click(current())
  await screen.findByTitle('Interactive drawing preview')
  get.mockRejectedValue({ response: { status: 403 } })
  await act(() => client.refetchQueries({ type: 'active' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.querySelectorAll('img, iframe')).toHaveLength(0)
  expect(screen.queryByRole('region', { name: 'Featured artwork' })).toBeNull()
  expect(get.mock.calls.every(([path]) => path.startsWith(endpoint))).toBe(true)
})

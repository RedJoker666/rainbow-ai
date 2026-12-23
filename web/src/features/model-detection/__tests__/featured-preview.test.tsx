import { runInNewContext } from 'node:vm'

import { render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { FeaturedPreview } from '../featured-preview'

const artwork = {
  format: 'html',
  content:
    '<html><body><canvas width="960" height="540"></canvas></body></html>',
} as const
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function sandboxDocument(frame: HTMLIFrameElement): string {
  expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
  expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer')
  expect(frame.src).toMatch(/^data:text\/html;charset=utf-8,/i)
  return decodeURIComponent(frame.src.slice(frame.src.indexOf(',') + 1))
}

it('starts a silent, unfocusable card with a restricted Three.js policy before the first artwork script', () => {
  const content =
    '<html><script>draw()</script><head></head><body><button>Play</button></body></html>'
  render(<FeaturedPreview artwork={{ format: 'html', content }} mode='card' />)

  const frame = screen.getByTitle<HTMLIFrameElement>('Drawing thumbnail')
  const source = sandboxDocument(frame)
  expect(frame).toHaveAttribute('aria-hidden', 'true')
  expect(frame).toHaveAttribute('inert')
  expect(frame).toHaveAttribute('tabindex', '-1')
  expect(frame).toHaveClass('pointer-events-none')
  expect(frame.getAttribute('allow')).toContain("autoplay 'none'")
  expect(source).toContain(content)
  const beforeArtwork = source.slice(0, source.indexOf(content))
  expect(beforeArtwork).toContain('Content-Security-Policy')
  expect(beforeArtwork).toContain(
    "script-src 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com;"
  )
  expect(beforeArtwork).not.toContain("'unsafe-eval'")
  for (const directive of [
    'default-src',
    'connect-src',
    'frame-src',
    'object-src',
    'media-src',
    'form-action',
    'base-uri',
  ]) {
    expect(beforeArtwork).toContain(`${directive} 'none'`)
  }
  expect(source).not.toContain('postMessage')
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})

it.each([
  [1000, 300, 0.5],
  [200, 600, 0.25],
  [1600, 1400, 2],
])(
  'centers the complete interactive scene in a %i × %i viewer without stretching it',
  (width, height, scale) => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, width, height)
    )
    const content = `<html><svg viewBox="0 0 16 16"></svg><svg viewBox='-100 -100 800 600'></svg></html>`
    render(
      <FeaturedPreview
        artwork={{ format: 'html', content }}
        mode='interactive'
      />
    )

    const frame = screen.getByTitle<HTMLIFrameElement>(
      'Interactive drawing preview'
    )
    expect(sandboxDocument(frame)).toContain(content)
    expect(frame).not.toHaveAttribute('inert')
    expect(frame).not.toHaveAttribute('tabindex', '-1')
    expect(frame).not.toHaveClass('pointer-events-none')
    expect(frame.style.width).toBe('800px')
    expect(frame.style.height).toBe('600px')
    expect(frame.style.transform).toBe(`translate(-50%, -50%) scale(${scale})`)
  }
)

it('keeps a fixed portrait canvas fully in view when only its controls use SVG icons', () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 900, 600)
  )
  const content = `<html><svg viewBox="0 0 24 24"></svg><canvas height=1200 width="800"></canvas></html>`
  render(
    <FeaturedPreview artwork={{ format: 'html', content }} mode='interactive' />
  )

  const frame = screen.getByTitle('Interactive drawing preview')
  expect(frame.style.width).toBe('800px')
  expect(frame.style.height).toBe('1200px')
  expect(frame.style.transform).toBe('translate(-50%, -50%) scale(0.5)')
})

it.each([
  ['png', png],
  ['gif', 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='],
] as const)(
  'displays the original %s without executing HTML or submitting an admin cover',
  (format, content) => {
    const onCover = vi.fn()
    render(
      <FeaturedPreview
        artwork={{ format, content }}
        mode='capture'
        version='v1'
        onCover={onCover}
      />
    )

    const image = screen.getByRole('img', { name: 'Detection artwork' })
    expect(image).toHaveAttribute(
      'src',
      `data:image/${format};base64,${content}`
    )
    expect(image).toHaveClass('object-contain')
    expect(
      screen.queryByTitle('Interactive drawing preview')
    ).not.toBeInTheDocument()
    expect(onCover).not.toHaveBeenCalled()
  }
)

// jsdom doesn't execute sandboxed data documents. Run only the trusted capture
// bootstrap from the rendered frame, with browser drawing APIs as boundaries.
function runCapture(content: string, toDataURL: () => string) {
  const onCover = vi.fn()
  render(
    <FeaturedPreview
      artwork={{ format: 'html', content }}
      mode='capture'
      version='v1'
      onCover={onCover}
    />
  )
  const { script, source } = adminFrame()
  const drawImage = vi.fn()
  class Canvas {
    width = 0
    height = 0
    getContext() {
      return { drawImage }
    }
    toDataURL = toDataURL
  }
  const canvas = new Canvas()
  const postMessage = vi.fn((data: unknown) => postCover(source, data))
  const frameWindow = Object.assign(new EventTarget(), {
    parent: { postMessage },
  })
  const elements = script.ownerDocument.querySelectorAll('canvas, svg')
  for (const element of elements) {
    const width = Number(element.getAttribute('width'))
    const height = Number(element.getAttribute('height'))
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, width, height)
    )
  }
  runInNewContext(script.textContent, {
    window: frameWindow,
    document: {
      currentScript: script,
      querySelectorAll: (selector: string) =>
        script.ownerDocument.querySelectorAll(selector),
      createElement: () => canvas,
    },
    HTMLCanvasElement: Canvas,
    SVGSVGElement,
    XMLSerializer,
    Image: class {
      decode() {
        return Promise.resolve()
      }
    },
    requestAnimationFrame: (callback: FrameRequestCallback) => callback(0),
  })
  frameWindow.dispatchEvent(new Event('load'))
  frameWindow.dispatchEvent(new Event('load'))
  return { canvas, drawImage, elements, onCover, postMessage }
}

it('takes one proportionally scaled frame from the main canvas, not a control icon', () => {
  const result = runCapture(
    '<svg width="20" height="20"></svg><canvas width="2000" height="1600"></canvas>',
    () => `data:image/png;base64,${png}`
  )
  expect(result.drawImage).toHaveBeenCalledExactlyOnceWith(
    result.elements[1],
    0,
    0,
    675,
    540
  )
  expect(result.postMessage).toHaveBeenCalledTimes(1)
  expect(result.onCover).toHaveBeenCalledExactlyOnceWith(png)
})

it('rasterizes a standalone SVG and retries oversized PNG encoding at a smaller size', async () => {
  const encode = vi
    .fn()
    .mockReturnValueOnce(`data:image/png;base64,${'A'.repeat(700000)}`)
    .mockReturnValue(`data:image/png;base64,${png}`)
  const result = runCapture(
    '<svg width="2000" height="1000"><circle r="20"/></svg>',
    encode
  )
  await waitFor(() =>
    expect(result.onCover).toHaveBeenCalledExactlyOnceWith(png)
  )
  expect(result.drawImage).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      src: expect.stringMatching(/^data:image\/svg\+xml/),
    }),
    0,
    0,
    960,
    480
  )
  expect(result.canvas.width).toBeLessThan(960)
  expect(result.postMessage).toHaveBeenCalledTimes(1)
})

it('leaves the artwork available with no cover when the canvas cannot be read', () => {
  const result = runCapture(artwork.content, () => {
    throw new DOMException('Canvas unavailable')
  })
  expect(result.drawImage).toHaveBeenCalledTimes(1)
  expect(result.postMessage).not.toHaveBeenCalled()
  expect(result.onCover).not.toHaveBeenCalled()
  expect(screen.getByTitle('Interactive drawing preview')).toBeInTheDocument()
})

function adminFrame() {
  const frame = screen.getByTitle<HTMLIFrameElement>(
    'Interactive drawing preview'
  )
  const source = sandboxDocument(frame)
  const script = new DOMParser()
    .parseFromString(source, 'text/html')
    .querySelector('script')
  if (!script || !frame.contentWindow) {
    throw new Error('Missing capture bootstrap')
  }
  return {
    frame,
    script,
    source: frame.contentWindow,
    data: {
      type: 'featured-cover',
      instance: script.dataset.instance,
      version: 'v1',
      png,
    },
  }
}

function postCover(source: Window, data: unknown, origin = 'null'): void {
  window.dispatchEvent(new MessageEvent('message', { source, origin, data }))
}

it('only accepts one bounded PNG from the current opaque preview window, instance and version', () => {
  const onCover = vi.fn()
  const { rerender } = render(
    <FeaturedPreview
      artwork={artwork}
      mode='capture'
      version='v1'
      onCover={onCover}
    />
  )
  const { source, data } = adminFrame()
  expect(data.instance).toBeTruthy()
  postCover(window, data)
  postCover(source, data, 'https://example.org')
  postCover(source, null)
  postCover(source, { ...data, type: 'other' })
  postCover(source, { ...data, instance: 'unrelated' })
  postCover(source, { ...data, version: 'obsolete' })
  for (const invalid of [
    'bad',
    `data:image/png;base64,${png}`,
    'A'.repeat(700000),
  ]) {
    postCover(source, { ...data, png: invalid })
  }
  for (const [width, height] of [
    [961, 1],
    [1, 541],
    [0, 1],
  ]) {
    const bytes = Buffer.from(png, 'base64')
    bytes.writeUInt32BE(width, 16)
    bytes.writeUInt32BE(height, 20)
    postCover(source, { ...data, png: bytes.toString('base64') })
  }
  expect(onCover).not.toHaveBeenCalled()

  postCover(source, data)
  expect(onCover).toHaveBeenCalledExactlyOnceWith(png)
  const updated = vi.fn()
  rerender(
    <FeaturedPreview
      artwork={artwork}
      mode='capture'
      version='v1'
      onCover={updated}
    />
  )
  postCover(source, data)
  expect(updated).not.toHaveBeenCalled()
  expect(onCover).toHaveBeenCalledTimes(1)
})

it('discards stale captures after version changes and closes the channel on unmount', () => {
  const onCover = vi.fn()
  const { rerender, unmount } = render(
    <FeaturedPreview
      artwork={artwork}
      mode='capture'
      version='v1'
      onCover={onCover}
    />
  )
  const old = adminFrame()
  rerender(
    <FeaturedPreview
      artwork={artwork}
      mode='capture'
      version='v2'
      onCover={onCover}
    />
  )
  const current = adminFrame()
  const valid = { ...current.data, version: 'v2' }
  expect(current.data.instance).not.toBe(old.data.instance)
  postCover(old.source, old.data)
  postCover(current.source, old.data)
  postCover(current.source, { ...valid, instance: old.data.instance })
  unmount()
  postCover(current.source, valid)
  expect(onCover).not.toHaveBeenCalled()
})

import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'

import { HtmlArtworkPreview, DrawingThumbnail } from '../history-detail'

it('renders original HTML in an isolated interactive iframe with a restrictive resource policy', () => {
  const reply =
    '<!doctype html><html><head><title>Drawing</title></head><body><button>Animate</button></body></html>'
  render(<HtmlArtworkPreview reply={reply} />)

  const preview = screen.getByTitle('Interactive drawing preview')
  const srcDoc = preview.getAttribute('srcdoc') ?? ''
  expect(srcDoc).toContain('<button>Animate</button>')
  expect(srcDoc).toContain('Content-Security-Policy')
  expect(srcDoc).toContain("connect-src 'none'")
  expect(srcDoc).toContain("script-src 'unsafe-inline'")
  expect(srcDoc).not.toContain("'unsafe-eval'")
  expect(preview).toHaveAttribute('sandbox', 'allow-scripts')
  expect(preview).not.toHaveAttribute('allow')
})

it('installs the policy before any model markup even when the first head tag is late or a comment', () => {
  const reply =
    '<html><script>draw()</script><!-- <head> --><head></head><body>Scene</body></html>'
  render(<HtmlArtworkPreview reply={reply} />)

  const preview = screen.getByTitle('Interactive drawing preview')
  const source = preview.getAttribute('srcdoc') ?? ''
  expect(source).toMatch(
    /^<!doctype html><html><head><meta http-equiv="Content-Security-Policy"/i
  )
  expect(source).toContain('<script>draw()</script>')
  expect(source).toContain("frame-src 'none'")
  expect(source).toContain("form-action 'none'")
  expect(preview).toHaveAttribute('referrerpolicy', 'no-referrer')
})

it('allows three.js module scripts from the CDN in the preview policy', () => {
  const reply =
    '<!doctype html><html><head><script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.169.0/build/three.module.js"}}</script></head><body></body></html>'
  render(<HtmlArtworkPreview reply={reply} />)

  const srcDoc =
    screen.getByTitle('Interactive drawing preview').getAttribute('srcdoc') ??
    ''
  expect(srcDoc).toContain(
    "script-src 'unsafe-inline' https://cdn.jsdelivr.net"
  )
  expect(srcDoc).toContain("connect-src 'none'")
})

it('unwraps a fenced HTML model reply for preview', () => {
  render(
    <HtmlArtworkPreview
      reply={'```html\n<html><body>Drawing</body></html>\n```'}
    />
  )

  const preview = screen.getByTitle('Interactive drawing preview')
  expect(preview.getAttribute('srcdoc')).toContain('<body>Drawing</body>')
})

it('drops model prose before a fenced HTML block and disables preview scrollbars', () => {
  const reply =
    '将下面的代码保存为 `flamingo-tandem.html`，用浏览器打开即可播放。\n```html\n<!doctype html><html><head><title>Scene</title></head><body><svg></svg></body></html>\n```'
  render(<HtmlArtworkPreview reply={reply} />)

  const preview = screen.getByTitle('Interactive drawing preview')
  const srcDoc = preview.getAttribute('srcdoc') ?? ''
  expect(srcDoc).not.toContain('flamingo-tandem.html')
  expect(srcDoc).not.toContain('```')
  expect(srcDoc).toContain('<title>Scene</title>')
  expect(srcDoc).toContain('overflow:hidden')
})

it('skips leading prose when a reply has markup without a fence', () => {
  render(
    <HtmlArtworkPreview
      reply={
        'Here is your drawing:\n<!doctype html><html><body><svg></svg></body></html>'
      }
    />
  )

  const preview = screen.getByTitle('Interactive drawing preview')
  const srcDoc = preview.getAttribute('srcdoc') ?? ''
  expect(srcDoc).not.toContain('Here is your drawing')
  expect(srcDoc).toContain('<svg></svg>')
})

it('renders a live thumbnail preview with the frame aspect taken from the SVG', () => {
  render(
    <DrawingThumbnail reply='<html><body><svg viewBox="0 0 960 600"></svg></body></html>' />
  )

  const frame = screen.getByTitle('Drawing thumbnail')
  expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
  expect(frame.getAttribute('srcdoc')).toContain('viewBox="0 0 960 600"')
  expect(frame).toHaveAttribute('tabindex', '-1')
  expect(frame).toHaveClass('pointer-events-none')
})

it('fits a fixed-width history thumbnail to the largest scene instead of a later icon', () => {
  render(
    <DrawingThumbnail
      width={192}
      reply='<svg viewBox="0 0 320 240"></svg><svg viewBox="0 0 800 600"></svg><svg viewBox="0 0 24 24"></svg>'
    />
  )

  const frame = screen.getByTitle('Drawing thumbnail')
  expect(frame.style.width).toBe('800px')
  expect(frame.style.height).toBe('600px')
  expect(frame.style.transform).toBe('scale(0.24)')
})

it('ignores a small icon viewBox when picking the scene viewport', () => {
  render(
    <DrawingThumbnail reply='<html><body><svg viewBox="0 0 24 24"></svg><svg viewBox="0 0 960 600"></svg></body></html>' />
  )

  const frame = screen.getByTitle('Drawing thumbnail')
  expect(frame.style.width).toBe('960px')
  expect(frame.style.height).toBe('600px')
})

it('falls back to a 16:9 canvas viewport when only icon viewBoxes exist', () => {
  render(
    <HtmlArtworkPreview reply='<html><body><svg viewBox="0 0 24 24"></svg><canvas></canvas></body></html>' />
  )

  const preview = screen.getByTitle('Interactive drawing preview')
  expect(preview.style.width).toBe('960px')
  expect(preview.style.height).toBe('540px')
})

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
      reply={'Here is your drawing:\n<!doctype html><html><body><svg></svg></body></html>'}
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
})

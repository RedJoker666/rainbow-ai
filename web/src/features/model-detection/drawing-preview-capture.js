// Loaded as raw source only in the administrator's opaque sandbox. Nothing in
// the parent page reaches into the drawing's DOM or its rendering context.
;(() => {
  const settings = document.currentScript.dataset
  const instance = settings.instance
  const version = decodeURIComponent(settings.version)
  const maxWidth = Number(settings.width)
  const maxHeight = Number(settings.height)
  const maxBytes = Number(settings.bytes)

  // A WebGL buffer is otherwise discarded on presentation, before we can read
  // a static Three.js scene. Only the temporary capture frame needs this.
  const getContext = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (type, options) {
    if (
      type === 'webgl' ||
      type === 'webgl2' ||
      type === 'experimental-webgl'
    ) {
      options = { ...options, preserveDrawingBuffer: true }
    }
    return getContext.call(this, type, options)
  }

  async function capture() {
    let main
    let width = 0
    let height = 0
    for (const element of document.querySelectorAll('canvas, svg')) {
      const rect = element.getBoundingClientRect()
      if (
        rect.width < 64 ||
        rect.height < 64 ||
        rect.width * rect.height <= width * height
      ) {
        continue
      }
      main = element
      width = rect.width
      height = rect.height
    }
    if (!main) return

    let source = main
    if (main instanceof SVGSVGElement) {
      const svg = main.cloneNode(true)
      svg.setAttribute('width', String(width))
      svg.setAttribute('height', String(height))
      const markup = new XMLSerializer().serializeToString(svg)
      source = new Image()
      source.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`
      await source.decode()
    }

    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) return
    let scale = Math.min(1, maxWidth / width, maxHeight / height)
    // Highly detailed scenes sometimes need a smaller PNG to fit the byte cap.
    for (let attempt = 0; attempt < 3; attempt++) {
      canvas.width = Math.max(1, Math.round(width * scale))
      canvas.height = Math.max(1, Math.round(height * scale))
      context.drawImage(source, 0, 0, canvas.width, canvas.height)
      const url = canvas.toDataURL('image/png')
      const prefix = 'data:image/png;base64,'
      if (!url.startsWith(prefix)) return
      const png = url.slice(prefix.length)
      if (png.length <= Math.floor(maxBytes / 3) * 4) {
        window.parent.postMessage(
          { type: 'featured-cover', instance, version, png },
          '*'
        )
        return
      }
      scale *= 0.65
    }
  }

  window.addEventListener(
    'load',
    () => {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          // A tainted canvas, missing renderer or unrenderable SVG is not fatal:
          // the admin can still publish with the standard fallback cover.
          capture().catch(() => {})
        })
      )
    },
    { once: true }
  )
})()

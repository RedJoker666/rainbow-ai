import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type SyntheticEvent,
} from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/lib/utils'

type DrawingPreviewProps = {
  markup: string
  mode: 'history' | 'thumbnail' | 'card' | 'interactive' | 'capture'
  className?: string
  width?: number
  frameRef?: Ref<HTMLIFrameElement>
  bootstrap?: string
  onReady?: () => void
  onError?: () => void
}

// Start in a trusted head, before even the first byte of model output. Looking
// for a <head> in the drawing misses early scripts and can match comments.
function sandboxedDrawing(
  markup: string,
  silent: boolean,
  bootstrap = ''
): string {
  const policy = [
    "default-src 'none'",
    "script-src 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com",
    "style-src 'unsafe-inline' data:",
    'img-src data: blob:',
    'font-src data:',
    silent ? "media-src 'none'" : 'media-src data: blob:',
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><style>html,body{margin:0;padding:0;overflow:hidden}</style>${bootstrap}${markup}`
}

type Size = { width: number; height: number }

function largerScene(
  current: Size | undefined,
  width: number,
  height: number
): Size | undefined {
  if (!(width >= 200 && height >= 200 && width <= 8192 && height <= 8192)) {
    return current
  }
  if (current && current.width * current.height >= width * height) {
    return current
  }
  return { width: Math.round(width), height: Math.round(height) }
}

// Use the largest scene, not the icons on its controls. Keep a stable virtual
// viewport so CSS vw/vh units and pixel-sized canvases work even on small cards.
function drawingViewport(markup: string, featured: boolean): Size {
  let scene: Size | undefined
  const viewBoxes = markup.matchAll(
    /\bviewBox\s*=\s*["']\s*[-+\d.]+[\s,]+[-+\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/gi
  )
  for (const match of viewBoxes) {
    scene = largerScene(scene, Number(match[1]), Number(match[2]))
  }
  // Preserve the workbench's default viewport. In the gallery a fixed-size
  // canvas can itself be the scene; read its dimensions without mounting it.
  if (featured && !scene) {
    for (const [tag] of markup.matchAll(/<(?:canvas|svg)\b[^<>]*>/gi)) {
      const width = tag.match(/\swidth\s*=\s*["']?(\d+)(?=["'\s/>])/i)
      const height = tag.match(/\sheight\s*=\s*["']?(\d+)(?=["'\s/>])/i)
      if (width && height) {
        scene = largerScene(scene, Number(width[1]), Number(height[1]))
      }
    }
  }
  return scene ?? { width: 960, height: 540 }
}

export function DrawingPreview(props: DrawingPreviewProps) {
  const { t } = useTranslation()
  const card = props.mode === 'card'
  const thumbnail = props.mode === 'thumbnail'
  const featured = !thumbnail && props.mode !== 'history'
  const viewport = useMemo(
    () => drawingViewport(props.markup, featured),
    [props.markup, featured]
  )
  const source = useMemo(() => {
    const html = sandboxedDrawing(props.markup, card, props.bootstrap)
    // Unlike srcdoc, a data document doesn't inherit the dashboard's full
    // location (including its query parameters) as document.baseURI.
    if (featured) {
      return { src: `data:text/html;charset=utf-8,${encodeURIComponent(html)}` }
    }
    return { srcDoc: html }
  }, [card, featured, props.markup, props.bootstrap])
  const documentKey = source.src ?? source.srcDoc

  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<Size>({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = ref.current
    if (!element || props.width) return
    setSize(element.getBoundingClientRect())
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize(entry.contentRect)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [props.width])

  const mounted = useRef(false)
  const activeDocument = useRef<string | undefined>(undefined)
  const paint = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    mounted.current = true
    activeDocument.current = documentKey
    return () => {
      mounted.current = false
      activeDocument.current = undefined
      if (paint.current !== undefined) {
        cancelAnimationFrame(paint.current)
        paint.current = undefined
      }
    }
  }, [documentKey])

  function loaded(event: SyntheticEvent<HTMLIFrameElement>) {
    const frame = event.currentTarget
    if (paint.current !== undefined) cancelAnimationFrame(paint.current)
    const loadedDocument = documentKey
    paint.current = requestAnimationFrame(() => {
      paint.current = undefined
      if (
        mounted.current &&
        activeDocument.current === loadedDocument &&
        frame.isConnected
      ) {
        props.onReady?.()
      }
    })
  }

  const ratio = viewport.width / viewport.height
  const width = props.width ?? size.width
  let scale = width > 0 ? width / viewport.width : 1
  if (featured && size.height > 0) {
    scale = Math.min(scale, size.height / viewport.height)
  }
  let style
  if (props.width) style = { width, height: Math.round(width / ratio) }
  else if (!featured) style = { aspectRatio: String(ratio) }

  return (
    <div
      ref={ref}
      className={cn(
        'relative overflow-hidden',
        featured ? 'size-full' : 'rounded border bg-white',
        !featured && !props.width && 'w-full',
        props.mode === 'history' && 'mx-auto',
        props.className,
        card && 'pointer-events-none select-none'
      )}
      style={style}
    >
      <iframe
        key={documentKey}
        ref={props.frameRef}
        onLoad={loaded}
        onError={() => props.onError?.()}
        title={
          card || thumbnail
            ? t('Drawing thumbnail')
            : t('Interactive drawing preview')
        }
        sandbox='allow-scripts'
        referrerPolicy='no-referrer'
        allow={card ? "autoplay 'none'" : undefined}
        inert={card}
        aria-hidden={card || thumbnail || undefined}
        tabIndex={card || thumbnail ? -1 : undefined}
        className={cn(
          'absolute border-0',
          featured
            ? 'top-1/2 left-1/2 bg-white'
            : 'top-0 left-0 origin-top-left',
          (card || props.width) && 'pointer-events-none'
        )}
        style={{
          ...viewport,
          transform: featured
            ? `translate(-50%, -50%) scale(${scale})`
            : `scale(${scale})`,
        }}
        {...source}
      />
    </div>
  )
}

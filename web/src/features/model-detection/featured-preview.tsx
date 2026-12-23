import { nanoid } from 'nanoid'
import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/lib/utils'

import { DrawingPreview } from './drawing-preview'
import captureScript from './drawing-preview-capture.js?raw'
import type { FeaturedContent } from './featured-api'

type FeaturedPreviewProps = {
  artwork: FeaturedContent
  mode: 'card' | 'interactive' | 'capture'
  className?: string
  version?: string
  onCover?: (base64: string) => void
  onReady?: () => void
  onError?: () => void
}

const maxBytes = 512 * 1024
const maxWidth = 960
const maxHeight = 540

// The sender is untrusted even when the window and version match. Bound the
// payload before decoding and read the dimensions from IHDR, not the message.
// The server must still decode and re-encode the PNG before publication.
function isCoverPng(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes / 3) * 4) {
    return false
  }
  let bytes: string
  try {
    bytes = atob(value)
  } catch {
    return false
  }
  if (
    bytes.length < 57 ||
    bytes.length > maxBytes ||
    btoa(bytes) !== value ||
    !bytes.startsWith('\x89PNG\r\n\x1a\n\0\0\0\rIHDR') ||
    !bytes.endsWith('\0\0\0\0IEND\xaeB`\x82')
  ) {
    return false
  }
  const dimensions = new DataView(
    Uint8Array.from(bytes.slice(16, 24), (char) => char.charCodeAt(0)).buffer
  )
  const width = dimensions.getUint32(0)
  const height = dimensions.getUint32(4)
  return width > 0 && width <= maxWidth && height > 0 && height <= maxHeight
}

function CapturePreview(props: {
  markup: string
  className?: string
  version: string
  onCover: (base64: string) => void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [instance] = useState(() => nanoid())
  const notify = useEffectEvent(props.onCover)
  const version = props.version
  useLayoutEffect(() => {
    const source = frame.current?.contentWindow
    if (!source) return
    const receive = (event: MessageEvent<unknown>) => {
      if (event.source !== source || event.origin !== 'null') return
      const data = event.data
      if (
        !data ||
        typeof data !== 'object' ||
        !('type' in data) ||
        data.type !== 'featured-cover' ||
        !('instance' in data) ||
        data.instance !== instance ||
        !('version' in data) ||
        data.version !== version ||
        !('png' in data) ||
        !isCoverPng(data.png)
      ) {
        return
      }
      window.removeEventListener('message', receive)
      notify(data.png)
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [instance, version])

  return (
    <DrawingPreview
      mode='capture'
      frameRef={frame}
      markup={props.markup}
      className={props.className}
      bootstrap={`<script data-instance="${instance}" data-version="${encodeURIComponent(version)}" data-width="${maxWidth}" data-height="${maxHeight}" data-bytes="${maxBytes}">${captureScript}</script>`}
    />
  )
}

function RasterPreview(props: {
  artwork: FeaturedContent
  mode: 'card' | 'interactive'
  className?: string
  onReady?: () => void
  onError?: () => void
}) {
  const { t } = useTranslation()
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const card = props.mode === 'card'
  const source = `data:image/${props.artwork.format};base64,${props.artwork.content}`
  return (
    <img
      key={source}
      src={source}
      alt={card ? '' : t('Detection artwork')}
      draggable={false}
      className={cn(
        'size-full object-contain',
        props.className,
        card && 'pointer-events-none select-none'
      )}
      onLoad={(event) => {
        const image = event.currentTarget
        void image.decode().then(
          () => {
            if (mounted.current && image.isConnected) props.onReady?.()
          },
          () => {
            if (mounted.current && image.isConnected) props.onError?.()
          }
        )
      }}
      onError={() => props.onError?.()}
    />
  )
}

export function FeaturedPreview(props: FeaturedPreviewProps) {
  const { t } = useTranslation()
  const artwork = props.artwork
  if (artwork.format !== 'html') {
    if (props.mode !== 'capture') {
      return (
        <RasterPreview
          artwork={artwork}
          mode={props.mode}
          className={props.className}
          onReady={props.onReady}
          onError={props.onError}
        />
      )
    }
    return (
      <img
        src={`data:image/${artwork.format};base64,${artwork.content}`}
        alt={t('Detection artwork')}
        draggable={false}
        className={cn('size-full object-contain', props.className)}
      />
    )
  }
  if (props.mode === 'capture' && props.version && props.onCover) {
    return (
      <CapturePreview
        key={props.version}
        markup={artwork.content}
        version={props.version}
        onCover={props.onCover}
        className={props.className}
      />
    )
  }
  return (
    <DrawingPreview
      mode={props.mode}
      markup={artwork.content}
      className={props.className}
      onReady={props.onReady}
      onError={props.onError}
    />
  )
}

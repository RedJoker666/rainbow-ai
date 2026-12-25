import {
  ArrowExpand02Icon,
  ArrowShrink02Icon,
  Cancel01Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog'
import { getServerErrorStatus } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

import {
  useFeaturedContent,
  useFeaturedScope,
  type FeaturedItem,
} from './featured-api'
import { FeaturedPreview } from './featured-preview'

const previewReadyTimeout = 12_000

export function FeaturedPlayer(props: {
  id: string
  mode: 'card' | 'interactive'
}) {
  const { t } = useTranslation()
  const scope = useFeaturedScope()
  const query = useFeaturedContent(props.id, true, props.mode)
  const [readyKey, setReadyKey] = useState<string>()
  const [failedKey, setFailedKey] = useState<string>()
  const card = props.mode === 'card'
  const loadKey =
    query.data && query.isFetchedAfterMount && !query.isFetching
      ? `${scope}:${props.id}:${query.dataUpdatedAt}`
      : undefined
  const unavailable = Boolean(loadKey && failedKey === loadKey)
  const ready = Boolean(loadKey && readyKey === loadKey)

  useEffect(() => {
    if (!loadKey) {
      setReadyKey(undefined)
      setFailedKey(undefined)
      return
    }
    if (ready || unavailable) return
    const timeout = window.setTimeout(
      () => setFailedKey(loadKey),
      previewReadyTimeout
    )
    return () => window.clearTimeout(timeout)
  }, [loadKey, ready, unavailable])

  if (unavailable || query.isError) {
    if (card) {
      return (
        <span
          role='status'
          className='pointer-events-none absolute top-3 right-14 left-3 w-fit max-w-[70%] rounded-md bg-black/75 px-2 py-1 text-xs text-white'
        >
          {t('Preview unavailable')}
        </span>
      )
    }
    if (getServerErrorStatus(query.error) === 404) {
      return <p role='alert'>{t('This artwork is no longer available.')}</p>
    }
    return (
      <ErrorState
        className='min-h-0'
        title={t('Could not load artwork.')}
        onRetry={() => {
          setReadyKey(undefined)
          setFailedKey(undefined)
          void query.refetch()
        }}
      />
    )
  }
  // The card and viewer share a resource key, not permission to replay an
  // earlier response. Wait for this mount's publication check to complete.
  if (!query.isFetchedAfterMount || query.isFetching || !query.data) {
    return card ? null : <LoadingState />
  }
  return (
    <>
      {!ready && !card && <LoadingState />}
      <div
        aria-hidden={!ready || undefined}
        inert={!ready || undefined}
        className={cn(
          'absolute inset-0 transition-opacity duration-50 motion-reduce:transition-none',
          ready ? 'opacity-100' : 'opacity-0',
          card && ready && 'pointer-events-none bg-black'
        )}
        onErrorCapture={() => setFailedKey(loadKey)}
      >
        <FeaturedPreview
          key={loadKey}
          artwork={query.data}
          mode={props.mode}
          onReady={() => setReadyKey(loadKey)}
          onError={() => setFailedKey(loadKey)}
        />
      </div>
    </>
  )
}

// The host, not the untrusted artwork, owns fullscreen and the exit controls.
// Keep the viewport-sized dialog when native fullscreen is absent or denied.
function enterFullscreen(popup: HTMLElement) {
  if (document.fullscreenEnabled === false) return
  void popup.requestFullscreen?.().catch(() => {})
}

function exitFullscreen(popup: HTMLElement) {
  if (document.fullscreenElement === popup) {
    void document.exitFullscreen().catch(() => {})
  }
}

export function FeaturedViewer(props: {
  item?: FeaturedItem
  active: boolean
  onClose: () => void
  returnFocus: () => HTMLElement | null
}) {
  const { t } = useTranslation()
  const [maximized, setMaximized] = useState(false)
  const host = useRef<HTMLDivElement | null>(null)
  const attach = useCallback((popup: HTMLDivElement | null) => {
    if (!popup) return
    host.current = popup
    const update = () => setMaximized(document.fullscreenElement === popup)
    document.addEventListener('fullscreenchange', update)
    return () => {
      document.removeEventListener('fullscreenchange', update)
      exitFullscreen(popup)
      host.current = null
    }
  }, [])

  const toggle = maximized ? t('Exit fullscreen') : t('Enter fullscreen')
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
    >
      <DialogContent
        ref={attach}
        showCloseButton={false}
        finalFocus={props.returnFocus}
        className={cn(
          'grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 motion-reduce:animate-none',
          maximized
            ? 'featured-fullscreen inset-0 h-dvh max-h-none max-w-none translate-0 rounded-none sm:max-w-none'
            : 'h-[80dvh] sm:max-w-[min(90vw,72rem)]'
        )}
      >
        <header className='flex min-w-0 items-center gap-2 border-b px-3 py-2'>
          <DialogTitle className='min-w-0 flex-1 truncate leading-normal'>
            {props.item?.title ?? t('Featured artwork')}
          </DialogTitle>
          <Button
            variant='ghost'
            size='icon-lg'
            aria-label={toggle}
            title={toggle}
            onClick={() => {
              if (!host.current) return
              if (maximized) exitFullscreen(host.current)
              else enterFullscreen(host.current)
              setMaximized(!maximized)
            }}
          >
            <HugeiconsIcon
              icon={maximized ? ArrowShrink02Icon : ArrowExpand02Icon}
              aria-hidden='true'
            />
          </Button>
          <DialogClose
            render={<Button variant='outline' size='icon-lg' />}
            aria-label={t('Close')}
            title={t('Close')}
          >
            <HugeiconsIcon icon={Cancel01Icon} aria-hidden='true' />
          </DialogClose>
        </header>
        <div className='relative grid min-h-0 min-w-0 place-items-center overflow-auto bg-black text-white'>
          {!props.item && (
            <p role='alert'>{t('This artwork is no longer available.')}</p>
          )}
          {props.active && props.item && (
            <FeaturedPlayer id={props.item.id} mode='interactive' />
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

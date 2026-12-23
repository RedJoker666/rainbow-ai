import { Album02Icon, ArrowExpand02Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react'
import { useTranslation } from 'react-i18next'

import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  type CarouselApi,
} from '@/components/ui/carousel'
import { useMediaQuery } from '@/hooks/use-media-query'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { useFeaturedCover, type FeaturedItem } from './featured-api'
import { FeaturedPlayer } from './featured-viewer'

function cyclicOffset(
  index: number,
  selected: number,
  count: number,
  loop: boolean
): number {
  let offset = index - selected
  if (loop && Math.abs(offset) > count / 2) {
    offset -= Math.sign(offset) * count
  }
  return offset
}

function coverSchedule(
  items: FeaturedItem[],
  selected: number,
  loop: boolean
): string[] {
  return items
    .map((item, index) => {
      const offset = cyclicOffset(index, selected, items.length, loop)
      return { id: item.id, hasCover: item.has_cover, offset }
    })
    .filter((item) => item.hasCover && Math.abs(item.offset) <= 3)
    .sort(
      (left, right) =>
        Math.abs(left.offset) - Math.abs(right.offset) ||
        left.offset - right.offset
    )
    .slice(0, 7)
    .map((item) => item.id)
}

function useGalleryVisibility(api: CarouselApi) {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!api) return
    const viewport = api.rootNode()
    let inView = false
    const update = () =>
      setVisible(
        inView &&
          !viewport.closest(
            '[inert], [aria-hidden="true"], [data-base-ui-inert]'
          )
      )
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting
      update()
    })
    observer.observe(viewport)
    // Modal portals hide the app, but don't move it out of the viewport.
    const modal = new MutationObserver(update)
    for (let el: HTMLElement | null = viewport; el; el = el.parentElement) {
      modal.observe(el, {
        attributeFilter: ['inert', 'aria-hidden', 'data-base-ui-inert'],
      })
    }
    return () => {
      observer.disconnect()
      modal.disconnect()
    }
  }, [api])
  return visible
}

export function FeaturedCarousel(props: {
  index: number
  items: FeaturedItem[]
  enabled: boolean
  onSelect: (id: string) => void
  onOpen: (id: string) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [api, setApi] = useState<CarouselApi>()
  const [moving, setMoving] = useState(false)
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const inView = useGalleryVisibility(api)
  const enabled = props.enabled && inView
  const multiple = props.items.length > 1
  const loop = props.items.length >= 4
  const covers = useMemo(
    () => coverSchedule(props.items, props.index, loop),
    [loop, props.index, props.items]
  )
  const [requestedCovers, setRequestedCovers] = useState<Set<string>>(
    () => new Set(covers.slice(0, 1))
  )
  const hover = useRef<number | undefined>(undefined)
  const queuedHover = useRef<number | undefined>(undefined)
  const locked = useRef(false)
  const dragging = useRef(false)
  const cancelHover = useCallback(() => {
    window.clearTimeout(hover.current)
    hover.current = undefined
    queuedHover.current = undefined
  }, [])

  useEffect(() => {
    if (!enabled) return
    setRequestedCovers((previous) => {
      const next = new Set(covers.filter((id) => previous.has(id)))
      const first = covers[0]
      if (first && !next.has(first)) next.add(first)
      return next
    })
  }, [covers, enabled])
  useEffect(() => {
    if (!enabled) return
    const next = covers.find((id) => !requestedCovers.has(id))
    if (!next) return
    const timer = window.setTimeout(() => {
      setRequestedCovers((previous) => {
        if (!covers.includes(next)) return previous
        const retained = new Set(covers.filter((id) => previous.has(id)))
        retained.add(next)
        return retained
      })
    }, 0)
    return () => window.clearTimeout(timer)
  }, [covers, enabled, requestedCovers])

  // Set the initial snap before revealing the track. Do not retain startIndex
  // in opts: switching loop modes would reset the user's current selection.
  useLayoutEffect(() => {
    if (api && api.selectedScrollSnap() !== props.index) {
      api.reInit({ startIndex: props.index })
    }
  }, [api, props.index, props.items])

  const { items, onSelect } = props
  useEffect(() => {
    if (!api) return
    const select = () => {
      const index = api.selectedScrollSnap()
      if (!items[index]) return
      window.clearTimeout(hover.current)
      hover.current = undefined
      locked.current = true
      setMoving(dragging.current || !reduced)
      onSelect(items[index].id)
      if (api.rootNode().parentElement?.contains(document.activeElement)) {
        api
          .slideNodes()
          [index]?.querySelector('button')
          ?.focus({ preventScroll: true })
      }
    }
    const settle = () => {
      setMoving(false)
      const queued = queuedHover.current
      queuedHover.current = undefined
      if (queued !== undefined && queued !== api.selectedScrollSnap()) {
        hover.current = window.setTimeout(() => {
          hover.current = undefined
          api.scrollTo(queued)
        }, 200)
      }
    }
    const down = () => {
      cancelHover()
      dragging.current = true
    }
    const up = () => {
      dragging.current = false
      // Embla's drag release uses its own momentum even with duration: 0.
      if (reduced) api.scrollTo(api.selectedScrollSnap(), true)
    }
    const scroll = () => {
      if (dragging.current) setMoving(true)
    }
    api
      .on('select', select)
      .on('settle', settle)
      .on('reInit', settle)
      .on('pointerDown', down)
      .on('pointerUp', up)
      .on('scroll', scroll)
    return () => {
      cancelHover()
      api
        .off('select', select)
        .off('settle', settle)
        .off('reInit', settle)
        .off('pointerDown', down)
        .off('pointerUp', up)
        .off('scroll', scroll)
    }
  }, [api, cancelHover, items, onSelect, reduced])
  useEffect(() => {
    if (!enabled) cancelHover()
  }, [cancelHover, enabled])

  function hoverCard(event: PointerEvent, index: number) {
    if (!enabled || dragging.current) return
    if (event.pointerType !== 'mouse' || event.buttons) {
      return
    }
    // A slide can move under a stationary pointer. Require new physical mouse
    // movement before arming another dwell so a single hover never cascades.
    const moved = event.movementX !== 0 || event.movementY !== 0
    if (moved) locked.current = false
    if (moving) {
      // Keep a deliberate move that lands while the previous shift is still
      // settling. A stationary pointer must not queue another shift.
      if (moved && index !== props.index) queuedHover.current = index
      return
    }
    if (
      locked.current ||
      index === props.index ||
      hover.current !== undefined
    ) {
      return
    }
    queuedHover.current = undefined
    hover.current = window.setTimeout(() => {
      hover.current = undefined
      api?.scrollTo(index)
    }, 200)
  }

  return (
    <Carousel
      aria-label={t('Featured artwork')}
      setApi={setApi}
      opts={{
        align: 'center',
        containScroll: false,
        loop,
        watchFocus: false,
        watchDrag: multiple,
        duration: reduced ? 0 : 24,
      }}
    >
      <header className='flex items-center gap-3'>
        <h2 className='flex min-w-0 items-center gap-2 font-semibold'>
          <HugeiconsIcon icon={Album02Icon} aria-hidden='true' size={20} />
          {t('Featured artwork')}
        </h2>
        {multiple && (
          <>
            <span className='bg-border h-px flex-1' aria-hidden='true' />
            <span
              className='text-muted-foreground shrink-0 font-mono text-xs tabular-nums'
              aria-live='polite'
            >
              <span className='text-foreground'>
                {formatNumber(props.index + 1, locale)}
              </span>
              {' / '}
              {formatNumber(items.length, locale)}
            </span>
            <CarouselPrevious
              aria-label={t('Previous artwork')}
              size='icon-lg'
              className='static translate-y-0 rounded-full'
            />
            <CarouselNext
              aria-label={t('Next artwork')}
              size='icon-lg'
              className='static translate-y-0 rounded-full'
            />
          </>
        )}
      </header>
      <CarouselContent
        data-moving={moving || undefined}
        data-entering={api && !reduced ? '' : undefined}
        data-window={loop ? Math.min(items.length, 7) : undefined}
        className={cn('featured-track ml-0 select-none', !api && 'invisible')}
      >
        {items.map((item, index) => {
          // The physical slide on the opposite end is moved by Embla, never
          // cloned. Give that same node its depth relative to the nearest end.
          const offset = cyclicOffset(index, props.index, items.length, loop)
          const depth = Math.abs(offset)
          return (
            <CarouselItem
              key={item.id}
              className='featured-slot flex justify-center pl-0'
              data-depth={depth}
              data-side={Math.sign(offset)}
              aria-hidden={depth > 3}
              style={
                {
                  '--enter-delay': `${Math.min(depth, 3) * 30}ms`,
                } as CSSProperties
              }
            >
              {depth <= 3 && (
                <div
                  className='featured-cover relative isolate shrink-0 overflow-hidden'
                  style={
                    {
                      '--hue': Number.parseInt(item.id.slice(-4), 16) % 360,
                    } as CSSProperties
                  }
                  onPointerEnter={(event) => hoverCard(event, index)}
                  onPointerMove={(event) => hoverCard(event, index)}
                  onPointerLeave={cancelHover}
                  onPointerCancel={cancelHover}
                >
                  {item.has_cover &&
                    enabled &&
                    requestedCovers.has(item.id) && (
                      <StaticCover id={item.id} />
                    )}
                  <CoverButton
                    item={item}
                    current={depth === 0}
                    onOpen={() => {
                      cancelHover()
                      api?.scrollTo(index, true)
                      setMoving(false)
                      props.onSelect(item.id)
                      props.onOpen(item.id)
                    }}
                  />
                  {depth === 0 && enabled && !moving && (
                    <FeaturedPlayer id={item.id} mode='card' />
                  )}
                </div>
              )}
            </CarouselItem>
          )
        })}
      </CarouselContent>
    </Carousel>
  )
}

function CoverButton(props: {
  item: FeaturedItem
  current: boolean
  onOpen: () => void
}) {
  const { t } = useTranslation()
  const { item } = props
  return (
    <Button
      type='button'
      aria-label={t('Open artwork: {{title}}', {
        title: `${item.title} · ${item.model} · ${item.group}`,
      })}
      aria-current={props.current}
      aria-haspopup='dialog'
      tabIndex={props.current ? 0 : -1}
      variant='ghost'
      className='featured-trigger absolute inset-0 z-10 size-full cursor-pointer items-end rounded-none border-0 p-0 text-left'
      onClick={props.onOpen}
    >
      <span className='featured-caption grid w-full min-w-0 gap-2'>
        <span
          className='truncate font-serif leading-tight font-bold'
          title={item.title}
        >
          {item.title}
        </span>
        <span className='flex min-w-0 gap-1.5'>
          <StatusBadge
            copyable={false}
            variant='purple'
            label={item.model}
            className='featured-model'
          />
          <StatusBadge
            copyable={false}
            variant='blue'
            label={item.group}
            className='featured-group'
          />
        </span>
      </span>
      {props.current && (
        <span className='absolute top-3 right-3 rounded-full bg-black/60 p-2 text-white ring-1 ring-white/25'>
          <HugeiconsIcon icon={ArrowExpand02Icon} aria-hidden='true' />
        </span>
      )}
    </Button>
  )
}

function StaticCover(props: { id: string }) {
  const cover = useFeaturedCover(props.id, true)
  const blob = cover.data
  const attach = useCallback(
    (image: HTMLImageElement | null) => {
      if (!image || !blob) return
      const url = URL.createObjectURL(blob)
      image.hidden = false
      image.src = url
      return () => URL.revokeObjectURL(url)
    },
    [blob]
  )
  if (!cover.isSuccess) return null
  return (
    <img
      ref={attach}
      alt=''
      draggable={false}
      className='pointer-events-none absolute inset-0 size-full object-cover'
      onError={(event) => {
        event.currentTarget.hidden = true
      }}
    />
  )
}

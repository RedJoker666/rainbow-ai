import { ChevronLeft, ChevronRight, Play, Star } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useMediaQuery } from '@/hooks/use-media-query'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import { useFeaturedCover, type FeaturedItem } from './featured-api'
import { FeaturedPlayer } from './featured-viewer'
import { authorLabel, roundTime } from './history-presentation'

export function FeaturedCarousel(props: {
  items: FeaturedItem[]
  index: number
  onSelect: (id: string) => void
  onOpen: (id: string) => void
}) {
  const { t, i18n } = useTranslation()
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [all, setAll] = useState(false)
  const [search, setSearch] = useState('')
  const track = useRef<HTMLDivElement>(null)
  const [first] = useState(props.items[props.index]?.id)
  const start = Math.max(
    0,
    props.items.findIndex((item) => item.id === first)
  )
  const items = [
    ...props.items.slice(start),
    ...props.items.slice(0, start),
  ].filter(
    (item) =>
      !all ||
      [item.model, item.title, item.preset_id].some((v) =>
        v?.toLowerCase().includes(search.trim().toLowerCase())
      )
  )
  const move = (direction: number) => {
    const node = track.current
    if (node) {
      node.scrollBy({
        left: direction * node.clientWidth * 0.85,
        behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)')
          .matches
          ? 'instant'
          : 'smooth',
      })
    }
  }
  return (
    <section className='grid min-w-0 gap-3' aria-label={t('Featured artwork')}>
      <header className='flex flex-wrap items-center gap-2'>
        <h2 className='mr-auto flex items-center gap-2 text-base font-semibold'>
          <Star className='size-4 fill-amber-400 text-amber-500' />
          {t('Featured artwork')}
        </h2>
        {all ? (
          <Input
            type='search'
            aria-label={t('Model or prompt')}
            placeholder={t('Model or prompt')}
            className='w-48'
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        ) : (
          items.length > 1 && (
            <>
              <Button
                size='icon-sm'
                variant='outline'
                aria-label={t('Previous')}
                onClick={() => move(-1)}
              >
                <ChevronLeft />
              </Button>
              <Button
                size='icon-sm'
                variant='outline'
                aria-label={t('Next')}
                onClick={() => move(1)}
              >
                <ChevronRight />
              </Button>
            </>
          )
        )}
        <Button
          size='sm'
          variant='ghost'
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? t('Collapse') : t('View all')}
        </Button>
      </header>
      <div
        ref={track}
        data-cover-track={all ? undefined : ''}
        className={
          all
            ? 'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'
            : 'flex min-w-0 snap-x [scrollbar-width:none] gap-4 overflow-x-auto p-1'
        }
      >
        {items.map((item) => (
          <button
            type='button'
            key={item.id}
            aria-current={item.id === props.items[props.index]?.id}
            onClick={() => {
              props.onSelect(item.id)
              props.onOpen(item.id)
            }}
            aria-label={`${item.title} · ${item.model} · ${item.group} · ${authorLabel(t, item)}`}
            className='group bg-card ring-foreground/10 focus-visible:ring-ring hover:ring-primary/50 min-w-0 shrink-0 basis-[82%] snap-start overflow-hidden rounded-xl text-start ring-1 outline-none focus-visible:ring-2 sm:basis-[46%] lg:basis-[31%] xl:basis-[24%]'
          >
            <span className='bg-muted relative grid aspect-video place-items-center overflow-hidden'>
              <span
                aria-hidden='true'
                className='px-5 text-center font-semibold break-words'
              >
                {item.title}
              </span>
              {item.has_cover && <StaticCover id={item.id} />}
              {!reducedMotion && !all && <ArtworkAutoplay id={item.id} />}
              <span className='absolute inset-0 grid place-items-center bg-black/35 text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 motion-safe:transition-opacity'>
                <Play className='size-10 rounded-full bg-black/50 p-2' />
              </span>
            </span>
            <span className='grid gap-1 p-3'>
              <strong className='truncate text-sm'>{item.title}</strong>
              <span className='flex min-w-0 gap-1.5'>
                <StatusBadge
                  copyable={false}
                  variant='purple'
                  className='featured-model'
                  label={item.model}
                />
                <StatusBadge
                  copyable={false}
                  variant='blue'
                  className='featured-group'
                  label={item.group}
                />
              </span>
              <span className='text-muted-foreground flex flex-wrap items-center gap-x-1.5 text-xs'>
                <span>{authorLabel(t, item)}</span>
                {item.created_at != null && item.created_at > 0 && (
                  <time
                    dateTime={new Date(item.created_at * 1000).toISOString()}
                  >
                    · {roundTime(item.created_at, locale)}
                  </time>
                )}
                {item.duration
                  ? ` · ${formatNumber(item.duration, locale)} s`
                  : null}
              </span>
            </span>
          </button>
        ))}
        {!items.length && <p>{t('No results found')}</p>}
      </div>
    </section>
  )
}

function ArtworkAutoplay({ id }: { id: string }) {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined')
  const observe = useCallback((node: HTMLSpanElement | null) => {
    if (!node || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (node.closest('[hidden]')) return
        setNear(entry.isIntersecting)
      },
      { root: node.closest('[data-cover-track]'), rootMargin: '0px 15%' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return (
    <span ref={observe} className='pointer-events-none absolute inset-0'>
      {near && <FeaturedPlayer mode='card' id={id} />}
    </span>
  )
}

export function StaticCover(props: { id: string; onUnavailable?: () => void }) {
  const [requested, setRequested] = useState(
    typeof IntersectionObserver === 'undefined'
  )
  const observe = useCallback((node: HTMLSpanElement | null) => {
    if (!node || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        // Keep the loaded image and object URL until this card leaves the collection.
        setRequested(true)
        observer.disconnect()
      },
      { root: node.closest('[data-cover-track]'), rootMargin: '30% 30%' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const cover = useFeaturedCover(props.id, requested)
  const { onUnavailable } = props
  useEffect(() => {
    if (cover.isError) onUnavailable?.()
  }, [cover.isError, onUnavailable])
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

  return (
    <span ref={observe} className='absolute inset-0'>
      {cover.isSuccess && (
        <img
          ref={attach}
          alt=''
          draggable={false}
          loading='lazy'
          decoding='async'
          className='pointer-events-none absolute inset-0 size-full bg-white object-cover'
          onError={(event) => {
            event.currentTarget.hidden = true
            onUnavailable?.()
          }}
        />
      )}
    </span>
  )
}

import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { StatusBadge } from '@/components/status-badge'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { extractDrawingMarkup } from './drawing-markup'
import { DrawingPreview } from './drawing-preview'
import {
  getDetectionArtwork,
  getDetectionDetail,
  historyKey,
  type DetectionRound,
} from './history-api'
import {
  drawingPresetTitle,
  drawingReviewEntries,
  executionLabel,
  failureLabel,
  resultLabel,
  roundTime,
  roundTone,
} from './history-presentation'
import { Report } from './report'

export function ArtworkImage(props: {
  id: string
  thumbnail?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const query = useQuery({
    queryKey: [...historyKey, 'artwork', props.id],
    queryFn: ({ signal }) => getDetectionArtwork(props.id, signal),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    meta: { errorToast: false },
  })
  const [image, setImage] = useState<{ blob: Blob; url: string }>()
  useEffect(() => {
    if (!query.data) return
    const url = URL.createObjectURL(query.data)
    setImage({ blob: query.data, url })
    return () => URL.revokeObjectURL(url)
  }, [query.data])
  if (query.isError) {
    return (
      <span className='text-muted-foreground text-sm'>
        {t('Could not load artwork.')}
      </span>
    )
  }
  if (!image || image.blob !== query.data) {
    return (
      <span role='status' className='text-muted-foreground text-sm'>
        {t('Loading')}
      </span>
    )
  }
  return (
    <img
      src={image.url}
      alt={props.thumbnail ? '' : t('Detection artwork')}
      width={512}
      height={512}
      className={
        props.thumbnail
          ? 'size-16 rounded object-cover'
          : (props.className ??
            'mx-auto aspect-square w-full max-w-[512px] rounded border object-contain')
      }
    />
  )
}

export function HtmlArtworkPreview(props: { reply: string }) {
  return (
    <DrawingPreview mode='history' markup={extractDrawingMarkup(props.reply)} />
  )
}

// A small live preview. Scripts run so JS-driven scenes keep animating, and the
// scene's own controls stay visible; only the frame is non-interactive. With
// `fill`, the frame takes the container width at the artwork's own aspect ratio
// (for a large on-card preview); otherwise it is scaled down to a fixed size.
// Both paths render at a stable virtual width so fixed-size HTML stays complete.
export function DrawingThumbnail(props: {
  reply: string
  width?: number
  fill?: boolean
  className?: string
}) {
  return (
    <DrawingPreview
      mode='thumbnail'
      markup={extractDrawingMarkup(props.reply)}
      width={props.fill ? undefined : (props.width ?? 320)}
      className={props.className}
    />
  )
}

// Picks the right preview for a round: an HTML model reply renders a live frame
// from its detail payload, while raster rounds use the stored PNG.
export function RoundThumbnail(props: {
  round: DetectionRound
  width?: number
  fill?: boolean
  className?: string
}) {
  const width = props.width ?? 320
  const height = Math.round((width * 9) / 16)
  const isHtml = props.round.result === 'html'
  const query = useQuery({
    queryKey: [...historyKey, 'detail', props.round.id],
    queryFn: ({ signal }) => getDetectionDetail(props.round.id, signal),
    enabled: isHtml,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    meta: { errorToast: false },
  })
  if (!isHtml) {
    return props.round.has_artwork ? (
      <ArtworkImage id={props.round.id} thumbnail />
    ) : null
  }
  if (query.isError) {
    return (
      <span className={cn('text-muted-foreground text-xs', props.className)}>
        —
      </span>
    )
  }
  if (query.isPending || !query.data?.snapshot.reply) {
    return props.fill ? (
      <div
        className={cn('w-full animate-pulse rounded bg-muted', props.className)}
        style={{ aspectRatio: '16 / 9' }}
      />
    ) : (
      <div
        className={cn('animate-pulse rounded bg-muted', props.className)}
        style={{ width, height }}
      />
    )
  }
  return (
    <DrawingThumbnail
      reply={query.data.snapshot.reply}
      width={width}
      fill={props.fill}
      className={props.className}
    />
  )
}

export function HistoryDetail(props: {
  id: string
  onClose: () => void
  returnFocus: () => HTMLElement | null
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const query = useQuery({
    queryKey: [...historyKey, 'detail', props.id],
    queryFn: ({ signal }) => getDetectionDetail(props.id, signal),
    enabled: Boolean(props.id),
    meta: { errorToast: false },
  })
  const detail = query.data
  const round = detail?.round
  const sampleStateLabel = (sample: {
    state: string
    used: boolean
    failure?: string
  }) => {
    if (sample.state === 'returned') {
      return sample.used ? t('Used for scoring') : t('Not scored')
    }
    if (sample.state === 'failed') {
      return failureLabel(t, sample.failure ?? '')
    }
    return t('Not scored')
  }
  return (
    <Sheet
      open={Boolean(props.id)}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
    >
      <SheetContent
        finalFocus={props.returnFocus}
        className='w-full gap-0 overflow-y-auto sm:max-w-2xl'
      >
        <SheetHeader className='border-b pr-14'>
          <SheetTitle>{round?.model ?? t('Detection details')}</SheetTitle>
          <SheetDescription>
            {round
              ? `${round.group} · ${roundTime(round.created_at, locale)}`
              : t('Detection details')}
          </SheetDescription>
        </SheetHeader>
        <div className='grid gap-5 p-4 sm:p-6'>
          {query.isPending && <p role='status'>{t('Loading')}</p>}
          {query.isError && (
            <p role='alert'>{t('Could not load detection history.')}</p>
          )}
          {detail && round && (
            <>
              <div className='flex flex-wrap items-center gap-2'>
                <span>
                  {round.kind === 'fingerprint'
                    ? t('Fingerprint detection')
                    : t('Drawing detection')}
                </span>
                <StatusBadge
                  copyable={false}
                  variant={roundTone(round)}
                  label={executionLabel(t, round.execution)}
                />
                {resultLabel(t, round) && (
                  <StatusBadge
                    copyable={false}
                    variant={roundTone(round)}
                    label={resultLabel(t, round)}
                  />
                )}
              </div>
              {round.preset_id && (
                <p className='text-muted-foreground'>
                  {drawingPresetTitle(
                    t,
                    round.preset_id,
                    detail.snapshot.preset_title,
                    detail.snapshot.custom_review
                  )}{' '}
                  · {t('Version')} {round.preset_version}
                </p>
              )}
              {detail.snapshot.elapsed_ms !== undefined && (
                <p>
                  {t('Elapsed time')} ·{' '}
                  {formatNumber(detail.snapshot.elapsed_ms / 1000, locale)} s
                </p>
              )}
              {detail.snapshot.reply ? (
                <HtmlArtworkPreview reply={detail.snapshot.reply} />
              ) : (
                round.has_artwork && <ArtworkImage id={round.id} />
              )}
              {detail.snapshot.reply && (
                <details className='grid gap-2 rounded border p-3 text-sm'>
                  <summary className='cursor-pointer font-medium'>
                    {t('View source')}
                  </summary>
                  <pre className='bg-muted mt-2 max-h-96 overflow-auto rounded p-3 text-xs break-all whitespace-pre-wrap'>
                    {detail.snapshot.reply}
                  </pre>
                </details>
              )}
              {detail.snapshot.prompt && (
                <details className='grid rounded border p-3 text-sm'>
                  <summary className='cursor-pointer font-medium'>
                    {t('Prompt sent to the model')}
                  </summary>
                  <p className='mt-2 whitespace-pre-wrap'>
                    {detail.snapshot.prompt}
                  </p>
                </details>
              )}
              {detail.snapshot.visual_review?.length ? (
                <section className='grid gap-2 text-sm'>
                  <h3 className='font-medium'>
                    {t('Visual review checklist')}
                  </h3>
                  <ul className='text-muted-foreground list-disc ps-4'>
                    {drawingReviewEntries(
                      t,
                      detail.snapshot.visual_review,
                      detail.snapshot.custom_review
                    ).map((entry) => (
                      <li
                        key={entry.key}
                        className='break-words whitespace-pre-wrap'
                      >
                        {entry.label}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {round.failure && (
                <p className='text-muted-foreground'>
                  {failureLabel(t, round.failure)}
                </p>
              )}
              {detail.snapshot.checks && (
                <ul className='grid gap-2' aria-label={t('Drawing checks')}>
                  {detail.snapshot.checks.map((check) => (
                    <li
                      key={check.rule}
                      className='flex items-center justify-between gap-2 border-b pb-2'
                    >
                      <span>
                        {check.rule === 'svg_allowlist' &&
                          t('Allowed SVG elements and attributes')}
                        {check.rule === 'animated_raster' &&
                          t('Animated raster preview with visible motion')}
                        {check.rule === 'static_png_512' &&
                          t('Static PNG, 512 × 512')}
                      </span>
                      <StatusBadge
                        copyable={false}
                        variant={check.passed ? 'success' : 'danger'}
                        label={check.passed ? t('Passed') : t('Failed')}
                      />
                    </li>
                  ))}
                </ul>
              )}
              {detail.snapshot.samples && (
                <ul className='grid gap-2' aria-label={t('Samples')}>
                  {detail.snapshot.samples.map((sample) => (
                    <li
                      key={sample.index}
                      className='flex flex-wrap items-center justify-between gap-2 border-b pb-2'
                    >
                      <span>
                        {t('Sample {{index}}', {
                          index: formatNumber(sample.index, locale),
                        })}
                      </span>
                      <span className='font-mono tabular-nums'>
                        {formatNumber(sample.parsed, locale)} /{' '}
                        {formatNumber(sample.expected, locale)}
                      </span>
                      <span>{sampleStateLabel(sample)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {detail.snapshot.report && (
                <Report report={detail.snapshot.report} />
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

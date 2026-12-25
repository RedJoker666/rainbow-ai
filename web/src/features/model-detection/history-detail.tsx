import { useQuery } from '@tanstack/react-query'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { extractDrawingMarkup } from './drawing-markup'
import { DrawingPreview } from './drawing-preview'
import { useFeaturedScope } from './featured-api'
import { StaticCover } from './featured-carousel'
import {
  getDetectionArtwork,
  getDetectionDetail,
  historyKey,
  type DetectionRound,
  type DetectionDetail,
  type HistoryFilters,
} from './history-api'
import {
  authorLabel,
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

export function RoundThumbnail({
  round,
  title,
  width,
  live = false,
}: {
  round: DetectionRound
  title?: string
  width?: number
  live?: boolean
}) {
  const { t } = useTranslation()
  const [visible, setVisible] = useState(
    typeof IntersectionObserver === 'undefined'
  )
  const [coverUnavailable, setCoverUnavailable] = useState(false)
  const observe = useCallback((node: HTMLDivElement | null) => {
    if (!node || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting),
      { rootMargin: '200px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const detail = useQuery({
    queryKey: [...historyKey, 'thumbnail', round.id],
    queryFn: ({ signal }) => getDetectionDetail(round.id, signal),
    enabled:
      visible &&
      live &&
      round.has_artwork &&
      round.result === 'html' &&
      (!round.featured_id || coverUnavailable),
    staleTime: Infinity,
    retry: false,
    meta: { errorToast: false },
  })
  if (!round.has_artwork) return null
  if (round.result === 'rendered') {
    return <ArtworkImage id={round.id} thumbnail />
  }
  return (
    <div
      ref={observe}
      style={width ? { width } : undefined}
      className='bg-muted relative grid aspect-video place-items-center overflow-hidden rounded-lg text-xs'
    >
      <span className='line-clamp-3 px-3 text-center font-medium'>
        {title || detail.data?.snapshot.preset_title || t('Artwork')}
      </span>
      {round.featured_id && (
        <StaticCover
          id={round.featured_id}
          onUnavailable={() => setCoverUnavailable(true)}
        />
      )}
      {visible && detail.data?.snapshot.reply && (
        <div className='pointer-events-none absolute inset-0'>
          <DrawingPreview
            mode='card'
            markup={extractDrawingMarkup(detail.data.snapshot.reply)}
          />
        </div>
      )}
    </div>
  )
}

const CodeBlock = lazy(async () => ({
  default: (await import('@/components/ai-elements/code-block')).CodeBlock,
}))
const FeaturedPublish = lazy(() => import('./featured-publish'))
export function SourceCode({
  value,
  id,
  draft = false,
}: {
  value: string
  id: string
  draft?: boolean
}) {
  const { t } = useTranslation()
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([value], { type: 'text/plain;charset=utf-8' })
    )
    const link = document.createElement('a')
    link.href = url
    link.download = `${id}.html`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const plain = (
    <pre className='bg-muted max-h-[65vh] overflow-auto rounded-lg p-4 text-xs break-all whitespace-pre-wrap'>
      {value}
    </pre>
  )
  return (
    <div className='grid min-w-0 gap-2'>
      {!draft && (
        <div className='flex justify-end gap-2'>
          <CopyButton value={value} />
          <Button size='sm' variant='outline' onClick={download}>
            {t('Download')}
          </Button>
        </div>
      )}
      {value.length > 200000 ? (
        plain
      ) : (
        <Suspense fallback={plain}>
          <CodeBlock language='html' showLineNumbers code={value} />
        </Suspense>
      )}
    </div>
  )
}

export function ArtworkCanvas({ detail }: { detail: DetectionDetail }) {
  const { t } = useTranslation()
  const [revision, setRevision] = useState(0)
  const [full, setFull] = useState(false)
  const { round, snapshot } = detail
  return (
    <div
      className={cn(
        'bg-background grid min-w-0 content-center gap-2',
        full && 'fixed inset-0 z-50 p-4'
      )}
    >
      <div className='relative aspect-video max-h-[85dvh] min-w-0 overflow-hidden rounded-xl border bg-white'>
        {snapshot.reply ? (
          <DrawingPreview
            mode='interactive'
            key={revision}
            restricted={Boolean(snapshot.template_version)}
            technology={snapshot.technology}
            markup={extractDrawingMarkup(snapshot.reply)}
          />
        ) : (
          <ArtworkImage id={round.id} className='size-full object-contain' />
        )}
      </div>
      <div className='flex flex-wrap justify-end gap-2'>
        {snapshot.reply && (
          <Button
            size='sm'
            variant='outline'
            onClick={() => setRevision((v) => v + 1)}
          >
            {t('Reload preview')}
          </Button>
        )}
        <Button size='sm' variant='outline' onClick={() => setFull(!full)}>
          {full ? t('Exit fullscreen') : t('Fullscreen')}
        </Button>
      </div>
    </div>
  )
}

function FingerprintResult({ detail }: { detail: DetectionDetail }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const { round, snapshot } = detail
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
    <>
      {round.failure && <p>{failureLabel(t, round.failure)}</p>}
      {!round.failure && !snapshot.report && !snapshot.samples?.length && (
        <p>{resultLabel(t, round) ?? executionLabel(t, round.execution)}</p>
      )}
      {snapshot.samples && (
        <ul className='grid gap-2' aria-label={t('Samples')}>
          {snapshot.samples.map((sample) => (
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
      {snapshot.report && <Report report={snapshot.report} />}
    </>
  )
}

export function InlineFingerprintDetail({ id }: { id: string }) {
  const { t } = useTranslation()
  const scope = useFeaturedScope()
  const query = useQuery({
    queryKey: [...historyKey, 'fingerprint', scope, id],
    queryFn: ({ signal }) => getDetectionDetail(id, signal),
    staleTime: 30_000,
    gcTime: 30_000,
    retry: false,
    refetchInterval: (q) =>
      q.state.data?.round.execution === 'running' ? 5000 : false,
    meta: { errorToast: false },
  })
  if (query.isPending) return <LoadingState inline message={t('Loading')} />
  if (query.isError) {
    return (
      <ErrorState
        className='min-h-0'
        title={t('Could not load detection history.')}
        onRetry={() => void query.refetch()}
      />
    )
  }
  return <FingerprintResult detail={query.data} />
}

export function HistoryDetail(props: {
  id: string
  onClose: () => void
  filters?: HistoryFilters
  onNavigate: (id: string) => void
  onRetry: (round: DetectionRound) => void
  onCompare: (id: string) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const query = useQuery({
    queryKey: [...historyKey, 'detail', props.id, props.filters],
    queryFn: ({ signal }) =>
      getDetectionDetail(props.id, signal, props.filters),
    enabled: Boolean(props.id),
    gcTime: 0,
    refetchInterval: (q) =>
      q.state.data?.round.execution === 'running' ? 5000 : false,
    meta: { errorToast: false },
  })
  const detail = query.data
  const round = detail?.round
  const admin = useFeaturedScope(true)
  const shareLink = new URL('/model-detection', window.location.origin)
  shareLink.searchParams.set('tab', round?.kind ?? 'all')
  shareLink.searchParams.set('round', props.id)
  const [publish, setPublish] = useState(false)
  if (!props.id) return null
  return (
    <article
      aria-label={round?.model ?? t('Detection details')}
      className='mx-auto grid w-full max-w-6xl min-w-0 grid-cols-1 gap-4'
    >
      <header className='flex flex-wrap items-center gap-2 border-b pb-4'>
        <Button variant='outline' onClick={props.onClose}>
          {t('Back')}
        </Button>
        <div className='mr-auto min-w-0'>
          <h2 className='text-lg font-semibold break-all'>{round?.model}</h2>
          {round && (
            <p className='text-muted-foreground text-xs'>
              {round.group} · {authorLabel(t, round)} ·{' '}
              {roundTime(round.created_at, locale)}
            </p>
          )}
        </div>
        <Button
          variant='outline'
          disabled={!detail?.older}
          onClick={() => detail?.older && props.onNavigate(detail.older)}
        >
          {t('Previous round')}
        </Button>
        <Button
          variant='outline'
          disabled={!detail?.newer}
          onClick={() => detail?.newer && props.onNavigate(detail.newer)}
        >
          {t('Next round')}
        </Button>
        <CopyButton value={shareLink.href} aria-label={t('Copy link')} />
      </header>
      <div className='grid min-w-0 grid-cols-1 gap-4'>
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
            {round.kind === 'drawing' && (
              <>
                {round.has_artwork ? (
                  <ArtworkCanvas detail={detail} />
                ) : (
                  round.execution === 'completed' && (
                    <p>{t('Artwork expired')}</p>
                  )
                )}
                <div className='flex flex-wrap gap-2'>
                  <Button
                    variant='outline'
                    onClick={() => props.onRetry(round)}
                  >
                    {t('Run again')}
                  </Button>
                  {round.has_artwork && (
                    <Button
                      variant='outline'
                      onClick={() => props.onCompare(round.id)}
                    >
                      {t('Compare')}
                    </Button>
                  )}
                  {Boolean(admin) &&
                    round.has_artwork &&
                    !round.featured_id && (
                      <Button onClick={() => setPublish(true)}>
                        {t('Set as featured')}
                      </Button>
                    )}
                  {round.featured_id && <span>{t('Featured artwork')}</span>}
                  {Boolean(admin) && publish && (
                    <Suspense>
                      <FeaturedPublish
                        roundID={round.id}
                        onClose={() => setPublish(false)}
                      />
                    </Suspense>
                  )}
                </div>
                <Tabs defaultValue='requirements' className='min-w-0'>
                  <TabsList
                    variant='line'
                    className='w-full justify-start overflow-auto'
                  >
                    <TabsTrigger value='requirements'>
                      {t('Visual review checklist')}
                    </TabsTrigger>
                    <TabsTrigger value='prompt'>
                      {t('Prompt sent to the model')}
                    </TabsTrigger>
                    {detail.snapshot.reply && (
                      <TabsTrigger value='code'>{t('View source')}</TabsTrigger>
                    )}
                  </TabsList>
                  <TabsContent value='requirements'>
                    <ul className='grid list-disc gap-2 ps-5 text-sm'>
                      {drawingReviewEntries(
                        t,
                        detail.snapshot.visual_review ?? [],
                        detail.snapshot.custom_review
                      ).map((entry) => (
                        <li key={entry.key}>{entry.label}</li>
                      ))}
                    </ul>
                  </TabsContent>
                  <TabsContent value='prompt'>
                    {detail.snapshot.prompt ? (
                      <>
                        <CopyButton value={detail.snapshot.prompt} />
                        <p className='break-all whitespace-pre-wrap'>
                          {detail.snapshot.prompt}
                        </p>
                      </>
                    ) : (
                      t('Unavailable')
                    )}
                  </TabsContent>
                  {detail.snapshot.reply && (
                    <TabsContent value='code'>
                      <SourceCode value={detail.snapshot.reply} id={round.id} />
                    </TabsContent>
                  )}
                </Tabs>
              </>
            )}
            {round.kind === 'drawing' && round.failure && (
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
            {round.kind === 'fingerprint' && (
              <FingerprintResult detail={detail} />
            )}
          </>
        )}
      </div>
    </article>
  )
}

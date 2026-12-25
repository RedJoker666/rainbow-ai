import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import {
  ChevronDown,
  Fingerprint,
  ImageIcon,
  RefreshCw,
  Star,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { dotColorMap } from '@/components/status-badge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from '@/components/ui/hover-card'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { summarizeDetectionReport, verdictLabel } from './detection-summary'
import { extractDrawingMarkup } from './drawing-markup'
import { DrawingPreview } from './drawing-preview'
import { useFeaturedScope } from './featured-api'
import { StaticCover } from './featured-carousel'
import { FeaturedGallery } from './featured-gallery'
import {
  getDetectionDetail,
  getDetectionOverview,
  historyKey,
  type DetectionDetail,
  type DetectionFilters,
  type HistoryFilters,
  type DetectionOverview,
  type DetectionRound,
} from './history-api'
import { ArtworkImage } from './history-detail'
import {
  authorLabel,
  drawingPresetTitle,
  executionLabel,
  failureLabel,
  resultLabel,
  roundTime,
  roundTone,
} from './history-presentation'

export type OpenDetectionDetail = (
  id: string,
  trigger?: HTMLElement,
  filters?: HistoryFilters
) => void

type StatusCountTone = 'success' | 'danger' | 'info' | 'neutral' | 'warning'

function statusCountTone(rounds: DetectionRound[]): StatusCountTone {
  const total = rounds.length
  const success = rounds.filter(
    (round) => roundTone(round) === 'success'
  ).length
  if (total === 0) return 'neutral'
  if (success === total) return 'success'
  if (success > 0) return 'warning'
  const tones = rounds.map(roundTone)
  if (tones.every((tone) => tone === 'danger')) return 'danger'
  if (tones.every((tone) => tone === 'info')) return 'info'
  if (tones.every((tone) => tone === 'neutral')) return 'neutral'
  return 'warning'
}

const statusCountToneClass: Record<StatusCountTone, string> = {
  success: 'border-success/30 bg-success/10 text-success',
  danger: 'border-destructive/30 bg-destructive/10 text-destructive',
  info: 'border-info/30 bg-info/10 text-info',
  neutral: 'bg-muted text-muted-foreground',
  warning: 'border-warning/40 bg-warning/10 text-warning',
}

export function DashboardOverview(props: {
  active: boolean
  filters: DetectionFilters
  onFilters: (value: DetectionFilters) => void
  onStart: () => void
  onAnalyze: (item: DetectionOverview, trigger: HTMLElement) => void
  onDetail: OpenDetectionDetail
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [activeId, setActiveId] = useState<string | null>(null)
  const query = useInfiniteQuery({
    queryKey: [...historyKey, 'overview', props.filters],
    queryFn: ({ pageParam, signal }) =>
      getDetectionOverview(props.filters, pageParam, signal),
    initialPageParam: '',
    getNextPageParam: (last) => last.next || undefined,
    placeholderData: (previous) => previous,
    refetchInterval: 30_000,
  })
  const items = useMemo(
    () =>
      query.isPlaceholderData
        ? []
        : (query.data?.pages.flatMap((page) => page.items) ?? []),
    [query.isPlaceholderData, query.data]
  )
  const window = query.data?.pages[0]
  const groups = useMemo(() => window?.groups ?? [], [window])
  const totalModels = groups.reduce((total, group) => total + group.models, 0)
  const selectedGroup = props.filters.group || undefined
  const groupOptions = [{ group: undefined, models: totalModels }, ...groups]
  const quantity = (n: number) => formatNumber(n, locale)

  useEffect(() => {
    if (!props.active) setActiveId(null)
  }, [props.active])

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') setActiveId(null)
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () =>
      document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [])

  useEffect(() => {
    if (!activeId) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setActiveId(null)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [activeId])

  useEffect(() => {
    if (!activeId) return
    const present = items.some(
      (item) =>
        item.fingerprint.some((round) => round.id === activeId) ||
        item.drawing.some((round) => round.id === activeId)
    )
    if (!present) setActiveId(null)
  }, [activeId, items])

  const sections = useMemo(() => {
    const byGroup = new Map<
      string,
      { group: string; models?: number; items: DetectionOverview[] }
    >()
    for (const item of items) {
      let section = byGroup.get(item.group)
      if (!section) {
        section = { group: item.group, items: [] }
        byGroup.set(item.group, section)
      }
      section.items.push(item)
    }
    for (const summary of groups) {
      const section = byGroup.get(summary.group)
      if (section) section.models = summary.models
    }
    return [...byGroup.values()]
  }, [items, groups])

  const setPointActive = (id: string, open: boolean) => {
    setActiveId((current) => {
      if (open) return id
      return current === id ? null : current
    })
  }
  const openDetail: OpenDetectionDetail = (id, trigger) => {
    setActiveId(null)
    props.onDetail(id, trigger)
  }
  const toggleExpanded = (key: string, open: boolean) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (open) next.add(key)
      else next.delete(key)
      return next
    })
  }

  return (
    <div className='@container grid min-w-0 grid-cols-1 gap-4'>
      <FeaturedGallery active={props.active} />
      <div className='flex min-w-0 flex-col gap-4'>
        <div className='flex flex-wrap items-center gap-2'>
          <Input
            className='max-w-sm flex-1'
            type='search'
            value={props.filters.search ?? ''}
            aria-label={t('Search models')}
            placeholder={t('Search models')}
            onChange={(e) =>
              props.onFilters({ search: e.target.value || undefined })
            }
          />
          <Button
            variant='outline'
            size='icon'
            aria-label={t('Refresh')}
            onClick={() => void query.refetch()}
          >
            <RefreshCw
              className={cn(query.isFetching && 'motion-safe:animate-spin')}
            />
          </Button>
        </div>
        {window && (
          <nav
            aria-label={t('Model groups')}
            className='flex min-w-0 gap-1 overflow-x-auto border-b pb-2'
          >
            {groupOptions.map(({ group, models }) => {
              const selected = group === selectedGroup
              const label = group ?? t('All model groups')
              const count = quantity(models)
              return (
                <Button
                  key={group ?? ''}
                  type='button'
                  variant={selected ? 'secondary' : 'ghost'}
                  aria-pressed={selected}
                  aria-label={`${label} · ${t('Models')} ${count}`}
                  className='shrink-0 gap-2'
                  onClick={() => props.onFilters({ group })}
                >
                  <span
                    className='truncate text-start @4xl:wrap-anywhere @4xl:whitespace-normal'
                    title={label}
                  >
                    {label}
                  </span>
                  <Badge
                    variant={selected ? 'default' : 'secondary'}
                    className='tabular-nums'
                  >
                    {count}
                  </Badge>
                </Button>
              )
            })}
          </nav>
        )}
        <div className='grid min-w-0 flex-1 grid-cols-1 gap-4'>
          {(query.isPending || query.isPlaceholderData) && (
            <div role='status'>
              <LoadingState
                message={t('Loading')}
                size='sm'
                className='min-h-24'
              />
            </div>
          )}
          {query.isError && (
            <div role='alert'>
              <ErrorState
                title={t('Could not load detection history.')}
                onRetry={
                  query.isFetchNextPageError
                    ? undefined
                    : () => void query.refetch()
                }
                className='min-h-0'
              />
            </div>
          )}
          {query.isSuccess &&
            !query.isPlaceholderData &&
            items.length === 0 && (
              <EmptyState
                title={t('No detection records')}
                action={
                  <Button onClick={props.onStart}>
                    {t('Open fingerprint detection')}
                  </Button>
                }
              />
            )}
          {window && items.length > 0 && (
            <div className='grid min-w-0 grid-cols-1 gap-4'>
              <p
                data-slot='status-legend'
                className='text-muted-foreground text-xs'
              >
                {t('Latest 20 rounds per type')} ·{' '}
                {t('success count / actual rounds')}
              </p>
              {sections.map((section) => (
                <section
                  key={section.group}
                  aria-label={section.group}
                  data-slot='detection-group'
                  className='grid min-w-0 grid-cols-1 gap-2'
                >
                  <header className='flex min-w-0 items-center gap-2'>
                    <span
                      aria-hidden='true'
                      className='bg-primary h-4 w-0.5 shrink-0 rounded-full'
                    />
                    <h2 className='min-w-0 text-sm font-semibold break-all'>
                      {section.group}
                    </h2>
                    {section.models !== undefined && (
                      <span className='text-muted-foreground ms-auto shrink-0 text-xs tabular-nums'>
                        {t('Models')} {quantity(section.models)}
                      </span>
                    )}
                  </header>
                  <div className='bg-card grid min-w-0 grid-cols-1 items-start divide-y overflow-hidden rounded-xl border'>
                    {section.items.map((item) => {
                      const key = JSON.stringify([item.group, item.model])
                      return (
                        <TargetCard
                          key={key}
                          item={item}
                          onAnalyze={props.onAnalyze}
                          since={window.since}
                          until={window.until}
                          expanded={expanded.has(key)}
                          onExpandedChange={(open) => toggleExpanded(key, open)}
                          activeId={activeId}
                          onPointActive={setPointActive}
                          onDetail={openDetail}
                        />
                      )
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
          {query.hasNextPage && !query.isPlaceholderData && (
            <Button
              variant='outline'
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {t('Load more')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

function StatusCountBadge(props: {
  kind: 'fingerprint' | 'drawing'
  rounds: DetectionRound[]
}) {
  const { t } = useTranslation()
  const tone = statusCountTone(props.rounds)
  const total = props.rounds.length
  const success = props.rounds.filter(
    (round) => roundTone(round) === 'success'
  ).length
  return (
    <Badge
      variant='outline'
      data-slot='status-count-badge'
      data-tone={tone}
      title={
        props.kind === 'fingerprint'
          ? t('Fingerprint detection')
          : t('Drawing detection')
      }
      className={cn(
        'h-5 rounded px-1.5 font-mono text-[11px] tabular-nums',
        statusCountToneClass[tone]
      )}
    >
      <span aria-hidden='true'>
        {props.kind === 'fingerprint' ? t('FP') : t('IQ')}
      </span>
      {success}/{total}
    </Badge>
  )
}

function TargetCard(props: {
  item: DetectionOverview
  onAnalyze: (item: DetectionOverview, trigger: HTMLElement) => void
  since: number
  until: number
  expanded: boolean
  onExpandedChange: (open: boolean) => void
  activeId: string | null
  onPointActive: (id: string, open: boolean) => void
  onDetail: OpenDetectionDetail
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const item = props.item
  const format = (count: number) => formatNumber(count, locale)
  return (
    <Card className='hover:bg-muted/25 min-w-0 gap-0 rounded-none px-4 py-4 shadow-none ring-0'>
      <Collapsible
        open={props.expanded}
        onOpenChange={props.onExpandedChange}
        className='min-w-0'
      >
        <div className='relative grid min-w-0 items-center gap-3 @5xl:grid-cols-[minmax(9rem,1fr)_minmax(16rem,1.25fr)_minmax(16rem,1.25fr)_8rem_2rem]'>
          <h3 className='text-sm font-semibold break-all'>
            <button
              type='button'
              className='hover:text-primary text-start'
              onClick={(e) => props.onAnalyze(item, e.currentTarget)}
            >
              {item.model}
            </button>
          </h3>
          {(['fingerprint', 'drawing'] as const).map((kind) => (
            <HistoryLane
              key={kind}
              kind={kind}
              label={
                kind === 'fingerprint'
                  ? t('Fingerprint detection')
                  : t('Drawing detection')
              }
              rounds={item[kind]}
              activeId={props.activeId}
              onPointActive={props.onPointActive}
              onDetail={props.onDetail}
            />
          ))}
          <span className='text-muted-foreground text-xs tabular-nums'>
            {item.latest ? roundTime(item.latest.created_at, locale) : '—'}
          </span>
          <CollapsibleTrigger
            aria-label={t('Details')}
            aria-expanded={props.expanded}
            render={
              <Button
                variant='ghost'
                size='icon-sm'
                className='absolute top-2 right-3 @5xl:static'
              />
            }
          >
            <ChevronDown className={cn(props.expanded && 'rotate-180')} />
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent className='overflow-hidden transition-[height] duration-200 motion-reduce:transition-none'>
          <div
            data-slot='target-details'
            className='mt-3 grid min-w-0 gap-2 border-t pt-2 text-xs'
          >
            <p className='text-muted-foreground tabular-nums'>
              {roundTime(props.since, locale)} –{' '}
              {roundTime(props.until, locale)}
            </p>
            <div className='flex flex-wrap items-center gap-x-4 gap-y-1'>
              <span className='text-muted-foreground'>
                {t('Last 7 days')} · {t('Total')}: {format(item.stats.total)}
              </span>
              <span>
                {t('Fingerprint detection')} {format(item.stats.fingerprint)}
              </span>
              <span>
                {t('Drawing detection')} {format(item.stats.drawing)}
              </span>
              <span>
                {t('Failed')} {format(item.stats.failed)}
              </span>
            </div>
            {(item.latest_report || item.latest_artwork) && (
              <div className='flex max-w-full flex-wrap gap-1'>
                {item.latest_report && (
                  <AssetButton
                    round={item.latest_report}
                    label={t('Latest report')}
                    onDetail={props.onDetail}
                  />
                )}
                {item.latest_artwork && (
                  <AssetButton
                    round={item.latest_artwork}
                    label={t('Latest artwork')}
                    onDetail={props.onDetail}
                  />
                )}
              </div>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  )
}

function HistoryLane(props: {
  label: string
  kind: DetectionRound['kind']
  rounds: DetectionRound[]
  activeId: string | null
  onPointActive: (id: string, open: boolean) => void
  onDetail: OpenDetectionDetail
}) {
  const shown = props.rounds.slice(-20)
  const slots = Array.from({ length: 20 }, (_, index) => ({
    key: `status-light-slot-${index}`,
    round: shown[index] ?? null,
  }))
  return (
    <div
      className='grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-1'
      role='group'
      aria-label={props.label}
    >
      <StatusCountBadge kind={props.kind} rounds={shown} />
      <div className='-mx-1 -my-1 flex min-w-0 overflow-x-auto px-1 py-1'>
        <div
          data-slot='status-light-slots'
          className='flex w-full min-w-[180px] gap-[3px]'
        >
          {slots.map((slot) =>
            slot.round ? (
              <HistoryPoint
                key={slot.round.id}
                round={slot.round}
                active={props.activeId === slot.round.id}
                onActiveChange={props.onPointActive}
                onDetail={props.onDetail}
              />
            ) : (
              <span
                key={slot.key}
                data-slot='status-light-empty'
                aria-hidden='true'
                className='bg-muted-foreground/15 dark:bg-muted-foreground/20 block h-6 min-w-0 flex-1 rounded-[2px]'
              />
            )
          )}
        </div>
      </div>
    </div>
  )
}

function HistoryPoint(props: {
  round: DetectionRound
  active: boolean
  onActiveChange: (id: string, open: boolean) => void
  onDetail: OpenDetectionDetail
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const round = props.round
  const [touch, setTouch] = useState(false)
  const triggerId = `detection-point-${round.id}`
  const label = [
    roundTime(round.created_at, locale),
    executionLabel(t, round.execution),
    resultLabel(t, round),
    round.kind === 'drawing'
      ? t('Drawing detection')
      : t('Fingerprint detection'),
  ]
    .filter(Boolean)
    .join(' · ')
  const tone = roundTone(round)
  return (
    <>
      {' '}
      <HoverCard
        open={props.active && !touch}
        onOpenChange={(open) => props.onActiveChange(round.id, open)}
        triggerId={triggerId}
      >
        <HoverCardTrigger
          delay={150}
          closeDelay={180}
          render={
            <Button
              id={triggerId}
              data-slot='status-light'
              data-tone={tone}
              variant='ghost'
              type='button'
              aria-label={label}
              onClick={(event) => {
                if (
                  event.detail &&
                  window.matchMedia?.('(pointer: coarse)').matches
                ) {
                  setTouch(true)
                  props.onActiveChange(round.id, true)
                } else props.onDetail(round.id, event.currentTarget)
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                  const points = [
                    ...(event.currentTarget.parentElement?.querySelectorAll(
                      'button'
                    ) ?? []),
                  ]
                  points[
                    points.indexOf(event.currentTarget) +
                      (event.key === 'ArrowLeft' ? -1 : 1)
                  ]?.focus()
                  event.preventDefault()
                }
                if (event.key === 'Escape') {
                  props.onActiveChange(round.id, false)
                }
              }}
              className={cn(
                'group relative h-6 min-w-0 flex-1 rounded-[2px] border-0 p-0 shadow-none transition-none',
                'before:absolute before:-inset-x-0.5 before:-inset-y-1 before:content-[""]',
                'focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-0'
              )}
            >
              <span
                data-slot='status-light-body'
                className={cn(
                  'block h-full w-full rounded-[2px] transition-transform duration-150 group-hover:-translate-y-0.5 group-focus-visible:-translate-y-0.5 group-hover:brightness-110 motion-reduce:transform-none motion-reduce:transition-none',
                  dotColorMap[tone],
                  tone === 'info' && 'motion-safe:animate-pulse'
                )}
              />
            </Button>
          }
        />
        <HoverCardContent
          side='top'
          align='start'
          className={cn(
            'max-h-[85dvh] max-w-[calc(100vw-2rem)] overflow-auto p-4 text-xs',
            round.kind === 'drawing' ? 'w-[460px]' : 'w-[420px]'
          )}
        >
          <PointSummary round={round} locale={locale} />
          <Button
            size='sm'
            className='mt-3 w-full'
            onClick={() =>
              props.onDetail(
                round.id,
                document.querySelector(`#${triggerId}`) ?? undefined
              )
            }
          >
            {t('Details')}
          </Button>
        </HoverCardContent>
      </HoverCard>
      {touch && (
        <Dialog
          open
          title={round.model}
          onOpenChange={(open) => {
            setTouch(open)
            props.onActiveChange(round.id, open)
          }}
        >
          <PointSummary round={round} locale={locale} />
          <Button
            onClick={() => {
              setTouch(false)
              props.onDetail(
                round.id,
                document.querySelector(`#${triggerId}`) ?? undefined
              )
            }}
          >
            {t('Details')}
          </Button>
        </Dialog>
      )}
    </>
  )
}

function PointSummary(props: { round: DetectionRound; locale?: string }) {
  const { t } = useTranslation()
  const round = props.round
  const scope = useFeaturedScope()
  const [coverFailed, setCoverFailed] = useState(false)
  const cover = scope && !coverFailed ? round.featured_id : undefined
  const previewHtml =
    round.kind === 'drawing' &&
    round.result === 'html' &&
    round.execution === 'completed' &&
    round.has_artwork &&
    !cover
  const detail = useQuery({
    queryKey: [...historyKey, 'summary', scope, round.id, previewHtml],
    queryFn: ({ signal }) =>
      getDetectionDetail(round.id, signal, undefined, !previewHtml),
    enabled: round.kind === 'drawing' || round.has_report,
    staleTime: round.execution === 'completed' ? 30_000 : 0,
    gcTime: 30_000,
    retry: false,
    meta: { errorToast: false },
  })
  const percent = new Intl.NumberFormat(props.locale, {
    style: 'percent',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  })
  const score = new Intl.NumberFormat(props.locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  const result = resultLabel(t, round)
  const type =
    round.kind === 'drawing'
      ? t('Drawing detection')
      : t('Fingerprint detection')
  const snapshot = detail.data?.snapshot
  const elapsed =
    snapshot?.elapsed_ms === undefined
      ? null
      : `${formatNumber(snapshot.elapsed_ms / 1000, props.locale)} s`
  return (
    <>
      <p className='flex items-center justify-between gap-2'>
        <span className='text-muted-foreground tabular-nums'>
          {roundTime(round.created_at, props.locale)}
        </span>
        <span className='bg-muted rounded px-1.5 py-0.5 text-[11px]'>
          {type}
        </span>
      </p>
      <p className='mt-2 font-medium'>
        {round.group} · {authorLabel(t, round)}{' '}
        {round.featured_id && <Star className='inline size-4 text-amber-500' />}
      </p>
      <dl className='mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5'>
        <div>
          <dt className='text-muted-foreground'>{t('Detection model')}</dt>
          <dd className='font-mono break-all'>{round.model}</dd>
          {round.kind === 'fingerprint' && elapsed && <dd>{elapsed}</dd>}
        </div>
        <div>
          <dt className='text-muted-foreground'>{t('Execution status')}</dt>
          <dd>{executionLabel(t, round.execution)}</dd>
        </div>
        {result && (
          <div>
            <dt className='text-muted-foreground'>{t('Detection result')}</dt>
            <dd>{result}</dd>
          </div>
        )}
        {round.kind === 'fingerprint' && round.has_report && (
          <FingerprintSummary
            target={round.model}
            summary={summarizeDetectionReport(
              round,
              detail.data?.snapshot.report
            )}
            detail={detail}
            percent={percent}
            score={score}
            locale={props.locale}
          />
        )}
      </dl>
      {round.kind === 'drawing' && (
        <DrawingPointSummary
          round={round}
          detail={detail}
          snapshot={snapshot}
          elapsed={elapsed}
          cover={cover}
          onCoverFailure={() => setCoverFailed(true)}
        />
      )}
      {detail.isError && (
        <Button variant='ghost' onClick={() => void detail.refetch()}>
          {t('Retry')}
        </Button>
      )}
    </>
  )
}

function FingerprintSummary(props: {
  target: string
  summary: ReturnType<typeof summarizeDetectionReport>
  detail: { isPending: boolean; isError: boolean }
  percent: Intl.NumberFormat
  score: Intl.NumberFormat
  locale?: string
}) {
  const { t } = useTranslation()
  if (props.detail.isError) {
    return (
      <div className='col-span-2' role='alert'>
        {t('Could not load detection history.')}
      </div>
    )
  }
  if (props.detail.isPending) {
    return (
      <div className='text-muted-foreground col-span-2' role='status'>
        {t('Loading')}
      </div>
    )
  }
  const summary = props.summary
  if (!summary) return null
  return (
    <>
      <div>
        <dt className='text-muted-foreground'>{t('Closed-set probability')}</dt>
        <dd className='font-mono tabular-nums'>
          {summary.probability == null
            ? '—'
            : props.percent.format(summary.probability)}
        </dd>
      </div>
      <div>
        <dt className='text-muted-foreground'>{t('Usable samples')}</dt>
        <dd className='font-mono tabular-nums'>{summary.used} / 3</dd>
      </div>
      {summary.candidates.length > 0 && (
        <div className='col-span-2'>
          <dt className='text-muted-foreground'>{t('Candidate similarity')}</dt>
          <dd>
            <p className='my-1 font-medium'>
              {verdictLabel(t, summary.verdict)} ·{' '}
              {formatNumber(summary.candidates.length, props.locale)}
            </p>
            <ol tabIndex={0} className='mt-1 max-h-40 space-y-1 overflow-auto'>
              {summary.candidates.map((candidate, index) => (
                <li
                  key={candidate.model}
                  data-top-candidate={index === 0 ? 'true' : undefined}
                  className={cn(
                    'grid min-h-7 grid-cols-[1rem_minmax(0,1fr)_auto_auto] items-center gap-x-1.5',
                    index === 0 && 'font-medium'
                  )}
                >
                  <span className='text-muted-foreground font-mono'>
                    {formatNumber(index + 1, props.locale)}
                  </span>
                  <span className='flex min-w-0 items-center gap-1'>
                    <span className='truncate'>{candidate.name}</span>
                    {candidate.model === props.target && (
                      <span
                        data-slot='detection-agreement'
                        className='text-success shrink-0 font-medium'
                      >
                        {t('Target')}
                      </span>
                    )}
                  </span>
                  <span className='font-mono tabular-nums'>
                    {candidate.score == null
                      ? '—'
                      : props.score.format(candidate.score)}
                  </span>
                  <span className='font-mono tabular-nums'>
                    {candidate.probability == null
                      ? '—'
                      : props.percent.format(candidate.probability)}
                  </span>
                  {candidate.similarity !== null && (
                    <Progress
                      aria-hidden='true'
                      data-slot='candidate-similarity'
                      value={candidate.similarity * 100}
                      className={cn(
                        'col-span-4 h-1 min-w-0',
                        index === 0
                          ? '[&_[data-slot=progress-indicator]]:bg-success'
                          : '[&_[data-slot=progress-indicator]]:bg-muted-foreground/30'
                      )}
                    />
                  )}
                </li>
              ))}
            </ol>
          </dd>
        </div>
      )}
      {summary.evidenceInsufficient && (
        <p className='text-muted-foreground col-span-2'>
          {t('Insufficient evidence')}
        </p>
      )}
    </>
  )
}

function DrawingPointSummary(props: {
  round: DetectionRound
  detail: { isPending: boolean; isError: boolean }
  snapshot?: DetectionDetail['snapshot']
  cover?: string
  onCoverFailure: () => void
  elapsed: string | null
}) {
  const { t } = useTranslation()
  const round = props.round
  const isHtml = round.result === 'html'
  const failed = round.execution === 'failed' || round.failure != null
  if (failed) {
    return (
      <div className='mt-2 grid gap-1'>
        <p>{failureLabel(t, round.failure ?? '')}</p>
        {props.elapsed && (
          <p className='text-muted-foreground'>
            {t('Elapsed time')} · {props.elapsed}
          </p>
        )}
        {props.detail.isError && (
          <p role='alert'>{t('Could not load detection history.')}</p>
        )}
      </div>
    )
  }
  if (round.execution !== 'completed' || !round.has_artwork) {
    return (
      <p>
        {round.execution === 'completed'
          ? t('Artwork expired')
          : executionLabel(t, round.execution)}
      </p>
    )
  }
  if (props.detail.isError) {
    return (
      <p className='mt-2' role='alert'>
        {t('Could not load the artwork preview.')}
      </p>
    )
  }
  if (isHtml && props.detail.isPending) {
    return (
      <div
        role='status'
        className='bg-muted mt-2 aspect-video w-full animate-pulse rounded-[6px]'
      />
    )
  }
  const title =
    round.preset_id || props.snapshot?.preset_title
      ? drawingPresetTitle(
          t,
          round.preset_id ?? '',
          props.snapshot?.preset_title,
          props.snapshot?.custom_review
        )
      : undefined
  let preview
  if (!isHtml) {
    preview = (
      <ArtworkImage id={round.id} className='h-full w-full object-contain' />
    )
  } else if (props.cover) {
    preview = (
      <StaticCover id={props.cover} onUnavailable={props.onCoverFailure} />
    )
  } else if (props.snapshot?.reply) {
    preview = (
      <DrawingPreview
        mode='card'
        markup={extractDrawingMarkup(props.snapshot.reply)}
        technology={props.snapshot.technology}
        restricted={Boolean(props.snapshot.template_version)}
      />
    )
  } else {
    preview = (
      <p role='alert' className='m-auto'>
        {t('Could not load the artwork preview.')}
      </p>
    )
  }
  return (
    <div className='mt-2 grid gap-1'>
      {title && <p className='text-muted-foreground'>{title}</p>}
      <div className='bg-muted relative grid aspect-video w-full overflow-hidden rounded-[6px]'>
        {preview}
      </div>
      {props.elapsed && (
        <p className='text-muted-foreground'>
          {t('Elapsed time')} · {props.elapsed}
        </p>
      )}
    </div>
  )
}

function AssetButton(props: {
  round: DetectionRound
  label: string
  onDetail: OpenDetectionDetail
}) {
  const { i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const Icon = props.round.kind === 'fingerprint' ? Fingerprint : ImageIcon
  return (
    <Button
      className='h-auto min-w-0 flex-wrap whitespace-normal'
      variant='outline'
      size='sm'
      onClick={(event) => props.onDetail(props.round.id, event.currentTarget)}
    >
      <Icon aria-hidden='true' />
      {props.label}
      <span className='text-muted-foreground text-xs'>
        {roundTime(props.round.created_at, locale)}
      </span>
    </Button>
  )
}

import { useInfiniteQuery } from '@tanstack/react-query'
import { Fingerprint, ImageIcon, Maximize2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { dotColorMap, StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import {
  getDetectionOverview,
  historyKey,
  useDrawingPresets,
  type DetectionFilters,
  type DetectionOverview,
  type DetectionRound,
} from './history-api'
import {
  drawingPresetTitle,
  drawingReviewEntries,
  executionLabel,
  resultLabel,
  roundTime,
  roundTone,
} from './history-presentation'
import { RoundThumbnail } from './history-detail'

export type OpenDetectionDetail = (id: string, trigger?: HTMLElement) => void

export function DashboardOverview(props: {
  filters: DetectionFilters
  onFilters: (value: DetectionFilters) => void
  onStart: () => void
  onDetail: OpenDetectionDetail
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const query = useInfiniteQuery({
    queryKey: [...historyKey, 'overview', props.filters],
    queryFn: ({ pageParam, signal }) =>
      getDetectionOverview(props.filters, pageParam, signal),
    initialPageParam: '',
    getNextPageParam: (last) => last.next || undefined,
    placeholderData: (previous) => previous,
    refetchInterval: 30_000,
  })
  const items = query.isPlaceholderData
    ? []
    : (query.data?.pages.flatMap((page) => page.items) ?? [])
  const window = query.data?.pages[0]
  const groups = window?.groups ?? []
  const active = groups.find((group) => group.group === props.filters.group)
  const rankings = (window?.rankings ?? [])
    .filter(
      (rank) => !props.filters.group || rank.group === props.filters.group
    )
    .sort(
      (a, b) =>
        (b.probability ?? -1) - (a.probability ?? -1) ||
        a.model.localeCompare(b.model, locale)
    )
  const modelCount =
    active?.models ?? groups.reduce((total, group) => total + group.models, 0)
  const calibrated = rankings.filter((rank) => rank.probability !== null).length
  const quantity = (n: number) => formatNumber(n, locale)
  const percent = new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 1,
  })
  const pollingLabels = {
    running: t('Polling in progress'),
    pending: t('Polling queued'),
    enabled: t('Polling enabled'),
    disabled: t('Polling disabled'),
  }
  return (
    <div className='grid min-w-0 gap-4'>
      {window && (
        <Card className='grid min-w-0 gap-3 p-4'>
          <div className='flex flex-wrap items-center justify-between gap-3'>
            <div className='flex flex-wrap items-baseline gap-x-4 gap-y-1'>
              <h2 className='font-semibold'>
                {t('Model fingerprint overview')}
              </h2>
              <span className='text-muted-foreground text-sm'>
                {t('Models')} {quantity(modelCount)} ·{' '}
                {t('Models with calibrated confidence')} {quantity(calibrated)}
              </span>
            </div>
            <div className='flex flex-wrap items-center gap-2 text-sm'>
              <StatusBadge
                copyable={false}
                label={pollingLabels[window.polling]}
                variant={window.polling === 'disabled' ? 'neutral' : 'success'}
              />
              <span className='text-muted-foreground'>
                {t('Polling interval (minutes)')}{' '}
                {quantity(window.interval_minutes)}
              </span>
              <DrawingPrompts />
            </div>
          </div>
          <nav
            aria-label={t('Model groups')}
            className='flex min-w-0 gap-1 overflow-x-auto pb-1'
          >
            <Button
              type='button'
              size='sm'
              variant={props.filters.group ? 'ghost' : 'secondary'}
              aria-pressed={!props.filters.group}
              onClick={() => props.onFilters({ group: undefined })}
            >
              {t('All model groups')}
            </Button>
            {groups.map((group) => (
              <Button
                key={group.group}
                type='button'
                size='sm'
                variant={
                  group.group === props.filters.group ? 'secondary' : 'ghost'
                }
                aria-pressed={group.group === props.filters.group}
                onClick={() => props.onFilters({ group: group.group })}
              >
                {group.group}
              </Button>
            ))}
          </nav>
          {rankings.length > 0 ? (
            <div className='grid min-w-0 gap-2 sm:grid-cols-2 xl:grid-cols-3'>
              {rankings.map((rank) => (
                <Button
                  key={rank.id}
                  variant='outline'
                  className='h-auto min-w-0 items-start justify-between gap-2 px-3 py-2 text-start whitespace-normal'
                  onClick={(event) =>
                    props.onDetail(rank.id, event.currentTarget)
                  }
                >
                  <span className='grid min-w-0 gap-1'>
                    <span className='text-muted-foreground text-xs break-all'>
                      {rank.group}
                    </span>
                    <span className='font-mono break-all'>{rank.model}</span>
                    <span className='text-muted-foreground text-xs break-all'>
                      {t('Top candidate')} · {rank.candidate}
                    </span>
                    <span className='text-muted-foreground text-xs'>
                      {roundTime(rank.created_at, locale)}
                      {rank.latest_execution &&
                        rank.latest_execution !== 'completed' &&
                        rank.latest_at !== undefined && (
                          <>
                            {' '}
                            · {t('Latest fingerprint run')}{' '}
                            {executionLabel(t, rank.latest_execution)} ·{' '}
                            {roundTime(rank.latest_at, locale)}
                          </>
                        )}
                    </span>
                  </span>
                  {rank.probability === null ? (
                    <span className='text-muted-foreground text-xs'>
                      {t('Usable samples')} {quantity(rank.used)}
                    </span>
                  ) : (
                    <span
                      className='text-primary font-mono text-lg tabular-nums'
                      title={t('Reference-bank confidence')}
                    >
                      {percent.format(rank.probability)}
                    </span>
                  )}
                </Button>
              ))}
            </div>
          ) : (
            <p className='text-muted-foreground text-sm'>{t('No ranking')}</p>
          )}
        </Card>
      )}
      <div className='grid min-w-0 gap-4'>
        {(query.isPending || query.isPlaceholderData) && (
          <p role='status'>{t('Loading')}</p>
        )}
        {query.isError && (
          <p role='alert'>{t('Could not load detection history.')}</p>
        )}
        {query.isSuccess && !query.isPlaceholderData && items.length === 0 && (
          <EmptyState
            title={t('No detection records')}
            action={
              <Button onClick={props.onStart}>
                {t('Open fingerprint detection')}
              </Button>
            }
          />
        )}
        {window &&
          items.map((item) => (
            <TargetCard
              key={JSON.stringify([item.group, item.model])}
              item={item}
              since={window.since}
              until={window.until}
              onDetail={props.onDetail}
            />
          ))}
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
  )
}

function DrawingPrompts() {
  const { t } = useTranslation()
  const presets = useDrawingPresets()
  return (
    <Dialog
      title={t('Drawing prompts')}
      trigger={
        <Button type='button' variant='outline' size='sm'>
          {t('Drawing prompts')}
        </Button>
      }
    >
      <div className='grid max-h-[65vh] gap-4 overflow-y-auto pe-2 text-sm'>
        <p className='text-muted-foreground'>
          {t(
            'Polling runs all day. Each round uses the same drawing prompt for all targets and rotates through the four prompts in order.'
          )}
        </p>
        <p className='text-muted-foreground'>
          {t(
            'Each target normally uses three independent fingerprint requests and one drawing request. The enabling admin pays for each round.'
          )}
        </p>
        <p className='text-muted-foreground'>
          {t(
            'Each detection type can retry one upstream failure. Budget limits and invalid results are recorded separately. Pausing or running out of quota skips requests that have not started. The next round resumes on schedule.'
          )}
        </p>
        <p className='text-muted-foreground'>
          {t('Drawing prompts and previews are kept for 30 days.')}
        </p>
        {presets.isPending && <p role='status'>{t('Loading')}</p>}
        {presets.isError && (
          <p role='alert'>{t('Could not load drawing prompts.')}</p>
        )}
        {presets.isSuccess && presets.data.length === 0 && (
          <p className='text-muted-foreground'>
            {t('No enabled drawing prompts.')}
          </p>
        )}
        {presets.data?.map((preset) => (
          <section key={preset.id} className='grid gap-2 border-t pt-3'>
            <h3 className='font-semibold'>
              {drawingPresetTitle(
                t,
                preset.id,
                preset.title,
                preset.custom_review
              )}{' '}
              · {t('Version')} {preset.version}
            </h3>
            <p className='whitespace-pre-wrap'>{preset.prompt}</p>
            <ul className='text-muted-foreground list-disc ps-4'>
              {drawingReviewEntries(t, preset.checks, preset.custom_review).map(
                (entry) => (
                  <li
                    key={entry.key}
                    className='break-words whitespace-pre-wrap'
                  >
                    {entry.label}
                  </li>
                )
              )}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
  )
}

function TargetCard(props: {
  item: DetectionOverview
  since: number
  until: number
  onDetail: OpenDetectionDetail
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const item = props.item
  const format = (count: number) => formatNumber(count, locale)
  const latestArtwork = item.latest_artwork
  const showArtworkThumb = Boolean(
    latestArtwork && (latestArtwork.result === 'html' || latestArtwork.has_artwork)
  )
  return (
    <Card className='gap-4 overflow-hidden px-4 py-4 sm:px-5'>
      <div className='grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-start'>
        <div className='grid min-w-0 gap-4'>
          <header className='flex flex-wrap items-start justify-between gap-3'>
            <div className='min-w-0'>
              <p className='text-muted-foreground text-xs break-all'>
                {item.group}
              </p>
              <h2 className='font-mono text-base font-semibold break-all'>
                {item.model}
              </h2>
            </div>
            <div className='flex flex-col items-end gap-2 text-right'>
              <div className='flex flex-wrap items-center justify-end gap-x-4 gap-y-1 text-xs'>
                <span
                  className='text-muted-foreground'
                  title={`${roundTime(props.since, locale)} – ${roundTime(props.until, locale)}`}
                >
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
                <div className='flex flex-wrap justify-end gap-1'>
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
          </header>
          <div className='grid gap-3 border-y py-3'>
            <HistoryLane
              label={t('Fingerprint detection')}
              rounds={item.fingerprint}
              onDetail={props.onDetail}
            />
            <HistoryLane
              label={t('Drawing detection')}
              rounds={item.drawing}
              onDetail={props.onDetail}
            />
            <p className='text-muted-foreground text-xs'>
              {t('Latest 48 rounds per type')}
            </p>
          </div>
        </div>
        {showArtworkThumb && latestArtwork && (
          <aside className='w-full max-w-full md:w-[20rem]'>
            <div className='relative overflow-hidden rounded-xl border bg-card shadow-sm'>
              <div className='p-2'>
                <RoundThumbnail round={latestArtwork} fill />
              </div>
              <Button
                size='sm'
                className='bg-card text-card-foreground absolute top-3 right-3 shadow-lg ring-1 ring-black/30 hover:bg-card/90'
                onClick={(event) =>
                  props.onDetail(latestArtwork.id, event.currentTarget)
                }
              >
                <Maximize2 aria-hidden='true' />
                {t('Enlarge')}
              </Button>
            </div>
          </aside>
        )}
      </div>
    </Card>
  )
}

function HistoryLane(props: {
  label: string
  rounds: DetectionRound[]
  onDetail: OpenDetectionDetail
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  return (
    <div
      className='grid min-w-0 gap-1 sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-center'
      role='group'
      aria-label={props.label}
    >
      <span className='text-muted-foreground text-xs'>{props.label}</span>
      <div className='max-w-full overflow-x-auto'>
        <div className='flex w-max gap-0.5 px-1 py-2'>
          {Array.from(
            { length: Math.max(0, 48 - props.rounds.length) },
            (_, index) => (
              <span
                key={`empty-${index}`}
                aria-hidden='true'
                className='bg-muted block h-6 w-2.5 rounded-sm'
              />
            )
          )}
          {props.rounds.map((round) => {
            const label = [
              roundTime(round.created_at, locale),
              executionLabel(t, round.execution),
              resultLabel(t, round),
            ]
              .filter(Boolean)
              .join(' · ')
            return (
              <Button
                key={round.id}
                variant='ghost'
                type='button'
                aria-label={label}
                title={label}
                onClick={(event) =>
                  props.onDetail(round.id, event.currentTarget)
                }
                className={cn(
                  'h-6 w-2.5 min-w-2.5 rounded-sm p-0 hover:brightness-125',
                  dotColorMap[roundTone(round)],
                  round.execution === 'running' &&
                    'relative after:absolute after:inset-0 after:rounded-sm after:bg-info after:opacity-60 after:content-[""] after:animate-ping motion-reduce:after:animate-none'
                )}
              />
            )
          })}
        </div>
      </div>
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

import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { StatusBadge } from '@/components/status-badge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import {
  Pagination,
  PaginationContent,
  PaginationItem,
} from '@/components/ui/pagination'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useDialogState } from '@/hooks/use-dialog'
import { useIsMobile } from '@/hooks/use-mobile'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { api } from '@/lib/http-client'
import { requireServerSuccess } from '@/lib/server-error-message'

import type { OpenDetectionDetail } from './dashboard-overview'
import { useFeaturedScope } from './featured-api'
import {
  getDetectionHistory,
  historyKey,
  type DetectionKind,
  executionSchema,
  type DetectionExecution,
  type DrawingPreset,
  type DetectionRound,
} from './history-api'
import { InlineFingerprintDetail, RoundThumbnail } from './history-detail'
import {
  authorLabel,
  drawingPresetTitle,
  executionLabel,
  presetLabel,
  resultLabel,
  roundTime,
  roundTone,
} from './history-presentation'

const FeaturedManagement = lazy(() => import('./featured-management'))
const FeaturedPublish = lazy(() => import('./featured-publish'))

export function DetectionHistory(props: {
  target?: { group: string; model: string }
  kind: DetectionKind
  mine: boolean
  canViewAll?: boolean
  onMine: (mine: boolean) => void
  preset: string
  presets?: DrawingPreset[]
  onPreset?: (preset: string) => void
  onDetail: OpenDetectionDetail
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const isMobile = useIsMobile()
  const drawing = props.kind === 'drawing'
  const compact = isMobile && !drawing
  const [grid, setGrid] = useState(drawing)
  const [featured, setFeatured] = useState(false)
  const [group, setGroup] = useState('')
  const [model, setModel] = useState('')
  const [status, setStatus] = useState('')
  const generation = useFeaturedScope(true)
  const canManage =
    props.canViewAll === true && props.kind === 'drawing' && generation !== 0
  const [editor, setEditor, dialog] = useDialogState<{
    generation: number
    roundID?: string
  }>()
  const scope = props.mine ? 'mine' : 'all'
  const groups = useQuery({
    queryKey: [...historyKey, 'public-groups'],
    enabled: drawing,
    queryFn: async ({ signal }) => {
      const response = await api.get('/api/user/groups', {
        signal,
        disableDuplicate: true,
      })
      return Object.keys(
        requireServerSuccess(response.data).data as Record<string, unknown>
      )
    },
    meta: { errorToast: false },
  })
  const filters = {
    ...props.target,
    ...(group && { group }),
    ...(model && { model }),
    ...(drawing ? { status: 'completed' } : status && { status }),
    ...(featured && { featured }),
  }
  const open = (id: string, trigger: HTMLElement) =>
    props.onDetail(id, trigger, {
      ...filters,
      kind: props.kind,
      scope,
      ...(props.preset && { preset: props.preset }),
    })
  const queryKey = [
    ...historyKey,
    'list',
    props.kind,
    scope,
    props.preset,
    filters,
    ...(drawing ? [groups.data] : []),
    ...(canManage ? [generation] : []),
    4,
  ]
  const filterKey = JSON.stringify(queryKey)
  const [pagination, setPagination] = useState({ key: filterKey, page: 0 })
  if (pagination.key !== filterKey) {
    setPagination({ key: filterKey, page: 0 })
  }
  const query = useInfiniteQuery({
    queryKey,
    enabled: !drawing || groups.isSuccess,
    queryFn: async ({ pageParam, signal }) => {
      let cursor = pageParam
      const items: DetectionRound[] = []
      do {
        const page = await getDetectionHistory(
          props.kind,
          scope,
          props.preset,
          cursor,
          signal,
          filters,
          4 - items.length
        )
        if (!drawing) return page
        items.push(
          ...page.items.filter(
            (item) =>
              item.execution === 'completed' &&
              item.has_artwork &&
              (item.result === 'html' || item.result === 'rendered') &&
              groups.data?.includes(item.group)
          )
        )
        if (items.length >= 4 || !page.next) return { ...page, items }
        cursor = page.next
      } while (!signal.aborted)
      throw new DOMException('Aborted', 'AbortError')
    },
    initialPageParam: '',
    getNextPageParam: (page) => page.next || undefined,
  })
  const pageIndex =
    pagination.key === filterKey
      ? Math.min(
          pagination.page,
          Math.max(0, (query.data?.pages.length ?? 1) - 1)
        )
      : 0
  const page = query.data?.pages[pageIndex]
  const items = page?.items ?? []
  const cachedNext = query.data?.pages[pageIndex + 1]
  const hasNext = Boolean(
    page?.next && (!cachedNext || cachedNext.items.length > 0)
  )
  async function goToNextPage() {
    let next = cachedNext
    if (!next) {
      const result = await query.fetchNextPage()
      if (result.isError) return
      next = result.data?.pages[pageIndex + 1]
    }
    if (next?.items.length) {
      setPagination((current) =>
        current.key === filterKey
          ? { key: filterKey, page: pageIndex + 1 }
          : current
      )
    }
  }
  const promptLabels = new Map(
    props.presets?.map((preset) => [
      preset.id,
      drawingPresetTitle(t, preset.id, preset.title, preset.custom_review),
    ])
  )
  if (props.presets) {
    for (const item of items) {
      if (item.preset_id && !promptLabels.has(item.preset_id)) {
        promptLabels.set(item.preset_id, presetLabel(t, item.preset_id))
      }
    }
    if (props.preset && !promptLabels.has(props.preset)) {
      promptLabels.set(props.preset, presetLabel(t, props.preset))
    }
  }
  return (
    <section
      data-drawing-history={props.kind === 'drawing' || undefined}
      className='grid min-w-0 grid-cols-1 gap-3 border-t pt-5'
      aria-label={t('Detection history')}
    >
      <header className='flex flex-wrap items-center justify-between gap-3'>
        <h2 className='text-base font-semibold'>{t('Detection history')}</h2>
        <div className='flex flex-wrap items-center gap-3'>
          {canManage && (
            <Button variant='outline' onClick={() => setEditor({ generation })}>
              {t('Manage featured artwork')}
            </Button>
          )}
          {props.presets && (
            <Select
              value={props.preset || 'all'}
              onValueChange={(value) =>
                props.onPreset?.(value === 'all' ? '' : (value ?? ''))
              }
            >
              <SelectTrigger aria-label={t('Filter by drawing prompt')}>
                <SelectValue>
                  {props.preset
                    ? promptLabels.get(props.preset)
                    : t('All drawing prompts')}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='all'>{t('All drawing prompts')}</SelectItem>
                {[...promptLabels].map(([id, label]) => (
                  <SelectItem key={id} value={id}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {!props.target && (
            <label className='flex items-center gap-2'>
              <Switch checked={props.mine} onCheckedChange={props.onMine} />
              {t('Only mine')}
            </label>
          )}
        </div>
      </header>
      <div className='flex flex-wrap items-center gap-2'>
        {!props.target && (
          <>
            <Input
              className='w-36'
              value={group}
              placeholder={t('Group')}
              aria-label={t('Group')}
              onChange={(e) => setGroup(e.target.value)}
            />
            <Input
              className='w-44'
              value={model}
              placeholder={t('Model')}
              aria-label={t('Detection model')}
              onChange={(e) => setModel(e.target.value)}
            />
          </>
        )}
        {!drawing && (
          <Select
            value={status || 'all'}
            onValueChange={(value) =>
              setStatus(value === 'all' ? '' : (value ?? ''))
            }
          >
            <SelectTrigger aria-label={t('Status')}>
              <SelectValue>
                {status
                  ? executionLabel(t, status as DetectionExecution)
                  : t('All statuses')}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='all'>{t('All statuses')}</SelectItem>
              {executionSchema.options.map((value) => (
                <SelectItem key={value} value={value}>
                  {executionLabel(t, value)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {props.kind === 'drawing' && (
          <>
            <label className='flex items-center gap-2 text-sm'>
              <Switch checked={featured} onCheckedChange={setFeatured} />
              {t('Featured artwork')}
            </label>
            <Button
              className='ml-auto'
              variant='outline'
              onClick={() => setGrid(!grid)}
            >
              {grid ? t('List') : t('Grid')}
            </Button>
          </>
        )}
      </div>
      {query.isPending && !groups.isError && (
        <p role='status'>{t('Loading')}</p>
      )}
      {(query.isError || (drawing && groups.isError)) && (
        <div role='alert'>
          <ErrorState
            className='min-h-0'
            title={t('Could not load detection history.')}
            onRetry={() => {
              if (drawing && groups.isError) {
                void groups.refetch()
              } else if (query.isFetchNextPageError) {
                void goToNextPage()
              } else {
                void query.refetch()
              }
            }}
          />
        </div>
      )}
      {query.isSuccess && items.length === 0 && (
        <EmptyState title={t('No detection records')} />
      )}
      {grid && (
        <div className='grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'>
          {items.map((round) => (
            <div
              key={round.id}
              className='bg-card grid min-w-0 content-start gap-2 rounded-xl border p-3 text-sm'
            >
              <button
                className='grid min-w-0 gap-2 text-start'
                type='button'
                onClick={(e) => open(round.id, e.currentTarget)}
              >
                <div className='bg-muted grid aspect-video place-content-stretch overflow-hidden rounded-lg [&_img]:size-full [&_img]:object-contain'>
                  {round.has_artwork ? (
                    <RoundThumbnail
                      round={round}
                      title={promptLabels.get(round.preset_id ?? '')}
                      live
                    />
                  ) : (
                    <span className='m-auto'>
                      <StatusBadge
                        copyable={false}
                        variant={roundTone(round)}
                        label={executionLabel(t, round.execution)}
                      />
                    </span>
                  )}
                </div>
                <strong className='truncate'>
                  {promptLabels.get(round.preset_id ?? '') ||
                    (round.preset_id
                      ? presetLabel(t, round.preset_id)
                      : round.model)}
                </strong>
                <span className='flex min-w-0 gap-1.5'>
                  <StatusBadge
                    copyable={false}
                    variant='purple'
                    className='featured-model'
                    label={round.model}
                  />
                  <StatusBadge
                    copyable={false}
                    variant='blue'
                    className='featured-group'
                    label={round.group}
                  />
                </span>
                <span className='text-muted-foreground text-xs'>
                  {authorLabel(t, round)} ·{' '}
                  {roundTime(round.created_at, locale)}
                </span>
              </button>
              {(round.featured_id || round.feature?.featured_id) && (
                <Badge>{t('In collection')}</Badge>
              )}
              {canManage &&
                round.feature?.eligible &&
                !round.feature.featured_id &&
                !round.featured_id && (
                  <Button
                    size='sm'
                    variant='outline'
                    onClick={() => setEditor({ generation, roundID: round.id })}
                  >
                    {t('Set as featured')}
                  </Button>
                )}
            </div>
          ))}
        </div>
      )}
      {!grid && items.length > 0 && (
        <div className='overflow-x-auto rounded-md border'>
          <table
            className={
              drawing
                ? 'w-full min-w-[42rem] text-sm'
                : 'w-full table-fixed text-sm'
            }
          >
            <thead className='bg-muted/50 text-muted-foreground text-xs'>
              <tr>
                {!compact && (
                  <th
                    scope='col'
                    className='px-3 py-2 text-left font-medium md:w-1/4'
                  >
                    {t('Time')}
                  </th>
                )}
                <th scope='col' className='px-3 py-2 text-left font-medium'>
                  {t('Model')}
                </th>
                {drawing && (
                  <>
                    <th scope='col' className='px-3 py-2 text-left font-medium'>
                      {t('Artwork')}
                    </th>
                    <th scope='col' className='px-3 py-2 text-left font-medium'>
                      {t('Drawing prompt')}
                    </th>
                  </>
                )}
                <th
                  scope='col'
                  className={
                    drawing
                      ? 'px-3 py-2 text-left font-medium'
                      : 'w-20 px-2 py-2 text-left font-medium md:w-1/5'
                  }
                >
                  {t('Status')}
                </th>
                <th
                  scope='col'
                  className={drawing ? 'px-3 py-2' : 'w-24 md:w-32'}
                >
                  <span className='sr-only'>{t('Details')}</span>
                </th>
              </tr>
            </thead>

            {items.map((round) => {
              const timestamp = roundTime(round.created_at, locale)
              const scored =
                !drawing &&
                round.execution === 'completed' &&
                round.result === 'scored'
              const result = resultLabel(t, round)
              const feature =
                canManage && round.kind === 'drawing'
                  ? round.feature
                  : undefined
              return (
                <Collapsible
                  key={round.id}
                  render={<tbody />}
                  className='data-[panel-open]:bg-muted/30 border-t'
                >
                  <tr className='align-middle'>
                    {!compact && (
                      <td className='text-muted-foreground px-3 py-2 whitespace-nowrap'>
                        {timestamp}
                      </td>
                    )}
                    <td className='px-3 py-2'>
                      <Button
                        variant='link'
                        className='h-auto min-w-0 justify-start p-0 text-left font-mono break-all whitespace-normal'
                        onClick={(event) => open(round.id, event.currentTarget)}
                      >
                        {drawing ? (
                          <StatusBadge
                            copyable={false}
                            variant='purple'
                            className='featured-model'
                            label={round.model}
                          />
                        ) : (
                          round.model
                        )}
                      </Button>
                      <div className='text-muted-foreground text-xs break-all'>
                        {drawing ? (
                          <StatusBadge
                            copyable={false}
                            variant='blue'
                            className='featured-group'
                            label={round.group}
                          />
                        ) : (
                          round.group
                        )}{' '}
                        · {authorLabel(t, round)}
                      </div>
                      {compact && (
                        <div className='text-muted-foreground text-xs'>
                          {timestamp}
                        </div>
                      )}
                    </td>
                    {drawing && (
                      <>
                        <td className='px-3 py-2'>
                          <RoundThumbnail
                            round={round}
                            title={promptLabels.get(round.preset_id ?? '')}
                            width={192}
                            live
                          />
                        </td>
                        <td className='text-muted-foreground px-3 py-2 text-xs'>
                          {round.preset_id
                            ? (promptLabels.get(round.preset_id) ??
                              presetLabel(t, round.preset_id))
                            : '—'}
                        </td>
                      </>
                    )}
                    <td className='px-2 py-2'>
                      <span className='flex flex-wrap justify-start gap-1'>
                        <StatusBadge
                          variant={roundTone(round)}
                          copyable={false}
                          label={
                            scored ? '100%' : executionLabel(t, round.execution)
                          }
                        />
                        {!scored && result && (
                          <StatusBadge
                            variant={roundTone(round)}
                            copyable={false}
                            label={result}
                          />
                        )}
                      </span>
                    </td>
                    <td className='px-1 py-2 text-right md:px-3'>
                      {(round.featured_id || feature?.featured_id) && (
                        <Badge variant='secondary'>{t('In collection')}</Badge>
                      )}
                      {feature?.eligible &&
                        !feature.featured_id &&
                        !round.featured_id && (
                          <Button
                            variant='outline'
                            size='sm'
                            onClick={() =>
                              setEditor({ generation, roundID: round.id })
                            }
                          >
                            {t('Set as featured')}
                          </Button>
                        )}
                      {drawing ? (
                        <Button
                          variant='ghost'
                          size='sm'
                          onClick={(event) =>
                            open(round.id, event.currentTarget)
                          }
                        >
                          {t('Details')}
                        </Button>
                      ) : (
                        <CollapsibleTrigger
                          render={<Button variant='ghost' size='sm' />}
                          className='group/trigger'
                        >
                          {t('Details')}
                          <ChevronDown
                            aria-hidden='true'
                            className='group-data-[panel-open]/trigger:rotate-180 motion-safe:transition-transform'
                          />
                        </CollapsibleTrigger>
                      )}
                    </td>
                  </tr>
                  {!drawing && (
                    <CollapsibleContent render={<tr />}>
                      <td
                        colSpan={compact ? 3 : 4}
                        className='px-3 pb-4 md:px-5'
                      >
                        <div className='bg-card grid min-w-0 grid-cols-1 gap-4 rounded-lg border p-3 md:p-5'>
                          <InlineFingerprintDetail id={round.id} />
                        </div>
                      </td>
                    </CollapsibleContent>
                  )}
                </Collapsible>
              )
            })}
          </table>
        </div>
      )}
      {items.length > 0 && (
        <Pagination aria-label={t('Detection history')}>
          <PaginationContent>
            <PaginationItem>
              <Button
                variant='outline'
                size='sm'
                disabled={pageIndex === 0 || query.isFetching}
                onClick={() =>
                  setPagination({ key: filterKey, page: pageIndex - 1 })
                }
              >
                <ChevronLeft aria-hidden='true' />
                {t('Previous page')}
              </Button>
            </PaginationItem>
            <PaginationItem>
              <span className='px-3 text-sm tabular-nums' aria-live='polite'>
                {t('Page')} {formatNumber(pageIndex + 1, locale)}
              </span>
            </PaginationItem>
            <PaginationItem>
              <Button
                variant='outline'
                size='sm'
                disabled={!hasNext || query.isFetching}
                onClick={() => void goToNextPage()}
              >
                {t('Next page')}
                <ChevronRight aria-hidden='true' />
              </Button>
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      )}
      {canManage && editor?.generation === generation && (
        <Suspense fallback={<LoadingState inline message={t('Loading')} />}>
          {editor.roundID ? (
            <FeaturedPublish roundID={editor.roundID} onClose={dialog.reset} />
          ) : (
            <FeaturedManagement onClose={dialog.reset} />
          )}
        </Suspense>
      )}
    </section>
  )
}

import { useInfiniteQuery } from '@tanstack/react-query'
import { lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { LoadingState } from '@/components/loading-state'
import { StatusBadge } from '@/components/status-badge'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useDialogState } from '@/hooks/use-dialog'
import { toIntlLocale } from '@/i18n/languages'

import type { OpenDetectionDetail } from './dashboard-overview'
import { useFeaturedScope } from './featured-api'
import {
  getDetectionHistory,
  historyKey,
  type DetectionKind,
  type DrawingPreset,
} from './history-api'
import { RoundThumbnail } from './history-detail'
import {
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
  const canViewAll = props.canViewAll ?? true
  const generation = useFeaturedScope(true)
  const canManage =
    props.canViewAll === true && props.kind === 'drawing' && generation !== 0
  const [editor, setEditor, dialog] = useDialogState<{
    generation: number
    roundID?: string
  }>()
  const scope = props.mine || !canViewAll ? 'mine' : 'all'
  const query = useInfiniteQuery({
    queryKey: [
      ...historyKey,
      'list',
      props.kind,
      scope,
      props.preset,
      ...(canManage ? [generation] : []),
    ],
    queryFn: ({ pageParam, signal }) =>
      getDetectionHistory(props.kind, scope, props.preset, pageParam, signal),
    initialPageParam: '',
    getNextPageParam: (page) => page.next || undefined,
  })
  const items = query.data?.pages.flatMap((page) => page.items) ?? []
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
      className='grid gap-3 border-t pt-5'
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
          {canViewAll && (
            <label className='flex items-center gap-2'>
              <Switch checked={props.mine} onCheckedChange={props.onMine} />
              {t('Only mine')}
            </label>
          )}
        </div>
      </header>
      {query.isPending && <p role='status'>{t('Loading')}</p>}
      {query.isError && (
        <p role='alert'>{t('Could not load detection history.')}</p>
      )}
      {query.isSuccess && items.length === 0 && (
        <EmptyState title={t('No detection records')} />
      )}
      {items.length > 0 && (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full min-w-[42rem] text-sm'>
            <thead className='bg-muted/50 text-muted-foreground text-xs'>
              <tr>
                <th scope='col' className='px-3 py-2 text-left font-medium'>
                  {t('Time')}
                </th>
                <th scope='col' className='px-3 py-2 text-left font-medium'>
                  {t('Model')}
                </th>
                <th scope='col' className='px-3 py-2 text-left font-medium'>
                  {t('Artwork')}
                </th>
                <th scope='col' className='px-3 py-2 text-left font-medium'>
                  {t('Drawing prompt')}
                </th>
                <th scope='col' className='px-3 py-2 text-left font-medium'>
                  {t('Status')}
                </th>
                <th scope='col' className='px-3 py-2' />
              </tr>
            </thead>
            <tbody className='divide-y'>
              {items.map((round) => {
                const timestamp = roundTime(round.created_at, locale)
                const result = resultLabel(t, round)
                const feature =
                  canManage && round.kind === 'drawing'
                    ? round.feature
                    : undefined
                return (
                  <tr key={round.id} className='align-middle'>
                    <td className='text-muted-foreground px-3 py-2 whitespace-nowrap'>
                      {timestamp}
                    </td>
                    <td className='px-3 py-2'>
                      <Button
                        variant='link'
                        className='h-auto min-w-0 justify-start p-0 font-mono break-all'
                        onClick={(event) =>
                          props.onDetail(round.id, event.currentTarget)
                        }
                      >
                        {round.model}
                      </Button>
                      <div className='text-muted-foreground text-xs break-all'>
                        {round.group}
                      </div>
                    </td>
                    <td className='px-3 py-2'>
                      <RoundThumbnail round={round} width={192} />
                    </td>
                    <td className='text-muted-foreground px-3 py-2 text-xs'>
                      {round.preset_id
                        ? (promptLabels.get(round.preset_id) ??
                          presetLabel(t, round.preset_id))
                        : '—'}
                    </td>
                    <td className='px-3 py-2'>
                      <span className='flex flex-wrap justify-start gap-1'>
                        <StatusBadge
                          variant={roundTone(round)}
                          copyable={false}
                          label={executionLabel(t, round.execution)}
                        />
                        {result && (
                          <StatusBadge
                            variant={roundTone(round)}
                            copyable={false}
                            label={result}
                          />
                        )}
                      </span>
                    </td>
                    <td className='px-3 py-2 text-right'>
                      {feature?.featured_id && (
                        <Badge variant='secondary'>{t('In collection')}</Badge>
                      )}
                      {feature?.eligible && !feature.featured_id && (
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
                      <Button
                        variant='ghost'
                        size='sm'
                        onClick={(event) =>
                          props.onDetail(round.id, event.currentTarget)
                        }
                      >
                        {t('Details')}
                      </Button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {query.hasNextPage && (
        <Button
          variant='outline'
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t('Load more')}
        </Button>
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

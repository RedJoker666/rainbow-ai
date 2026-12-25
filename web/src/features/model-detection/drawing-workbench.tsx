import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Bike,
  Eclipse,
  TrainFront,
  Cog,
  CodeXml,
  ArrowRight,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import {
  getServerErrorSources,
  getServerErrorStatus,
} from '@/lib/server-error-message'

import {
  detectionKeyItems,
  getDetectionKeyModels,
  getDetectionKeys,
} from './api'
import type { DashboardSearch } from './dashboard-search'
import { DrawingTask, MyDrawingTasks } from './drawing-tasks'
import { StaticCover } from './featured-carousel'
import {
  useDrawingPresets,
  runDrawing,
  type DrawingPreset,
} from './history-api'
import { drawingPresetTitle } from './history-presentation'

const illustrations: Record<string, [typeof Bike, string]> = {
  'flamingo-bike': [Bike, 'bg-rose-500/10 text-rose-500'],
  'solar-eclipse': [Eclipse, 'bg-violet-500/10 text-violet-500'],
  'metro-transfer': [TrainFront, 'bg-sky-500/10 text-sky-500'],
  'gear-train': [Cog, 'bg-amber-500/10 text-amber-600'],
}
type WorkbenchProps = {
  search: DashboardSearch
  onSearch: (patch: Partial<DashboardSearch>) => void
  onComplete: (id: string, trigger: HTMLElement) => void
  onHistoryChanged: () => void
}

export function DrawingWorkbench(props: WorkbenchProps) {
  const { t, i18n } = useTranslation()
  const presets = useDrawingPresets()
  const [term, setTerm] = useState('')
  const [category, setCategory] = useState('')
  const promptTrack = useRef<HTMLDivElement>(null)
  const items = presets.data ?? []
  const categories = [
    ...new Set(
      items.map((p) => p.category).filter((c): c is string => Boolean(c))
    ),
  ]
  const { challenge, job } = props.search
  const selected = items.find((p) => p.id === challenge)
  const back = () => props.onSearch({ challenge: undefined, job: undefined })
  if (job) {
    return (
      <DrawingTask
        key={job}
        id={job}
        onOpen={props.onComplete}
        onBack={back}
        onRetry={(id) => props.onSearch({ challenge: id, job: undefined })}
      />
    )
  }
  if (selected) {
    return (
      <Challenge
        key={selected.id}
        {...props}
        selected={selected}
        refresh={() => void presets.refetch()}
      />
    )
  }
  const matches = items.filter(
    (p) =>
      (!category || p.category === category) &&
      [p.title, p.prompt, p.category, p.technology].some((v) =>
        v?.toLowerCase().includes(term.trim().toLowerCase())
      )
  )
  const movePrompts = (direction: number) => {
    promptTrack.current?.scrollBy({
      left: direction * (promptTrack.current.clientWidth * 0.85),
      behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    })
  }
  return (
    <div className='grid min-w-0 grid-cols-1 gap-5'>
      <MyDrawingTasks open={(job) => props.onSearch({ job })} />
      <div className='flex flex-wrap items-center gap-2'>
        <h2 className='mr-auto text-lg font-semibold'>
          {t('Drawing prompt bank')}
        </h2>
        {matches.length > 4 && (
          <>
            <Button
              size='icon-sm'
              variant='outline'
              aria-label={t('Previous')}
              onClick={() => movePrompts(-1)}
            >
              <ChevronLeft />
            </Button>
            <Button
              size='icon-sm'
              variant='outline'
              aria-label={t('Next')}
              onClick={() => movePrompts(1)}
            >
              <ChevronRight />
            </Button>
          </>
        )}
        <Input
          className='max-w-64'
          type='search'
          placeholder={t('Search prompts')}
          aria-label={t('Search prompts')}
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
        {categories.length > 0 && (
          <Select
            value={category || 'all'}
            onValueChange={(v) => setCategory(v === 'all' ? '' : (v ?? ''))}
          >
            <SelectTrigger aria-label={t('Category')}>
              <SelectValue>{category || t('All')}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='all'>{t('All')}</SelectItem>
              {categories.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      {presets.isPending && <p>{t('Loading')}</p>}
      {presets.isError && (
        <Button onClick={() => void presets.refetch()}>{t('Retry')}</Button>
      )}
      {presets.isSuccess && !matches.length && <p>{t('No results found')}</p>}
      <div
        ref={promptTrack}
        className='flex min-w-0 snap-x [scrollbar-width:none] gap-4 overflow-x-auto pb-1'
      >
        {matches.map((p) => {
          const [Icon, tone] = illustrations[p.id] ?? [
            CodeXml,
            'bg-primary/10 text-primary',
          ]
          return (
            <div
              key={p.id}
              className='group bg-card hover:border-primary/40 flex min-w-0 shrink-0 basis-[82%] snap-start flex-col rounded-xl border p-4 motion-safe:transition-colors sm:basis-[46%] lg:basis-[24%]'
            >
              <button
                type='button'
                className='grid flex-1 content-start gap-3 text-start'
                onClick={() => props.onSearch({ challenge: p.id })}
              >
                {!p.cover && (
                  <span className='flex items-center justify-between'>
                    <span
                      className={`grid size-10 place-items-center rounded-xl ${tone}`}
                    >
                      <Icon aria-hidden className='size-5' />
                    </span>
                    <ArrowRight
                      aria-hidden
                      className='text-muted-foreground group-hover:text-primary size-4'
                    />
                  </span>
                )}
                {p.cover && (
                  <span className='bg-muted relative aspect-video overflow-hidden rounded-lg'>
                    <StaticCover id={p.cover} />
                    <span className='absolute bottom-1 left-1 rounded bg-black/60 px-2 text-xs text-white'>
                      {t('Example')}
                    </span>
                  </span>
                )}
                <strong className='text-base break-words'>
                  {drawingPresetTitle(t, p.id, p.title, p.custom_review)}
                </strong>
                <span className='text-muted-foreground line-clamp-4 text-sm whitespace-pre-wrap'>
                  {p.prompt}
                </span>
                {(p.category || p.technology || p.difficulty) && (
                  <span className='text-muted-foreground text-xs'>
                    {[p.category, p.technology, p.difficulty]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
              </button>
              <Button
                className='mt-2 justify-start p-0'
                variant='link'
                size='sm'
                onClick={(event) => {
                  props.onSearch({ preset: p.id })
                  event.currentTarget
                    .closest('[data-drawing-panel]')
                    ?.querySelector('[data-drawing-history]')
                    ?.scrollIntoView?.({ block: 'start' })
                }}
              >
                {t('Artwork')} ·{' '}
                {formatNumber(p.works ?? 0, toIntlLocale(i18n.language))}
              </Button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Challenge(
  props: WorkbenchProps & { selected: DrawingPreset; refresh: () => void }
) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [keyId, setKeyId] = useState<number>()
  const [model, setModel] = useState('')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [promptOpen, setPromptOpen] = useState(false)
  const [confirmed, setConfirmed] = useState(props.selected.input_version)
  const submission = useRef<string | undefined>(undefined)
  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => () => abortRef.current?.abort(), [])
  const keysQuery = useQuery({
    queryKey: ['model-detection-keys'],
    queryFn: ({ signal }) => getDetectionKeys(signal),
    staleTime: 30_000,
  })
  const modelsQuery = useQuery({
    queryKey: ['model-detection-key-models', keyId],
    queryFn: ({ signal }) => getDetectionKeyModels(keyId as number, signal),
    enabled: keyId !== undefined,
  })

  const keys = keysQuery.data?.items ?? []
  const models = modelsQuery.data ?? []
  const keyItems = detectionKeyItems(keys, t)
  const preset = props.selected
  const prompt = preset.request_prompt ?? preset.prompt ?? ''
  const promptPreview = prompt.split('\n').slice(0, 3).join('\n')
  const changed = confirmed !== preset.input_version
  const start = async () => {
    if (!keyId || !model || running || abortRef.current) return
    const request = new AbortController()
    abortRef.current = request
    setRunning(true)
    setError('')
    try {
      submission.current ??=
        crypto.randomUUID?.() ??
        [...crypto.getRandomValues(new Uint8Array(16))]
          .map((n) => n.toString(16).padStart(2, '0'))
          .join('')
      const result = await runDrawing(
        { token_id: keyId, model, preset: preset.id },
        request.signal,
        submission.current,
        preset.input_version
      )
      if (!request.signal.aborted) {
        void client.invalidateQueries({ queryKey: ['drawing-tasks'] })
        props.onHistoryChanged()
        props.onSearch({ job: result.id })
      }
    } catch (e) {
      if (!request.signal.aborted) {
        if (
          getServerErrorSources(e).some(
            (source) => source.code === 'detection_busy'
          )
        ) {
          setError(t('A detection is already running or the service is busy.'))
        } else if (getServerErrorStatus(e) === 409) {
          props.refresh()
          setError(t('The prompt changed. Review it before starting.'))
        } else setError(t('Detection failed'))
      }
    } finally {
      abortRef.current = null
      setRunning(false)
    }
  }
  return (
    <section className='grid min-w-0 grid-cols-1 gap-4 rounded-xl border p-5'>
      <div className='flex flex-wrap items-center gap-2'>
        <h2 className='mr-auto text-lg font-semibold'>
          {drawingPresetTitle(t, preset.id, preset.title, preset.custom_review)}
        </h2>
        <Button
          variant='outline'
          disabled={running}
          onClick={() => props.onSearch({ challenge: undefined })}
        >
          {t('Change prompt')}
        </Button>
      </div>
      <div className='grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]'>
        {' '}
        <div className='grid min-w-0 gap-1.5'>
          <span className='font-medium'>{t('API key')}</span>
          <Select
            items={keyItems}
            value={keyId === undefined ? '' : String(keyId)}
            onValueChange={(value) => {
              const next = keys.find((item) => String(item.id) === value)
              setKeyId(next?.id)
              setModel('')
              submission.current = undefined
            }}
            disabled={running || keys.length === 0}
          >
            <SelectTrigger aria-label={t('API key')} className='w-full'>
              <SelectValue placeholder={t('Select an API key')} />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              {keyItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className='grid min-w-0 gap-1.5'>
          <span className='font-medium'>{t('Model')}</span>
          <Select
            items={models}
            value={model}
            onValueChange={(value) => {
              setModel(value ?? '')
              submission.current = undefined
            }}
            disabled={running || models.length === 0 || modelsQuery.isError}
          >
            <SelectTrigger aria-label={t('Model')} className='w-full'>
              <SelectValue placeholder={t('Select a model')} />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              {models.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button
          disabled={
            running ||
            changed ||
            !keys.some((k) => k.id === keyId) ||
            !models.some((m) => m.value === model) ||
            keysQuery.isError ||
            modelsQuery.isError
          }
          onClick={() => void start()}
        >
          {running ? t('Submitting') : t('Start drawing detection')}
        </Button>
      </div>
      <p className='text-muted-foreground text-sm'>
        {t(
          'Drawing detection sends one request to the selected model. Standard usage charges apply.'
        )}{' '}
      </p>
      {keysQuery.isSuccess && !keys.length && <p>{t('No API key yet')}</p>}
      {modelsQuery.isSuccess && !models.length && (
        <p>{t('No detectable models are available for this API key.')}</p>
      )}
      {(keysQuery.isError || modelsQuery.isError || error) && (
        <p role='alert'>{error || t('Could not load detection options.')}</p>
      )}
      <Collapsible
        open={promptOpen}
        onOpenChange={setPromptOpen}
        className='bg-muted/40 rounded-lg border p-4'
      >
        <div className='flex items-center justify-between gap-3'>
          <h3 className='font-medium'>{t('Prompt sent to the model')}</h3>
          <div className='flex shrink-0 items-center gap-1'>
            <CollapsibleTrigger
              render={<Button variant='ghost' size='sm' className='group' />}
            >
              {promptOpen ? t('Hide full prompt') : t('View full prompt')}
              <ChevronDown
                aria-hidden='true'
                className='size-4 transition-transform group-aria-expanded:rotate-180'
              />
            </CollapsibleTrigger>
            <CopyButton value={prompt} aria-label={t('Copy prompt')} />
          </div>
        </div>
        {!promptOpen && (
          <p className='text-muted-foreground mt-2 line-clamp-3 text-sm break-words whitespace-pre-wrap'>
            {promptPreview}
          </p>
        )}
        <CollapsibleContent>
          <p className='mt-3 border-t pt-3 text-sm break-words whitespace-pre-wrap'>
            {prompt}
          </p>
        </CollapsibleContent>
      </Collapsible>
      {changed && (
        <Button
          onClick={() => {
            submission.current = undefined
            setError('')
            setConfirmed(preset.input_version)
          }}
        >
          {t('Confirm')}
        </Button>
      )}
    </section>
  )
}

import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'

import { getDetectionKeyModels, getDetectionKeys } from './api'
import {
  getDetectionDetail,
  runDrawing,
  stopDrawing,
  useDrawingPresets,
} from './history-api'
import { ArtworkImage, HtmlArtworkPreview } from './history-detail'
import {
  drawingPresetTitle,
  executionLabel,
  failureLabel,
  roundTone,
} from './history-presentation'
import { SamplePrompt } from './sample-card'

export function DrawingWorkbench(props: {
  onComplete: (id: string, trigger: HTMLElement) => void
  onHistoryChanged: () => void
}) {
  const { t } = useTranslation()
  const [keyId, setKeyId] = useState<number>()
  const [model, setModel] = useState('')
  const [preset, setPreset] = useState('')
  const [run, setRun] = useState<DrawingRun>()
  const running = run?.state === 'running'
  const abortRef = useRef<AbortController | null>(null)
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
  const presets = useDrawingPresets()
  const keys = keysQuery.data?.items ?? []
  const models = modelsQuery.data ?? []
  const keyItems = keys.map((item) => ({
    value: String(item.id),
    label: `${item.name || t('Unnamed key')} · ${item.group || t('Inherited group')}`,
  }))
  const selectedKey = keys.find((item) => item.id === keyId)
  const selectedPreset = presets.isSuccess
    ? presets.data.find((item) => item.id === preset)
    : undefined
  const selectedPrompt =
    selectedPreset?.request_prompt ?? selectedPreset?.prompt ?? ''
  const canStart =
    Boolean(selectedKey) &&
    models.some((option) => option.value === model) &&
    !modelsQuery.isError &&
    !keysQuery.isError &&
    !presets.isFetching &&
    Boolean(selectedPreset)
  useEffect(() => () => abortRef.current?.abort(), [])

  async function start() {
    if (!canStart || !selectedKey || !selectedPreset || abortRef.current) return
    const request = new AbortController()
    abortRef.current = request
    const prompt = selectedPrompt
    setRun({ prompt, state: 'running' })
    try {
      let queued: Awaited<ReturnType<typeof runDrawing>>
      try {
        queued = await runDrawing(
          { token_id: selectedKey.id, model, preset: selectedPreset.id },
          request.signal
        )
      } catch {
        if (!request.signal.aborted) setRun({ prompt, state: 'submit-failed' })
        return
      }
      if (request.signal.aborted) return
      setRun({ prompt, state: 'running', id: queued.id })
      // Allow the ten-minute sample and the server's final status update.
      for (let i = 0; i < 420; i += 1) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(finish, 1500)
          function finish() {
            clearTimeout(timer)
            request.signal.removeEventListener('abort', finish)
            resolve()
          }
          request.signal.addEventListener('abort', finish)
        })
        if (request.signal.aborted) return
        let detail
        try {
          detail = await getDetectionDetail(queued.id, request.signal)
        } catch {
          if (request.signal.aborted) return
          continue
        }
        if (request.signal.aborted) return
        if (detail.round.execution === 'running') continue
        setRun({ prompt, state: 'terminal', id: queued.id, detail })
        return
      }
      setRun({ prompt, state: 'monitor-unavailable', id: queued.id })
    } finally {
      abortRef.current = null
      props.onHistoryChanged()
    }
  }

  return (
    <section className='grid gap-3' aria-label={t('Drawing detection')}>
      <p className='text-muted-foreground text-sm'>
        {t(
          'Drawing detection sends one request to the selected model. Standard usage charges apply.'
        )}
      </p>
      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-end'>
        <div className='grid min-w-0 gap-1.5'>
          <span className='font-medium'>{t('API key')}</span>
          <Select
            items={keyItems}
            value={keyId === undefined ? '' : String(keyId)}
            onValueChange={(value) => {
              const next = keys.find((item) => String(item.id) === value)
              setKeyId(next?.id)
              setModel('')
              setRun(undefined)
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
              setRun(undefined)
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
        <div className='grid min-w-0 gap-1.5'>
          <span className='font-medium'>{t('Drawing prompt')}</span>
          <Select
            value={selectedPreset?.id ?? ''}
            onValueChange={(value) => {
              setPreset(value ?? '')
              setRun(undefined)
            }}
            disabled={
              running || !presets.isSuccess || presets.data.length === 0
            }
          >
            <SelectTrigger aria-label={t('Drawing prompt')} className='w-full'>
              <SelectValue>
                {selectedPreset
                  ? drawingPresetTitle(
                      t,
                      selectedPreset.id,
                      selectedPreset.title,
                      selectedPreset.custom_review
                    )
                  : t('Choose a drawing prompt')}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {presets.data?.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {drawingPresetTitle(
                    t,
                    item.id,
                    item.title,
                    item.custom_review
                  )}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {running ? (
          <Button
            variant='outline'
            onClick={() => {
              if (run?.state === 'running' && run.id) {
                void stopDrawing(run.id).catch(() => {})
              }
              abortRef.current?.abort()
              setRun({ prompt: run.prompt, state: 'cancelled', id: run.id })
            }}
          >
            {t('Stop detection')}
          </Button>
        ) : (
          <Button disabled={!canStart} onClick={() => void start()}>
            {t('Start drawing detection')}
          </Button>
        )}
      </div>
      {(selectedPrompt || run) && (
        <DrawingSampleCard
          selectedPrompt={selectedPrompt}
          run={run}
          onDetail={props.onComplete}
        />
      )}
      {presets.isPending && <p role='status'>{t('Loading')}</p>}
      {presets.isError && (
        <div className='flex flex-wrap items-center gap-2 text-sm'>
          <p role='alert'>{t('Could not load drawing prompts.')}</p>
          <Button variant='outline' onClick={() => void presets.refetch()}>
            {t('Retry')}
          </Button>
        </div>
      )}
      {presets.isSuccess && presets.data.length === 0 && (
        <p className='text-muted-foreground text-sm'>
          {t('No enabled drawing prompts.')}
        </p>
      )}
      {(keysQuery.isError || modelsQuery.isError) && (
        <p role='alert'>{t('Could not load detection options.')}</p>
      )}
    </section>
  )
}

type DrawingRun = { prompt: string } & (
  | { state: 'running'; id?: string }
  | { state: 'cancelled'; id?: string }
  | { state: 'submit-failed' }
  | { state: 'monitor-unavailable'; id: string }
  | {
      state: 'terminal'
      id: string
      detail: Awaited<ReturnType<typeof getDetectionDetail>>
    }
)

function DrawingSampleCard(props: {
  selectedPrompt: string
  run?: DrawingRun
  onDetail: (id: string, trigger: HTMLElement) => void
}) {
  const { t } = useTranslation()
  const run = props.run
  const running = run?.state === 'running'
  const roundID = run && 'id' in run ? run.id : undefined
  const detail = run?.state === 'terminal' ? run.detail : undefined
  const round = detail?.round
  const execution = round?.execution
  const cancelled = run?.state === 'cancelled' || execution === 'cancelled'
  const hasArtwork = execution === 'completed' && round?.has_artwork
  const prompt = detail?.snapshot.prompt || run?.prompt || props.selectedPrompt
  return (
    <Card
      role='region'
      aria-label={t('Drawing sample')}
      className='min-w-0 gap-3 rounded-lg'
    >
      <CardHeader className='flex flex-row items-center justify-between gap-2'>
        <h2 className='font-mono text-sm font-semibold'>
          {t('Drawing sample')}
        </h2>
        {cancelled && (
          <StatusBadge
            label={t('Cancelled')}
            variant='warning'
            copyable={false}
            role='status'
          />
        )}
        {round && !cancelled && (
          <StatusBadge
            label={
              hasArtwork ? t('Rendered') : executionLabel(t, round.execution)
            }
            variant={roundTone(round)}
            copyable={false}
            role='status'
          />
        )}
      </CardHeader>
      <CardContent className='grid min-w-0 gap-3'>
        {prompt && <SamplePrompt text={prompt} />}
        <div className='bg-muted/20 grid min-h-44 place-items-center rounded-md border p-4'>
          {running && (
            <div
              role='progressbar'
              aria-label={t('Drawing in progress…')}
              className='text-muted-foreground flex items-center gap-2 text-sm'
            >
              <Spinner
                aria-hidden='true'
                className='text-primary motion-reduce:animate-none'
              />
              {t('Drawing in progress…')}
            </div>
          )}
          {execution === 'completed' &&
            (detail?.snapshot.reply ? (
              <HtmlArtworkPreview reply={detail.snapshot.reply} />
            ) : (
              hasArtwork && roundID && <ArtworkImage id={roundID} />
            ))}
          {!run && (
            <p className='text-muted-foreground text-sm'>{t('Ready')}</p>
          )}
          {run?.state === 'submit-failed' && (
            <p role='alert' className='text-destructive text-sm'>
              {t('Could not start drawing detection.')}
            </p>
          )}
          {run?.state === 'monitor-unavailable' && (
            <p role='alert' className='text-muted-foreground text-sm'>
              {t(
                'Could not confirm the drawing result. Check the history details.'
              )}
            </p>
          )}
          {(execution === 'failed' || execution === 'interrupted') && (
            <p role='alert' className='text-destructive text-sm'>
              {failureLabel(t, round?.failure ?? execution)}
            </p>
          )}
        </div>
        {roundID && (
          <Button
            variant='outline'
            size='sm'
            className='justify-self-end'
            onClick={(event) => props.onDetail(roundID, event.currentTarget)}
          >
            {t('View details')}
          </Button>
        )}
      </CardContent>
    </Card>
  )
}

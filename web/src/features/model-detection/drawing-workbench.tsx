import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { GroupSelector, ModelSelector } from '@/components/model-group-selector'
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
import { getUserGroups } from '@/features/playground/api'

import { getDetectionModels } from './api'
import {
  getDetectionDetail,
  historyKey,
  runDrawing,
  stopDrawing,
  useDrawingPresets,
} from './history-api'
import { ArtworkImage, HtmlArtworkPreview } from './history-detail'
import { failureLabel, presetLabel } from './history-presentation'
import { SamplePrompt } from './sample-card'

export function DrawingWorkbench(props: {
  onComplete: (id: string, trigger: HTMLElement) => void
  onHistoryChanged: () => void
}) {
  const { t } = useTranslation()
  const [group, setGroup] = useState('')
  const [model, setModel] = useState('')
  const [preset, setPreset] = useState('')
  const [run, setRun] = useState<DrawingRun>()
  const running = run?.state === 'running'
  const abortRef = useRef<AbortController | null>(null)
  const groupsQuery = useQuery({
    queryKey: ['model-detection-groups'],
    queryFn: getUserGroups,
  })
  const modelsQuery = useQuery({
    queryKey: ['model-detection-models', group],
    queryFn: ({ signal }) => getDetectionModels(group, signal),
    enabled: Boolean(group),
  })
  const presets = useDrawingPresets()
  const groups =
    groupsQuery.data?.filter((option) => option.value !== 'auto') ?? []
  const models = modelsQuery.data ?? []
  const selectedPreset = presets.data?.find((item) => item.id === preset)
  const selectedPrompt =
    selectedPreset?.request_prompt ?? selectedPreset?.prompt ?? ''
  const canStart =
    groups.some((option) => option.value === group) &&
    models.some((option) => option.value === model) &&
    Boolean(selectedPreset)
  useEffect(() => () => abortRef.current?.abort(), [])

  async function start() {
    if (!canStart || abortRef.current) return
    const request = new AbortController()
    abortRef.current = request
    const prompt = selectedPrompt
    setRun({ prompt, state: 'running' })
    try {
      const queued = await runDrawing({ group, model, preset }, request.signal)
      if (request.signal.aborted) return
      setRun({ prompt, state: 'running', id: queued.id })
      let terminal = false
      for (let i = 0; i < 320; i += 1) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1500)
          request.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer)
              resolve()
            },
            { once: true }
          )
        })
        if (request.signal.aborted) return
        let detail
        try {
          detail = await getDetectionDetail(queued.id, request.signal)
        } catch {
          if (request.signal.aborted) return
          continue
        }
        const execution = detail.round.execution
        if (execution === 'running') continue
        terminal = true
        if (execution === 'completed') {
          setRun({ prompt, state: 'finished', id: queued.id })
        } else if (execution === 'cancelled') {
          setRun({ prompt, state: 'cancelled' })
        } else {
          setRun({ prompt, state: 'failed' })
        }
        break
      }
      if (!terminal) setRun({ prompt, state: 'failed' })
    } catch {
      if (!request.signal.aborted) setRun({ prompt, state: 'failed' })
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
          <span className='font-medium'>{t('Group')}</span>
          <GroupSelector
            ariaLabel={t('Group')}
            selectedGroup={group}
            groups={groups}
            disabled={running || groups.length === 0}
            className='w-full justify-start px-3'
            onGroupChange={(value) => {
              setGroup(value)
              setModel('')
              setRun(undefined)
            }}
          />
        </div>
        <div className='grid min-w-0 gap-1.5'>
          <span className='font-medium'>{t('Model')}</span>
          <ModelSelector
            ariaLabel={t('Model')}
            selectedModel={model}
            models={models}
            disabled={running || models.length === 0 || modelsQuery.isError}
            className='w-full justify-start px-3'
            onModelChange={(value) => {
              setModel(value)
              setRun(undefined)
            }}
          />
        </div>
        <div className='grid min-w-0 gap-1.5'>
          <span className='font-medium'>{t('Drawing prompt')}</span>
          <Select
            value={preset}
            onValueChange={(value) => {
              setPreset(value ?? '')
              setRun(undefined)
            }}
            disabled={running || !presets.data?.length}
          >
            <SelectTrigger aria-label={t('Drawing prompt')} className='w-full'>
              <SelectValue>
                {preset ? presetLabel(t, preset) : t('Choose a drawing prompt')}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {presets.data?.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {presetLabel(t, item.id)}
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
              setRun({ prompt: run.prompt, state: 'cancelled' })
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
      {(groupsQuery.isError || modelsQuery.isError || presets.isError) && (
        <p role='alert'>{t('Could not load detection options.')}</p>
      )}
    </section>
  )
}

type DrawingRun = { prompt: string } & (
  | { state: 'running'; id?: string }
  | { state: 'failed' | 'cancelled' }
  | { state: 'finished'; id: string }
)

function DrawingSampleCard(props: {
  selectedPrompt: string
  run?: DrawingRun
  onDetail: (id: string, trigger: HTMLElement) => void
}) {
  const { t } = useTranslation()
  const run = props.run
  const running = run?.state === 'running'
  const roundID = run?.state === 'finished' ? run.id : ''
  const detail = useQuery({
    queryKey: [...historyKey, 'detail', roundID],
    queryFn: ({ signal }) => getDetectionDetail(roundID, signal),
    enabled: Boolean(roundID),
    meta: { errorToast: false },
  })
  const prompt =
    detail.data?.snapshot.prompt || run?.prompt || props.selectedPrompt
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
        {run?.state === 'cancelled' && (
          <StatusBadge
            label={t('Cancelled')}
            variant='warning'
            copyable={false}
          />
        )}
        {detail.data?.round.has_artwork && (
          <StatusBadge
            label={t('Rendered')}
            variant='success'
            copyable={false}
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
          {detail.data?.snapshot.reply ? (
            <HtmlArtworkPreview reply={detail.data.snapshot.reply} />
          ) : (
            detail.data?.round.has_artwork && <ArtworkImage id={roundID} />
          )}
          {roundID && detail.isPending && <p role='status'>{t('Loading')}</p>}
          {detail.isError && (
            <p role='alert'>{t('Could not load detection history.')}</p>
          )}
          {!run && (
            <p className='text-muted-foreground text-sm'>{t('Ready')}</p>
          )}
          {run?.state === 'failed' && (
            <p role='alert'>{t('Drawing detection failed.')}</p>
          )}
          {detail.data && !detail.data.round.has_artwork && (
            <p role='alert' className='text-destructive text-sm'>
              {failureLabel(t, detail.data.round.failure ?? '')}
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

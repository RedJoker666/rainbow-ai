import { useQuery } from '@tanstack/react-query'
import { ChevronDown, RefreshCw, Settings2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { SectionPageLayout } from '@/components/layout'
import { GroupSelector, ModelSelector } from '@/components/model-group-selector'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Switch } from '@/components/ui/switch'
import { getUserGroups } from '@/features/playground/api'

import {
  getDetectionModels,
  getDetectionPreview,
  verifyDetection,
  type DetectionOptions,
  runDetection,
  type DetectionSample,
  type DetectionReport,
} from './api'
import { Report } from './report'
import { SampleCard } from './sample-card'

const defaultOptions: DetectionOptions = {
  stream: true,
  parallel: true,
  relaxed: true,
  auto_verify: true,
}

export function FingerprintWorkbench(
  props: { embedded?: boolean; onHistoryChanged?: () => void } = {}
) {
  const { t } = useTranslation()
  const [group, setGroup] = useState('')
  const [model, setModel] = useState('')
  const [samples, setSamples] = useState<Record<number, DetectionSample>>({})
  const [report, setReport] = useState<DetectionReport>()
  const [running, setRunning] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [serial, setSerial] = useState(false)
  const [options, setOptions] = useState(defaultOptions)
  const [manual, setManual] = useState<{
    relaxed: boolean
    group: string
    model: string
    preview: string
  }>()
  const [interrupted, setInterrupted] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  const previewQuery = useQuery({
    queryKey: ['model-detection-preview'],
    queryFn: ({ signal }) => getDetectionPreview(signal),
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
    meta: { errorToast: false },
  })
  const preview = previewQuery.data?.preview
  const busy = running || verifying || previewQuery.isFetching
  const reset = () => {
    setSamples({})
    setReport(undefined)
    setManual(undefined)
    setInterrupted(false)
    setSerial(false)
  }
  const regenerate = () => {
    reset()
    void previewQuery.refetch()
  }
  const evidence = Object.values(samples).flatMap(({ index, reply, proof }) =>
    reply && proof ? [{ index, reply, proof }] : []
  )
  const verify = async () => {
    if (!manual || abortRef.current || evidence.length === 0) return
    const controller = new AbortController()
    abortRef.current = controller
    setVerifying(true)
    try {
      const { relaxed, ...target } = manual
      const result = await verifyDetection(
        target,
        relaxed,
        evidence,
        controller.signal
      )
      if (!controller.signal.aborted) {
        setReport(result)
        setManual(undefined)
      }
    } catch {
      if (!controller.signal.aborted) toast.error(t('Detection failed'))
    } finally {
      abortRef.current = null
      setVerifying(false)
      props.onHistoryChanged?.()
    }
  }
  const groupsQuery = useQuery({
    queryKey: ['model-detection-groups'],
    queryFn: getUserGroups,
  })
  const modelsQuery = useQuery({
    queryKey: ['model-detection-models', group],
    queryFn: ({ signal }) => getDetectionModels(group, signal),
    enabled: Boolean(group),
  })
  const groups = groupsQuery.data?.filter((item) => item.value !== 'auto') ?? []
  const models = modelsQuery.data ?? []
  const canStart =
    Boolean(preview) &&
    !busy &&
    !previewQuery.isError &&
    groups.some((item) => item.value === group) &&
    models.some((item) => item.value === model) &&
    !modelsQuery.isError &&
    !groupsQuery.isError
  const start = async () => {
    if (!canStart || !preview || abortRef.current) return
    const controller = new AbortController()
    abortRef.current = controller
    setRunning(true)
    reset()
    const target = { group, model, preview }
    try {
      const result = await runDetection(
        { ...target, options },
        controller.signal,
        (sample) => {
          if (!controller.signal.aborted) {
            setSamples((current) => ({ ...current, [sample.index]: sample }))
          }
        },
        () => setSerial(true)
      )
      if (!controller.signal.aborted) {
        setReport(result)
        if (!options.auto_verify) {
          setManual({ ...target, relaxed: options.relaxed })
        }
      }
    } catch (error) {
      setInterrupted(true)
      if (controller.signal.aborted) return
      const code = error instanceof Error ? error.message : ''
      if (code === 'target_unavailable') {
        toast.error(t('The selected target is no longer available.'))
      } else if (code === 'detection_busy') {
        toast.error(t('A detection is already running or the service is busy.'))
      } else if (code === 'invalid_preview') {
        toast.error(t('Prompts expired. Review the new set and start again.'))
        regenerate()
      } else toast.error(t('Detection failed'))
    } finally {
      abortRef.current = null
      setRunning(false)
      props.onHistoryChanged?.()
    }
  }
  useEffect(() => () => abortRef.current?.abort(), [])

  const workbench = (
    <div className='mx-auto flex w-full max-w-7xl flex-col gap-6'>
      <section className='space-y-4 border-b pb-5'>
        <p className='text-muted-foreground max-w-2xl text-sm'>
          {t(
            'Detection sends up to three requests to the selected model. Standard usage charges apply.'
          )}
        </p>
        <div className='grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end'>
          <div className='grid min-w-0 gap-1.5'>
            <span className='text-sm font-medium'>{t('Group')}</span>
            <GroupSelector
              ariaLabel={t('Group')}
              selectedGroup={group}
              groups={groups}
              disabled={running || verifying || groups.length === 0}
              className='w-full justify-start px-3 [&_span]:block'
              onGroupChange={(value) => {
                setGroup(value)
                setModel('')
                reset()
              }}
            />
          </div>
          <div className='grid min-w-0 gap-1.5'>
            <span className='text-sm font-medium'>{t('Model')}</span>
            <ModelSelector
              ariaLabel={t('Model')}
              selectedModel={model}
              models={models}
              disabled={
                running ||
                verifying ||
                models.length === 0 ||
                modelsQuery.isError
              }
              className='w-full justify-start px-3 [&_span]:block'
              onModelChange={(value) => {
                setModel(value)
                reset()
              }}
            />
          </div>
          {running ? (
            <Button
              type='button'
              variant='outline'
              onClick={() => abortRef.current?.abort()}
            >
              {t('Stop detection')}
            </Button>
          ) : (
            <Button type='button' onClick={start} disabled={!canStart}>
              {t('Start detection')}
            </Button>
          )}
        </div>
        {group && modelsQuery.isSuccess && models.length === 0 && (
          <p role='status' className='text-muted-foreground text-sm'>
            {t('No supported models are available in this group.')}
          </p>
        )}
        {(groupsQuery.isError || modelsQuery.isError) && (
          <p role='alert' className='text-destructive text-sm'>
            {t('Could not load detection options.')}
          </p>
        )}
        <Collapsible>
          <CollapsibleTrigger
            render={
              <Button
                type='button'
                variant='ghost'
                size='sm'
                className='group'
              />
            }
          >
            <Settings2 aria-hidden='true' />
            {t('Detection settings')}
            <ChevronDown
              aria-hidden='true'
              className='group-aria-expanded:rotate-180'
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className='bg-muted/30 mt-2 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-md border px-4 py-3'>
              {(
                [
                  ['stream', t('Streaming output')],
                  ['parallel', t('Parallel requests')],
                  ['relaxed', t('Relaxed mode')],
                  ['auto_verify', t('Auto verify')],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className='flex items-center gap-2 text-sm'>
                  <Switch
                    checked={options[key]}
                    disabled={running || verifying}
                    onCheckedChange={(checked) =>
                      setOptions((current) => ({
                        ...current,
                        [key]: checked,
                      }))
                    }
                  />
                  {label}
                </label>
              ))}
            </div>
          </CollapsibleContent>
        </Collapsible>
        {serial && (
          <p role='status' className='text-muted-foreground text-sm'>
            {t(
              'Requests ran in sequence to respect the configured rate limit.'
            )}
          </p>
        )}
      </section>
      <div className='flex items-center justify-between gap-3'>
        <h2 className='text-sm font-semibold'>{t('Samples')}</h2>
        <Button
          type='button'
          variant='outline'
          size='sm'
          disabled={busy}
          onClick={regenerate}
        >
          <RefreshCw
            aria-hidden='true'
            className={
              previewQuery.isFetching ? 'motion-safe:animate-spin' : undefined
            }
          />
          {t('New prompt set')}
        </Button>
      </div>
      {previewQuery.isError && (
        <p role='alert' className='text-destructive text-sm'>
          {t('Could not load detection prompts.')}
        </p>
      )}
      <section
        aria-label={t('Samples')}
        className='grid min-w-0 gap-4 lg:grid-cols-3'
      >
        {[1, 2, 3].map((index) => {
          const challenge = previewQuery.data?.challenges[index - 1]
          return (
            <SampleCard
              key={index}
              index={index}
              sample={
                samples[index] ??
                (challenge && {
                  index,
                  state: 'queued',
                  prompt: challenge.prompt,
                  expected: challenge.expected_count,
                  parsed: 0,
                  minimum: 0,
                  used: false,
                })
              }
              cancelled={interrupted}
            />
          )
        })}
      </section>
      {manual && (
        <div className='flex flex-wrap items-center gap-3'>
          <Button
            type='button'
            onClick={verify}
            disabled={busy || evidence.length === 0}
          >
            {t('Verify samples')}
          </Button>
          {evidence.length === 0 && (
            <p className='text-muted-foreground text-sm'>
              {t('No valid samples')}
            </p>
          )}
        </div>
      )}
      {report && <Report report={report} />}
    </div>
  )
  if (props.embedded) return workbench
  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>{t('Model detection')}</SectionPageLayout.Title>
      <SectionPageLayout.Content>{workbench}</SectionPageLayout.Content>
    </SectionPageLayout>
  )
}

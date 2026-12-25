import { useQuery } from '@tanstack/react-query'
import { ChevronDown, RefreshCw, Settings2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { SectionPageLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

import {
  detectionKeyItems,
  getDetectionKeyModels,
  getDetectionKeys,
  getDetectionPreview,
  verifyDetection,
  type DetectionOptions,
  runDetection,
  rerunDetectionSample,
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
  const [keyId, setKeyId] = useState<number>()
  const [model, setModel] = useState('')
  const [samples, setSamples] = useState<Record<number, DetectionSample>>({})
  const [report, setReport] = useState<DetectionReport>()
  const [running, setRunning] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [resampling, setResampling] = useState<number | null>(null)
  const [round, setRound] = useState<{
    id: string
    group: string
    options: DetectionOptions
  }>()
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
  const busy =
    running || verifying || resampling !== null || previewQuery.isFetching
  const reset = () => {
    setSamples({})
    setReport(undefined)
    setManual(undefined)
    setInterrupted(false)
    setSerial(false)
    setRound(undefined)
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
  const selectedKey = keys.find((item) => item.id === keyId)
  const canStart =
    Boolean(preview && selectedKey) &&
    !busy &&
    !previewQuery.isError &&
    models.some((item) => item.value === model) &&
    !modelsQuery.isError &&
    !keysQuery.isError
  const start = async () => {
    if (!canStart || !selectedKey || !preview || abortRef.current) return
    const controller = new AbortController()
    abortRef.current = controller
    setRunning(true)
    reset()
    const target = { token_id: selectedKey.id, model, preview }
    try {
      const {
        report: nextReport,
        roundId,
        group,
      } = await runDetection(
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
        setRound({ id: roundId, group, options })
        if (nextReport) setReport(nextReport)
        if (!options.auto_verify) {
          setManual({ group, model, preview, relaxed: options.relaxed })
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

  const resample = async (index: number) => {
    if (!round || !preview || busy) return
    setResampling(index)
    try {
      const { sample, report: nextReport } = await rerunDetectionSample(
        { group: round.group, model, preview },
        index,
        round.options.relaxed,
        round.id
      )
      setSamples((current) => ({ ...current, [index]: sample }))
      if (nextReport) setReport(nextReport)
      if (!round.options.auto_verify && sample.proof) {
        setManual({
          group: round.group,
          model,
          preview,
          relaxed: round.options.relaxed,
        })
      }
      toast.success(t('Sample resampled.'))
    } catch {
      toast.error(t('Detection failed'))
    } finally {
      setResampling(null)
      props.onHistoryChanged?.()
    }
  }

  const workbench = (
    <div className='mx-auto flex w-full max-w-7xl flex-col gap-6'>
      <section className='space-y-4 border-b pb-5'>
        <Collapsible>
          <div className='grid min-w-0 gap-3 sm:grid-cols-2 sm:items-end xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto]'>
            <div className='grid min-w-0 gap-1.5'>
              <span className='text-sm font-medium'>{t('API key')}</span>
              <Select
                items={keyItems}
                value={keyId === undefined ? '' : String(keyId)}
                onValueChange={(value) => {
                  const next = keys.find((item) => String(item.id) === value)
                  setKeyId(next?.id)
                  setModel('')
                  reset()
                }}
                disabled={busy || keys.length === 0}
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
              <span className='text-sm font-medium'>{t('Model')}</span>
              <Select
                items={models}
                value={model}
                onValueChange={(value) => {
                  setModel(value ?? '')
                  reset()
                }}
                disabled={busy || models.length === 0 || modelsQuery.isError}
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
            <CollapsibleTrigger
              render={
                <Button
                  type='button'
                  variant='outline'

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
        <p className='text-muted-foreground text-xs leading-5'>
          {t(
            'Detection sends up to three requests to the selected model. Standard usage charges apply.'
          )}{' '}
          {t(
            'Signed-in users can view saved results. Your username is masked.'
          )}
        </p>
        {keysQuery.isSuccess && keys.length === 0 && (
          <p role='status' className='text-muted-foreground text-sm'>
            {t('No API key yet')}
          </p>
        )}
        {keyId !== undefined &&
          modelsQuery.isSuccess &&
          models.length === 0 && (
            <p role='status' className='text-muted-foreground text-sm'>
              {t('No detectable models are available for this API key.')}
            </p>
          )}
        {(keysQuery.isError || modelsQuery.isError) && (
          <p role='alert' className='text-destructive text-sm'>
            {t('Could not load detection options.')}
          </p>
        )}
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
              resampling={resampling === index}
              disabled={busy || resampling !== null}
              onResample={
                round &&
                (samples[index]?.state === 'failed' ||
                  samples[index]?.state === 'stopped')
                  ? () => void resample(index)
                  : undefined
              }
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

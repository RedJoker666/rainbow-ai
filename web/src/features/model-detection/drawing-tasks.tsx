import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { CopyButton } from '@/components/copy-button'
import { Button } from '@/components/ui/button'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { api } from '@/lib/http-client'
import {
  getServerErrorStatus,
  requireServerSuccess,
} from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { useFeaturedScope } from './featured-api'
import { historyKey, stopDrawing } from './history-api'
import { SourceCode } from './history-detail'
import { failureLabel } from './history-presentation'
import { SampleReply } from './sample-card'

const tasks = '/api/user/model-detection/drawing/tasks'
const task = z.object({
  id: z.string(),
  stage: z.string(),
  title: z.string(),
  group: z.string(),
  model: z.string(),
  preset_id: z.string().optional(),
  created_at: z.number(),
  started_at: z.number(),
  ended_at: z.number(),
  bytes: z.number(),
  lines: z.number(),
  first_output_at: z.number(),
  last_output_at: z.number(),
  stop_requested: z.boolean().optional(),
  failure: z.string().optional(),
})
type Job = z.infer<typeof task>
const segment = z.object({
  code: z.string(),
  offset: z.number(),
  next: z.number(),
})
async function readTask<T>(
  path: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
  params?: object
) {
  const { data } = await api.get(tasks + path, {
    params,
    signal,
    disableDuplicate: true,
    skipErrorHandler: true,
  })
  requireServerSuccess(data)
  return schema.parse(data.data)
}
function unavailable(error: unknown) {
  return [401, 403, 404].includes(getServerErrorStatus(error) ?? 0)
}
function useTasks() {
  const scope = useFeaturedScope()
  return useQuery({
    queryKey: ['drawing-tasks', scope],
    enabled: !!scope,
    queryFn: ({ signal }) => readTask('', z.array(task), signal),
    refetchInterval: (q) =>
      q.state.data?.some((j) => !j.ended_at) ? 3500 : 30000,
    refetchOnReconnect: 'always',
    gcTime: 0,
    retry: false,
    meta: { errorToast: false },
  })
}
export function DrawingTaskNotice() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const scope = useFeaturedScope()
  const client = useQueryClient()
  const { data } = useTasks()
  const watching = useRef(new Set<string>())
  useEffect(() => {
    const ids = watching.current
    return () => {
      ids.clear()
      client.removeQueries({
        predicate: (q) =>
          String(q.queryKey[0]).startsWith('model-detection-') ||
          String(q.queryKey[0]).startsWith('drawing-task'),
      })
    }
  }, [scope, client])
  useEffect(() => {
    for (const job of data ?? []) {
      if (!job.ended_at) {
        watching.current.add(job.id)
        continue
      }
      if (!watching.current.delete(job.id)) continue
      void client.invalidateQueries({ queryKey: historyKey })
      const sid = useAuthStore.getState().auth.session?.sid
      toast(
        `${job.title} · ${
          job.stage === 'completed'
            ? t('Completed')
            : failureLabel(t, job.failure ?? job.stage)
        }`,
        {
          action: {
            label: t('Details'),
            onClick: () => {
              if (sid === useAuthStore.getState().auth.session?.sid) {
                void navigate({
                  to: '/model-detection',
                  search: { tab: 'drawing', job: job.id },
                })
              }
            },
          },
        }
      )
    }
  }, [data, client, t, navigate])
  return null
}
function useStageLabel() {
  const { t } = useTranslation()
  const labels: Record<string, string> = {
    queued: t('Queued'),
    connecting: t('Connecting'),
    waiting: t('Waiting for the first output'),
    generating: t('Generating'),
    checking: t('Checking'),
    saving: t('Saving'),
    completed: t('Completed'),
    failed: t('Failed'),
    interrupted: t('Interrupted'),
    cancelled: t('Cancelled'),
  }
  return (job: Job) =>
    !job.ended_at && job.stop_requested
      ? t('Stopping')
      : (labels[job.stage] ?? t('Running'))
}
export function MyDrawingTasks({ open }: { open: (id: string) => void }) {
  const { t, i18n } = useTranslation()
  const label = useStageLabel()
  const { data, isError, refetch } = useTasks()
  if (isError) {
    return (
      <Button variant='outline' onClick={() => void refetch()}>
        {t('My tasks')} · {t('Retry')}
      </Button>
    )
  }
  if (!data?.length) return null
  return (
    <section className='grid min-w-0 gap-2'>
      <h3 className='font-semibold'>{t('My tasks')}</h3>
      <div className='flex min-w-0 gap-2 overflow-auto pb-2'>
        {data.map((job) => (
          <Button
            key={job.id}
            variant='outline'
            className='h-auto max-w-72 shrink-0 flex-col items-start py-2'
            onClick={() => open(job.id)}
          >
            <span className='max-w-full truncate'>
              {job.title} · {job.model}
            </span>
            <span className='text-muted-foreground text-xs'>
              {label(job)} ·{' '}
              {new Date(job.created_at * 1000).toLocaleString(
                toIntlLocale(i18n.language),
                {
                  month: 'short',
                  day: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                }
              )}
            </span>
          </Button>
        ))}
      </div>
    </section>
  )
}
export function DrawingTask({
  id,
  onOpen,
  onBack,
  onRetry,
}: {
  id: string
  onOpen: (id: string, trigger: HTMLElement) => void
  onBack: () => void
  onRetry: (preset?: string) => void
}) {
  const { t, i18n } = useTranslation()
  const label = useStageLabel()
  const scope = useFeaturedScope()
  const client = useQueryClient()
  const format = (n: number) => formatNumber(n, toIntlLocale(i18n.language))
  const query = useQuery({
    queryKey: ['drawing-task', scope, id],
    queryFn: ({ signal }) => readTask(`/${id}`, task, signal),
    gcTime: 0,
    refetchInterval: (q) => {
      if (q.state.data?.ended_at || unavailable(q.state.error)) return false
      return q.state.error ? 5000 : 1500
    },
    refetchOnReconnect: 'always',
    retry: false,
    meta: { errorToast: false },
  })
  const job = query.data
  const stop = useMutation({
    mutationFn: () => stopDrawing(id),
    onSettled: () => void query.refetch(),
  })
  const [now, setNow] = useState(Date.now)
  const [source, setSource] = useState({ offset: 0, code: '' })
  const [full, setFull] = useState(false)
  const [paused, setPaused] = useState(false)
  const total = job?.bytes ?? 0
  const done = Boolean(job?.ended_at)
  useEffect(() => {
    if (done) {
      void client.invalidateQueries({ queryKey: historyKey })
      return
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [done, client])
  useEffect(() => {
    if (
      !total ||
      source.offset >= total ||
      job?.stage === 'completed' ||
      paused
    ) {
      return
    }
    const request = new AbortController()
    const offset = source.offset
    void readTask(`/${id}/code`, segment, request.signal, { offset })
      .then((chunk) => {
        if (request.signal.aborted) return
        if (
          chunk.offset !== offset ||
          chunk.next <= offset ||
          chunk.next - offset !== new TextEncoder().encode(chunk.code).length
        ) {
          throw new Error('Invalid drawing cursor')
        }
        setSource((prev) =>
          prev.offset === offset
            ? { offset: chunk.next, code: prev.code + chunk.code }
            : prev
        )
      })
      .catch(() => {
        if (!request.signal.aborted) setPaused(true)
      })
    return () => request.abort()
  }, [id, source.offset, total, job?.stage, paused])
  if (unavailable(query.error)) {
    return (
      <section>
        <Button onClick={onBack}>{t('Back')}</Button>
        <p role='alert'>{t('Unavailable')}</p>
      </section>
    )
  }
  const reconnect = query.isError || query.isPaused || paused
  const code = total ? source.code : ''
  const retry = () => {
    setPaused(false)
    void query.refetch()
  }
  const download = async () => {
    const { data } = await api.get<Blob>(`${tasks}/${id}/code`, {
      params: { download: true },
      responseType: 'blob',
    })
    const url = URL.createObjectURL(data)
    const link = document.createElement('a')
    link.href = url
    link.download = `${id}.txt`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <section className='bg-card grid min-w-0 grid-cols-1 gap-4 rounded-xl border p-5'>
      <div className='flex flex-wrap items-center gap-2'>
        <Button variant='outline' onClick={onBack}>
          {done ? t('Back') : t('Continue in background')}
        </Button>
        <h2 className='mr-auto font-semibold'>{job?.title}</h2>
        {job && !done && (
          <Button
            variant='outline'
            disabled={stop.isPending || job.stop_requested}
            onClick={() => stop.mutate()}
          >
            {stop.isPending || job.stop_requested
              ? t('Stopping')
              : t('Stop detection')}
          </Button>
        )}
      </div>
      {reconnect && (
        <p role='alert'>
          {t('Restoring task connection')}{' '}
          <Button onClick={retry}>{t('Retry')}</Button>
        </p>
      )}
      {stop.isError && !done && (
        <p role='alert'>{t('Stop request unconfirmed. Try again.')}</p>
      )}
      {!job ? (
        <p>{t('Loading')}</p>
      ) : (
        <>
          <div className='flex flex-wrap items-center gap-3'>
            <strong role='status'>{label(job)}</strong>
            <span className='text-muted-foreground'>
              {job.model} · {job.group}
            </span>
          </div>
          <dl className='bg-muted/50 grid grid-cols-2 gap-3 rounded-lg p-4 text-sm tabular-nums sm:grid-cols-5'>
            {[
              [
                t('Elapsed time'),
                job.started_at
                  ? `${format(
                      Math.max(
                        0,
                        (job.ended_at || Math.floor(now / 1000)) -
                          job.started_at
                      )
                    )} s`
                  : '—',
              ],
              [
                t('First output'),
                job.first_output_at
                  ? `${format(job.first_output_at / 1000 - job.started_at)} s`
                  : '—',
              ],
              [t('Lines'), format(job.lines)],
              [t('Bytes'), format(total)],
              [
                t('Last output'),
                job.last_output_at
                  ? `${format(
                      Math.max(
                        0,
                        ((job.ended_at * 1000 || now) - job.last_output_at) /
                          1000
                      )
                    )} s`
                  : '—',
              ],
            ].map(([key, value]) => (
              <div key={key}>
                <dt className='text-muted-foreground text-xs'>{key}</dt>
                <dd className='mt-1 font-medium'>{value}</dd>
              </div>
            ))}
          </dl>
          {job.stage === 'completed' ? (
            <Button onClick={(e) => onOpen(id, e.currentTarget)}>
              {t('View artwork')}
            </Button>
          ) : (
            <>
              {job.failure && job.stage !== 'cancelled' && (
                <p role='alert'>{failureLabel(t, job.failure)}</p>
              )}
              {code && (
                <div className='grid min-w-0 gap-2'>
                  <div className='flex flex-wrap gap-2'>
                    <Button variant='outline' onClick={() => setFull(!full)}>
                      {full ? t('Collapse') : t('View source')}
                    </Button>
                    <CopyButton value={code} />
                    {done && (
                      <Button variant='outline' onClick={() => void download()}>
                        {t('Download draft')}
                      </Button>
                    )}
                  </div>
                  {full ? (
                    <SourceCode value={code} id={id} draft />
                  ) : (
                    <div className='rounded-lg bg-zinc-950 text-zinc-100'>
                      <SampleReply
                        label={t('View source')}
                        text={code.slice(-12000)}
                      />
                    </div>
                  )}
                </div>
              )}
              {done && (
                <p className='text-muted-foreground text-sm'>
                  {t(
                    'Drawing detection sends one request to the selected model. Standard usage charges apply.'
                  )}
                </p>
              )}
              {done && (
                <Button
                  variant='outline'
                  onClick={() => onRetry(job.preset_id)}
                >
                  {t('Run again')}
                </Button>
              )}
            </>
          )}
        </>
      )}
    </section>
  )
}

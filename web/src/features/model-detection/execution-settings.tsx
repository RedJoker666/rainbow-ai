import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/http-client'
import { requireServerSuccess } from '@/lib/server-error-message'

import { historyKey } from './history-api'

const endpoint = '/api/option/model-detection/drawing/execution'
const config = z.object({
  revision: z.string(),
  settings: z.object({
    seconds: z.number(),
    idle_seconds: z.number(),
    max_bytes: z.number(),
    max_tokens: z.number(),
    instance_limit: z.number(),
    user_limit: z.number(),
    retention_days: z.number(),
    queue: z.boolean(),
    drafts: z.boolean(),
    models: z.record(
      z.string(),
      z.object({ output: z.number(), context: z.number() })
    ),
  }),
})
const queryKey = [...historyKey, 'execution']
export function ExecutionSettings() {
  const { t } = useTranslation()
  const client = useQueryClient()
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const { data } = await api.get(endpoint, { signal })
      requireServerSuccess(data)
      return config.parse(data.data)
    },
    refetchOnWindowFocus: false,
  })
  const save = useMutation({
    mutationFn: async (values: FormData) => {
      if (!query.data) throw new Error('Settings unavailable')
      const settings = { ...query.data.settings }
      for (const key of [
        'seconds',
        'idle_seconds',
        'max_bytes',
        'max_tokens',
        'instance_limit',
        'user_limit',
        'retention_days',
      ] as const) {
        settings[key] = Number(values.get(key))
      }
      settings.queue = values.has('queue')
      settings.drafts = values.has('drafts')
      settings.models = config.shape.settings.shape.models.parse(
        JSON.parse(String(values.get('models')))
      )
      const { data } = await api.put(endpoint, settings, {
        headers: { 'If-Match': query.data.revision },
      })
      requireServerSuccess(data)
      return config.parse(data.data)
    },
    onSuccess: (value) => {
      client.setQueryData(queryKey, value)
      toast.success(t('Saved'))
    },
  })
  const fields = {
    seconds: t('Execution limit (seconds)'),
    idle_seconds: t('Idle limit (seconds)'),
    max_bytes: t('Artwork size limit (bytes)'),
    max_tokens: t('Output tokens (0 for automatic)'),
    user_limit: t('Concurrent tasks per user'),
    instance_limit: t('Concurrent tasks per instance'),
    retention_days: t('Retention days'),
  }
  if (query.isError) {
    return (
      <Button variant='outline' onClick={() => void query.refetch()}>
        {t('Retry')}
      </Button>
    )
  }
  if (!query.data) return <p>{t('Loading')}</p>
  const limits = query.data.settings
  return (
    <form
      key={query.data.revision}
      className='grid gap-5 rounded-xl border p-5'
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate(new FormData(e.currentTarget))
      }}
    >
      <h3 className='text-base font-semibold'>{t('Drawing execution')}</h3>
      <div className='grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-3'>
        {Object.entries(fields).map(([name, label]) => (
          <label key={name} className='grid gap-1'>
            {label}
            <Input
              name={name}
              type='number'
              required
              min={name === 'max_tokens' ? 0 : 1}
              defaultValue={limits[name as keyof typeof fields]}
            />
          </label>
        ))}
      </div>
      <div className='flex flex-wrap gap-5'>
        <label className='flex gap-2'>
          <Switch name='queue' defaultChecked={limits.queue} />
          {t('Allow queueing')}
        </label>
        <label className='flex gap-2'>
          <Switch name='drafts' defaultChecked={limits.drafts} />
          {t('Keep unfinished drafts')}
        </label>
      </div>
      <label>
        {t('Model limits')}
        <Textarea
          name='models'
          className='mt-2 font-mono'
          defaultValue={JSON.stringify(limits.models, null, 2)}
          placeholder='{"model":{"output":8192,"context":32768}}'
        />
      </label>
      {save.isError && (
        <p role='alert'>
          {t('Check the settings or reload to resolve a conflict.')}{' '}
          <Button
            type='button'
            variant='link'
            onClick={() => void query.refetch()}
          >
            {t('Reload')}
          </Button>
        </p>
      )}
      <Button
        className='justify-self-start'
        disabled={save.isPending}
        type='submit'
      >
        {t('Save changes')}
      </Button>
    </form>
  )
}

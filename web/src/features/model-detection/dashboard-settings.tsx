import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RefreshCw, Settings2 } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  SecureVerificationDialog,
  useSecureVerification,
} from '@/features/auth/secure-verification'
import { handleServerError } from '@/lib/handle-server-error'
import { api } from '@/lib/http-client'
import { requireServerSuccess } from '@/lib/server-error-message'

import { detectionTargetSchema, historyKey } from './history-api'

const endpoint = '/api/option/model-detection'
const settingsSchema = z.object({
  display: z.array(detectionTargetSchema).nullable(),
  poll: z.array(detectionTargetSchema),
  enabled: z.boolean(),
  interval_minutes: z.number(),
})
const configSchema = z.object({
  settings: settingsSchema,
  targets: z.array(detectionTargetSchema),
})
const referenceSchema = z.object({ revision: z.string() })
type Settings = z.infer<typeof settingsSchema>
type Target = z.infer<typeof detectionTargetSchema>
const targetKey = (target: Target) =>
  JSON.stringify([target.group, target.model])

export function DashboardSettings() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const query = useQuery({
    queryKey: [...historyKey, 'settings'],
    enabled: open,
    queryFn: async ({ signal }) => {
      const { data } = await api.get(endpoint, {
        signal,
        disableDuplicate: true,
      })
      requireServerSuccess(data)
      return configSchema.parse(data.data)
    },
  })
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={t('Detection dashboard settings')}
      trigger={
        <Button variant='outline'>
          <Settings2 aria-hidden='true' />
          {t('Detection dashboard settings')}
        </Button>
      }
    >
      {query.isPending && <p role='status'>{t('Loading')}</p>}
      {query.isError && (
        <p role='alert'>{t('Could not load detection dashboard settings.')}</p>
      )}
      {open && query.data && (
        <SettingsForm
          settings={query.data.settings}
          targets={query.data.targets}
          onSaved={() => setOpen(false)}
        />
      )}
    </Dialog>
  )
}

export function ReferenceBankUpdate() {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const mutation = useMutation({
    mutationFn: async () => {
      const { data } = await api.post(`${endpoint}/reference/refresh`)
      requireServerSuccess(data)
      return referenceSchema.parse(data.data)
    },
    onSuccess: (data) => {
      setOpen(false)
      toast.success(
        t('Reference bank updated to {{revision}}', {
          revision: data.revision,
        })
      )
      void client.invalidateQueries({ queryKey: historyKey })
    },
  })
  return (
    <>
      <Button
        variant='outline'
        onClick={() => setOpen(true)}
        disabled={mutation.isPending}
      >
        <RefreshCw aria-hidden='true' />
        {t('Update reference bank')}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t('Update reference bank')}
        desc={t(
          'Reload the reference bank from the configured directory. It takes effect for subsequent detections.'
        )}
        confirmText={t('Update reference bank')}
        handleConfirm={() => mutation.mutate()}
        isLoading={mutation.isPending}
      />
    </>
  )
}

function SettingsForm(props: {
  settings: Settings
  targets: Target[]
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const verification = useSecureVerification()
  const [confirming, setConfirming] = useState(false)
  const [settings, setSettings] = useState(props.settings)
  const [filter, setFilter] = useState('')
  const [group, setGroup] = useState<string | null>(null)
  const [interval, setInterval] = useState(
    String(props.settings.interval_minutes)
  )
  const targets = new Map(
    [...props.targets, ...(settings.display ?? []), ...settings.poll].map(
      (target) => [targetKey(target), target]
    )
  )
  const displayKeys = new Set(settings.display?.map(targetKey))
  const pollKeys = new Set(settings.poll.map(targetKey))
  const availableKeys = new Set(props.targets.map(targetKey))
  const groups = [...new Set(props.targets.map((target) => target.group))]
  const activeGroup = group !== null && groups.includes(group) ? group : null
  const search = filter.trim().toLowerCase()
  const visible = [...targets].filter(
    ([, target]) =>
      (activeGroup === null || target.group === activeGroup) &&
      `${target.group} ${target.model}`.toLowerCase().includes(search)
  )
  const mutation = useMutation({
    mutationFn: async (input: { value: Settings; proof?: string }) => {
      const { data } = await api.put(endpoint, input.value, {
        headers: input.proof ? { 'X-Security-Proof': input.proof } : undefined,
      })
      requireServerSuccess(data)
      return settingsSchema.parse(data.data)
    },
    onSuccess: (saved) => {
      client.setQueryData<z.infer<typeof configSchema>>(
        [...historyKey, 'settings'],
        (previous) => previous && { ...previous, settings: saved }
      )
      void client.invalidateQueries({ queryKey: historyKey })
      props.onSaved()
    },
  })
  const save = async () => {
    const value = {
      ...settings,
      interval_minutes: Number(interval),
    }
    if (!value.enabled) {
      mutation.mutate({ value })
      return
    }
    setConfirming(true)
    try {
      const proof = await verification.requestVerification({
        scope: 'model_detection.polling.configure',
        context: value,
        title: t('Verify polling settings'),
      })
      if (proof) mutation.mutate({ value, proof: proof.proof_token })
    } catch (error) {
      handleServerError(error)
    } finally {
      setConfirming(false)
    }
  }
  return (
    <>
      <form
        className='grid gap-4'
        onSubmit={(event) => {
          event.preventDefault()
          if (!confirming && !mutation.isPending) void save()
        }}
      >
        <label className='flex items-center gap-2 text-sm'>
          <Switch
            checked={settings.enabled}
            onCheckedChange={(enabled) => setSettings({ ...settings, enabled })}
          />
          {t('Enable polling')}
        </label>
        <p className='text-muted-foreground text-sm'>
          {t(
            'Polling is billed to the administrator who saves the enabled settings.'
          )}
        </p>
        <label className='grid gap-1 text-sm'>
          {t('Polling interval (minutes)')}
          <Input
            type='number'
            min={1}
            max={1440}
            required
            value={interval}
            onChange={(event) => setInterval(event.target.value)}
          />
        </label>
        <label className='flex items-center gap-2 text-sm'>
          <Switch
            checked={settings.display === null}
            onCheckedChange={(checked) =>
              setSettings({ ...settings, display: checked ? null : [] })
            }
          />
          {t('Show all recorded models')}
        </label>
        <div className='grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]'>
          <Select
            value={activeGroup === null ? '' : `group:${activeGroup}`}
            onValueChange={(value) => setGroup(value ? value.slice(6) : null)}
          >
            <SelectTrigger
              aria-label={t('Filter by pricing group')}
              className='w-full'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value=''>{t('All model groups')}</SelectItem>
              {groups.map((name) => (
                <SelectItem key={name} value={`group:${name}`}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            aria-label={t('Search models')}
            placeholder={t('Search models')}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>
        <div className='max-h-60 overflow-auto rounded-md border'>
          <Table withContainer={false}>
            <TableHeader className='bg-background sticky top-0 z-10'>
              <TableRow>
                <TableHead className='px-3 text-start'>{t('Model')}</TableHead>
                <TableHead className='text-center'>{t('Display')}</TableHead>
                <TableHead className='text-center'>{t('Poll model')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className='[&>tr]:h-auto'>
              {visible.map(([key, target]) => (
                <TableRow key={key}>
                  <TableCell className='px-3 py-2 break-all whitespace-normal'>
                    <div className='text-muted-foreground text-xs'>
                      {target.group}
                      {!availableKeys.has(key) && ` · ${t('Unavailable')}`}
                    </div>
                    {target.model}
                  </TableCell>
                  <TableCell className='text-center'>
                    <Checkbox
                      aria-label={`${t('Display')} ${target.group} / ${target.model}`}
                      disabled={
                        settings.display === null ||
                        (!displayKeys.has(key) &&
                          (!availableKeys.has(key) || displayKeys.size >= 64))
                      }
                      checked={
                        settings.display === null || displayKeys.has(key)
                      }
                      onCheckedChange={(checked) =>
                        setSettings({
                          ...settings,
                          display: checked
                            ? [...(settings.display ?? []), target]
                            : (settings.display ?? []).filter(
                                (value) => targetKey(value) !== key
                              ),
                        })
                      }
                    />
                  </TableCell>
                  <TableCell className='text-center'>
                    <Checkbox
                      aria-label={`${t('Poll model')} ${target.group} / ${target.model}`}
                      checked={pollKeys.has(key)}
                      disabled={
                        !pollKeys.has(key) &&
                        (!availableKeys.has(key) || pollKeys.size >= 64)
                      }
                      onCheckedChange={(checked) =>
                        setSettings({
                          ...settings,
                          poll: checked
                            ? [...settings.poll, target]
                            : settings.poll.filter(
                                (value) => targetKey(value) !== key
                              ),
                        })
                      }
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {visible.length === 0 && (
            <p className='text-muted-foreground px-3 py-2 text-sm'>
              {t('No models found')}
            </p>
          )}
        </div>
        {mutation.isError && (
          <p role='alert' className='text-destructive text-sm'>
            {t('Check your group permissions and the selected polling models.')}
          </p>
        )}
        <Button
          type='submit'
          className='justify-self-end'
          disabled={
            confirming ||
            mutation.isPending ||
            (settings.enabled && settings.poll.length === 0)
          }
        >
          {t('Save changes')}
        </Button>
      </form>
      <SecureVerificationDialog {...verification.dialogProps} />
    </>
  )
}

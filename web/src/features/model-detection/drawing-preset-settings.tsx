import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LibraryBig, Plus } from 'lucide-react'
import { useState } from 'react'
import { Controller, useFieldArray, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { handleServerError } from '@/lib/handle-server-error'
import { getServerErrorMessage } from '@/lib/server-error-message'

import {
  drawingPresetsKey,
  getManagedDrawingPresets,
  managedDrawingPresetsKey,
  saveDrawingPresets,
  type ManagedDrawingPreset,
} from './history-api'
import {
  drawingPresetFormSchema,
  maxDrawingPresets,
  visualChecksDraft,
  type DrawingPresetDraft,
  type DrawingPresetForm,
} from './lib/drawing-preset-form'

export function DrawingPresetSettings() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const title = t('Drawing prompt bank')
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={title}
      description={t(
        'Only enabled prompts are available for drawing detection.'
      )}
      trigger={
        <Button variant='outline'>
          <LibraryBig aria-hidden='true' />
          {title}
        </Button>
      }
    >
      {open && <PresetEditor onSaved={() => setOpen(false)} />}
    </Dialog>
  )
}

function PresetEditor(props: { onSaved: () => void }) {
  const { t } = useTranslation()
  // Saving replaces the whole bank. Always seed a new editor from a fresh
  // read, then keep that baseline and the draft for the lifetime of the dialog.
  const [baseline, setBaseline] = useState<ManagedDrawingPreset[]>()
  const query = useQuery({
    queryKey: managedDrawingPresetsKey,
    queryFn: ({ signal }) => getManagedDrawingPresets(signal),
    enabled: baseline === undefined,
    refetchOnMount: 'always',
    meta: { errorToast: false },
  })
  if (baseline === undefined && query.isFetchedAfterMount && query.isSuccess) {
    setBaseline(query.data.presets)
  }
  if (baseline) {
    return <PresetForm presets={baseline} onSaved={props.onSaved} />
  }
  if (query.isError && !query.isFetching) {
    return (
      <div role='alert'>
        <ErrorState
          title={t('Could not load the drawing prompt bank.')}
          onRetry={() => void query.refetch()}
          className='min-h-0'
        />
      </div>
    )
  }
  return (
    <div role='status'>
      <LoadingState />
    </div>
  )
}

function PresetForm(props: {
  presets: ManagedDrawingPreset[]
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const form = useForm<DrawingPresetDraft, unknown, DrawingPresetForm>({
    resolver: zodResolver(drawingPresetFormSchema(t, props.presets)),
    defaultValues: {
      presets: props.presets.map((preset) => ({
        presetId: preset.id,
        title: preset.title,
        prompt: preset.prompt,
        checks: visualChecksDraft(preset.checks),
        enabled: preset.enabled,
      })),
    },
  })
  const { fields, append } = useFieldArray({
    control: form.control,
    name: 'presets',
  })
  const fallback = t('Could not save the drawing prompt bank.')
  const mutation = useMutation({
    mutationFn: (values: DrawingPresetForm) =>
      saveDrawingPresets(
        values.presets.map((preset) => ({
          id: preset.presetId,
          title: preset.title,
          prompt: preset.prompt,
          checks: preset.checks,
          enabled: preset.enabled,
        }))
      ),
    onError: (error) => handleServerError(error, fallback),
    onSuccess: (saved) => {
      client.setQueryData(managedDrawingPresetsKey, saved)
      void client.invalidateQueries({ queryKey: managedDrawingPresetsKey })
      void client.invalidateQueries({ queryKey: drawingPresetsKey })
      props.onSaved()
    },
  })
  return (
    <form onSubmit={form.handleSubmit((values) => mutation.mutate(values))}>
      <FieldGroup>
        {fields.map((field, index) => {
          const errors = form.formState.errors.presets?.[index]
          return (
            <FieldSet
              key={field.id}
              disabled={mutation.isPending}
              className='border-b pb-4'
            >
              <FieldLegend>
                {t('Drawing prompt {{number}}', { number: index + 1 })}
              </FieldLegend>
              <Field data-invalid={Boolean(errors?.title)}>
                <FieldLabel htmlFor={`${field.id}-title`}>
                  {t('Prompt title')}
                </FieldLabel>
                <Input
                  id={`${field.id}-title`}
                  aria-invalid={Boolean(errors?.title)}
                  aria-describedby={
                    errors?.title ? `${field.id}-title-error` : undefined
                  }
                  {...form.register(`presets.${index}.title`)}
                />
                <FieldError
                  id={`${field.id}-title-error`}
                  errors={[errors?.title]}
                />
              </Field>
              <Field data-invalid={Boolean(errors?.prompt)}>
                <FieldLabel htmlFor={`${field.id}-prompt`}>
                  {t('Prompt')}
                </FieldLabel>
                <Textarea
                  id={`${field.id}-prompt`}
                  aria-invalid={Boolean(errors?.prompt)}
                  aria-describedby={
                    errors?.prompt ? `${field.id}-prompt-error` : undefined
                  }
                  {...form.register(`presets.${index}.prompt`)}
                />
                <FieldError
                  id={`${field.id}-prompt-error`}
                  errors={[errors?.prompt]}
                />
              </Field>
              <Field data-invalid={Boolean(errors?.checks)}>
                <FieldLabel htmlFor={`${field.id}-checks`}>
                  {t('Visual checks')}
                </FieldLabel>
                <Textarea
                  id={`${field.id}-checks`}
                  aria-invalid={Boolean(errors?.checks)}
                  aria-describedby={`${field.id}-checks-help ${errors?.checks ? `${field.id}-checks-error` : ''}`.trim()}
                  {...form.register(`presets.${index}.checks`)}
                />
                <FieldDescription id={`${field.id}-checks-help`}>
                  {t('Enter one visual check per line.')}
                </FieldDescription>
                <FieldError
                  id={`${field.id}-checks-error`}
                  errors={[errors?.checks]}
                />
              </Field>
              <Field orientation='horizontal'>
                <FieldLabel id={`${field.id}-enabled`}>
                  {t('Enabled')}
                </FieldLabel>
                <Controller
                  control={form.control}
                  name={`presets.${index}.enabled`}
                  render={({ field: enabled }) => (
                    <Switch
                      aria-labelledby={`${field.id}-enabled`}
                      checked={enabled.value}
                      onCheckedChange={enabled.onChange}
                      disabled={mutation.isPending}
                    />
                  )}
                />
              </Field>
            </FieldSet>
          )
        })}
        {mutation.isError && (
          <p role='alert' className='text-destructive text-sm'>
            {getServerErrorMessage(mutation.error, fallback)}
          </p>
        )}
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <Button
            type='button'
            variant='outline'
            disabled={fields.length >= maxDrawingPresets || mutation.isPending}
            onClick={() =>
              append(
                { title: '', prompt: '', checks: '', enabled: true },
                { focusName: `presets.${fields.length}.title` }
              )
            }
          >
            <Plus aria-hidden='true' />
            {t('Add drawing prompt')}
          </Button>
          <Button type='submit' disabled={mutation.isPending}>
            {mutation.isPending ? t('Saving...') : t('Save changes')}
          </Button>
        </div>
      </FieldGroup>
    </form>
  )
}

import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { Controller, useFieldArray, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { CopyButton } from '@/components/copy-button'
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
import {
  Select,
  SelectItem,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { handleServerError } from '@/lib/handle-server-error'
import { api } from '@/lib/http-client'
import {
  getServerErrorMessage,
  requireServerSuccess,
  getServerErrorStatus,
} from '@/lib/server-error-message'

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
  return (
    <section
      aria-label={t('Drawing prompt bank')}
      className='grid gap-5 rounded-xl border p-5'
    >
      <p className='text-muted-foreground text-sm'>
        {t('Only enabled prompts are available for drawing detection.')}
      </p>
      <PresetEditor />
    </section>
  )
}

function PresetEditor() {
  const { t } = useTranslation()
  // Saving replaces the whole bank. Always seed a new editor from a fresh
  // read, then keep that baseline and the draft until the next save or reload.
  const [baseline, setBaseline] =
    useState<Awaited<ReturnType<typeof getManagedDrawingPresets>>>()
  const query = useQuery({
    queryKey: managedDrawingPresetsKey,
    queryFn: ({ signal }) => getManagedDrawingPresets(signal),
    enabled: baseline === undefined,
    refetchOnMount: 'always',
    meta: { errorToast: false },
  })
  if (baseline === undefined && query.isFetchedAfterMount && query.isSuccess) {
    setBaseline(query.data)
  }
  if (baseline) {
    return (
      <PresetForm
        key={baseline.revision}
        {...baseline}
        onRefresh={() =>
          void query.refetch().then((result) => {
            if (result.isSuccess) setBaseline(result.data)
          })
        }
        onSaved={setBaseline}
      />
    )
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
  revision?: string
  onRefresh: () => void
  onSaved: (saved: Awaited<ReturnType<typeof saveDrawingPresets>>) => void
}) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const technologies = [
    { value: 'auto', label: t('Auto') },
    { value: 'svg', label: 'SVG' },
    { value: 'canvas', label: 'Canvas' },
    { value: 'three', label: 'Three.js' },
  ]
  const form = useForm<DrawingPresetDraft, unknown, DrawingPresetForm>({
    resolver: zodResolver(drawingPresetFormSchema(t, props.presets)),
    defaultValues: {
      presets: props.presets.map((preset) => ({
        presetId: preset.id,
        category: preset.category,
        difficulty: preset.difficulty,
        technology: preset.technology,
        cover: preset.cover,
        title: preset.title,
        prompt: preset.prompt,
        checks: visualChecksDraft(preset.requirements ?? preset.checks),
        enabled: preset.enabled,
      })),
    },
  })
  const { fields, append } = useFieldArray({
    control: form.control,
    name: 'presets',
  })
  const preview = useMutation({
    mutationFn: async (index: number) => {
      const { presets } = drawingPresetFormSchema(t, props.presets).parse(
        form.getValues()
      )
      const { presetId, ...preset } = presets[index]
      const { data } = await api.post(
        '/api/option/model-detection/drawing/preview',
        {
          ...preset,
          id: presetId,
          custom_review: props.presets[index]?.custom_review ?? !presetId,
        }
      )
      requireServerSuccess(data)
      return { index, prompt: String(data.data.prompt) }
    },
  })
  const fallback = t('Could not save the drawing prompt bank.')
  const mutation = useMutation({
    mutationFn: (values: DrawingPresetForm) =>
      saveDrawingPresets(
        values.presets.map(({ presetId, ...preset }) => ({
          ...(presetId && { id: presetId }),
          ...preset,
        })),
        props.revision
      ),
    onError: (error) => handleServerError(error, fallback),
    onSuccess: (saved) => {
      client.setQueryData(managedDrawingPresetsKey, saved)
      void client.invalidateQueries({ queryKey: managedDrawingPresetsKey })
      void client.invalidateQueries({ queryKey: drawingPresetsKey })
      props.onSaved(saved)
      toast.success(t('Saved'))
    },
  })
  return (
    <form
      onChange={() => preview.reset()}
      onSubmit={form.handleSubmit((values) => mutation.mutate(values))}
    >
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
              <div className='grid gap-3 sm:grid-cols-2'>
                {(
                  [
                    ['category', t('Category'), 40],
                    ['difficulty', t('Difficulty'), 24],
                    ['cover', t('Featured cover ID'), 32],
                  ] as const
                ).map(([name, label, max]) => (
                  <Field key={name}>
                    <FieldLabel htmlFor={`${field.id}-${name}`}>
                      {label}
                    </FieldLabel>
                    <Input
                      id={`${field.id}-${name}`}
                      maxLength={max}
                      {...form.register(`presets.${index}.${name}`)}
                    />
                  </Field>
                ))}
                <Field>
                  <FieldLabel htmlFor={`${field.id}-technology`}>
                    {t('Technology')}
                  </FieldLabel>
                  <Controller
                    control={form.control}
                    name={`presets.${index}.technology`}
                    render={({ field: technology }) => (
                      <Select
                        value={technology.value || 'auto'}
                        items={technologies}
                        onValueChange={(value) => {
                          preview.reset()
                          technology.onChange(value === 'auto' ? '' : value)
                        }}
                      >
                        <SelectTrigger
                          id={`${field.id}-technology`}
                          className='w-full'
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {technologies.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  />
                </Field>
              </div>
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
              <Button
                type='button'
                variant='outline'
                disabled={preview.isPending}
                onClick={form.handleSubmit(() => preview.mutate(index))}
              >
                {t('Preview')}
              </Button>
              {preview.data?.index === index && (
                <div>
                  <CopyButton value={preview.data.prompt} />
                  <pre className='text-xs break-all whitespace-pre-wrap'>
                    {preview.data.prompt}
                  </pre>
                </div>
              )}
              {preview.variables === index && preview.isError && (
                <p role='alert'>{t('Preview unavailable')}</p>
              )}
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
            {getServerErrorStatus(mutation.error) === 409 ? (
              <>
                {t('Check the settings or reload to resolve a conflict.')}{' '}
                <Button variant='link' type='button' onClick={props.onRefresh}>
                  {t('Reload')}
                </Button>
              </>
            ) : (
              getServerErrorMessage(mutation.error, fallback)
            )}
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

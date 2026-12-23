import { zodResolver } from '@hookform/resolvers/zod'
import { useId, useMemo, type ReactNode } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  getServerErrorMessage,
  getServerErrorStatus,
} from '@/lib/server-error-message'

export function FeaturedLoadState(props: {
  title: string
  error: unknown
  onRetry?: () => void
}) {
  if (!props.error) {
    return (
      <div role='status'>
        <LoadingState />
      </div>
    )
  }
  return (
    <div role='alert'>
      <ErrorState
        className='min-h-0'
        title={props.title}
        description={getServerErrorMessage(props.error)}
        onRetry={props.onRetry}
      />
    </div>
  )
}

export function FeaturedSaveError(props: {
  error: unknown
  busy: boolean
  onReload: () => void
}) {
  const { t } = useTranslation()
  if (!props.error) return null
  const conflict = getServerErrorStatus(props.error) === 409
  return (
    <Alert variant='destructive'>
      <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
        {conflict
          ? t('This gallery has changed. Reload it and try again.')
          : getServerErrorMessage(props.error, t('Failed to save'))}
        {conflict && (
          <Button
            type='button'
            variant='outline'
            disabled={props.busy}
            onClick={props.onReload}
          >
            {t('Reload')}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  )
}

export function FeaturedTitleForm(props: {
  title: string
  busy: boolean
  error: unknown
  submitLabel: string
  onReload: () => void
  onCancel: () => void
  onSave: (title: string) => void
  children?: (title: string) => ReactNode
}) {
  const { t } = useTranslation()
  const id = useId()
  const schema = useMemo(
    () =>
      z.object({
        title: z
          .string()
          .trim()
          .min(1, t('Required'))
          .refine(
            (title) => [...title].length <= 80,
            t('Enter at most {{count}} characters', { count: 80 })
          ),
      }),
    [t]
  )
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { title: props.title },
  })
  const title = useWatch({ control: form.control, name: 'title' })
  const error = form.formState.errors.title
  const blocked = props.busy || getServerErrorStatus(props.error) === 409
  return (
    <form
      onSubmit={form.handleSubmit((values) => {
        if (!blocked) props.onSave(values.title)
      })}
    >
      <FieldGroup>
        {props.children?.(title.trim())}
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor={id}>{t('Display name')}</FieldLabel>
          <Input
            id={id}
            disabled={props.busy}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? `${id}-error` : undefined}
            {...form.register('title')}
          />
          <FieldError id={`${id}-error`} errors={[error]} />
        </Field>
        <FeaturedSaveError
          error={props.error}
          busy={props.busy}
          onReload={props.onReload}
        />
        <div className='flex flex-wrap justify-end gap-2'>
          <Button
            type='button'
            variant='outline'
            disabled={props.busy}
            onClick={props.onCancel}
          >
            {t('Cancel')}
          </Button>
          <Button type='submit' disabled={blocked}>
            {props.busy ? t('Saving...') : props.submitLabel}
          </Button>
        </div>
      </FieldGroup>
    </form>
  )
}

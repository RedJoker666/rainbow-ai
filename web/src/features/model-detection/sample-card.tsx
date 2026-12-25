import { ChevronDown, Radio, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useStickToBottom } from 'use-stick-to-bottom'

import { CopyButton } from '@/components/copy-button'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import type { DetectionSample } from './api'
import { failureLabel } from './history-presentation'

export function SampleReply(props: { label: string; text: string }) {
  const { scrollRef, contentRef } = useStickToBottom({
    initial: 'instant',
    resize: 'instant',
  })

  return (
    <div
      ref={scrollRef}
      role='region'
      aria-label={props.label}
      tabIndex={0}
      className='max-h-64 overflow-auto overscroll-contain [overflow-anchor:none]'
    >
      <pre
        ref={contentRef}
        className='p-3 font-mono text-xs leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap'
      >
        {props.text}
      </pre>
    </div>
  )
}

export function SamplePrompt(props: { text: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className='rounded-md border'
    >
      <div className='flex items-center justify-between px-1'>
        <CollapsibleTrigger
          render={<Button variant='ghost' size='sm' className='group' />}
        >
          <ChevronDown
            aria-hidden='true'
            className='size-4 group-aria-expanded:rotate-180'
          />
          {t('Detection prompt')}
        </CollapsibleTrigger>
        <CopyButton value={props.text} aria-label={t('Copy prompt')} />
      </div>
      {!open && (
        <p
          aria-hidden='true'
          className='text-muted-foreground mx-3 mb-2 line-clamp-3 text-xs leading-relaxed break-words whitespace-pre-line'
        >
          {props.text}
        </p>
      )}
      <CollapsibleContent>
        <p className='max-h-48 overflow-auto border-t p-3 text-sm break-words whitespace-pre-wrap'>
          {props.text}
        </p>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function SampleCard(props: {
  index: number
  sample?: DetectionSample
  cancelled: boolean
  resampling?: boolean
  disabled?: boolean
  onResample?: () => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const sample = props.sample
  const state =
    props.cancelled &&
    (!sample || sample.state === 'running' || sample.state === 'queued')
      ? 'stopped'
      : sample?.state
  const states = {
    queued: [t('Awaiting sample'), 'neutral'],
    running: [t('Sampling'), 'info'],
    returned: [t('Reply received'), 'success'],
    failed: [t('Failed'), 'danger'],
    stopped: [t('Stopped'), 'warning'],
  } as const
  const [expanded, setExpanded] = useState(false)
  const [label, variant] = states[state ?? 'queued']
  const id = `detection-sample-${props.index}`
  const failureText = sample?.failure
    ? failureLabel(t, sample.failure)
    : undefined

  return (
    <Card
      role='region'
      aria-labelledby={id}
      className='min-w-0 gap-3 rounded-lg'
    >
      <CardHeader className='flex flex-row items-center justify-between gap-2'>
        <h2 id={id} className='font-mono text-sm font-semibold tracking-wide'>
          {t('Sample {{number}}', {
            number: formatNumber(props.index, locale),
          })}
        </h2>
        <span role='status'>
          <StatusBadge label={label} variant={variant} copyable={false} />
        </span>
      </CardHeader>
      <CardContent className='flex flex-1 flex-col gap-3'>
        {sample?.prompt && <SamplePrompt text={sample.prompt} />}
        <div className='bg-muted/20 flex min-h-44 flex-1 flex-col rounded-md border'>
          <h3 className='flex items-center gap-1 border-b px-3 py-2 font-mono text-xs font-semibold'>
            {t('Model reply')}
            {sample?.reply && (
              <>
                <Button
                  variant='ghost'
                  className='ml-auto'
                  size='sm'
                  onClick={() => setExpanded(!expanded)}
                >
                  {expanded ? t('Collapse') : t('Expand')}
                </Button>
                <CopyButton value={sample.reply} aria-label={t('Copy reply')} />
              </>
            )}
          </h3>
          {sample?.reply && expanded && (
            <pre className='p-3 text-xs break-all whitespace-pre-wrap'>
              {sample.reply}
            </pre>
          )}
          {sample?.reply && !expanded && (
            <SampleReply label={t('Model reply')} text={sample.reply} />
          )}
          {!sample?.reply && (
            <div className='text-muted-foreground relative grid flex-1 place-items-center overflow-hidden p-4 text-center text-sm'>
              <div
                aria-hidden='true'
                className='pointer-events-none absolute inset-0 bg-[radial-gradient(circle,currentColor_1px,transparent_1px)] bg-[length:8px_8px] opacity-10'
              />
              <div className='relative grid justify-items-center gap-2'>
                {state === 'running' ? (
                  <div
                    role='progressbar'
                    aria-label={label}
                    className='border-primary/20 bg-background/60 text-primary flex h-9 items-center gap-1 rounded-md border px-3'
                  >
                    <span
                      aria-hidden='true'
                      className='h-2 w-0.5 rounded-full bg-current motion-safe:animate-pulse'
                    />
                    <span
                      aria-hidden='true'
                      className='h-4 w-0.5 rounded-full bg-current motion-safe:animate-pulse motion-safe:[animation-delay:150ms]'
                    />
                    <span
                      aria-hidden='true'
                      className='h-5 w-0.5 rounded-full bg-current motion-safe:animate-pulse motion-safe:[animation-delay:300ms]'
                    />
                    <span
                      aria-hidden='true'
                      className='h-4 w-0.5 rounded-full bg-current motion-safe:animate-pulse motion-safe:[animation-delay:450ms]'
                    />
                    <span
                      aria-hidden='true'
                      className='h-2 w-0.5 rounded-full bg-current motion-safe:animate-pulse motion-safe:[animation-delay:600ms]'
                    />
                  </div>
                ) : (
                  <Radio aria-hidden='true' className='size-5' />
                )}
                <span>{failureText || label}</span>
              </div>
            </div>
          )}
        </div>
        {sample?.reply && failureText && (
          <p className='text-destructive text-xs'>{failureText}</p>
        )}
        {sample?.reply && (
          <div className='text-muted-foreground space-y-1 text-xs'>
            <p className='font-mono tabular-nums'>
              {t('Parsed {{parsed}} / {{expected}} numbers', {
                parsed: formatNumber(sample.parsed, locale),
                expected: formatNumber(sample.expected, locale),
              })}
            </p>
            {sample.state === 'returned' &&
              sample.used &&
              sample.parsed < sample.expected && (
                <p>
                  {t(
                    'Below the prompt target, but eligible for scoring (minimum {{minimum}}).',
                    { minimum: formatNumber(sample.minimum, locale) }
                  )}
                </p>
              )}
            {sample.state === 'returned' && !sample.used && (
              <p>
                {t(
                  'Not scored: at least {{minimum}} valid numbers are required.',
                  {
                    minimum: formatNumber(sample.minimum, locale),
                  }
                )}
              </p>
            )}
          </div>
        )}
        {props.onResample && (
          <Button
            type='button'
            variant='outline'
            size='sm'
            className='self-start'
            disabled={props.disabled || props.resampling}
            onClick={props.onResample}
          >
            <RefreshCw
              aria-hidden='true'
              className={
                props.resampling ? 'motion-safe:animate-spin' : undefined
              }
            />
            {props.resampling ? t('Resampling…') : t('Resample')}
          </Button>
        )}
      </CardContent>
    </Card>
  )
}

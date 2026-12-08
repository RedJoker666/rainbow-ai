import { ChevronDown, Fingerprint, Info } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import type { DetectionReport } from './api'

const visibleCandidates = 8

export function Report(props: { report: DetectionReport }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [expanded, setExpanded] = useState(false)
  const report = props.report
  const candidates = report.candidates ?? []
  const top = candidates[0]
  const confidence = top?.probability
  let confidenceNote: string
  if (report.status === 'partial') {
    confidenceNote = t('Confidence requires three usable samples.')
  } else if (confidence != null) {
    confidenceNote = t(
      'Confidence is relative to the reference bank and excludes models outside it.'
    )
  } else {
    confidenceNote = t(
      'No matching confidence calibration is available for this ranking.'
    )
  }
  const percent = new Intl.NumberFormat(locale, {
    style: 'percent',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })
  const status: Record<string, string> = {
    scored: t('Sampling complete'),
    partial: t('Partial result'),
    scoring_failed: t('Scoring failed'),
    no_samples: t('No usable samples'),
    unscorable: t('No candidate ranking'),
    not_model: t(
      'The number sequence does not resemble the reference model replies.'
    ),
  }
  return (
    <section aria-labelledby='detection-report-heading' className='space-y-4'>
      <div className='flex flex-wrap items-baseline justify-between gap-2'>
        <h2 id='detection-report-heading' className='text-base font-semibold'>
          {t('Detection report')}
        </h2>
        <p role='status' className='text-muted-foreground text-sm'>
          {status[report.status] ?? t('No candidate ranking')}
        </p>
      </div>
      {top && (
        <Card className='gap-0 overflow-hidden rounded-lg py-0'>
          <CardContent className='relative flex flex-wrap items-center justify-between gap-x-8 gap-y-4 px-5 py-5 sm:px-6'>
            <div
              aria-hidden='true'
              className='text-primary pointer-events-none absolute inset-y-0 right-0 w-1/2 bg-[radial-gradient(circle,currentColor_1px,transparent_1px)] [mask-image:linear-gradient(to_right,transparent,black)] bg-size-[10px_10px] opacity-[0.12]'
            />
            <div className='relative flex min-w-0 items-center gap-4'>
              <div className='bg-primary/10 text-primary hidden rounded-lg border p-3 sm:block'>
                <Fingerprint aria-hidden='true' className='size-8' />
              </div>
              <div className='min-w-0'>
                <p className='text-muted-foreground text-sm'>
                  {t('Top reference candidate')}
                </p>
                <h3 className='mt-1 text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-3xl'>
                  {top.display_name || top.model}
                </h3>
                {top.family_name && (
                  <p className='text-muted-foreground mt-1 text-sm'>
                    {top.family_name}
                  </p>
                )}
              </div>
            </div>
            <div className='relative sm:ml-auto sm:text-right'>
              {confidence != null ? (
                <>
                  <p className='font-mono text-4xl leading-none font-semibold tracking-tight tabular-nums'>
                    {percent.format(confidence)}
                  </p>
                  <p className='text-muted-foreground mt-2 text-sm'>
                    {t('Reference-bank confidence')}
                  </p>
                </>
              ) : (
                <p className='text-muted-foreground text-sm'>
                  {t('Confidence unavailable')}
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      )}
      {top && (
        <Alert role='note'>
          <Info aria-hidden='true' />
          <AlertDescription>
            <p>{confidenceNote}</p>
            {top.model === 'gpt-6-astra' && (
              <p>
                {t(
                  'Dubias groups gpt-6-astra and gpt-6.1-sol under the same fingerprint.'
                )}
              </p>
            )}
          </AlertDescription>
        </Alert>
      )}
      {top && (
        <Card className='gap-0 rounded-lg py-0'>
          <CardContent className='px-4'>
            <ol
              id='detection-candidates'
              aria-label={t('Reference candidates')}
              className='divide-y'
            >
              {(expanded
                ? candidates
                : candidates.slice(0, visibleCandidates)
              ).map((candidate, index) => (
                <li
                  key={candidate.model}
                  className='grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2.5 text-sm sm:grid-cols-[1.5rem_minmax(0,1fr)_minmax(4rem,0.35fr)_minmax(4rem,0.6fr)_4rem]'
                >
                  <span className='text-muted-foreground font-mono text-xs tabular-nums'>
                    {formatNumber(index + 1, locale)}
                  </span>
                  <span className='min-w-0 font-medium [overflow-wrap:anywhere]'>
                    {candidate.display_name || candidate.model}
                  </span>
                  <span className='text-muted-foreground col-start-2 row-start-2 min-w-0 text-xs [overflow-wrap:anywhere] sm:col-start-3 sm:row-start-1'>
                    {candidate.family_name}
                  </span>
                  {candidate.probability != null && (
                    <>
                      <Progress
                        value={candidate.probability * 100}
                        aria-hidden='true'
                        className='hidden min-w-0 sm:flex'
                      />
                      <span className='col-start-3 row-start-1 text-right font-mono text-xs tabular-nums sm:col-start-5'>
                        {percent.format(candidate.probability)}
                      </span>
                    </>
                  )}
                </li>
              ))}
            </ol>
            {candidates.length > visibleCandidates && (
              <div className='border-t py-2'>
                <Button
                  type='button'
                  variant='ghost'
                  size='sm'
                  className='group text-primary'
                  aria-controls='detection-candidates'
                  aria-expanded={expanded}
                  onClick={() => setExpanded(!expanded)}
                >
                  {expanded
                    ? t('Collapse')
                    : t('Show all {{total}} candidates', {
                        total: formatNumber(candidates.length, locale),
                      })}
                  <ChevronDown
                    aria-hidden='true'
                    className='group-aria-expanded:rotate-180'
                  />
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}
      <dl className='text-muted-foreground grid gap-x-4 gap-y-2 text-xs sm:grid-cols-2 lg:grid-cols-4'>
        <div>
          <dt>{t('Group')}</dt>
          <dd className='text-foreground break-words'>{report.group}</dd>
        </div>
        <div>
          <dt>{t('Model')}</dt>
          <dd className='text-foreground font-mono break-words'>
            {report.model}
          </dd>
        </div>
        <div>
          <dt>{t('Usable samples')}</dt>
          <dd className='text-foreground font-mono tabular-nums'>
            {formatNumber(report.used, locale)} / {formatNumber(3, locale)}
          </dd>
        </div>
        <div>
          <dt>{t('Reference bank')}</dt>
          <dd
            className='text-foreground font-mono break-words'
            title={report.revision}
          >
            {report.reference}{' '}
            <span className='text-muted-foreground'>
              {report.revision.slice(0, 8)}
            </span>
          </dd>
        </div>
      </dl>
      <p className='text-muted-foreground text-xs'>
        {t(
          'The ranking measures reply similarity within the reference bank and cannot verify model identity.'
        )}
      </p>
    </section>
  )
}

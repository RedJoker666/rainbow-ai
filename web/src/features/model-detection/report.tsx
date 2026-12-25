import { ChevronDown, Fingerprint, Info } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import type { DetectionReport } from './api'
import { summarizeDetectionReport, verdictLabel } from './detection-summary'

const initialCandidateCount = 8

export function Report(props: { report: DetectionReport }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)

  const headingId = useId()
  const rankingId = useId()
  const report = props.report
  const [expandedReport, setExpandedReport] = useState<DetectionReport>()
  const expanded = expandedReport === report
  const summary = summarizeDetectionReport(
    { model: report.model, has_report: true },
    report
  )
  const candidates = summary?.candidates ?? []
  const visibleCandidates = expanded
    ? candidates
    : candidates.slice(0, initialCandidateCount)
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
    <section aria-labelledby={headingId} className='space-y-4'>
      <div className='flex flex-wrap items-baseline justify-between gap-2'>
        <h2 id={headingId} className='text-base font-semibold'>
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
                  {top.name}
                </h3>
                {summary && (
                  <p className='text-muted-foreground mt-1 text-sm'>
                    {verdictLabel(t, summary.verdict)}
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
              id={rankingId}
              aria-label={t('Reference candidates')}
              className='divide-y'
            >
              {visibleCandidates.map((candidate, index) => (
                <li
                  key={candidate.model}
                  className='grid grid-cols-[2rem_1fr_4rem_4rem] items-center gap-2 py-3 text-sm sm:grid-cols-[2rem_1fr_5rem_28%_5rem]'
                >
                  <span className='text-muted-foreground'>
                    {formatNumber(index + 1, locale)}
                  </span>
                  <span className='font-medium break-all'>
                    {candidate.name}{' '}
                    {candidate.model === report.model && (
                      <strong className='text-primary text-xs'>
                        {t('Target')}
                      </strong>
                    )}
                  </span>
                  <span className='font-mono' title={t('Score')}>
                    {candidate.score == null
                      ? '—'
                      : formatNumber(candidate.score, locale)}
                  </span>
                  <div className='hidden sm:block'>
                    {candidate.similarity !== null && (
                      <Progress
                        aria-label={t('Candidate similarity')}
                        value={candidate.similarity * 100}
                      />
                    )}
                  </div>
                  <span
                    className='text-end font-mono'
                    title={t('Closed-set probability')}
                  >
                    {candidate.probability == null
                      ? '—'
                      : percent.format(candidate.probability)}
                  </span>
                </li>
              ))}
            </ol>
            {candidates.length > initialCandidateCount && (
              <Button
                variant='ghost'
                className='my-1 w-full'
                aria-expanded={expanded}
                aria-controls={rankingId}
                onClick={() => setExpandedReport(expanded ? undefined : report)}
              >
                {expanded
                  ? t('Collapse')
                  : t('Show all {{total}} candidates', {
                      total: formatNumber(candidates.length, locale),
                    })}
                <ChevronDown
                  aria-hidden='true'
                  className={expanded ? 'rotate-180' : undefined}
                />
              </Button>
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

import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  BarChart,
  Bar,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { z } from 'zod'

import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { api } from '@/lib/http-client'
import { requireServerSuccess } from '@/lib/server-error-message'

import type { OpenDetectionDetail } from './dashboard-overview'
import { DetectionHistory } from './detection-history'
import {
  getDetectionHistory,
  getDetectionDetail,
  historyKey,
  type DetectionDetail,
} from './history-api'
import { ArtworkCanvas, SourceCode, RoundThumbnail } from './history-detail'
import { authorLabel, roundTime } from './history-presentation'

const measure = z.object({
  total: z.number(),
  successful: z.number(),
  seconds: z.number(),
  timed: z.number(),
})
const bucket = z.object({
  start: z.number(),
  fingerprint: measure,
  drawing: measure,
})
const schema = bucket.extend({
  until: z.number(),
  included: z.number(),
  leaders: z.record(z.string(), z.number()),
  exclusions: z.record(z.string(), z.number()),
  trend: z.array(bucket),
})
export function DetectionAnalysis(props: {
  group: string
  model: string
  onDetail: OpenDetectionDetail
  back: () => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.language)
  const [window, setWindow] = useState('7d')
  const target = { group: props.group, model: props.model }
  const { data, isError } = useQuery({
    queryKey: [...historyKey, 'analysis', target, window],
    queryFn: async ({ signal }) => {
      const { data } = await api.get('/api/user/model-detection/analysis', {
        signal,
        params: { ...target, window },
      })
      requireServerSuccess(data)
      return schema.parse(data.data)
    },
  })
  const labels = {
    fingerprint: t('Fingerprint detection'),
    drawing: t('Drawing detection'),
  }
  const reasons: Record<string, string> = {
    tie: t('Tied top candidates'),
    partial: t('Partial result'),
    shared: t('Shared fingerprint'),
    insufficient: t('Insufficient evidence'),
    no_ranking: t('No candidate ranking'),
  }
  const date = new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    ...(window === '24h' && { hour: 'numeric' }),
  })
  return (
    <section className='mx-auto grid max-w-6xl min-w-0 grid-cols-1 gap-5'>
      <header className='flex flex-wrap items-center gap-3'>
        <Button variant='outline' onClick={props.back}>
          {t('Back')}
        </Button>
        <h2 className='mr-auto font-semibold break-all'>
          {props.model} · {props.group}
        </h2>
        {Object.entries({
          '24h': t('Last 24 hours'),
          '7d': t('Last 7 days'),
          '30d': t('Last 30 days'),
        }).map(([id, label]) => (
          <Button
            key={id}
            variant={window === id ? 'secondary' : 'ghost'}
            aria-pressed={window === id}
            onClick={() => setWindow(id)}
          >
            {label}
          </Button>
        ))}
      </header>
      {isError && <p role='alert'>{t('Could not load detection history.')}</p>}
      {!data && !isError && <p>{t('Loading')}</p>}
      {data && !data.fingerprint.total && !data.drawing.total && (
        <p>{t('No data')}</p>
      )}
      {data && (data.fingerprint.total > 0 || data.drawing.total > 0) && (
        <>
          <div className='grid gap-3 sm:grid-cols-2'>
            {(['fingerprint', 'drawing'] as const).map((kind) => {
              const m = data[kind]
              return (
                <div key={kind} className='grid gap-2 rounded-xl border p-5'>
                  <h3>{labels[kind]}</h3>
                  <strong className='text-2xl'>
                    {m.total
                      ? `${formatNumber(
                          (100 * m.successful) / m.total,
                          locale
                        )}%`
                      : '—'}
                  </strong>
                  <p className='text-muted-foreground text-xs'>
                    {formatNumber(m.successful, locale)} /{' '}
                    {formatNumber(m.total, locale)} · {t('Average duration')}{' '}
                    {m.timed
                      ? `${formatNumber(m.seconds / m.timed, locale)} s`
                      : '—'}
                  </p>
                </div>
              )
            })}
          </div>
          <div className='h-60 min-w-0'>
            <ResponsiveContainer>
              <BarChart
                data={data.trend.map((row) => ({
                  date: date.format(row.start * 1000),
                  fingerprint: row.fingerprint.total,
                  drawing: row.drawing.total,
                }))}
              >
                <XAxis dataKey='date' fontSize={11} />
                <YAxis width={35} allowDecimals={false} />
                <Tooltip />
                <Bar
                  name={labels.fingerprint}
                  dataKey='fingerprint'
                  fill='var(--primary)'
                  isAnimationActive={false}
                />
                <Bar
                  name={labels.drawing}
                  dataKey='drawing'
                  fill='var(--info)'
                  isAnimationActive={false}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className='text-muted-foreground text-sm'>
            {t('Total')} · UTC · {new Date(data.start * 1000).toISOString()} –{' '}
            {new Date(data.until * 1000).toISOString()}
          </p>
          <h3>
            {t('Top reference candidate')} ·{' '}
            {formatNumber(data.included, locale)}
          </h3>
          <ul className='flex flex-wrap gap-4 text-sm'>
            {Object.entries(data.leaders).map(([name, n]) => (
              <li key={name}>
                {name} · {formatNumber(n, locale)}
              </li>
            ))}
            {Object.entries(data.exclusions).map(([name, n]) => (
              <li key={name} className='text-muted-foreground'>
                {reasons[name]} · {formatNumber(n, locale)}
              </li>
            ))}
          </ul>
        </>
      )}
      <Tabs defaultValue='drawing'>
        <TabsList>
          <TabsTrigger value='drawing'>{labels.drawing}</TabsTrigger>
          <TabsTrigger value='fingerprint'>{labels.fingerprint}</TabsTrigger>
        </TabsList>
        {(['drawing', 'fingerprint'] as const).map((kind) => (
          <TabsContent value={kind} key={kind}>
            <DetectionHistory
              target={target}
              mine={false}
              onMine={() => {}}
              kind={kind}
              preset=''
              onDetail={props.onDetail}
            />
          </TabsContent>
        ))}
      </Tabs>
    </section>
  )
}

function sameInput(left: DetectionDetail, right: DetectionDetail) {
  if (
    !left.round.preset_id ||
    left.round.preset_id !== right.round.preset_id ||
    left.round.kind !== 'drawing' ||
    right.round.kind !== 'drawing'
  ) {
    return false
  }
  const a = left.snapshot,
    b = right.snapshot
  if (a.input_version || b.input_version) {
    return a.input_version === b.input_version
  }
  return Boolean(
    a.prompt &&
    a.prompt === b.prompt &&
    left.round.preset_version &&
    left.round.preset_version === right.round.preset_version
  )
}
export function DrawingComparison(props: {
  id: string
  compare?: string
  select: (id: string) => void
  back: () => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.language)
  const [active, setActive] = useState('')
  const left = useQuery({
    queryKey: [...historyKey, 'compare', props.id],
    queryFn: ({ signal }) => getDetectionDetail(props.id, signal),
    gcTime: 0,
  })
  const right = useQuery({
    queryKey: [...historyKey, 'compare', props.compare],
    queryFn: ({ signal }) => getDetectionDetail(props.compare ?? '', signal),
    enabled: !!props.compare,
    gcTime: 0,
  })
  const preset = left.data?.round.preset_id
  const list = useInfiniteQuery({
    queryKey: [...historyKey, 'compare-list', preset],
    queryFn: ({ pageParam, signal }) =>
      getDetectionHistory('drawing', 'all', preset ?? '', pageParam, signal, {
        status: 'completed',
      }),
    initialPageParam: '',
    getNextPageParam: (p) => p.next || undefined,
    enabled: !!preset,
  })
  const mismatch =
    left.data &&
    right.data &&
    left.data.round.has_artwork &&
    right.data.round.has_artwork &&
    (left.data.round.id === right.data.round.id ||
      !sameInput(left.data, right.data))
  return (
    <section className='mx-auto grid max-w-7xl min-w-0 gap-4'>
      <div>
        <Button variant='outline' onClick={props.back}>
          {t('Back')}
        </Button>
      </div>
      <h2 className='text-lg font-semibold'>
        {t('Compare')} · {left.data?.snapshot.preset_title}
      </h2>
      <div className='flex flex-wrap gap-2'>
        {list.data?.pages
          .flatMap((p) => p.items)
          .filter((r) => r.id !== props.id && r.has_artwork)
          .map((r) => (
            <Button
              key={r.id}
              variant={r.id === props.compare ? 'secondary' : 'outline'}
              onClick={() => {
                setActive('')
                props.select(r.id)
              }}
            >
              {r.model} · {authorLabel(t, r)} ·{' '}
              {roundTime(r.created_at, locale)}
            </Button>
          ))}
        {list.hasNextPage && (
          <Button onClick={() => void list.fetchNextPage()}>
            {t('Load more')}
          </Button>
        )}
      </div>
      {mismatch ? (
        <p role='alert'>
          {t('Choose two works with the same prompt version.')}
        </p>
      ) : (
        <div className='grid min-w-0 gap-4 md:grid-cols-2'>
          {Object.entries({ left, right }).map(([side, { data, isError }]) => {
            if (side === 'right' && !props.compare) {
              return <p key={side}>{t('Select artwork')}</p>
            }
            if (!data) {
              return (
                <p key={side}>{isError ? t('Unavailable') : t('Loading')}</p>
              )
            }
            return (
              <article
                className='grid min-w-0 content-start gap-3 rounded-xl border p-3'
                key={data.round.id}
              >
                <h3 className='font-semibold break-all'>
                  {data.round.model} · {data.round.group}
                </h3>
                <p className='text-muted-foreground text-sm'>
                  {authorLabel(t, data.round)} ·{' '}
                  {formatNumber((data.snapshot.elapsed_ms ?? 0) / 1000, locale)}{' '}
                  s ·{' '}
                  {formatNumber(
                    data.snapshot.content_bytes ??
                      new TextEncoder().encode(data.snapshot.reply).length,
                    locale
                  )}{' '}
                  B
                </p>
                {!data.round.has_artwork && <p>{t('Artwork expired')}</p>}
                {data.round.has_artwork && active === data.round.id && (
                  <ArtworkCanvas detail={data} />
                )}
                {data.round.has_artwork && active !== data.round.id && (
                  <button
                    type='button'
                    onClick={() => setActive(data.round.id)}
                  >
                    <RoundThumbnail round={data.round} />
                    {t('Preview')}
                  </button>
                )}
                {data.snapshot.reply && (
                  <details>
                    <summary>{t('View source')}</summary>
                    <SourceCode
                      id={data.round.id}
                      value={data.snapshot.reply}
                    />
                  </details>
                )}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}

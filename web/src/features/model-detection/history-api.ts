import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'

import { api } from '@/lib/http-client'
import { requireServerSuccess } from '@/lib/server-error-message'

import { reportSchema } from './api'

const endpoint = '/api/user/model-detection'
export const historyKey = ['model-detection-history'] as const
export const executionSchema = z.enum([
  'running',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
])
export const kindSchema = z.enum(['fingerprint', 'drawing'])
const roundSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{32}$/),
  kind: kindSchema,
  group: z.string(),
  model: z.string(),
  created_at: z.number(),
  ended_at: z.number(),
  execution: executionSchema,
  result: z.string(),
  failure: z.string().optional(),
  preset_id: z.string().optional(),
  preset_version: z.string().optional(),
  has_report: z.boolean(),
  has_artwork: z.boolean(),
})
const overviewStatsSchema = z.object({
  fingerprint: z.number(),
  drawing: z.number(),
  failed: z.number(),
  total: z.number(),
  completed: z.number().default(0),
})
export const detectionTargetSchema = z.object({
  group: z.string(),
  model: z.string(),
})
const overviewSchema = z.object({
  group: z.string(),
  model: z.string(),
  fingerprint: z.array(roundSchema),
  drawing: z.array(roundSchema),
  latest: roundSchema.nullable(),
  latest_report: roundSchema.nullable(),
  latest_artwork: roundSchema.nullable(),
  stats: overviewStatsSchema,
})
const detailSchema = z.object({
  round: roundSchema,
  snapshot: z.object({
    report: reportSchema.optional(),
    elapsed_ms: z.number().optional(),
    prompt: z.string().optional(),
    visual_review: z.array(z.string()).optional(),
    samples: z
      .array(
        z.object({
          index: z.number(),
          state: z.string(),
          expected: z.number(),
          parsed: z.number(),
          minimum: z.number(),
          used: z.boolean(),
          failure: z.string().optional(),
        })
      )
      .optional(),
    checks: z
      .array(z.object({ rule: z.string(), passed: z.boolean() }))
      .optional(),
    reply: z.string().optional(),
  }),
})

export type DetectionKind = z.infer<typeof kindSchema>
export type DetectionExecution = z.infer<typeof executionSchema>
export type DetectionRound = z.infer<typeof roundSchema>
export type DetectionOverview = z.infer<typeof overviewSchema>
export type DetectionFilters = {
  group?: string
}

async function read<T>(
  path: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
  params?: object
): Promise<T> {
  const { data } = await api.get(`${endpoint}${path}`, {
    signal,
    params,
    disableDuplicate: true,
  })
  requireServerSuccess(data)
  return schema.parse(data.data)
}

export function getDetectionOverview(
  filters: DetectionFilters,
  cursor: string,
  signal: AbortSignal
) {
  return read(
    '/overview',
    z.object({
      items: z.array(overviewSchema),
      next: z.string(),
      since: z.number(),
      until: z.number(),
      groups: z
        .array(
          overviewStatsSchema.extend({ group: z.string(), models: z.number() })
        )
        .default([]),
      polling: z
        .enum(['disabled', 'enabled', 'pending', 'running'])
        .default('disabled'),
      interval_minutes: z.number().default(10),
      rankings: z
        .array(
          detectionTargetSchema.extend({
            id: roundSchema.shape.id,
            created_at: z.number(),
            candidate: z.string(),
            probability: z.number().min(0).max(1).nullable(),
            used: z.number(),
            latest_execution: executionSchema.optional(),
            latest_at: z.number().optional(),
          })
        )
        .default([]),
    }),
    signal,
    { ...filters, cursor }
  )
}

export function getDetectionHistory(
  kind: DetectionKind,
  scope: 'all' | 'mine',
  preset: string,
  cursor: string,
  signal: AbortSignal
) {
  return read(
    '/history',
    z.object({ items: z.array(roundSchema), next: z.string() }),
    signal,
    { kind, scope, ...(preset && { preset }), cursor }
  )
}

export function getDetectionDetail(id: string, signal: AbortSignal) {
  return read(`/history/${id}`, detailSchema, signal)
}

export async function getDetectionArtwork(
  id: string,
  signal: AbortSignal
): Promise<Blob> {
  const response = await api.get<Blob>(`${endpoint}/history/${id}/artwork`, {
    responseType: 'blob',
    signal,
    disableDuplicate: true,
    skipErrorHandler: true,
    skipBusinessError: true,
  })
  if (!['image/png', 'image/gif'].includes(response.data.type)) {
    throw new Error('Invalid artwork')
  }
  return response.data
}

export function getDrawingPresets(signal: AbortSignal) {
  return read(
    '/drawing/presets',
    z.array(
      z.object({
        id: z.string(),
        version: z.string(),
        prompt: z.string().optional(),
        request_prompt: z.string().optional(),
        checks: z.array(z.string()).default([]),
      })
    ),
    signal
  )
}

export function useDrawingPresets() {
  return useQuery({
    queryKey: [...historyKey, 'presets'],
    queryFn: ({ signal }) => getDrawingPresets(signal),
    staleTime: Infinity,
  })
}

export async function runDrawing(
  target: { token_id: number; model: string; preset: string },
  signal: AbortSignal
) {
  // The round is queued server-side and returns its id immediately; the caller
  // polls the history detail until the round reaches a terminal state.
  const { data } = await api.post(`${endpoint}/drawing/run`, target, {
    signal,
    timeout: 30_000,
  })
  requireServerSuccess(data)
  return z.object({ id: roundSchema.shape.id }).parse(data.data)
}

export async function stopDrawing(id: string) {
  const { data } = await api.post(`${endpoint}/drawing/stop`, { id }, {
    timeout: 10_000,
  })
  requireServerSuccess(data)
  return z.object({ cancelled: z.boolean() }).parse(data.data)
}

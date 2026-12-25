import type { TFunction } from 'i18next'
import { z } from 'zod'

import { getFreshAuthHeaders } from '@/lib/auth-session'
import { api } from '@/lib/http-client'
import { requireServerSuccess } from '@/lib/server-error-message'

const endpoint = '/api/user/model-detection'
const sampleSchema = z.object({
  index: z.number().int().min(1).max(3),
  state: z.enum(['queued', 'running', 'returned', 'failed', 'stopped']),
  prompt: z.string(),
  reply: z.string().optional(),
  expected: z.number(),
  parsed: z.number(),
  minimum: z.number(),
  used: z.boolean(),
  failure: z.string().optional(),
  proof: z.string().optional(),
})
export const reportSchema = z.object({
  round_id: z.string().optional(),
  group: z.string(),
  model: z.string(),
  reference: z.string(),
  revision: z.string(),
  status: z.string(),
  used: z.number().int().min(0).max(3),
  evidence_insufficient: z.boolean(),
  candidates: z
    .array(
      z.object({
        model: z.string(),
        display_name: z.string(),
        family_name: z.string(),
        score: z.number().nullish(),
        probability: z.number().min(0).max(1).nullish(),
      })
    )
    .nullable(),
})

export type DetectionSample = z.infer<typeof sampleSchema>
export type DetectionReport = z.infer<typeof reportSchema>

export type DetectionKeyOption = {
  id: number
  name: string
  group: string
}

export async function getDetectionKeys(signal?: AbortSignal) {
  const items: DetectionKeyOption[] = []
  let page = 1
  let total = 0
  do {
    const { data } = await api.get(`${endpoint}/keys`, {
      params: { p: page, page_size: 100 },
      signal,
      disableDuplicate: true,
    })
    requireServerSuccess(data)
    const result = z
      .object({
        items: z.array(
          z.object({
            id: z.number().int(),
            name: z.string(),
            group: z.string(),
          })
        ),
        total: z.number().int().nonnegative(),
      })
      .parse(data.data)
    if (result.items.length === 0) break
    items.push(...result.items)
    total = result.total
    page += 1
  } while (items.length < total)
  return { items, total }
}

export async function getDetectionKeyModels(
  tokenId: number,
  signal: AbortSignal
) {
  const { data } = await api.get(`${endpoint}/key-models`, {
    params: { token_id: tokenId },
    signal,
    disableDuplicate: true,
  })
  requireServerSuccess(data)
  return z
    .array(z.string())
    .parse(data.data)
    .map((model) => ({ label: model, value: model }))
}

export async function getDetectionModels(group: string, signal: AbortSignal) {
  const { data } = await api.get(`${endpoint}/models`, {
    params: { group },
    signal,
    disableDuplicate: true,
  })
  requireServerSuccess(data)
  return z
    .array(z.string())
    .parse(data.data)
    .map((model) => ({ label: model, value: model }))
}

export type DetectionOptions = {
  stream: boolean
  parallel: boolean
  relaxed: boolean
  auto_verify: boolean
}

const previewSchema = z.object({
  preview: z.string(),
  challenges: z
    .array(z.object({ prompt: z.string(), expected_count: z.number() }))
    .length(3),
})

type DetectionTarget = { group: string; model: string; preview: string }
type DetectionRunTarget = { token_id: number; model: string; preview: string }

export async function getDetectionPreview(signal: AbortSignal) {
  const { data } = await api.post(`${endpoint}/challenges`, undefined, {
    signal,
  })
  requireServerSuccess(data)
  return previewSchema.parse(data.data)
}

export async function verifyDetection(
  target: DetectionTarget,
  relaxed: boolean,
  evidence: { index: number; reply: string; proof: string }[],
  signal: AbortSignal
) {
  const { data } = await api.post(
    `${endpoint}/verify`,
    { ...target, relaxed, evidence },
    { signal }
  )
  requireServerSuccess(data)
  return reportSchema.parse(data.data)
}

export async function rerunDetectionSample(
  target: DetectionTarget,
  index: number,
  relaxed: boolean,
  roundId: string,
  signal?: AbortSignal
) {
  // Single failed sample re-run inside an existing round; returns the refreshed
  // sample and, for automatic verification, the recomputed report.
  const { data } = await api.post(
    `${endpoint}/sample/rerun`,
    { ...target, index, relaxed, round_id: roundId },
    { signal, timeout: 150_000 }
  )
  requireServerSuccess(data)
  return z
    .object({ sample: sampleSchema, report: reportSchema.optional() })
    .parse(data.data)
}

export async function runDetection(
  target: DetectionRunTarget & { options: DetectionOptions },
  signal: AbortSignal,
  onSample: (sample: DetectionSample) => void,
  onSerial: () => void
): Promise<{ report?: DetectionReport; roundId: string; group: string }> {
  const response = await fetch(`${endpoint}/run`, {
    method: 'POST',
    headers: {
      ...(await getFreshAuthHeaders()),
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(target),
    signal,
  })
  if (
    !response.ok ||
    !response.body ||
    !response.headers.get('Content-Type')?.startsWith('text/event-stream')
  ) {
    if (response.status === 409 || response.status === 429) {
      throw new Error('detection_busy')
    }
    if (response.status === 403) throw new Error('target_unavailable')
    if (response.status === 400) {
      const payload: unknown = await response.json().catch(() => undefined)
      if (
        z.object({ code: z.literal('invalid_preview') }).safeParse(payload)
          .success
      ) {
        throw new Error('invalid_preview')
      }
    }
    throw new Error('detection_unavailable')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const [event, data] = frame.split('\n', 2)
        if (data?.startsWith('data: ')) {
          if (event === 'event: sample') {
            onSample(sampleSchema.parse(JSON.parse(data.slice(6))))
          }
          if (event === 'event: serial') onSerial()
          if (event === 'event: complete') {
            const payload = z
              .object({ id: z.string(), group: z.string() })
              .parse(JSON.parse(data.slice(6)))
            return { roundId: payload.id, group: payload.group }
          }
          if (event === 'event: report') {
            const report = reportSchema.parse(JSON.parse(data.slice(6)))
            if (!report.round_id) throw new Error('detection_unavailable')
            return { report, roundId: report.round_id, group: report.group }
          }
        }
        boundary = buffer.indexOf('\n\n')
      }
      if (buffer.length > 2 << 20) throw new Error('detection_unavailable')
    }
    throw new Error('detection_unavailable')
  } finally {
    void reader.cancel().catch(() => {})
  }
}

export function detectionKeyItems(keys: DetectionKeyOption[], t: TFunction) {
  const labels = keys.map((item) =>
    item.name === item.group && item.name
      ? item.name
      : `${item.name || t('Unnamed key')} · ${item.group || t('Inherited group')}`
  )
  const seen = new Set<string>(),
    duplicates = new Set<string>()
  for (const label of labels) {
    if (seen.has(label)) duplicates.add(label)
    seen.add(label)
  }
  return keys.map((item, i) => ({
    value: String(item.id),
    label: labels[i] + (duplicates.has(labels[i]) ? ' #' + item.id : ''),
  }))
}

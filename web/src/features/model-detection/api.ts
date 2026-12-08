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
        probability: z.number().min(0).max(1).nullish(),
      })
    )
    .nullable(),
})

export type DetectionSample = z.infer<typeof sampleSchema>
export type DetectionReport = z.infer<typeof reportSchema>

export async function getDetectionModels(group: string, signal: AbortSignal) {
  const { data } = await api.get(`${endpoint}/models`, {
    params: { group },
    signal,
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

export async function runDetection(
  target: DetectionTarget & { options: DetectionOptions },
  signal: AbortSignal,
  onSample: (sample: DetectionSample) => void,
  onSerial: () => void
): Promise<DetectionReport | undefined> {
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
          if (event === 'event: complete') return undefined
          if (event === 'event: report') {
            return reportSchema.parse(JSON.parse(data.slice(6)))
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

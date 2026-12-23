import { AxiosError, AxiosHeaders, type AxiosResponse } from 'axios'
import { afterEach, expect, it } from 'vitest'

import { api } from '@/lib/http-client'

import { getDetectionKeys, reportSchema } from '../api'

const originalAdapter = api.defaults.adapter

afterEach(() => {
  api.defaults.adapter = originalAdapter
})

it('still loads detection keys when the first StrictMode request is aborted', async () => {
  let calls = 0
  let markStarted = () => {}
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  api.defaults.adapter = (config) => {
    calls += 1
    if (calls > 1) {
      return Promise.resolve({
        data: {
          success: true,
          data: {
            items: [{ id: 1, name: 'default key', group: 'default' }],
            total: 1,
          },
        },
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders(),
        config,
      } satisfies AxiosResponse)
    }
    return new Promise((_resolve, reject) => {
      if (!config.signal?.addEventListener) {
        throw new Error('Expected a cancellable detection request')
      }
      config.signal.addEventListener('abort', () => {
        reject(new AxiosError('canceled', AxiosError.ERR_CANCELED, config))
      })
      markStarted()
    })
  }

  const firstController = new AbortController()
  const first = getDetectionKeys(firstController.signal)
  await started
  firstController.abort()
  const second = getDetectionKeys(new AbortController().signal)

  await expect(first).rejects.toThrow()
  await expect(second).resolves.toEqual({
    items: [{ id: 1, name: 'default key', group: 'default' }],
    total: 1,
  })
  expect(calls).toBe(2)
})

it('parses candidate similarity scores and accepts reports without them', () => {
  const report = {
    group: 'default',
    model: 'target-model',
    reference: 'reference',
    revision: 'revision',
    status: 'scored',
    used: 3,
    evidence_insufficient: false,
    candidates: [
      {
        model: 'gpt-6.3-astra',
        display_name: 'gpt-6.3-astra',
        family_name: 'GPT-6',
        score: 3.39,
        probability: 0.98,
      },
    ],
  }
  expect(reportSchema.parse(report).candidates?.[0].score).toBe(3.39)

  const withoutScore = {
    ...report,
    candidates: [
      {
        model: 'gpt-6.3-astra',
        display_name: 'gpt-6.3-astra',
        family_name: 'GPT-6',
        probability: 0.98,
      },
    ],
  }
  expect(reportSchema.parse(withoutScore).candidates?.[0].score).toBeUndefined()
})

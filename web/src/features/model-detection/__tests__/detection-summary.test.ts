import { describe, expect, it } from 'vitest'

import type { DetectionReport } from '../api'
import { summarizeDetectionReport } from '../detection-summary'
import type { DetectionRound } from '../history-api'

const round = {
  id: 'a'.repeat(32),
  kind: 'fingerprint',
  group: 'default',
  model: 'target-model',
  created_at: 1761111100,
  ended_at: 1761111105,
  execution: 'completed',
  result: 'scored',
  has_report: true,
  has_artwork: false,
} satisfies DetectionRound

const report: DetectionReport = {
  group: 'default',
  model: 'target-model',
  reference: 'reference',
  revision: 'revision',
  status: 'scored',
  used: 3,
  evidence_insufficient: false,
  candidates: [
    {
      model: 'b',
      display_name: 'Beta',
      family_name: 'B',
      score: 2.73,
      probability: 0.01,
    },
    {
      model: 'a',
      display_name: 'Alpha',
      family_name: 'A',
      score: 3.39,
      probability: 0.98,
    },
    {
      model: 'd',
      display_name: '',
      family_name: 'D',
      score: 1.1,
      probability: null,
    },
    {
      model: 'c',
      display_name: 'Gamma',
      family_name: 'C',
      score: 2.63,
      probability: 0.01,
    },
  ],
}

describe('summarizeDetectionReport', () => {
  it('returns null when the round has no report or the report is missing', () => {
    expect(
      summarizeDetectionReport({ ...round, has_report: false }, report)
    ).toBeNull()
    expect(summarizeDetectionReport(round, undefined)).toBeNull()
  })

  it('returns all candidates sorted by score with display names', () => {
    const summary = summarizeDetectionReport(round, report)

    expect(summary).toMatchObject({
      probability: 0.98,
      used: 3,
      agreement: false,
      evidenceInsufficient: false,
    })
    expect(summary?.candidates).toEqual([
      {
        model: 'a',
        name: 'Alpha',
        score: 3.39,
        probability: 0.98,
        similarity: 1,
      },
      {
        model: 'b',
        name: 'Beta',
        score: 2.73,
        probability: 0.01,
        similarity: 2.73 / 3.39,
      },
      {
        model: 'c',
        name: 'Gamma',
        score: 2.63,
        probability: 0.01,
        similarity: 2.63 / 3.39,
      },
      {
        model: 'd',
        name: 'd',
        score: 1.1,
        probability: null,
        similarity: 1.1 / 3.39,
      },
    ])
  })

  it('falls back to the model id when a candidate has no display name', () => {
    const summary = summarizeDetectionReport(round, {
      ...report,
      candidates: [
        {
          model: 'x',
          display_name: '',
          family_name: '',
          score: 1,
          probability: null,
        },
      ],
    })

    expect(summary?.candidates[0]).toEqual({
      model: 'x',
      name: 'x',
      score: 1,
      probability: null,
      similarity: 1,
    })
  })

  it('normalizes the similarity bar against the top score without changing probability', () => {
    const summary = summarizeDetectionReport(round, {
      ...report,
      candidates: [
        {
          model: 'winner',
          display_name: 'Winner',
          family_name: 'W',
          score: 2.83,
          probability: 0.08,
        },
        {
          model: 'runner-up',
          display_name: 'Runner up',
          family_name: 'R',
          score: 2.38,
          probability: 0.08,
        },
      ],
    })

    expect(summary?.candidates[0].similarity).toBe(1)
    expect(summary?.candidates[1].similarity).toBeCloseTo(0.84, 2)
    expect(summary?.candidates[0].probability).toBe(0.08)
    expect(summary?.candidates[1].probability).toBe(0.08)
  })

  it('keeps a real zero similarity and omits bars without a positive baseline', () => {
    const withZero = summarizeDetectionReport(round, {
      ...report,
      candidates: [
        {
          model: 'top',
          display_name: 'Top',
          family_name: 'T',
          score: 2,
          probability: 0.5,
        },
        {
          model: 'zero',
          display_name: 'Zero',
          family_name: 'Z',
          score: 0,
          probability: 0,
        },
        {
          model: 'missing',
          display_name: 'Missing',
          family_name: 'M',
          score: null,
          probability: null,
        },
      ],
    })
    expect(
      withZero?.candidates.map((candidate) => candidate.similarity)
    ).toEqual([1, 0, null])

    const nonPositive = summarizeDetectionReport(round, {
      ...report,
      candidates: [
        {
          model: 'top',
          display_name: 'Top',
          family_name: 'T',
          score: 0,
          probability: 0.5,
        },
      ],
    })
    expect(nonPositive?.candidates[0].similarity).toBeNull()
  })

  it('shows agreement only for a clear exact match with complete evidence', () => {
    const exact: DetectionReport = {
      ...report,
      status: 'scored',
      used: 3,
      evidence_insufficient: false,
      candidates: [
        {
          model: 'target-model',
          display_name: 'Target model',
          family_name: 'Target',
          score: 3.39,
          probability: 0.98,
        },
        {
          model: 'b',
          display_name: 'Beta',
          family_name: 'B',
          score: 2.73,
          probability: 0.01,
        },
      ],
    }
    const exactCandidates = exact.candidates ?? []
    expect(summarizeDetectionReport(round, exact)?.agreement).toBe(true)

    expect(
      summarizeDetectionReport(round, {
        ...exact,
        evidence_insufficient: true,
      })?.agreement
    ).toBe(false)
    expect(
      summarizeDetectionReport(round, { ...exact, evidence_insufficient: true })
        ?.evidenceInsufficient
    ).toBe(true)
    expect(
      summarizeDetectionReport(round, { ...exact, used: 2 })?.agreement
    ).toBe(false)
    expect(
      summarizeDetectionReport(round, { ...exact, status: 'partial' })
        ?.agreement
    ).toBe(false)
    expect(
      summarizeDetectionReport(round, {
        ...exact,
        candidates: [
          { ...exactCandidates[0] },
          { ...exactCandidates[1], score: 3.39 },
        ],
      })?.agreement
    ).toBe(false)
    expect(
      summarizeDetectionReport(round, {
        ...exact,
        candidates: [{ ...exactCandidates[0], score: null }],
      })?.agreement
    ).toBe(false)
    expect(
      summarizeDetectionReport(
        { ...round, model: 'gpt-6-astra' },
        {
          ...exact,
          candidates: [{ ...exactCandidates[0], model: 'gpt-6-astra' }],
        }
      )?.agreement
    ).toBe(false)
  })
})

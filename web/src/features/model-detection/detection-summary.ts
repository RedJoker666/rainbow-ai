import type { TFunction } from 'i18next'

import type { DetectionReport } from './api'
import type { DetectionRound } from './history-api'

export type DetectionCandidateSummary = {
  model: string
  name: string
  score: number | null
  probability: number | null
  similarity: number | null
}

export type DetectionReportSummary = {
  probability: number | null
  used: number
  candidates: DetectionCandidateSummary[]
  agreement: boolean
  verdict:
    | 'partial'
    | 'insufficient'
    | 'shared'
    | 'tie'
    | 'no_ranking'
    | 'match'
    | 'different'
  evidenceInsufficient: boolean
}

const sharedFingerprintModels = new Set(['gpt-6-astra', 'gpt-6.1-sol'])

export function summarizeDetectionReport(
  round: Pick<DetectionRound, 'has_report' | 'model'>,
  report: DetectionReport | undefined
): DetectionReportSummary | null {
  if (!round.has_report || !report) return null
  const ranked = [...(report.candidates ?? [])].sort(
    (left, right) => (right.score ?? -Infinity) - (left.score ?? -Infinity)
  )

  const highest = ranked[0]?.score
  const candidates = ranked.map((candidate) => ({
    model: candidate.model,
    name: candidate.display_name || candidate.model,
    score: candidate.score ?? null,
    probability: candidate.probability ?? null,
    similarity:
      candidate.score == null || highest == null || highest <= 0
        ? null
        : Math.min(1, Math.max(0, candidate.score / highest)),
  }))
  const top = candidates[0]
  const runnerUp = candidates[1]
  let verdict: DetectionReportSummary['verdict'] = 'no_ranking'
  if (report.status === 'partial' || (report.used > 0 && report.used < 3)) {
    verdict = 'partial'
  } else if (report.status === 'scored' && report.used === 3) {
    if (report.evidence_insufficient) verdict = 'insufficient'
    else if (top && top.score != null && top.score > 0) {
      if (top.score === runnerUp?.score) verdict = 'tie'
      else if (sharedFingerprintModels.has(top.model)) verdict = 'shared'
      else verdict = top.model === round.model ? 'match' : 'different'
    }
  }
  return {
    probability: top?.probability ?? null,
    used: report.used,
    candidates,
    verdict,
    agreement: verdict === 'match',
    evidenceInsufficient: report.evidence_insufficient,
  }
}

export function verdictLabel(
  t: TFunction,
  verdict: DetectionReportSummary['verdict']
) {
  switch (verdict) {
    case 'match':
      return t('Matches the target model')
    case 'different':
      return t('Top candidate differs from target')
    case 'shared':
      return t('Shared fingerprint')
    case 'insufficient':
      return t('Insufficient evidence')
    case 'partial':
      return t('Partial result')
    case 'tie':
      return t('Tied top candidates')
    default:
      return t('No candidate ranking')
  }
}

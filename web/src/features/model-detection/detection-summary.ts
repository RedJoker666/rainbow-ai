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
  evidenceInsufficient: boolean
}

const sharedFingerprintModels = new Set(['gpt-6-astra', 'gpt-6.1-sol'])

export function summarizeDetectionReport(
  round: DetectionRound,
  report: DetectionReport | undefined
): DetectionReportSummary | null {
  if (!round.has_report || !report) return null
  const ranked = [...(report.candidates ?? [])]
    .sort(
      (left, right) => (right.score ?? -Infinity) - (left.score ?? -Infinity)
    )
    .slice(0, 3)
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
  const agreement =
    report.status === 'scored' &&
    report.used === 3 &&
    !report.evidence_insufficient &&
    top != null &&
    top.score != null &&
    top.score > 0 &&
    (runnerUp?.score == null || top.score > runnerUp.score) &&
    top.model === round.model &&
    !sharedFingerprintModels.has(top.model)
  return {
    probability: top?.probability ?? null,
    used: report.used,
    candidates,
    agreement,
    evidenceInsufficient: report.evidence_insufficient,
  }
}

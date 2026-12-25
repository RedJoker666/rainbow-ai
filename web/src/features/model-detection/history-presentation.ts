import type { TFunction } from 'i18next'

import type { DetectionExecution, DetectionRound } from './history-api'

export function authorLabel(
  t: TFunction,
  item: { author?: string; mine?: boolean; system?: boolean }
) {
  if (item.system) return t('System detection')
  const name = item.author || t('Anonymous user')
  return item.mine ? `${name} · ${t('Me')}` : name
}

export function executionLabel(t: TFunction, state: DetectionExecution) {
  switch (state) {
    case 'running':
      return t('Running')
    case 'completed':
      return t('Completed')
    case 'failed':
      return t('Failed')
    case 'cancelled':
      return t('Cancelled')
    case 'interrupted':
      return t('Interrupted')
  }
}

export function resultLabel(t: TFunction, round: DetectionRound) {
  switch (round.result) {
    case 'rendered':
      return t('Rendered')
    case 'html':
      return undefined
    case 'render_failed':
      return t('Rendering failed')
    case 'scored':
      return t('Scored')
    case 'partial':
      return t('Partial ranking')
    case 'awaiting_verification':
      return t('Awaiting verification')
    case 'verification_expired':
      return t('Verification expired')
    default:
      return round.result && round.execution === 'completed'
        ? t('No ranking')
        : undefined
  }
}

export function presetLabel(t: TFunction, id: string) {
  switch (id) {
    case 'flamingo-bike':
      return t('Flamingos on a tandem bicycle')
    case 'solar-eclipse':
      return t('Solar eclipse')
    case 'metro-transfer':
      return t('Two-line metro transfer')
    case 'gear-train':
      return t('Three-gear drive')
    case 'lighthouse':
      return t('Coastal lighthouse')
    case 'geometric-garden':
      return t('Geometric garden')
    case 'orbital-station':
      return t('Orbital station')
    default:
      return id
  }
}

export function drawingPresetTitle(
  t: TFunction,
  id: string,
  title: string | undefined,
  customReview: boolean | undefined
) {
  const label = presetLabel(t, id)
  return title && (customReview || label === id) ? title : label
}

function drawingCheckLabel(t: TFunction, rule: string, customReview = false) {
  if (customReview) return rule
  switch (rule) {
    case 'flamingo_pair':
      return t('One large and one small flamingo')
    case 'tandem_bike':
      return t('Both ride the same tandem bicycle')
    case 'wheel_rotation':
      return t('Wheels keep turning')
    case 'moon_direction':
      return t('Moon moves from left to right')
    case 'occlusion':
      return t('Moon passes in front of the Sun')
    case 'eclipse_phases':
      return t('Partial, total and ending phases appear in order')
    case 'track_following':
      return t('Trains follow their respective tracks')
    case 'station_stop':
      return t('Both trains stop at the transfer station')
    case 'departure_order':
      return t('Departure order matches arrival order')
    case 'tooth_counts':
      return t('Gears have 8, 16 and 24 teeth')
    case 'opposite_rotation':
      return t('Adjacent gears rotate in opposite directions')
    case 'speed_ratio':
      return t('Rotation speed ratio is 6:3:2')
    case 'seamless_loop':
      return t('The animation loops seamlessly')
    default:
      return rule
  }
}

export function drawingReviewEntries(
  t: TFunction,
  checks: string[],
  customReview?: boolean
) {
  const occurrences = new Map<string, number>()
  return checks.map((check) => {
    const occurrence = (occurrences.get(check) ?? 0) + 1
    occurrences.set(check, occurrence)
    return {
      key: `${occurrence}:${check}`,
      label: drawingCheckLabel(t, check, customReview),
    }
  })
}

export function roundTone(round: DetectionRound) {
  if (round.execution === 'running') return 'info'
  if (
    round.execution === 'failed' ||
    round.execution === 'interrupted' ||
    round.result === 'render_failed'
  ) {
    return 'danger'
  }
  if (round.result === 'partial' || round.result === 'awaiting_verification') {
    return 'warning'
  }
  if (
    round.execution === 'completed' &&
    ((round.has_report && round.result === 'scored') ||
      (round.has_artwork && ['rendered', 'html'].includes(round.result)))
  ) {
    return 'success'
  }
  return 'neutral'
}

export function roundTime(seconds: number, locale: string | undefined) {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(seconds * 1000)
}

export function failureLabel(t: TFunction, code: string) {
  switch (code) {
    case 'cancelled':
      return t('Cancelled')
    case 'idle_timeout':
      return t('No response within the idle limit.')
    case 'transport_failed':
    case 'stream_interrupted':
      return t('The upstream connection was interrupted.')
    case 'missing_terminal':
      return t('The model did not confirm completion.')
    case 'invalid_artwork':
    case 'empty_output':
      return t('No complete artwork was returned.')
    case 'event_limit':
    case 'content_limit':
      return t('The response exceeded the size limit.')
    case 'storage_failed':
      return t('Could not save the artwork.')
    case 'preset_changed':
      return t('The prompt changed. Review it before starting.')
    case 'invalid_svg':
      return t('The response did not meet the SVG rules.')
    case 'raster_failed':
      return t('The renderer could not produce a preview.')
    case 'no_visible_motion':
      return t('No visible SVG animation was found.')
    case 'target_unavailable':
      return t('The selected target is no longer available.')
    case 'insufficient_quota':
      return t('Insufficient quota')
    case 'sample_timeout':
      return t('The sample did not finish.')
    case 'interrupted':
      return t('Detection was interrupted.')
    case 'upstream_failed':
      return t('The request failed.')
    case 'request_rejected':
      return t('The request was blocked or incompatible with detection.')
    case 'incomplete_reply':
      return t('The model did not return a complete text reply.')
    case 'budget_truncated':
      return t('Response reached the sampling budget.')
    case 'rate_limited':
      return t('Rate limit exceeded')
    default:
      return t('Detection failed')
  }
}

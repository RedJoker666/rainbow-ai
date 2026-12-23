import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next from 'i18next'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import zh from '@/i18n/locales/zh.json'
import { api } from '@/lib/http-client'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { DetectionDashboard } from '../dashboard'
import type { DashboardSearch } from '../dashboard-search'
import { prefetchFeaturedGallery } from '../featured-api'
import { roundTime } from '../history-presentation'

const artwork = {
  id: '1'.repeat(32),
  kind: 'drawing',
  group: 'default',
  model: 'drawing-model',
  created_at: 1761111100,
  ended_at: 1761111105,
  execution: 'completed',
  result: 'rendered',
  preset_id: 'lighthouse',
  preset_version: '1',
  has_report: false,
  has_artwork: true,
}
const failed = {
  ...artwork,
  id: '2'.repeat(32),
  execution: 'failed',
  result: '',
  has_artwork: false,
}

function renderDashboard(
  initial: DashboardSearch = {},
  existingClient?: QueryClient
) {
  const client =
    existingClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
  function Harness() {
    const [search, setSearch] = useState(initial)
    return (
      <DetectionDashboard
        search={search}
        onSearch={(patch) =>
          setSearch((previous) => ({ ...previous, ...patch }))
        }
      />
    )
  }
  const view = render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>
  )
  return { ...view, client }
}

afterEach(() => {
  vi.useRealTimers()
  useAuthStore.getState().auth.reset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('shows settings only for administrators and filters the model table by pricing group', async () => {
  const user = userEvent.setup()
  const settings = {
    display: [],
    poll: [{ group: 'retired', model: 'legacy' }],
    enabled: false,
    interval_minutes: 10,
  }
  const read = vi.spyOn(api, 'get').mockImplementation(async (path) => ({
    data: {
      success: true,
      data:
        path === '/api/option/model-detection'
          ? {
              settings,
              targets: [
                { group: 'default', model: 'alpha' },
                { group: 'premium', model: 'beta' },
              ],
            }
          : { items: [], next: '', since: 0, until: 0 },
    },
  }))
  const save = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true, data: settings } })
  const ordinary = { id: 1, username: 'tester', role: ROLE.USER }
  useAuthStore.getState().auth.setUser(ordinary)
  renderDashboard()
  expect(
    screen.queryByRole('button', { name: 'Detection dashboard settings' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Drawing prompt bank' })
  ).not.toBeInTheDocument()
  expect(read).not.toHaveBeenCalledWith(
    '/api/option/model-detection',
    expect.anything()
  )
  useAuthStore.getState().auth.setUser({ ...ordinary, role: ROLE.ADMIN })
  expect(
    await screen.findByRole('button', { name: 'Drawing prompt bank' })
  ).toBeVisible()
  await user.click(
    await screen.findByRole('button', { name: 'Detection dashboard settings' })
  )
  const dialog = await screen.findByRole('dialog', {
    name: 'Detection dashboard settings',
  })
  expect(await within(dialog).findByText('alpha')).toBeVisible()
  expect(within(dialog).getByText('beta')).toBeVisible()
  const retiredRow = within(dialog).getByRole('row', { name: /legacy/i })
  expect(within(retiredRow).getByText(/Unavailable/)).toBeVisible()
  expect(
    within(retiredRow).getByRole('checkbox', {
      name: 'Display retired / legacy',
    })
  ).toHaveAttribute('aria-disabled', 'true')
  const retiredPoll = within(retiredRow).getByRole('checkbox', {
    name: 'Poll model retired / legacy',
  })
  expect(retiredPoll).toBeChecked()
  expect(within(dialog).getAllByRole('spinbutton')).toHaveLength(1)
  await user.click(
    within(dialog).getByRole('combobox', { name: 'Filter by pricing group' })
  )
  expect(
    screen.queryByRole('option', { name: 'retired' })
  ).not.toBeInTheDocument()
  await user.click(screen.getByRole('option', { name: 'premium' }))
  expect(within(dialog).queryByText('alpha')).not.toBeInTheDocument()
  await user.click(
    within(dialog).getByRole('checkbox', { name: 'Display premium / beta' })
  )
  await user.click(
    within(dialog).getByRole('combobox', { name: 'Filter by pricing group' })
  )
  await user.click(screen.getByRole('option', { name: 'All model groups' }))
  await user.click(
    within(dialog).getByRole('checkbox', {
      name: 'Poll model retired / legacy',
    })
  )
  await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
  expect(save).toHaveBeenCalledWith(
    '/api/option/model-detection',
    { ...settings, display: [{ group: 'premium', model: 'beta' }], poll: [] },
    expect.anything()
  )
})

it('lets administrators update the reference bank from the dashboard header', async () => {
  const user = userEvent.setup()
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { items: [], next: '', since: 0, until: 0 } },
  })
  const refresh = vi.spyOn(api, 'post').mockResolvedValue({
    data: {
      success: true,
      data: { revision: 'next-rev', previous_revision: 'old-rev' },
    },
  })
  const ordinary = { id: 1, username: 'tester', role: ROLE.USER }
  useAuthStore.getState().auth.setUser(ordinary)
  renderDashboard()
  expect(
    screen.queryByRole('button', { name: 'Update reference bank' })
  ).not.toBeInTheDocument()

  useAuthStore.getState().auth.setUser({ ...ordinary, role: ROLE.ADMIN })
  await user.click(
    await screen.findByRole('button', { name: 'Update reference bank' })
  )
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog).toHaveTextContent('Update reference bank')
  await user.click(
    within(dialog).getByRole('button', { name: 'Update reference bank' })
  )
  await waitFor(() =>
    expect(refresh).toHaveBeenCalledWith(
      '/api/option/model-detection/reference/refresh'
    )
  )
  await waitFor(() =>
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  )
})

it('opens all detections without thumbnails and keeps prior results accessible after a failed round', async () => {
  const user = userEvent.setup()
  const latest = {
    ...failed,
    created_at: artwork.created_at + 3600,
    ended_at: artwork.ended_at + 3600,
  }
  const report = {
    ...artwork,
    id: '3'.repeat(32),
    created_at: artwork.created_at - 3600,
    ended_at: artwork.ended_at - 3600,
    kind: 'fingerprint',
    result: 'scored',
    has_report: true,
    has_artwork: false,
    preset_id: undefined,
  }
  const read = vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path.endsWith('/overview')) {
      return {
        data: {
          success: true,
          data: {
            items: [
              {
                group: artwork.group,
                model: artwork.model,
                fingerprint: [report],
                drawing: [artwork, latest],
                latest,
                latest_report: report,
                latest_artwork: artwork,
                stats: { fingerprint: 1, drawing: 2, total: 3, failed: 1 },
              },
            ],
            next: '',
            since: latest.ended_at - 7 * 86400,
            until: latest.ended_at,
          },
        },
      }
    }
    if (path.endsWith('/artwork')) {
      return { data: new Blob(['png'], { type: 'image/png' }) }
    }
    if (path.endsWith(report.id)) {
      return {
        data: {
          success: true,
          data: {
            round: report,
            snapshot: {
              report: {
                group: report.group,
                model: report.model,
                reference: 'test',
                revision: '1',
                status: 'scored',
                used: 3,
                evidence_insufficient: false,
                candidates: [
                  { model: 'a', display_name: 'Reference A', family_name: 'A' },
                ],
              },
            },
          },
        },
      }
    }
    if (path.endsWith(artwork.id)) {
      return {
        data: {
          success: true,
          data: {
            round: artwork,
            snapshot: {
              elapsed_ms: 1250,
              checks: [{ rule: 'svg_allowlist', passed: true }],
            },
          },
        },
      }
    }
    throw new Error(path)
  })
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:artwork')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  renderDashboard()
  expect(screen.getByRole('tab', { name: 'All detections' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  const lane = await screen.findByRole('group', { name: 'Drawing detection' })
  const points = within(lane).getAllByRole('button')
  expect(points).toHaveLength(2)
  expect(points[1]).toHaveAccessibleName(/Failed/)
  expect(screen.queryByText('Last 7 days · Total: 3')).not.toBeInTheDocument()
  const card = screen
    .getByRole('heading', { name: artwork.model })
    .closest('[data-slot="card"]') as HTMLElement
  const details = within(card).getByRole('button', { name: 'Details' })
  expect(details).toHaveAttribute('aria-expanded', 'false')
  await user.click(details)
  expect(details).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText('Last 7 days · Total: 3')).toBeVisible()
  expect(screen.getByText(/2025.* – .*2025/)).toBeVisible()
  expect(screen.getByText('Fingerprint detection 1')).toBeVisible()
  expect(screen.getByText('Drawing detection 2')).toBeVisible()
  expect(screen.getByText('Failed 1')).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Enlarge' })
  ).not.toBeInTheDocument()
  expect(read).not.toHaveBeenCalledWith(
    expect.stringContaining('/history/'),
    expect.anything()
  )
  const reportTrigger = screen.getByRole('button', { name: /Latest report/ })
  await user.click(reportTrigger)
  const results = await screen.findByRole('dialog', { name: report.model })
  expect(
    within(results).getByRole('heading', { name: 'Reference A' })
  ).toBeVisible()
  await user.keyboard('{Escape}')
  expect(reportTrigger).toHaveFocus()
  const trigger = screen.getByRole('button', { name: /Latest artwork/ })
  const firstPointTime = points[0].getAttribute('aria-label')?.split(' · ')[0]
  const secondPointTime = points[1].getAttribute('aria-label')?.split(' · ')[0]
  expect(trigger).toHaveTextContent(firstPointTime ?? '')
  expect(trigger).not.toHaveTextContent(secondPointTime ?? '')
  trigger.focus()
  await user.keyboard('{Enter}')
  const dialog = await screen.findByRole('dialog', { name: artwork.model })
  expect(
    await within(dialog).findByRole('img', { name: 'Detection artwork' })
  ).toHaveAttribute('src', 'blob:artwork')
  expect(
    within(dialog).getByText(/Coastal lighthouse.*Version 1/)
  ).toBeVisible()
  expect(within(dialog).getByText(/Elapsed time.*1.25/)).toBeVisible()
  expect(
    within(dialog).getByRole('list', { name: 'Drawing checks' })
  ).toHaveTextContent('Allowed SVG elements and attributes')
  await user.keyboard('{Escape}')
  expect(trigger).toHaveFocus()
})

it('keeps the timeline position after opening a point and shows an empty state for unmatched filters', async () => {
  const user = userEvent.setup()
  const rounds = Array.from({ length: 20 }, (_, index) => ({
    ...artwork,
    id: (index + 1).toString(16).padStart(32, '0'),
    created_at: artwork.created_at + index,
    result: '',
    has_artwork: false,
  }))
  const fingerprints = rounds.map((round) => ({
    ...round,
    id: `f${round.id.slice(1)}`,
    kind: 'fingerprint',
  }))
  vi.spyOn(api, 'get').mockImplementation(async (path, config) => {
    if (path.endsWith('/overview')) {
      const params = config?.params as { group?: string } | undefined
      return {
        data: {
          success: true,
          data: {
            items: params?.group
              ? []
              : [
                  {
                    group: artwork.group,
                    model: artwork.model,
                    fingerprint: fingerprints,
                    drawing: rounds,
                    latest: rounds.at(-1),
                    latest_report: null,
                    latest_artwork: null,
                    stats: {
                      fingerprint: 20,
                      drawing: 20,
                      total: 40,
                      failed: 0,
                    },
                  },
                ],
            next: '',
            since: artwork.created_at - 86400,
            groups: [
              {
                group: 'default',
                models: 1,
                fingerprint: 20,
                drawing: 20,
                total: 40,
                completed: 39,
                failed: 1,
              },
              {
                group: 'other',
                models: 2,
                fingerprint: 0,
                drawing: 0,
                total: 0,
                completed: 0,
                failed: 0,
              },
              {
                group: 'third',
                models: 1,
                fingerprint: 2,
                drawing: 0,
                total: 2,
                completed: 1,
                failed: 1,
              },
            ],
            until: artwork.ended_at,
          },
        },
      }
    }
    return {
      data: { success: true, data: { round: rounds.at(-1), snapshot: {} } },
    }
  })
  renderDashboard()
  const lane = await screen.findByRole('group', { name: 'Drawing detection' })
  const buttons = within(lane).getAllByRole('button')
  expect(buttons).toHaveLength(20)
  expect(buttons[0].parentElement?.children).toHaveLength(20)
  expect(buttons[0].getAttribute('aria-label')).toContain(
    roundTime(rounds[0].created_at, 'en')
  )
  expect(buttons[19].getAttribute('aria-label')).toContain(
    roundTime(rounds[19].created_at, 'en')
  )
  expect(
    screen
      .getByRole('heading', { name: artwork.model })
      .closest('[data-slot="card"]')?.parentElement
  ).toHaveClass('grid-cols-1', '@4xl:grid-cols-2')
  const fingerprintLane = screen.getByRole('group', {
    name: 'Fingerprint detection',
  })
  expect(within(fingerprintLane).getAllByRole('button')).toHaveLength(20)
  const last = buttons[19]
  const scroller = last.parentElement?.parentElement
  expect(scroller).toHaveClass('overflow-x-auto')
  expect(scroller).not.toHaveClass('flex-row-reverse')
  if (!scroller) throw new Error('Timeline scroller is missing')
  scroller.scrollLeft = 160
  last.focus()
  await user.keyboard('{Enter}')
  expect(
    await screen.findByRole('dialog', { name: artwork.model })
  ).toBeVisible()
  await user.keyboard('{Escape}')
  expect(last).toHaveFocus()
  expect(scroller.scrollLeft).toBe(160)
  const groups = screen.getByRole('navigation', { name: 'Model groups' })
  expect(groups.parentElement).toHaveClass('flex-col', '@4xl:flex-row')
  expect(groups).toHaveClass('overflow-x-auto', '@4xl:flex-col')
  expect(
    screen.queryByRole('heading', { name: 'Model fingerprint overview' })
  ).not.toBeInTheDocument()
  expect(screen.queryByText('Polling enabled')).not.toBeInTheDocument()
  expect(
    screen.queryByText('Polling interval (minutes)')
  ).not.toBeInTheDocument()
  const allGroups = within(groups).getByRole('button', {
    name: /All model groups.*Models 4/,
  })
  expect(allGroups).toHaveAttribute('aria-pressed', 'true')
  const otherGroup = within(groups).getByRole('button', {
    name: /other.*Models 2/,
    pressed: false,
  })
  expect(screen.queryByText('Completion rate')).not.toBeInTheDocument()
  expect(
    screen.queryByRole('textbox', { name: 'Filter by group' })
  ).not.toBeInTheDocument()
  otherGroup.focus()
  await user.keyboard('{Enter}')
  expect(otherGroup).toHaveAttribute('aria-pressed', 'true')
  expect(allGroups).toHaveAttribute('aria-pressed', 'false')
  expect(await screen.findByText('No detection records')).toBeVisible()
  expect(otherGroup).toHaveFocus()
  expect(
    screen.getByRole('button', { name: 'Open fingerprint detection' })
  ).toBeVisible()
})

it('shows a detection point report summary on hover and keyboard focus without opening the detail', async () => {
  const user = userEvent.setup()
  const reportRound = {
    ...artwork,
    id: '9'.repeat(32),
    kind: 'fingerprint',
    model: 'gpt-6.3-astra',
    result: 'scored',
    has_report: true,
    has_artwork: false,
  }
  const report = {
    group: reportRound.group,
    model: reportRound.model,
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
      {
        model: 'gpt-6.2-astra',
        display_name: 'gpt-6.2-astra',
        family_name: 'GPT-6',
        score: 2.73,
        probability: 0.01,
      },
      {
        model: 'gpt-6-astra',
        display_name: 'gpt-6-astra',
        family_name: 'GPT-6',
        score: 2.63,
        probability: 0.01,
      },
    ],
  }
  const read = vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path.endsWith('/overview')) {
      return {
        data: {
          success: true,
          data: {
            items: [
              {
                group: reportRound.group,
                model: reportRound.model,
                fingerprint: [reportRound],
                drawing: [],
                latest: reportRound,
                latest_report: reportRound,
                latest_artwork: null,
                stats: { fingerprint: 1, drawing: 0, total: 1, failed: 0 },
              },
            ],
            next: '',
            since: reportRound.created_at - 86400,
            until: reportRound.ended_at,
            groups: [
              {
                group: reportRound.group,
                models: 1,
                fingerprint: 1,
                drawing: 0,
                total: 1,
                failed: 0,
              },
            ],
          },
        },
      }
    }
    if (path.endsWith(`/history/${reportRound.id}`)) {
      return {
        data: {
          success: true,
          data: { round: reportRound, snapshot: { report } },
        },
      }
    }
    if (path.endsWith('/featured')) {
      return { data: { success: true, data: { items: [], default_id: '' } } }
    }
    throw new Error(path)
  })
  renderDashboard()
  const lane = await screen.findByRole('group', {
    name: 'Fingerprint detection',
  })
  const point = within(lane).getByRole('button', { name: /Completed.*Scored/ })
  expect(screen.queryByText('Closed-set probability')).not.toBeInTheDocument()
  expect(
    read.mock.calls.filter(([path]) => path.endsWith(`/${reportRound.id}`))
  ).toHaveLength(0)

  await user.hover(point)
  expect(await screen.findByText('Closed-set probability')).toBeVisible()
  expect(screen.getByText('Detection model')).toBeVisible()
  expect(screen.getByText('Detection result')).toBeVisible()
  expect(screen.getByText('Execution status')).toBeVisible()
  expect(screen.getByText('Usable samples')).toBeVisible()
  expect(screen.getAllByText('98%')).not.toHaveLength(0)
  expect(screen.getByText('3.39')).toBeVisible()
  expect(screen.getAllByText('gpt-6.3-astra').length).toBeGreaterThan(0)
  expect(screen.getByText('Matches the target model')).toBeVisible()
  const similarityBars = document.querySelectorAll(
    '[data-slot="candidate-similarity"]'
  )
  expect(similarityBars).toHaveLength(3)
  expect(similarityBars[0]).toHaveAttribute('aria-valuenow', '100')
  expect(Number(similarityBars[1].getAttribute('aria-valuenow'))).toBeCloseTo(
    80.53,
    1
  )
  expect(similarityBars[0].className).toContain('bg-success')
  expect(similarityBars[1].className).toContain('bg-muted-foreground/30')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(
    read.mock.calls.filter(([path]) => path.endsWith(`/${reportRound.id}`))
  ).toHaveLength(1)

  await user.unhover(point)
  await waitFor(() =>
    expect(screen.queryByText('Closed-set probability')).not.toBeInTheDocument()
  )
  point.focus()
  expect(await screen.findByText('Closed-set probability')).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('shows only the basic state for a failed point without a report and does not request detail', async () => {
  const user = userEvent.setup()
  const failedRound = {
    ...failed,
    id: '8'.repeat(32),
    kind: 'fingerprint',
    has_report: false,
  }
  const read = vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path.endsWith('/overview')) {
      return {
        data: {
          success: true,
          data: {
            items: [
              {
                group: failedRound.group,
                model: failedRound.model,
                fingerprint: [failedRound],
                drawing: [],
                latest: failedRound,
                latest_report: null,
                latest_artwork: null,
                stats: { fingerprint: 1, drawing: 0, total: 1, failed: 1 },
              },
            ],
            next: '',
            since: failedRound.created_at - 86400,
            until: failedRound.ended_at,
            groups: [
              {
                group: failedRound.group,
                models: 1,
                fingerprint: 1,
                drawing: 0,
                total: 1,
                failed: 1,
              },
            ],
          },
        },
      }
    }
    if (path.endsWith('/featured')) {
      return { data: { success: true, data: { items: [], default_id: '' } } }
    }
    throw new Error(path)
  })
  renderDashboard()
  const lane = await screen.findByRole('group', {
    name: 'Fingerprint detection',
  })
  const point = within(lane).getByRole('button', { name: /Failed/ })

  await user.hover(point)
  expect(await screen.findByText('Execution status')).toBeVisible()
  expect(screen.queryByText('Detection result')).not.toBeInTheDocument()
  expect(screen.queryByText('Closed-set probability')).not.toBeInTheDocument()
  expect(screen.queryByText('Usable samples')).not.toBeInTheDocument()
  expect(
    read.mock.calls.filter(([path]) => path.endsWith(`/${failedRound.id}`))
  ).toHaveLength(0)
})

it('keeps fixed status-light geometry for sparse and overflowing records', async () => {
  const rounds = Array.from({ length: 21 }, (_, index) => ({
    ...artwork,
    id: (index + 1).toString(16).padStart(32, '0'),
    created_at: artwork.created_at + index,
    ended_at: artwork.ended_at + index,
    result: '',
    has_artwork: false,
  }))
  const items = [
    { model: 'empty-model', fingerprint: [], drawing: [] },
    {
      model: 'one-model',
      fingerprint: [rounds[0]],
      drawing: rounds.slice(0, 14),
    },
    { model: 'full-model', fingerprint: rounds.slice(0, 20), drawing: [] },
    { model: 'overflow-model', fingerprint: rounds, drawing: [] },
  ].map((item) => ({
    group: artwork.group,
    ...item,
    latest: item.fingerprint.at(-1) ?? item.drawing.at(-1) ?? null,
    latest_report: null,
    latest_artwork: null,
    stats: {
      fingerprint: item.fingerprint.length,
      drawing: item.drawing.length,
      total: item.fingerprint.length + item.drawing.length,
      failed: 0,
    },
  }))
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path.endsWith('/overview')) {
      return {
        data: {
          success: true,
          data: {
            items,
            next: '',
            since: artwork.created_at - 86400,
            until: artwork.ended_at + 30,
            groups: [
              {
                group: artwork.group,
                models: items.length,
                fingerprint: 0,
                drawing: 0,
                total: 0,
                completed: 0,
                failed: 0,
              },
            ],
          },
        },
      }
    }
    if (path.endsWith('/featured')) {
      return { data: { success: true, data: { items: [], default_id: '' } } }
    }
    throw new Error(path)
  })

  renderDashboard()
  const laneFor = async (model: string) => {
    const card = (await screen.findByRole('heading', { name: model })).closest(
      '[data-slot="card"]'
    )
    if (!card) throw new Error(`Missing card for ${model}`)
    return within(card as HTMLElement).getByRole('group', {
      name: 'Fingerprint detection',
    })
  }

  const emptyLane = await laneFor('empty-model')
  expect(within(emptyLane).queryAllByRole('button')).toHaveLength(0)
  expect(
    emptyLane.querySelector('[data-slot="status-light-slots"]')?.children
  ).toHaveLength(20)
  expect(
    emptyLane.querySelectorAll('[data-slot="status-light-empty"]')
  ).toHaveLength(20)

  const oneLane = await laneFor('one-model')
  expect(within(oneLane).getAllByRole('button')).toHaveLength(1)
  expect(
    oneLane.querySelectorAll('[data-slot="status-light-empty"]')
  ).toHaveLength(19)
  const oneSlots = oneLane.querySelectorAll(
    '[data-slot="status-light-slots"] > *'
  )
  expect(oneSlots).toHaveLength(20)
  expect(oneSlots[0]).toHaveClass('w-[7px]', 'h-5', 'rounded-[2px]')
  expect(oneSlots[0].className).not.toMatch(/\bgrow\b/)
  expect(oneSlots[0].parentElement).toHaveClass(
    'w-[216px]',
    'gap-1',
    'shrink-0'
  )

  const oneCard = screen
    .getByRole('heading', { name: 'one-model' })
    .closest('[data-slot="card"]') as HTMLElement
  const drawingLane = within(oneCard).getByRole('group', {
    name: 'Drawing detection',
  })
  expect(
    within(drawingLane).getAllByRole('button', { name: /Completed/ })
  ).toHaveLength(14)
  expect(
    drawingLane.querySelectorAll('[data-slot="status-light-empty"]')
  ).toHaveLength(6)

  const fullLane = await laneFor('full-model')
  expect(within(fullLane).getAllByRole('button')).toHaveLength(20)
  expect(
    fullLane.querySelectorAll('[data-slot="status-light-empty"]')
  ).toHaveLength(0)

  const overflowLane = await laneFor('overflow-model')
  const overflowPoints = within(overflowLane).getAllByRole('button')
  expect(overflowPoints).toHaveLength(20)
  expect(overflowPoints[0].getAttribute('aria-label')).toContain(
    roundTime(rounds[1].created_at, 'en')
  )
  expect(overflowPoints[19].getAttribute('aria-label')).toContain(
    roundTime(rounds[20].created_at, 'en')
  )
})

it('groups cards across pages without duplicate headings and keeps same-named models independent', async () => {
  const user = userEvent.setup()
  const sharedA = {
    ...artwork,
    id: 'a'.repeat(32),
    group: 'Group A',
    model: 'shared-model',
    kind: 'fingerprint',
    result: 'scored',
    has_report: true,
    has_artwork: false,
    preset_id: undefined,
  }
  const sharedB = {
    ...artwork,
    id: 'b'.repeat(32),
    group: 'Group B',
    model: 'shared-model',
  }
  const addedA = {
    ...artwork,
    id: 'c'.repeat(32),
    group: 'Group A',
    model: 'new-model',
  }
  const item = (
    group: string,
    model: string,
    round: typeof artwork | typeof sharedA
  ) => ({
    group,
    model,
    fingerprint: round.kind === 'fingerprint' ? [round] : [],
    drawing: round.kind === 'drawing' ? [round] : [],
    latest: round,
    latest_report: round.kind === 'fingerprint' ? round : null,
    latest_artwork: round.kind === 'drawing' ? round : null,
    stats: { fingerprint: 1, drawing: 1, total: 1, failed: 0 },
  })
  const groupSummaries = [
    {
      group: 'Group A',
      models: 2,
      fingerprint: 1,
      drawing: 1,
      total: 2,
      completed: 2,
      failed: 0,
    },
    {
      group: 'Group B',
      models: 1,
      fingerprint: 0,
      drawing: 1,
      total: 1,
      completed: 1,
      failed: 0,
    },
  ]
  vi.spyOn(api, 'get').mockImplementation(async (path, config) => {
    if (path.endsWith('/overview')) {
      const params = (config?.params ?? {}) as {
        cursor?: string
        group?: string
      }
      const page =
        params.cursor === 'next-page'
          ? [item('Group A', 'new-model', addedA)]
          : [
              item('Group A', 'shared-model', sharedA),
              item('Group B', 'shared-model', sharedB),
            ]
      const items = params.group
        ? page.filter((entry) => entry.group === params.group)
        : page
      return {
        data: {
          success: true,
          data: {
            items,
            next: params.cursor === 'next-page' ? '' : 'next-page',
            since: artwork.created_at - 86400,
            until: artwork.ended_at,
            groups: groupSummaries,
          },
        },
      }
    }
    if (path.endsWith('/featured')) {
      return { data: { success: true, data: { items: [], default_id: '' } } }
    }
    throw new Error(path)
  })
  renderDashboard()

  expect(
    await screen.findAllByRole('heading', { name: 'shared-model' })
  ).toHaveLength(2)
  expect(
    screen.getAllByRole('heading', { name: 'Group A', level: 2 })
  ).toHaveLength(1)
  const groupA = screen.getByRole('region', { name: 'Group A' })
  const groupB = screen.getByRole('region', { name: 'Group B' })
  const aDetails = within(groupA).getByRole('button', { name: 'Details' })
  const bDetails = within(groupB).getByRole('button', { name: 'Details' })
  await user.click(aDetails)
  expect(aDetails).toHaveAttribute('aria-expanded', 'true')
  expect(bDetails).toHaveAttribute('aria-expanded', 'false')

  await user.click(screen.getByRole('button', { name: 'Load more' }))
  await screen.findByRole('heading', { name: 'new-model' })
  expect(
    screen.getAllByRole('heading', { name: 'Group A', level: 2 })
  ).toHaveLength(1)
  expect(aDetails).toHaveAttribute('aria-expanded', 'true')

  await user.click(screen.getByRole('button', { name: /Group A.*Models 2/ }))
  await waitFor(() =>
    expect(
      screen.queryByRole('heading', { name: 'Group B', level: 2 })
    ).not.toBeInTheDocument()
  )
  expect(screen.getAllByRole('heading', { name: 'shared-model' })).toHaveLength(
    1
  )
  const slotBoxes = document.querySelectorAll<HTMLElement>(
    '[data-slot="status-light-slots"]'
  )
  expect(slotBoxes.length).toBeGreaterThan(0)
  for (const box of slotBoxes) {
    expect(box).toHaveClass('w-[216px]', 'gap-1', 'shrink-0')
  }
})

it('derives per-type success badges only from actual recent rounds', async () => {
  const successRound = (index: number) => ({
    ...artwork,
    id: index.toString(16).padStart(32, '0'),
    created_at: artwork.created_at + index,
    ended_at: artwork.ended_at + index,
    result: 'rendered',
    has_artwork: true,
  })
  const failedRound = (index: number) => ({
    ...failed,
    id: index.toString(16).padStart(32, '0'),
    created_at: artwork.created_at + index,
    ended_at: artwork.ended_at + index,
  })
  const runningRound = (index: number) => ({
    ...artwork,
    id: index.toString(16).padStart(32, '0'),
    created_at: artwork.created_at + index,
    ended_at: artwork.ended_at + index,
    execution: 'running',
    result: '',
    has_artwork: false,
  })
  const rounds = {
    'zero-model': [],
    'mixed-model': [
      ...Array.from({ length: 5 }, (_, index) => successRound(index + 1)),
      ...Array.from({ length: 9 }, (_, index) => failedRound(index + 100)),
    ],
    'green-model': Array.from({ length: 3 }, (_, index) =>
      successRound(index + 200)
    ),
    'red-model': Array.from({ length: 2 }, (_, index) =>
      failedRound(index + 300)
    ),
    'active-model': Array.from({ length: 2 }, (_, index) =>
      runningRound(index + 400)
    ),
  }
  const items = Object.entries(rounds).map(([model, drawing]) => ({
    group: artwork.group,
    model,
    fingerprint: [],
    drawing,
    latest: drawing.at(-1) ?? null,
    latest_report: null,
    latest_artwork: null,
    stats: { fingerprint: 999, drawing: 999, total: 999, failed: 999 },
  }))
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path.endsWith('/overview')) {
      return {
        data: {
          success: true,
          data: {
            items,
            next: '',
            since: artwork.created_at - 86400,
            until: artwork.ended_at + 500,
            groups: [
              {
                group: artwork.group,
                models: items.length,
                fingerprint: 0,
                drawing: 19,
                total: 19,
                completed: 8,
                failed: 11,
              },
            ],
          },
        },
      }
    }
    if (path.endsWith('/featured')) {
      return { data: { success: true, data: { items: [], default_id: '' } } }
    }
    throw new Error(path)
  })
  renderDashboard()
  await screen.findByRole('heading', { name: 'mixed-model' })

  const badgeFor = (model: string, index: number) => {
    const card = screen
      .getByRole('heading', { name: model })
      .closest('[data-slot="card"]') as HTMLElement
    return card.querySelectorAll<HTMLElement>(
      '[data-slot="status-count-badge"]'
    )[index]
  }
  expect(badgeFor('zero-model', 1)).toHaveTextContent('0/0')
  expect(badgeFor('zero-model', 1)).toHaveAttribute('data-tone', 'neutral')
  expect(badgeFor('mixed-model', 1)).toHaveTextContent('5/14')
  expect(badgeFor('mixed-model', 1)).toHaveAttribute('data-tone', 'warning')
  expect(badgeFor('green-model', 1)).toHaveTextContent('3/3')
  expect(badgeFor('green-model', 1)).toHaveAttribute('data-tone', 'success')
  expect(badgeFor('red-model', 1)).toHaveTextContent('0/2')
  expect(badgeFor('red-model', 1)).toHaveAttribute('data-tone', 'danger')
  expect(badgeFor('active-model', 1)).toHaveTextContent('0/2')
  expect(badgeFor('active-model', 1)).toHaveAttribute('data-tone', 'info')
  expect(badgeFor('mixed-model', 1)).not.toHaveTextContent('999')
})

it('keeps a card expanded through a background refresh', async () => {
  const user = userEvent.setup()
  const round = { ...artwork, id: '5'.repeat(32), model: 'expand-model' }
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path.endsWith('/overview')) {
      return {
        data: {
          success: true,
          data: {
            items: [
              {
                group: round.group,
                model: round.model,
                fingerprint: [],
                drawing: [round],
                latest: round,
                latest_report: null,
                latest_artwork: round,
                stats: { fingerprint: 0, drawing: 1, total: 1, failed: 0 },
              },
            ],
            next: '',
            since: round.created_at - 86400,
            until: round.ended_at,
            groups: [
              {
                group: round.group,
                models: 1,
                fingerprint: 0,
                drawing: 1,
                total: 1,
                completed: 1,
                failed: 0,
              },
            ],
          },
        },
      }
    }
    if (path.endsWith('/featured')) {
      return { data: { success: true, data: { items: [], default_id: '' } } }
    }
    throw new Error(path)
  })
  const { client } = renderDashboard()
  const card = (
    await screen.findByRole('heading', { name: 'expand-model' })
  ).closest('[data-slot="card"]') as HTMLElement
  const details = within(card).getByRole('button', { name: 'Details' })
  await user.click(details)
  expect(details).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText('Last 7 days · Total: 1')).toBeVisible()

  await act(async () => {
    await client.invalidateQueries()
  })
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Details' })).toHaveAttribute(
      'aria-expanded',
      'true'
    )
  )
  expect(screen.getByText('Last 7 days · Total: 1')).toBeVisible()
})

it('shows the on-demand 16:9 drawing summary with history title and cleans previews up', async () => {
  const user = userEvent.setup()
  const htmlRound = {
    ...artwork,
    id: '6'.repeat(32),
    model: 'drawing-model',
    result: 'html',
    has_artwork: true,
  }
  const rasterRound = {
    ...artwork,
    id: '7'.repeat(32),
    model: 'drawing-model',
    result: 'rendered',
    has_artwork: true,
  }
  const read = vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path.endsWith('/overview')) {
      return {
        data: {
          success: true,
          data: {
            items: [
              {
                group: artwork.group,
                model: 'drawing-model',
                fingerprint: [],
                drawing: [htmlRound, rasterRound],
                latest: rasterRound,
                latest_report: null,
                latest_artwork: rasterRound,
                stats: { fingerprint: 0, drawing: 2, total: 2, failed: 0 },
              },
            ],
            next: '',
            since: artwork.created_at - 86400,
            until: artwork.ended_at + 500,
            groups: [
              {
                group: artwork.group,
                models: 1,
                fingerprint: 0,
                drawing: 2,
                total: 2,
                completed: 2,
                failed: 0,
              },
            ],
          },
        },
      }
    }
    if (path.endsWith(`/history/${htmlRound.id}`)) {
      return {
        data: {
          success: true,
          data: {
            round: htmlRound,
            snapshot: {
              reply:
                '<!doctype html><html><body><h1>SECRET SOURCE</h1></body></html>',
              preset_title: 'Custom drawing title',
              custom_review: true,
              prompt: 'SECRET PROMPT',
              elapsed_ms: 1250,
            },
          },
        },
      }
    }
    if (path.endsWith(`/history/${rasterRound.id}`)) {
      return {
        data: {
          success: true,
          data: {
            round: rasterRound,
            snapshot: { elapsed_ms: 2500 },
          },
        },
      }
    }
    if (path.endsWith('/artwork')) {
      return { data: new Blob(['png'], { type: 'image/png' }) }
    }
    if (path.endsWith('/featured')) {
      return { data: { success: true, data: { items: [], default_id: '' } } }
    }
    throw new Error(path)
  })
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:summary-artwork')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  renderDashboard()

  const card = (
    await screen.findByRole('heading', { name: 'drawing-model' })
  ).closest('[data-slot="card"]') as HTMLElement
  const lane = within(card).getByRole('group', { name: 'Drawing detection' })
  const points = within(lane).getAllByRole('button')
  expect(points).toHaveLength(2)
  const historyCalls = () =>
    read.mock.calls.filter(([path]) => path.includes('/history/'))
  expect(historyCalls()).toHaveLength(0)

  await user.click(within(card).getByRole('button', { name: 'Details' }))
  expect(screen.getByText('Last 7 days · Total: 2')).toBeVisible()
  expect(historyCalls()).toHaveLength(0)
  await user.click(within(card).getByRole('button', { name: 'Details' }))

  await user.hover(points[0])
  expect(await screen.findByText('Custom drawing title')).toBeVisible()
  expect(screen.getByText(/Elapsed time.*1.25/)).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  const frame = screen.getByTitle('Drawing thumbnail')
  expect(frame).toHaveAttribute(
    'src',
    expect.stringContaining('data:text/html')
  )
  expect(document.body.textContent).not.toContain('SECRET')
  expect(
    historyCalls().filter(([path]) => path.endsWith(`/history/${htmlRound.id}`))
  ).toHaveLength(1)
  await user.unhover(points[0])
  await waitFor(() =>
    expect(screen.queryByTitle('Drawing thumbnail')).not.toBeInTheDocument()
  )

  await user.hover(points[1])
  const image = await screen.findByRole('img', { name: 'Detection artwork' })
  expect(image).toHaveAttribute('src', 'blob:summary-artwork')
  expect(image.parentElement).toHaveClass('aspect-video')
  expect(screen.queryByText('SECRET')).not.toBeInTheDocument()
  await user.unhover(points[1])
  await waitFor(() =>
    expect(
      screen.queryByRole('img', { name: 'Detection artwork' })
    ).not.toBeInTheDocument()
  )
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:summary-artwork')
})

describe('featured artwork and the private dashboard', () => {
  type OverviewRequest = { group?: string; cursor: string }
  const harbor = {
    id: 'a'.repeat(32),
    title: 'Harbor',
    model: 'studio',
    group: 'GPT-PRO 企业组',
    format: 'html',
    has_cover: false,
  }
  const aurora = { ...harbor, id: 'b'.repeat(32), title: 'Aurora' }
  const gallery = { items: [harbor, aurora], default_id: harbor.id }
  const original = { ...artwork, result: 'html', has_artwork: false }
  const stats = { fingerprint: 0, drawing: 1, total: 1, failed: 0 }
  const target = {
    group: original.group,
    model: original.model,
    latest: original,
    latest_artwork: original,
    latest_report: null,
    drawing: [original],
    fingerprint: [],
    stats,
  }
  const page = {
    items: [target],
    groups: [{ group: original.group, models: 1, ...stats }],
    next: '',
    since: original.created_at - 86400,
    until: original.ended_at,
  }
  const selectedAurora = { name: /Aurora.*studio/, current: true }

  beforeEach(() => {
    useAuthStore.getState().auth.setBundle({
      access_token: 'test',
      access_expires_at: 9999999999,
      token_type: 'Bearer',
      user: { id: 1, username: 'reader', role: ROLE.USER },
      session: {
        sid: 'reader-session',
        current: true,
        login_method: 'password',
        ip: '',
        user_agent: '',
        created_at: 1,
        last_active_at: 1,
        expires_at: 9999999999,
      },
    })
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe: (target: Element) => void
        constructor(
          notify: (
            entries: { target: Element; isIntersecting: boolean }[]
          ) => void,
          options?: IntersectionObserverInit
        ) {
          this.observe = (target) => {
            if (!options?.root) notify([{ target, isIntersecting: true }])
          }
        }
        unobserve() {}
        disconnect() {}
      }
    )
  })

  function renderFeaturedDashboard(
    responses: {
      overview?: (params: OverviewRequest) => unknown
      featured?: () => unknown
    } = {},
    prepare?: (client: QueryClient) => void
  ) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const read = vi
      .spyOn(api, 'get')
      .mockImplementation(async (path, config) => {
        let data: unknown
        if (path.endsWith('/featured')) {
          data = responses.featured ? await responses.featured() : gallery
        } else if (path.endsWith('/content')) {
          const item = gallery.items.find((item) =>
            path.endsWith(`/${item.id}/content`)
          )
          if (!item) throw new Error(path)
          data = { format: 'html', content: `<html>${item.title}</html>` }
        } else if (path.endsWith('/overview')) {
          data = responses.overview
            ? await responses.overview(config?.params as OverviewRequest)
            : page
        } else if (path.endsWith('/presets')) {
          data = []
        } else if (path.endsWith('/keys')) {
          data = { items: [], total: 0 }
        } else if (path.endsWith('/history')) {
          data = { items: [original], next: '' }
        } else if (path.endsWith(`/history/${original.id}`)) {
          data = {
            round: original,
            snapshot: { reply: '<html>Private</html>' },
          }
        } else throw new Error(path)
        return { data: { success: true, data } }
      })
    prepare?.(client)
    renderDashboard({}, client)
    return read
  }

  it('takes over the in-flight route prefetch without requesting the gallery again', async () => {
    const read = renderFeaturedDashboard({}, (client) => {
      void prefetchFeaturedGallery(client)
    })
    const cards = await screen.findByRole('region', {
      name: 'Featured artwork',
    })
    expect(
      read.mock.calls.filter(([path]) => path.endsWith('/featured'))
    ).toHaveLength(1)
    await waitFor(() =>
      expect(
        within(cards).getByRole('button', {
          name: /Harbor.*studio/,
          current: true,
        })
      ).toBeVisible()
    )
  })

  it('keeps the same centered artwork when filtering and loading another page of models', async () => {
    const user = userEvent.setup()
    const group = 'narrow-screen-'.repeat(4)
    const other = {
      ...target,
      group,
      model: 'other',
      latest: null,
      latest_artwork: null,
      drawing: [],
    }
    const groups = [...page.groups, { ...stats, group, models: 2 }]
    const read = renderFeaturedDashboard({
      overview: (params) => {
        if (!params.group) return { ...page, groups }
        if (params.group !== group) throw new Error('Unexpected group')
        if (!params.cursor) {
          return { ...page, groups, items: [other], next: 'more' }
        }
        return {
          ...page,
          groups: [],
          items: [{ ...other, model: 'next' }],
        }
      },
    })
    const cards = await screen.findByRole('region', {
      name: 'Featured artwork',
    })
    const groupsNav = await screen.findByRole('navigation', {
      name: 'Model groups',
    })
    expect(
      cards.compareDocumentPosition(groupsNav) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    await user.click(
      within(cards).getByRole('button', { name: 'Next artwork' })
    )
    expect(
      await within(cards).findByRole('button', selectedAurora)
    ).toBeVisible()
    const preview = await within(cards).findByTitle('Drawing thumbnail')
    const filter = within(groupsNav).getByRole('button', {
      name: new RegExp(group),
    })
    expect(within(filter).getByText(group)).toHaveClass(
      'truncate',
      '@4xl:wrap-anywhere'
    )
    await user.click(filter)
    expect(await screen.findByRole('heading', { name: 'other' })).toBeVisible()
    expect(
      screen.queryByRole('heading', { name: original.model })
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await screen.findByRole('heading', { name: 'next' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'other' })).toBeVisible()
    expect(
      screen.queryByRole('button', { name: 'Load more' })
    ).not.toBeInTheDocument()
    expect(filter).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByText('Polling in progress')).not.toBeInTheDocument()
    expect(
      screen.queryByText('Polling interval (minutes)')
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Drawing prompts' })
    ).not.toBeInTheDocument()
    expect(read).toHaveBeenCalledWith(
      expect.stringMatching(/\/overview$/),
      expect.objectContaining({ params: { group, cursor: 'more' } })
    )
    await user.click(
      within(groupsNav).getByRole('button', { name: /All model groups/ })
    )
    expect(
      await screen.findByRole('heading', { name: original.model })
    ).toBeVisible()
    expect(screen.getByRole('button', selectedAurora)).toBeVisible()
    expect(within(cards).getByTitle('Drawing thumbnail')).toBe(preview)
    expect(
      read.mock.calls.filter(([path]) => path.endsWith('/featured'))
    ).toHaveLength(1)
    expect(read).not.toHaveBeenCalledWith(
      expect.stringContaining('/history/'),
      expect.anything()
    )
  })

  it('keeps the gallery interactive through overview loading, failure, retry and empty results', async () => {
    const user = userEvent.setup()
    let fail!: (error: Error) => void
    const pending = new Promise<never>((_, reject) => {
      fail = reject
    })
    const overview = vi
      .fn()
      .mockReturnValueOnce(pending)
      .mockReturnValue({ ...page, items: [] })
    renderFeaturedDashboard({ overview })
    const next = await screen.findByRole('button', { name: 'Next artwork' })
    expect(screen.getByText('Loading')).toBeVisible()
    await user.click(next)
    expect(await screen.findByRole('button', selectedAurora)).toBeVisible()
    const preview = await screen.findByTitle('Drawing thumbnail')
    fail(new Error('overview unavailable'))
    const error = await screen.findByRole('alert')
    expect(error).toHaveTextContent('Could not load detection history.')
    expect(screen.getByRole('button', selectedAurora)).toBeVisible()
    await user.click(within(error).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('No detection records')).toBeVisible()
    expect(screen.getByTitle('Drawing thumbnail')).toBe(preview)
  })

  it('keeps private results available during a gallery error and collapses an empty gallery on retry', async () => {
    const user = userEvent.setup()
    const featured = vi
      .fn()
      .mockRejectedValueOnce(new Error('gallery unavailable'))
      .mockReturnValue({ items: [], default_id: '' })
    renderFeaturedDashboard({ featured })
    const error = await screen.findByRole('alert')
    expect(error).toHaveTextContent('Could not load featured artwork.')
    await user.click(screen.getByRole('button', { name: 'Details' }))
    const latest = await screen.findByRole('button', { name: /Latest artwork/ })
    expect(latest).toBeEnabled()
    await user.click(within(error).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(error).not.toBeInTheDocument())
    await waitFor(() =>
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    )
    expect(
      screen.queryByRole('region', { name: 'Featured artwork' })
    ).not.toBeInTheDocument()
    expect(latest).toBeVisible()
  })

  it('stops the featured preview behind dialogs and other tabs, then resumes the same selection', async () => {
    const user = userEvent.setup()
    renderFeaturedDashboard()
    await user.click(
      await screen.findByRole('button', { name: 'Next artwork' })
    )
    const cards = screen.getByRole('region', { name: 'Featured artwork' })
    expect(
      await within(cards).findByTitle('Drawing thumbnail')
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Details' }))
    const latest = screen.getByRole('button', { name: /Latest artwork/ })
    await user.click(latest)
    const detail = await screen.findByRole('dialog', { name: original.model })
    expect(
      within(detail).getByTitle('Interactive drawing preview')
    ).toHaveAttribute('srcdoc', expect.stringContaining('Private'))
    await waitFor(() =>
      expect(
        within(cards).queryByTitle('Drawing thumbnail')
      ).not.toBeInTheDocument()
    )
    await user.keyboard('{Escape}')
    expect(latest).toHaveFocus()
    const preview = await within(cards).findByTitle('Drawing thumbnail')
    await user.click(screen.getByRole('tab', { name: 'Drawing detection' }))
    expect(preview).not.toBeInTheDocument()
    const history = await screen.findByRole('region', {
      name: 'Detection history',
    })
    expect(
      await within(history).findByTitle('Drawing thumbnail')
    ).toHaveAttribute('srcdoc', expect.stringContaining('Private'))
    await user.click(screen.getByRole('tab', { name: 'All detections' }))
    expect(await screen.findByRole('button', selectedAurora)).toBeVisible()
    const resumed = screen.getByRole('region', { name: 'Featured artwork' })
    const frame =
      await within(resumed).findByTitle<HTMLIFrameElement>('Drawing thumbnail')
    expect(decodeURIComponent(frame.src)).toContain('<html>Aurora</html>')
  })
})

it('changes the drawing history scope independently of the selected drawing target', async () => {
  const user = userEvent.setup()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:history-thumbnail')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  useAuthStore
    .getState()
    .auth.setUser({ id: 1, username: 'tester', role: ROLE.ADMIN })
  const read = vi.spyOn(api, 'get').mockImplementation(async (path, config) => {
    if (path.endsWith(`/${artwork.id}/artwork`)) {
      return { data: new Blob(['png'], { type: 'image/png' }) }
    }
    if (path.endsWith('/history')) {
      return {
        data: {
          success: true,
          data: {
            items:
              (config?.params as { scope?: string } | undefined)?.scope ===
              'mine'
                ? []
                : [artwork],
            next: '',
          },
        },
      }
    }
    if (path.endsWith('/keys')) {
      return {
        data: {
          success: true,
          data: {
            items: [{ id: 1, name: 'Shared key', group: 'default' }],
            total: 1,
          },
        },
      }
    }
    if (path.endsWith('/presets')) {
      return {
        data: { success: true, data: [] },
      }
    }
    throw new Error(path)
  })
  renderDashboard({ tab: 'drawing' })
  const row = await screen.findByRole('row', { name: /drawing-model/ })
  expect(
    within(row).getByRole('button', { name: /drawing-model/ })
  ).toBeVisible()
  expect(await within(row).findByAltText('')).toHaveAttribute(
    'src',
    'blob:history-thumbnail'
  )
  expect(
    screen.getByRole('button', { name: 'Start drawing detection' })
  ).toBeDisabled()
  await user.click(
    screen.getByRole('combobox', { name: 'Filter by drawing prompt' })
  )
  await user.click(
    await screen.findByRole('option', { name: 'Coastal lighthouse' })
  )
  await user.click(screen.getByRole('switch', { name: 'Only mine' }))
  const history = screen.getByRole('region', { name: 'Detection history' })
  expect(await within(history).findByText('No detection records')).toBeVisible()
  expect(read).toHaveBeenCalledWith(
    expect.stringMatching(/\/history$/),
    expect.objectContaining({
      params: expect.objectContaining({
        scope: 'mine',
        kind: 'drawing',
        preset: 'lighthouse',
      }),
    })
  )
})

it('keeps drawing selections localized and displays the completed sample inline', async () => {
  const user = userEvent.setup()
  const prompt = '绘制日食。使用 512 × 512 的 SVG。'
  const preset = {
    id: 'solar-eclipse',
    version: '1',
    title: 'Solar eclipse',
    prompt: '绘制日食。',
    request_prompt: prompt,
  }
  const round = { ...artwork, preset_id: preset.id }
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path.endsWith('/keys')) {
      return {
        data: {
          success: true,
          data: {
            items: [{ id: 1, name: 'Shared key', group: 'default' }],
            total: 1,
          },
        },
      }
    }
    if (path.endsWith('/key-models')) {
      return { data: { success: true, data: ['drawing-model'] } }
    }
    if (path.endsWith('/presets')) {
      return { data: { success: true, data: [preset] } }
    }
    if (path.endsWith('/history')) {
      return { data: { success: true, data: { items: [], next: '' } } }
    }
    if (path.endsWith('/artwork')) {
      return { data: new Blob(['gif'], { type: 'image/gif' }) }
    }
    return { data: { success: true, data: { round, snapshot: { prompt } } } }
  })
  const post = vi.spyOn(api, 'post').mockImplementation(async () => {
    await pending
    return { data: { success: true, data: { id: round.id } } }
  })
  i18next.addResourceBundle('zh', 'translation', zh.translation)
  await act(() => i18next.changeLanguage('zh'))
  try {
    renderDashboard({ tab: 'drawing' })
    const title = zh.translation['Solar eclipse']
    const picker = screen.getByRole('combobox', {
      name: zh.translation['Drawing prompt'],
    })
    await user.click(picker)
    await user.click(await screen.findByRole('option', { name: title }))
    expect(picker).toHaveTextContent(title)
    const filter = screen.getByRole('combobox', {
      name: zh.translation['Filter by drawing prompt'],
    })
    await user.click(filter)
    await user.click(await screen.findByRole('option', { name: title }))
    expect(filter).toHaveTextContent(title)
    expect(await screen.findByText(prompt)).toBeVisible()
    await user.click(
      screen.getByRole('combobox', { name: zh.translation['API key'] })
    )
    await user.click(await screen.findByRole('option', { name: /Shared key/ }))
    await user.click(
      screen.getByRole('combobox', { name: zh.translation.Model })
    )
    await user.click(
      await screen.findByRole('option', { name: 'drawing-model' })
    )
    await user.click(
      screen.getByRole('button', {
        name: zh.translation['Start drawing detection'],
      })
    )
    expect(
      await screen.findByRole('progressbar', {
        name: zh.translation['Drawing in progress…'],
      })
    ).toBeVisible()
    expect(post).toHaveBeenCalledWith(
      expect.stringMatching(/drawing\/run$/),
      { token_id: 1, model: 'drawing-model', preset: preset.id },
      expect.objectContaining({ timeout: 30_000 })
    )
    finish()
    expect(
      await screen.findByRole(
        'img',
        { name: zh.translation['Detection artwork'] },
        { timeout: 5_000 }
      )
    ).toBeVisible()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  } finally {
    finish()
    await act(() => i18next.changeLanguage('en'))
  }
})

async function chooseDrawingTarget() {
  const user = userEvent.setup()
  renderDashboard({ tab: 'drawing' })
  const workbench = within(
    screen.getByRole('region', { name: 'Drawing detection' })
  )
  await waitFor(() =>
    expect(workbench.getByRole('combobox', { name: 'API key' })).toBeEnabled()
  )
  await user.click(workbench.getByRole('combobox', { name: 'API key' }))
  await user.click(await screen.findByRole('option', { name: /Shared key/ }))
  await waitFor(() =>
    expect(workbench.getByRole('combobox', { name: 'Model' })).toBeEnabled()
  )
  await user.click(workbench.getByRole('combobox', { name: 'Model' }))
  await user.click(await screen.findByRole('option', { name: 'drawing-model' }))
  await user.click(workbench.getByRole('combobox', { name: 'Drawing prompt' }))
  await user.click(
    await screen.findByRole('option', { name: 'Coastal lighthouse' })
  )
  return {
    workbench,
    start: workbench.getByRole('button', { name: 'Start drawing detection' }),
    sample: within(workbench.getByRole('region', { name: 'Drawing sample' })),
  }
}

it('removes a selected preset from new runs after an administrator disables it', async () => {
  const user = userEvent.setup()
  useAuthStore
    .getState()
    .auth.setUser({ id: 1, username: 'tester', role: ROLE.ADMIN })
  const preset = {
    id: 'lighthouse',
    version: '1',
    title: 'Coastal lighthouse',
    prompt: 'Draw a lighthouse.',
    checks: [],
    enabled: true,
  }
  let enabled = true
  mockDrawingOptions(undefined, (path) => {
    if (path === '/api/option/model-detection/drawing/presets') {
      return {
        data: { success: true, data: { presets: [{ ...preset, enabled }] } },
      }
    }
    if (path === '/api/user/model-detection/drawing/presets' && !enabled) {
      return { data: { success: true, data: [] } }
    }
  })
  vi.spyOn(api, 'put').mockImplementation(async () => {
    enabled = false
    return {
      data: { success: true, data: { presets: [{ ...preset, enabled }] } },
    }
  })
  const post = vi.spyOn(api, 'post')
  const { workbench, start } = await chooseDrawingTarget()
  expect(start).toBeEnabled()
  await user.click(screen.getByRole('button', { name: 'Drawing prompt bank' }))
  const dialog = await screen.findByRole('dialog', {
    name: 'Drawing prompt bank',
  })
  await user.click(
    await within(dialog).findByRole('switch', { name: 'Enabled' })
  )
  await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
  expect(
    await workbench.findByText('No enabled drawing prompts.')
  ).toBeVisible()
  expect(
    workbench.getByRole('combobox', { name: 'Drawing prompt' })
  ).toHaveTextContent('Choose a drawing prompt')
  expect(start).toBeDisabled()
  await user.click(start)
  expect(post).not.toHaveBeenCalled()
})

it('uses the current custom title in the picker and history list, and the recorded title and check in history detail', async () => {
  const user = userEvent.setup()
  const preset = {
    id: 'solar-eclipse',
    version: 'new',
    title: 'New eclipse title',
    prompt: 'New eclipse prompt',
    custom_review: true,
  }
  const round = {
    ...artwork,
    preset_id: preset.id,
    preset_version: 'old',
    has_artwork: false,
  }
  mockDrawingOptions(
    {
      id: round.id,
      detail: async () => ({
        data: {
          success: true,
          data: {
            round,
            snapshot: {
              preset_title: 'Recorded eclipse title',
              custom_review: true,
              visual_review: ['moon_direction'],
            },
          },
        },
      }),
    },
    (path) => {
      if (path.endsWith('/presets')) {
        return { data: { success: true, data: [preset] } }
      }
      if (path.endsWith('/history')) {
        return { data: { success: true, data: { items: [round], next: '' } } }
      }
    }
  )
  renderDashboard({ tab: 'drawing' })
  const picker = screen.getByRole('combobox', { name: 'Drawing prompt' })
  await waitFor(() => expect(picker).toBeEnabled())
  await user.click(picker)
  await user.click(await screen.findByRole('option', { name: preset.title }))
  expect(picker).toHaveTextContent(preset.title)
  expect(await screen.findByText(preset.prompt)).toBeVisible()
  const history = screen.getByRole('region', { name: 'Detection history' })
  expect(within(history).getByText(preset.title)).toBeVisible()
  expect(within(history).queryByText('Solar eclipse')).not.toBeInTheDocument()
  expect(
    within(history).queryByRole('columnheader', { name: 'Type' })
  ).not.toBeInTheDocument()
  expect(
    within(history).getByRole('columnheader', { name: 'Drawing prompt' })
  ).toBeVisible()
  await user.click(within(history).getByRole('button', { name: 'Details' }))
  const detail = await screen.findByRole('dialog')
  expect(
    await within(detail).findByText(/Recorded eclipse title.*old/)
  ).toBeVisible()
  expect(within(detail).getByText('moon_direction')).toBeVisible()
})

it('uses a provided title for an unknown drawing prompt without a custom-review flag', async () => {
  const user = userEvent.setup()
  const preset = { id: 'a'.repeat(32), version: '1', title: 'Ring animation' }
  mockDrawingOptions(undefined, (path) => {
    if (path.endsWith('/presets')) {
      return { data: { success: true, data: [preset] } }
    }
  })
  renderDashboard({ tab: 'drawing' })
  const picker = screen.getByRole('combobox', { name: 'Drawing prompt' })
  await waitFor(() => expect(picker).toBeEnabled())
  await user.click(picker)
  await user.click(await screen.findByRole('option', { name: preset.title }))
  expect(picker).toHaveTextContent(preset.title)
})

function mockDrawingOptions(
  round?: {
    id: string
    detail: () => Promise<{ data: unknown }>
  },
  override?: (path: string) => { data: unknown } | undefined
) {
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    const response = override?.(path)
    if (response) return response
    if (round && path.endsWith(`/history/${round.id}`)) return round.detail()
    if (round && path.endsWith(`/history/${round.id}/artwork`)) {
      return { data: new Blob(['gif'], { type: 'image/gif' }) }
    }
    let data: unknown
    switch (path.split('/').at(-1)) {
      case 'keys':
        data = {
          items: [{ id: 1, name: 'Shared key', group: 'default' }],
          total: 1,
        }
        break
      case 'key-models':
        data = ['drawing-model']
        break
      case 'presets':
        data = [
          { id: 'lighthouse', version: '1', prompt: 'Draw a lighthouse.' },
        ]
        break
      case 'history':
        data = { items: [], next: '' }
        break
      default:
        throw new Error(`Unexpected drawing request: ${path}`)
    }
    return { data: { success: true, data } }
  })
}

async function startDrawingWithFakeTimers(start: HTMLElement) {
  vi.useFakeTimers()
  await act(async () => {
    fireEvent.click(start)
  })
}

it('keeps the queued drawing record when execution fails upstream', async () => {
  const readDetail = vi.fn(async () => ({
    data: {
      success: true,
      data: {
        round: { ...failed, failure: 'upstream_failed' },
        snapshot: { prompt: 'The prompt recorded for this failed run.' },
      },
    },
  }))
  mockDrawingOptions({ id: failed.id, detail: readDetail })
  vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: true, data: { id: failed.id } },
  })
  const { start, sample } = await chooseDrawingTarget()

  await startDrawingWithFakeTimers(start)
  await act(() => vi.advanceTimersByTimeAsync(1500))
  vi.useRealTimers()

  expect(await sample.findByRole('alert')).toHaveTextContent(
    'The request failed.'
  )
  expect(readDetail).toHaveBeenCalledTimes(1)
  const details = sample.getByRole('button', { name: 'View details' })
  const user = userEvent.setup()
  await user.click(details)
  const dialog = await screen.findByRole('dialog')
  await user.click(await within(dialog).findByText('Prompt sent to the model'))
  expect(
    await within(dialog).findByText('The prompt recorded for this failed run.')
  ).toBeVisible()
})

it('keeps drawing history accessible after stopping a queued run', async () => {
  mockDrawingOptions()
  const post = vi.spyOn(api, 'post').mockImplementation(async (path) => ({
    data: {
      success: true,
      data: path.endsWith('/stop') ? { cancelled: true } : { id: failed.id },
    },
  }))
  const { start, sample, workbench } = await chooseDrawingTarget()

  await startDrawingWithFakeTimers(start)
  await act(async () => {
    fireEvent.click(workbench.getByRole('button', { name: 'Stop detection' }))
  })

  expect(sample.getByText('Cancelled')).toBeVisible()
  expect(sample.getByRole('button', { name: 'View details' })).toBeEnabled()
  expect(sample.queryByRole('alert')).not.toBeInTheDocument()
  expect(post).toHaveBeenCalledWith(
    expect.stringMatching(/drawing\/stop$/),
    { id: failed.id },
    expect.anything()
  )
})

it('keeps drawing history when the status monitoring window expires', async () => {
  mockDrawingOptions({
    id: failed.id,
    detail: async () => {
      throw new Error('Offline')
    },
  })
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: true, data: { id: failed.id } },
  })
  const { start, sample } = await chooseDrawingTarget()

  await startDrawingWithFakeTimers(start)
  await act(() => vi.advanceTimersByTimeAsync(10 * 60_000))
  expect(sample.queryByRole('alert')).not.toBeInTheDocument()
  await act(() => vi.advanceTimersByTimeAsync(30_000))

  expect(sample.getByRole('alert')).toHaveTextContent(
    'Could not confirm the drawing result. Check the history details.'
  )
  expect(sample.getByRole('button', { name: 'View details' })).toBeEnabled()
  expect(post).toHaveBeenCalledTimes(1)
})

it('shows a drawing start error without details when submission is rejected', async () => {
  mockDrawingOptions()
  vi.spyOn(api, 'post').mockRejectedValue(new Error('Rejected request'))
  const { start, sample } = await chooseDrawingTarget()

  await userEvent.setup().click(start)

  expect(await sample.findByRole('alert')).toHaveTextContent(
    'Could not start drawing detection.'
  )
  expect(sample.queryByRole('button', { name: 'View details' })).toBeNull()
})

it('reaches drawing completion after a transient status lookup failure', async () => {
  const readDetail = vi
    .fn()
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValue({
      data: { success: true, data: { round: artwork, snapshot: {} } },
    })
  mockDrawingOptions({ id: artwork.id, detail: readDetail })
  vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: true, data: { id: artwork.id } },
  })
  const { start, sample } = await chooseDrawingTarget()

  await startDrawingWithFakeTimers(start)
  await act(() => vi.advanceTimersByTimeAsync(1500))
  expect(sample.getByRole('progressbar')).toBeVisible()
  expect(sample.queryByRole('alert')).toBeNull()

  await act(() => vi.advanceTimersByTimeAsync(1500))

  expect(sample.getByText('Rendered')).toBeVisible()
  expect(sample.queryByRole('progressbar')).toBeNull()
  expect(sample.queryByRole('alert')).toBeNull()
  expect(readDetail).toHaveBeenCalledTimes(2)
})

it('shows an interrupted drawing separately from an upstream failure', async () => {
  mockDrawingOptions({
    id: failed.id,
    detail: async () => ({
      data: {
        success: true,
        data: {
          round: {
            ...failed,
            execution: 'interrupted',
            failure: 'interrupted',
          },
          snapshot: {},
        },
      },
    }),
  })
  vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: true, data: { id: failed.id } },
  })
  const { start, sample } = await chooseDrawingTarget()

  await startDrawingWithFakeTimers(start)
  await act(() => vi.advanceTimersByTimeAsync(1500))

  expect(sample.getByText('Interrupted')).toBeVisible()
  expect(sample.getByRole('alert')).toHaveTextContent(
    'Detection was interrupted.'
  )
  expect(sample.getByRole('button', { name: 'View details' })).toBeEnabled()
})

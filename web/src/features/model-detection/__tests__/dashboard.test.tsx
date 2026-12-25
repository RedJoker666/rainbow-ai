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
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
    screen.queryByRole('tab', { name: 'Detection dashboard settings' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('tab', { name: 'Drawing prompt bank' })
  ).not.toBeInTheDocument()
  expect(read).not.toHaveBeenCalledWith(
    '/api/option/model-detection',
    expect.anything()
  )
  useAuthStore.getState().auth.setUser({ ...ordinary, role: ROLE.ADMIN })
  await user.click(await screen.findByRole('button', { name: 'Manage' }))
  expect(
    await screen.findByRole('tab', { name: 'Drawing prompt bank' })
  ).toBeVisible()
  await user.click(
    await screen.findByRole('tab', { name: 'Detection dashboard settings' })
  )
  expect(screen.queryByRole('dialog')).toBeNull()
  const panel = await screen.findByRole('tabpanel', {
    name: 'Detection dashboard settings',
  })
  expect(await within(panel).findByText('alpha')).toBeVisible()
  expect(within(panel).getByText('beta')).toBeVisible()
  const retiredRow = within(panel).getByRole('row', { name: /legacy/i })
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
  expect(within(panel).getAllByRole('spinbutton')).toHaveLength(1)
  await user.click(
    within(panel).getByRole('combobox', { name: 'Filter by pricing group' })
  )
  expect(
    screen.queryByRole('option', { name: 'retired' })
  ).not.toBeInTheDocument()
  await user.click(screen.getByRole('option', { name: 'premium' }))
  expect(within(panel).queryByText('alpha')).not.toBeInTheDocument()
  await user.click(
    within(panel).getByRole('checkbox', { name: 'Display premium / beta' })
  )
  await user.click(
    within(panel).getByRole('combobox', { name: 'Filter by pricing group' })
  )
  await user.click(screen.getByRole('option', { name: 'All model groups' }))
  await user.click(
    within(panel).getByRole('checkbox', {
      name: 'Poll model retired / legacy',
    })
  )
  await user.click(within(panel).getByRole('button', { name: 'Save changes' }))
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
    screen.queryByRole('tab', { name: 'Update reference bank' })
  ).not.toBeInTheDocument()

  useAuthStore.getState().auth.setUser({ ...ordinary, role: ROLE.ADMIN })
  await user.click(await screen.findByRole('button', { name: 'Manage' }))
  await user.click(
    await screen.findByRole('tab', { name: 'Update reference bank' })
  )
  const panel = await screen.findByRole('tabpanel', {
    name: 'Update reference bank',
  })
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(refresh).not.toHaveBeenCalled()
  await user.click(
    within(panel).getByRole('button', { name: 'Update reference bank' })
  )
  await waitFor(() =>
    expect(refresh).toHaveBeenCalledWith(
      '/api/option/model-detection/reference/refresh'
    )
  )
  expect(panel).toBeVisible()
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
  const results = await screen.findByRole('article', { name: report.model })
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
  const dialog = await screen.findByRole('article', { name: artwork.model })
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
  ).not.toHaveClass('@4xl:grid-cols-2')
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
    await screen.findByRole('article', { name: artwork.model })
  ).toBeVisible()
  await user.keyboard('{Escape}')
  expect(last).toHaveFocus()
  expect(scroller.scrollLeft).toBe(160)
  const groups = screen.getByRole('navigation', { name: 'Model groups' })
  expect(screen.getByRole('searchbox')).toBeVisible()
  expect(groups).toHaveClass('overflow-x-auto')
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
  expect(screen.getByText(/Matches the target model/)).toBeVisible()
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

it('keeps responsive status-light geometry for sparse and overflowing records', async () => {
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
  expect(oneSlots[0]).toHaveClass('flex-1', 'h-6', 'rounded-[2px]')
  expect(oneSlots[0].className).not.toMatch(/\bgrow\b/)
  expect(oneSlots[0].parentElement).toHaveClass('w-full', 'min-w-[180px]')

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
    expect(box).toHaveClass('w-full', 'min-w-[180px]')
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

it.each([
  { width: 1280, columns: 4 },
  { width: 390, columns: 3 },
])(
  'expands fingerprint reports across the visible columns at $width pixels and simplifies only scored results',
  async ({ width, columns }) => {
    vi.stubGlobal('innerWidth', width)
    const user = userEvent.setup()
    const scored = {
      ...artwork,
      kind: 'fingerprint',
      model: 'test-model',
      result: 'scored',
      has_report: true,
      has_artwork: false,
    }
    const partial = { ...scored, id: failed.id, result: 'partial' }
    const report = {
      group: scored.group,
      model: scored.model,
      reference: 'bank',
      revision: 'rev',
      status: 'scored',
      used: 3,
      evidence_insufficient: false,
      candidates: [
        {
          model: 'other',
          family_name: 'Other',
          display_name: 'Other',
          probability: 0.65,
        },
      ],
    }
    const detail = vi.fn(async () => ({
      data: { success: true, data: { round: scored, snapshot: { report } } },
    }))
    mockDrawingOptions({ id: scored.id, detail }, (path) =>
      path.endsWith('/history')
        ? {
            data: {
              success: true,
              data: { items: [scored, partial], next: '' },
            },
          }
        : undefined
    )
    renderDashboard({ tab: 'fingerprint' })
    const history = within(await screen.findByRole('table'))
    expect(history.getAllByRole('columnheader')).toHaveLength(columns)
    expect(history.getByText('100%')).toBeVisible()
    expect(history.queryByText('Scored')).toBeNull()
    expect(history.getByText('Partial ranking')).toBeVisible()
    expect(detail).not.toHaveBeenCalled()
    const toggle = history.getAllByRole('button', { name: 'Details' })[0]
    toggle.focus()
    await user.keyboard('{Enter}')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(
      await history.findByRole('heading', { name: 'Detection report' })
    ).toBeVisible()
    expect(
      history.getByRole('cell', { name: /Detection report/ })
    ).toHaveAttribute('colspan', String(columns))
    expect(history.getAllByText('65.0%')).toHaveLength(2)
    expect(history.queryByRole('button', { name: /Show all/ })).toBeNull()
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(
      history.queryByRole('heading', { name: 'Detection report' })
    ).toBeNull()
  }
)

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
  const frame = await screen.findByTitle('Drawing thumbnail')
  expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
  expect(frame).toHaveAttribute('inert')
  expect(
    decodeURIComponent(
      frame.getAttribute('src') || frame.getAttribute('srcdoc') || ''
    )
  ).toContain('<h1>SECRET SOURCE</h1>')
  expect(historyCalls()[0][1]?.headers ?? {}).not.toHaveProperty(
    'X-Drawing-Metadata'
  )
  expect(document.body.textContent).not.toContain('SECRET')
  expect(
    historyCalls().filter(([path]) => path.endsWith(`/history/${htmlRound.id}`))
  ).toHaveLength(1)
  await user.unhover(points[0])
  await waitFor(() =>
    expect(screen.queryByTitle('Drawing thumbnail')).not.toBeInTheDocument()
  )

  await user.hover(points[0])
  expect(await screen.findByTitle('Drawing thumbnail')).toBeVisible()
  expect(historyCalls()).toHaveLength(1)
  await user.unhover(points[0])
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
  const selectedAurora = { name: /Aurora.*studio/ }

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
    const preview = within(cards).getByRole('button', selectedAurora)
    const filter = within(groupsNav).getByRole('button', {
      name: new RegExp(group),
    })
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
    expect(within(cards).getByRole('button', selectedAurora)).toBe(preview)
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
    const preview = await screen.findByRole('button', selectedAurora)
    fail(new Error('overview unavailable'))
    const error = await screen.findByRole('alert')
    expect(error).toHaveTextContent('Could not load detection history.')
    expect(screen.getByRole('button', selectedAurora)).toBeVisible()
    await user.click(within(error).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('No detection records')).toBeVisible()
    expect(screen.getByRole('button', selectedAurora)).toBe(preview)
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

  it('retains the selected tile across dashboard tabs without starting its player', async () => {
    const read = renderFeaturedDashboard({})
    const user = userEvent.setup()
    const tile = await screen.findByRole('button', { name: /Harbor/ })
    await user.click(screen.getByRole('tab', { name: 'Drawing detection' }))
    await user.click(screen.getByRole('tab', { name: 'All detections' }))
    expect(screen.getByRole('button', { name: /Harbor/ })).toBe(tile)
    expect(read.mock.calls.some(([path]) => path.endsWith('/content'))).toBe(
      false
    )
  })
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

it('restores a task by id and reads private code by byte offset without resubmitting', async () => {
  const post = vi.spyOn(api, 'post')
  const get = vi.spyOn(api, 'get').mockImplementation(async (path) => {
    let data: unknown = []
    if (path.endsWith(`/tasks/${artwork.id}`)) {
      data = {
        id: artwork.id,
        stage: 'generating',
        model: 'drawing-model',
        group: 'default',
        title: 'Recovery',
        created_at: 1,
        started_at: 2,
        ended_at: 0,
        bytes: 3,
        lines: 1,
        first_output_at: 3000,
        last_output_at: 3000,
      }
    }
    if (path.endsWith('/code')) data = { offset: 0, next: 3, code: '星' }
    if (path.endsWith('/history')) data = { items: [], next: '' }
    return { data: { success: true, data } }
  })
  renderDashboard({ tab: 'drawing', job: artwork.id })
  expect(await screen.findByText('星')).toBeVisible()
  expect(get).toHaveBeenCalledWith(
    expect.stringMatching(/\/code$/),
    expect.objectContaining({ params: { offset: 0 } })
  )
  expect(post).not.toHaveBeenCalled()
})

it('keeps the challenge prompt collapsed and copies or expands the exact input without running detection', async () => {
  const user = userEvent.setup()
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  const prompt = 'Water garden\n\nDraw water\nOne pond\nReturn HTML only.'
  const post = vi.spyOn(api, 'post')
  mockDrawingOptions(undefined, (path) =>
    path.endsWith('/presets')
      ? {
          data: {
            success: true,
            data: [
              {
                id: 'garden',
                version: '2',
                input_version: 'v2',
                title: 'Water garden',
                prompt: 'Draw water',
                request_prompt: prompt,
                checks: ['One pond'],
                category: 'Nature',
              },
            ],
          },
        }
      : undefined
  )
  renderDashboard({ tab: 'drawing' })
  await user.click(await screen.findByRole('button', { name: /Water garden/ }))
  expect(
    await screen.findByRole('heading', {
      level: 3,
      name: 'Prompt sent to the model',
    })
  ).toBeVisible()
  expect(
    screen.queryByText(/Signed-in users can view saved results/)
  ).toBeNull()
  expect(screen.queryByText('Visual review checklist')).toBeNull()
  expect(screen.getByText(/Draw water/)).toBeVisible()
  expect(screen.queryByText('Return HTML only.')).toBeNull()
  const toggle = screen.getByRole('button', { name: 'View full prompt' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await user.click(screen.getByRole('button', { name: 'Copy prompt' }))
  expect(copy).toHaveBeenCalledWith(prompt)
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await user.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText(/Return HTML only/).textContent).toBe(prompt)
  expect(screen.queryByText('Draw water')).toBeNull()
  expect(screen.queryByText('One pond')).toBeNull()
  await user.keyboard('{Enter}')
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await waitFor(() => expect(screen.queryByText(/Return HTML only/)).toBeNull())
  expect(post).not.toHaveBeenCalled()
})

it('rejects comparing different prompt versions before activating either player', async () => {
  const post = vi.spyOn(api, 'post')
  vi.spyOn(api, 'get').mockImplementation(async (path) => ({
    data: {
      success: true,
      data: {
        round: { ...artwork, result: 'html' },
        snapshot: {
          input_version: path.endsWith(artwork.id) ? 'v1' : 'v2',
          reply: '<html>page</html>',
        },
      },
    },
  }))
  renderDashboard({
    tab: 'drawing',
    view: 'compare',
    round: artwork.id,
    compare: failed.id,
  })
  expect(
    await screen.findByText('Choose two works with the same prompt version.')
  ).toBeVisible()
  expect(document.querySelector('iframe')).toBeNull()
  expect(post).not.toHaveBeenCalled()
})
it('denies the direct management view to ordinary users', async () => {
  useAuthStore
    .getState()
    .auth.setUser({ id: 1, username: 'reader', role: ROLE.USER })
  const get = vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: { items: [], next: '', since: 0, until: 1 },
    },
  })
  renderDashboard({ view: 'manage' })
  expect(screen.getByRole('alert')).toHaveTextContent('Unauthorized')
  expect(get.mock.calls.some(([path]) => path.startsWith('/api/option/'))).toBe(
    false
  )
})

it('preserves the analysis window when returning from a work', async () => {
  const metric = { total: 1, successful: 1, timed: 1, seconds: 5 }
  const read = vi.spyOn(api, 'get').mockImplementation(async (path) => {
    let data: unknown = { items: [], groups: [], next: '', since: 0, until: 1 }
    if (path === '/api/user/groups') data = { default: { ratio: 1, desc: '' } }
    if (path.endsWith('/analysis')) {
      data = {
        start: 1,
        until: 10,
        fingerprint: metric,
        drawing: metric,
        trend: [],
        leaders: { ref: 1 },
        exclusions: {},
        included: 1,
      }
    }
    if (path.endsWith('/history')) data = { items: [artwork], next: '' }
    if (path.endsWith(artwork.id)) data = { round: artwork, snapshot: {} }
    return { data: { success: true, data } }
  })
  renderDashboard({ view: 'analysis', group: 'default', model: artwork.model })
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Last 24 hours' }))
  expect(await screen.findByText(/ref · 1/)).toBeVisible()
  expect(read).toHaveBeenCalledWith(
    expect.stringMatching(/analysis$/),
    expect.objectContaining({
      params: { group: 'default', model: artwork.model, window: '24h' },
    })
  )
  await user.click(await screen.findByRole('button', { name: /drawing-model/ }))
  expect(await screen.findByRole('article')).toBeVisible()
  await user.keyboard('{Escape}')
  expect(screen.getByRole('button', { name: 'Last 24 hours' })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
})
it('activates at most one player for identical inputs and never generates when comparing', async () => {
  const post = vi.spyOn(api, 'post')
  vi.spyOn(api, 'get').mockImplementation(async (path) => ({
    data: {
      success: true,
      data: {
        round: {
          ...artwork,
          id: path.endsWith(artwork.id) ? artwork.id : failed.id,
          result: 'html',
        },
        snapshot: { input_version: 'v1', reply: '<html>demo</html>' },
      },
    },
  }))
  renderDashboard({
    view: 'compare',
    tab: 'drawing',
    round: artwork.id,
    compare: failed.id,
  })
  const user = userEvent.setup()
  const choices = await screen.findAllByRole('button', { name: /Preview/ })
  expect(choices).toHaveLength(2)
  await user.click(choices[0])
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
  await user.click(choices[1])
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
  expect(post).not.toHaveBeenCalled()
})
const queuedTask = {
  id: artwork.id,
  stage: 'waiting',
  title: 'Test task',
  model: artwork.model,
  group: 'default',
  created_at: 1,
  started_at: 2,
  ended_at: 0,
  bytes: 0,
  lines: 0,
  first_output_at: 0,
  last_output_at: 0,
}
it('reconnects after a long wait and preserves the job after an unconfirmed stop', async () => {
  const post = vi.spyOn(api, 'post').mockRejectedValue(new Error('offline'))
  let reads = 0
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path.endsWith(artwork.id)) {
      reads++
      if (reads === 1) throw new Error('offline')
      return { data: { success: true, data: queuedTask } }
    }
    return {
      data: {
        success: true,
        data: path.endsWith('/history') ? { items: [], next: '' } : [],
      },
    }
  })
  renderDashboard({ tab: 'drawing', job: artwork.id })
  expect(await screen.findByText('Restoring task connection')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('Waiting for the first output')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Stop detection' }))
  expect(
    await screen.findByText('Stop request unconfirmed. Try again.')
  ).toBeVisible()
  expect(post.mock.calls.map(([path]) => path)).toEqual([
    '/api/user/model-detection/drawing/stop',
  ])
  expect(screen.getByText('Continue in background')).toBeVisible()
})
it('keeps the submission key when retrying a lost acknowledgement', async () => {
  mockDrawingOptions(undefined, (path) =>
    path.endsWith(artwork.id)
      ? { data: { success: true, data: queuedTask } }
      : undefined
  )
  const post = vi
    .spyOn(api, 'post')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ data: { success: true, data: { id: artwork.id } } })
  renderDashboard({ tab: 'drawing', challenge: 'lighthouse' })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('combobox', { name: 'API key' }))
  await user.click(await screen.findByRole('option', { name: /Shared key/ }))
  await waitFor(() =>
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeEnabled()
  )
  await user.click(screen.getByRole('combobox', { name: 'Model' }))
  await user.click(await screen.findByRole('option', { name: 'drawing-model' }))
  const start = screen.getByRole('button', { name: 'Start drawing detection' })
  expect(screen.getByText(/Standard usage charges/)).toBeVisible()
  await user.click(start)
  expect(await screen.findByText('Detection failed')).toBeVisible()
  await user.click(start)
  expect(await screen.findByText('Test task')).toBeVisible()
  const ids = post.mock.calls.map(
    ([, , options]) => options?.headers?.['Idempotency-Key']
  )
  expect(ids[0]).toBeTruthy()
  expect(ids).toEqual([ids[0], ids[0]])
})

it('keeps polling past the old cutoff and opens the completed work without generating again', async () => {
  const post = vi.spyOn(api, 'post')
  let finished = false
  const read = vi.spyOn(api, 'get').mockImplementation(async (path) => {
    let data: unknown = []
    if (path.endsWith('/history')) data = { items: [], next: '' }
    if (path.endsWith(artwork.id)) {
      data = finished
        ? { ...queuedTask, stage: 'completed', ended_at: 705 }
        : queuedTask
    }
    return { data: { success: true, data } }
  })
  const view = renderDashboard({ tab: 'drawing', job: artwork.id })
  expect(await screen.findByText('Waiting for the first output')).toBeVisible()
  vi.useFakeTimers()
  await act(async () => {
    await view.client.refetchQueries({ queryKey: ['drawing-task'] })
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(640000)
  })
  expect(
    read.mock.calls.filter(([path]) => path.includes('/tasks/')).length
  ).toBeGreaterThan(420)
  finished = true
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000)
  })
  vi.useRealTimers()
  expect(
    await screen.findByRole('button', { name: 'View artwork' })
  ).toBeVisible()
  expect(post).not.toHaveBeenCalled()
})

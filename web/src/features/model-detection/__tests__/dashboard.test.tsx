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
import { afterEach, expect, it, vi } from 'vitest'

import zh from '@/i18n/locales/zh.json'
import { api } from '@/lib/http-client'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { DetectionDashboard } from '../dashboard'
import type { DashboardSearch } from '../dashboard-search'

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

function renderDashboard(initial: DashboardSearch = {}) {
  const client = new QueryClient({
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
  return render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>
  )
}

afterEach(() => {
  vi.useRealTimers()
  useAuthStore.getState().auth.setUser(null)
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

it('opens all detections by default and keeps the latest artwork accessible after a failed round', async () => {
  const user = userEvent.setup()
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path.endsWith('/overview')) {
      return {
        data: {
          success: true,
          data: {
            items: [
              {
                group: artwork.group,
                model: artwork.model,
                fingerprint: [],
                drawing: [artwork, failed],
                latest: failed,
                latest_report: null,
                latest_artwork: artwork,
                stats: { fingerprint: 0, drawing: 2, total: 2, failed: 1 },
              },
            ],
            next: '',
            since: artwork.created_at - 86400,
            until: artwork.ended_at,
          },
        },
      }
    }
    if (path.endsWith('/artwork')) {
      return { data: new Blob(['png'], { type: 'image/png' }) }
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
  expect(within(lane).getAllByRole('button')).toHaveLength(2)
  const trigger = screen.getByRole('button', { name: /Latest artwork/ })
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
  const rounds = Array.from({ length: 48 }, (_, index) => ({
    ...artwork,
    id: (index + 1).toString(16).padStart(32, '0'),
    created_at: artwork.created_at + index,
    result: '',
    has_artwork: false,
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
                    fingerprint: [],
                    drawing: rounds,
                    latest: rounds.at(-1),
                    latest_report: null,
                    latest_artwork: null,
                    stats: {
                      fingerprint: 0,
                      drawing: 48,
                      total: 48,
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
                fingerprint: 0,
                drawing: 48,
                total: 48,
                completed: 47,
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
            rankings: [
              {
                id: '4'.repeat(32),
                group: 'default',
                model: 'ranked-model',
                candidate: 'Reference A',
                probability: 0.984,
                used: 3,
                created_at: artwork.created_at,
                latest_execution: 'failed',
                latest_at: artwork.ended_at,
              },
              {
                id: '5'.repeat(32),
                group: 'third',
                model: 'partial-model',
                candidate: 'Reference B',
                probability: null,
                used: 2,
                created_at: artwork.created_at,
              },
            ],
            polling: 'enabled',
            interval_minutes: 15,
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
  expect(buttons).toHaveLength(48)
  const last = buttons[47]
  const scroller = last.parentElement?.parentElement
  expect(scroller).toHaveClass('overflow-x-auto')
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
  expect(
    groups.compareDocumentPosition(lane) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy()
  const allGroups = within(groups).getByRole('button', {
    name: /All model groups/,
  })
  expect(allGroups).toHaveAttribute('aria-pressed', 'true')
  const ranked = screen.getByRole('button', { name: /ranked-model/ })
  expect(ranked).toHaveTextContent('98.4%')
  expect(ranked).toHaveTextContent('Failed')
  expect(
    screen.getByRole('button', { name: /partial-model/ })
  ).toHaveTextContent('Usable samples 2')
  expect(screen.queryByText('Completion rate')).not.toBeInTheDocument()
  expect(
    screen.queryByRole('textbox', { name: 'Filter by group' })
  ).not.toBeInTheDocument()
  expect(screen.getByText('Polling enabled')).toBeVisible()
  await user.click(within(groups).getByRole('button', { name: /other/ }))
  expect(within(groups).getByRole('button', { name: /other/ })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  expect(await screen.findByText('No detection records')).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Open fingerprint detection' })
  ).toBeVisible()
})

it('changes the drawing history scope independently of the selected drawing target', async () => {
  const user = userEvent.setup()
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
  expect(
    await screen.findByRole('button', { name: /drawing-model/ })
  ).toBeVisible()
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

it('uses the current custom title in the picker and the recorded title and check in history detail', async () => {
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
  expect(within(history).getByText('Solar eclipse')).toBeVisible()
  expect(within(history).queryByText(preset.title)).not.toBeInTheDocument()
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

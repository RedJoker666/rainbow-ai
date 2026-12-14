import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { getFreshAuthHeaders } from '@/lib/auth-session'
import { api } from '@/lib/http-client'

import { FingerprintWorkbench } from '..'
import type { DetectionReport, DetectionSample } from '../api'
import { Report } from '../report'
import { SampleCard } from '../sample-card'

const sample: DetectionSample = {
  index: 1,
  state: 'running',
  prompt: 'Return random integers',
  expected: 300,
  parsed: 0,
  minimum: 165,
  used: false,
}
const report: DetectionReport = {
  group: 'default',
  model: 'chat-model',
  reference: '2026-11-29',
  revision: 'f5eab0c409da',
  status: 'partial',
  used: 1,
  evidence_insufficient: true,
  candidates: [
    {
      model: 'reference-a',
      display_name: 'Reference A',
      family_name: 'Family A',
    },
  ],
}

vi.mock('@/lib/auth-session', { spy: true })

const previewResponse = (prefix = 'Preview') => ({
  data: {
    success: true,
    data: {
      preview: prefix,
      challenges: [1, 2, 3].map((index) => ({
        prompt: `${prefix} ${index}`,
        expected_count: 300,
      })),
    },
  },
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('expands and copies the actual prompt, then displays the completed reply and count', async () => {
  const user = userEvent.setup()
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  const view = render(
    <SampleCard index={1} sample={sample} cancelled={false} />
  )
  const card = screen.getByRole('region', { name: 'Sample 1' })
  expect(within(card).getByRole('status')).toHaveTextContent('Sampling')
  const prompt = within(card).getByRole('button', { name: 'Detection prompt' })
  expect(prompt).toHaveAttribute('aria-expanded', 'false')
  expect(within(card).getByText(sample.prompt)).toBeVisible()
  await user.click(prompt)
  expect(prompt).toHaveAttribute('aria-expanded', 'true')
  expect(within(card).getByText(sample.prompt)).toBeVisible()
  await user.click(within(card).getByRole('button', { name: 'Copy prompt' }))
  expect(copy).toHaveBeenCalledWith(sample.prompt)
  view.rerender(
    <SampleCard
      index={1}
      sample={{ ...sample, state: 'returned', reply: '1 2 3', parsed: 3 }}
      cancelled={false}
    />
  )
  expect(within(card).getByText('1 2 3')).toBeVisible()
  expect(within(card).getByText('Parsed 3 / 300 numbers')).toBeVisible()
  expect(
    within(card).getByText(
      'Not scored: at least 165 valid numbers are required.'
    )
  ).toBeVisible()
})

it('follows new reply text within its own scroll area', async () => {
  let emitResize: ResizeObserverCallback | undefined
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        emitResize = callback
      }
      observe(): void {}
      disconnect(): void {}
    }
  )
  const view = render(
    <SampleCard
      index={1}
      sample={{ ...sample, reply: '1, 2' }}
      cancelled={false}
    />
  )
  const reply = screen.getByLabelText('Model reply')
  Object.defineProperties(reply, {
    clientHeight: { value: 100 },
    scrollHeight: { configurable: true, value: 100 },
  })
  const notifyResize = (height: number) => {
    emitResize?.(
      [{ contentRect: new DOMRect(0, 0, 100, height) } as ResizeObserverEntry],
      {} as ResizeObserver
    )
  }
  act(() => notifyResize(100))
  view.rerender(
    <SampleCard
      index={1}
      sample={{ ...sample, reply: '1, 2, 3' }}
      cancelled={false}
    />
  )
  Object.defineProperty(reply, 'scrollHeight', { value: 450 })
  act(() => notifyResize(450))
  await waitFor(() => expect(reply.scrollTop).toBeGreaterThanOrEqual(349))

  // JSDOM does not apply the Tailwind utility or compute scroll geometry.
  reply.style.overflow = 'auto'
  fireEvent.wheel(reply, { deltaY: -100 })
  reply.scrollTop = 30
  view.rerender(
    <SampleCard
      index={1}
      sample={{ ...sample, reply: '1, 2, 3, 4' }}
      cancelled={false}
    />
  )
  Object.defineProperty(reply, 'scrollHeight', { value: 550 })
  await act(async () => {
    notifyResize(550)
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  })
  expect(reply.scrollTop).toBe(30)
})

it('shows indeterminate sampling until the first reply arrives', () => {
  const view = render(
    <SampleCard index={1} sample={sample} cancelled={false} />
  )
  expect(screen.getByRole('progressbar', { name: 'Sampling' })).toBeVisible()
  view.rerender(
    <SampleCard
      index={1}
      sample={{ ...sample, reply: '1, 2' }}
      cancelled={false}
    />
  )
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
})

it('explains when a short completed reply still meets the scoring threshold', () => {
  render(
    <SampleCard
      index={1}
      sample={{
        ...sample,
        state: 'returned',
        reply: '1, 2, 3',
        expected: 304,
        parsed: 303,
        minimum: 168,
        used: true,
      }}
      cancelled={false}
    />
  )
  expect(screen.getByText('Parsed 303 / 304 numbers')).toBeVisible()
  expect(
    screen.getByText(
      'Below the prompt target, but eligible for scoring (minimum 168).'
    )
  ).toBeVisible()
})

it('preserves completed replies when stopping pending cards', () => {
  const view = render(<SampleCard index={1} sample={sample} cancelled />)
  expect(screen.getByRole('status')).toHaveTextContent('Stopped')
  view.rerender(
    <SampleCard
      index={1}
      sample={{ ...sample, state: 'returned', reply: 'saved reply' }}
      cancelled
    />
  )
  expect(screen.getByText('saved reply')).toBeVisible()
  expect(screen.getByRole('status')).toHaveTextContent('Reply received')
})

it.each([
  'partial',
  'scored',
  'not_model',
  'unscorable',
  'scoring_failed',
  'no_samples',
])(
  'shows the %s report with ordered candidates and evidence caveat',
  (status) => {
    render(
      <Report
        report={{
          ...report,
          status,
          candidates: status === 'scoring_failed' ? [] : report.candidates,
        }}
      />
    )
    expect(
      screen.getByRole('region', { name: 'Detection report' })
    ).toBeVisible()
    expect(screen.queryByText('Insufficient evidence')).not.toBeInTheDocument()
    if (status === 'partial') {
      expect(
        screen.getByText('Confidence requires three usable samples.')
      ).toBeVisible()
    }
    expect(
      screen.getByText(
        'The ranking measures reply similarity within the reference bank and cannot verify model identity.'
      )
    ).toBeVisible()
    if (status !== 'scoring_failed') {
      expect(screen.getAllByRole('listitem')[0]).toHaveTextContent(
        'Reference A'
      )
    }
  }
)

it('shows calibrated confidence and expands the reference ranking beyond the first eight candidates', async () => {
  const user = userEvent.setup()
  render(
    <Report
      report={{
        ...report,
        status: 'scored',
        used: 3,
        candidates: Array.from({ length: 9 }, (_, index) => ({
          model: `reference-${index + 1}`,
          display_name: `Reference ${index + 1}`,
          family_name: 'Reference family',
          probability: index === 0 ? 0.994 : 0.00075,
        })),
      }}
    />
  )
  expect(screen.getByRole('heading', { name: 'Reference 1' })).toBeVisible()
  expect(screen.getAllByText('99.4%')).toHaveLength(2)
  const ranking = screen.getByRole('list', { name: 'Reference candidates' })
  expect(within(ranking).getAllByRole('listitem')).toHaveLength(8)
  const showAll = screen.getByRole('button', { name: 'Show all 9 candidates' })
  expect(showAll).toHaveAttribute('aria-expanded', 'false')
  await user.click(showAll)
  expect(within(ranking).getAllByRole('listitem')).toHaveLength(9)
  const collapse = screen.getByRole('button', { name: 'Collapse' })
  expect(collapse).toHaveAttribute('aria-expanded', 'true')
  await user.click(collapse)
  expect(within(ranking).getAllByRole('listitem')).toHaveLength(8)
})

it('loads every key page and clears the model when switching duplicate-name keys', async () => {
  const user = userEvent.setup()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  vi.spyOn(api, 'post').mockResolvedValue(previewResponse())
  const keys = Array.from({ length: 100 }, (_, index) => ({
    id: index + 1,
    name: index === 0 ? 'Shared key' : `Key ${index + 1}`,
    group: 'default',
  }))
  const keyPage = vi
    .spyOn(api, 'get')
    .mockImplementation(async (url, config) => {
      const params = config?.params as
        | { p?: number; token_id?: number }
        | undefined
      if (String(url).endsWith('/keys')) {
        return {
          data: {
            success: true,
            data: {
              items:
                params?.p === 1
                  ? keys
                  : [{ id: 101, name: 'Shared key', group: 'empty' }],
              total: 101,
            },
          },
        }
      }
      if (String(url).endsWith('/key-models')) {
        return {
          data: {
            success: true,
            data: params?.token_id === 1 ? ['chat-model'] : [],
          },
        }
      }
      return { data: { success: true, data: {} } }
    })
  const view = render(
    <QueryClientProvider client={client}>
      <FingerprintWorkbench />
    </QueryClientProvider>
  )
  const keySelect = screen.getByRole('combobox', { name: 'API key' })
  const modelSelect = screen.getByRole('combobox', { name: 'Model' })
  const start = screen.getByRole('button', { name: 'Start detection' })
  await waitFor(() => expect(keySelect).toBeEnabled())
  expect(keyPage).toHaveBeenCalledWith(
    expect.stringContaining('/keys'),
    expect.objectContaining({ params: { p: 2, page_size: 100 } })
  )
  await user.click(keySelect)
  await user.click(screen.getByRole('option', { name: 'Shared key · default' }))
  expect(keySelect).toHaveTextContent('Shared key · default')
  await waitFor(() => expect(modelSelect).toBeEnabled())
  await user.click(modelSelect)
  await user.click(screen.getByRole('option', { name: 'chat-model' }))
  expect(start).toBeEnabled()
  await user.click(keySelect)
  await user.click(screen.getByRole('option', { name: 'Shared key · empty' }))
  expect(keySelect).toHaveTextContent('Shared key · empty')
  expect(start).toBeDisabled()
  expect(modelSelect).not.toHaveTextContent('chat-model')
  expect(
    await screen.findByText(
      'No detectable models are available for this API key.'
    )
  ).toBeVisible()
  expect(modelSelect).toBeDisabled()
  view.unmount()
  client.clear()
})

it('shows the key-load error and keeps detection disabled', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  vi.spyOn(api, 'post').mockResolvedValue(previewResponse())
  vi.spyOn(api, 'get').mockRejectedValue(new Error('request failed'))
  const view = render(
    <QueryClientProvider client={client}>
      <FingerprintWorkbench />
    </QueryClientProvider>
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Could not load detection options.'
  )
  expect(screen.getByRole('button', { name: 'Start detection' })).toBeDisabled()
  view.unmount()
  client.clear()
})

it('shows the empty-key state when the account has no usable keys', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  vi.spyOn(api, 'post').mockResolvedValue(previewResponse())
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { items: [], total: 0 } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <FingerprintWorkbench />
    </QueryClientProvider>
  )
  expect(
    await screen.findByRole('combobox', { name: 'API key' })
  ).toBeDisabled()
  expect(await screen.findByText('No API key yet')).toHaveAttribute(
    'role',
    'status'
  )
  expect(screen.getByRole('button', { name: 'Start detection' })).toBeDisabled()
  view.unmount()
  client.clear()
})

it('streams updates into the indexed card and stops the network request on user action', async () => {
  const user = userEvent.setup()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const preview = vi
    .spyOn(api, 'post')
    .mockResolvedValueOnce(previewResponse())
    .mockResolvedValue(previewResponse('New preview'))
  vi.spyOn(api, 'get').mockImplementation(async (url) => ({
    data: {
      success: true,
      data: String(url).endsWith('/keys')
        ? {
            items: [{ id: 7, name: 'Detection key', group: 'default' }],
            total: 1,
          }
        : ['chat-model'],
    },
  }))
  vi.mocked(getFreshAuthHeaders).mockResolvedValue({
    Authorization: 'Bearer test',
  })
  let stream!: ReadableStreamDefaultController<Uint8Array>
  let abortSignal: AbortSignal | undefined
  let body: unknown
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init: RequestInit) => {
      abortSignal = init.signal as AbortSignal
      body = JSON.parse(String(init.body))
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller
              abortSignal?.addEventListener('abort', () =>
                controller.error(new DOMException('Aborted', 'AbortError'))
              )
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } }
        )
      )
    })
  )
  const view = render(
    <QueryClientProvider client={client}>
      <FingerprintWorkbench />
    </QueryClientProvider>
  )
  expect(screen.getByRole('button', { name: 'Start detection' })).toBeDisabled()
  expect(await screen.findByText('Preview 1')).toBeVisible()
  const settings = screen.getByRole('button', { name: 'Detection settings' })
  expect(settings).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  await user.click(settings)
  expect(settings).toHaveAttribute('aria-expanded', 'true')
  for (const name of [
    'Streaming output',
    'Parallel requests',
    'Relaxed mode',
    'Auto verify',
  ]) {
    expect(screen.getByRole('switch', { name })).toBeChecked()
  }
  await user.click(screen.getByRole('button', { name: 'New prompt set' }))
  expect(await screen.findByText('New preview 1')).toBeVisible()
  expect(preview).toHaveBeenCalledTimes(2)
  const keySelect = screen.getByRole('combobox', { name: 'API key' })
  await user.click(keySelect)
  await user.click(
    screen.getByRole('option', { name: 'Detection key · default' })
  )
  const modelSelect = screen.getByRole('combobox', { name: 'Model' })
  await waitFor(() => expect(modelSelect).toBeEnabled())
  await user.click(modelSelect)
  await user.click(screen.getByRole('option', { name: 'chat-model' }))
  await user.click(screen.getByRole('button', { name: 'Start detection' }))
  await waitFor(() => expect(stream).toBeDefined())
  expect(body).toMatchObject({
    token_id: 7,
    model: 'chat-model',
    preview: 'New preview',
    options: { stream: true, parallel: true, relaxed: true, auto_verify: true },
  })
  act(() =>
    stream.enqueue(
      new TextEncoder().encode(
        `event: sample\ndata: ${JSON.stringify({ ...sample, index: 2, reply: '1 2', parsed: 2 })}\n\n`
      )
    )
  )
  await waitFor(() =>
    expect(
      within(screen.getByRole('region', { name: 'Sample 2' })).getByRole(
        'status'
      )
    ).toHaveTextContent('Sampling')
  )
  expect(
    within(screen.getByRole('region', { name: 'Sample 1' })).getByRole('status')
  ).toHaveTextContent('Awaiting sample')
  expect(screen.getByText('1 2')).toBeVisible()
  expect(screen.getByText('Parsed 2 / 300 numbers')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Stop detection' }))
  await waitFor(() => expect(abortSignal?.aborted).toBe(true))
  await waitFor(() =>
    expect(
      within(screen.getByRole('region', { name: 'Sample 2' })).getByRole(
        'status'
      )
    ).toHaveTextContent('Stopped')
  )
  view.unmount()
  client.clear()
})

it('verifies a completed manual sample and refreshes history', async () => {
  const user = userEvent.setup()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const onHistoryChanged = vi.fn()
  const post = vi.spyOn(api, 'post').mockImplementation(async (url) => {
    if (url.endsWith('/challenges')) return previewResponse()
    if (url.endsWith('/verify')) {
      return { data: { success: true, data: report } }
    }
    throw new Error(url)
  })
  vi.spyOn(api, 'get').mockImplementation(async (url) => ({
    data: {
      success: true,
      data: url.endsWith('/keys')
        ? { items: [{ id: 7, name: 'Detection key', group: 'auto' }], total: 1 }
        : ['chat-model'],
    },
  }))
  vi.mocked(getFreshAuthHeaders).mockResolvedValue({
    Authorization: 'Bearer test',
  })
  const returned = {
    ...sample,
    state: 'returned',
    reply: '1 2 3',
    parsed: 3,
    proof: 'round-proof',
  }
  const fetchRun = vi.fn(
    async () =>
      new Response(
        `event: sample\ndata: ${JSON.stringify(returned)}\n\nevent: complete\ndata: {"id":"bound-round","group":"default"}\n\n`,
        { headers: { 'Content-Type': 'text/event-stream' } }
      )
  )
  vi.stubGlobal('fetch', fetchRun)
  const view = render(
    <QueryClientProvider client={client}>
      <FingerprintWorkbench embedded onHistoryChanged={onHistoryChanged} />
    </QueryClientProvider>
  )
  await screen.findByText('Preview 1')
  await user.click(screen.getByRole('button', { name: 'Detection settings' }))
  await user.click(screen.getByRole('switch', { name: 'Auto verify' }))
  const keySelect = screen.getByRole('combobox', { name: 'API key' })
  await waitFor(() => expect(keySelect).toBeEnabled())
  await user.click(keySelect)
  await user.click(screen.getByRole('option', { name: 'Detection key · auto' }))
  const model = screen.getByRole('combobox', { name: 'Model' })
  await waitFor(() => expect(model).toBeEnabled())
  await user.click(model)
  await user.click(screen.getByRole('option', { name: 'chat-model' }))
  await user.click(screen.getByRole('button', { name: 'Start detection' }))
  await user.click(
    await screen.findByRole('button', { name: 'Verify samples' })
  )
  expect(
    await screen.findByRole('region', { name: 'Detection report' })
  ).toBeVisible()
  expect(post).toHaveBeenCalledWith(
    expect.stringMatching(/\/verify$/),
    {
      group: 'default',
      model: 'chat-model',
      preview: 'Preview',
      relaxed: true,
      evidence: [{ index: 1, proof: 'round-proof', reply: '1 2 3' }],
    },
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  )
  expect(fetchRun).toHaveBeenCalledTimes(1)
  expect(onHistoryChanged).toHaveBeenCalledTimes(2)
  view.unmount()
  client.clear()
})

it('offers resample for a failed sample and invokes the handler', async () => {
  const user = userEvent.setup()
  const onResample = vi.fn()
  render(
    <SampleCard
      index={2}
      sample={{
        ...sample,
        index: 2,
        state: 'failed',
        failure: 'sample_timeout',
      }}
      cancelled={false}
      onResample={onResample}
    />
  )
  await user.click(screen.getByRole('button', { name: 'Resample' }))
  expect(onResample).toHaveBeenCalledTimes(1)
})

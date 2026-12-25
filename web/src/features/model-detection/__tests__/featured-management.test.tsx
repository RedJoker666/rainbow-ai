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
import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/http-client'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { DetectionHistory } from '../detection-history'
import FeaturedManagement from '../featured-management'

const endpoint = '/api/option/model-detection/featured'
const history = '/api/user/model-detection/history'
const manage = 'Manage featured artwork'
const visibility = 'All signed-in users will be able to view this artwork.'
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const round = {
  id: '1'.repeat(32),
  kind: 'drawing',
  group: 'GPT-PRO 企业组',
  model: 'draw-model',
  created_at: 1761111100,
  ended_at: 1761111105,
  execution: 'completed',
  result: 'html',
  has_report: false,
  has_artwork: true,
  feature: { eligible: true },
}
const preview = {
  title: 'Beacon',
  revision: 7,
  version: 'a'.repeat(64),
  model: round.model,
  group: round.group,
  format: 'html',
  content: '<html><body>Public artwork</body></html>',
}
const first = {
  id: 'a'.repeat(32),
  title: 'Beacon',
  model: round.model,
  group: round.group,
  format: 'html',
  published: true,
  can_publish: true,
  has_cover: false,
}
const second = { ...first, id: 'b'.repeat(32), title: 'Waves' }
const hidden = { ...first, id: 'c'.repeat(32), title: 'Bay', published: false }
const gallery = {
  items: [first, second, hidden],
  default_id: first.id,
  revision: 7,
}

function pendingWrite() {
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  return { finish, pending }
}

function signIn(sid: string, admin = true) {
  useAuthStore.getState().auth.setBundle({
    user: { id: 1, username: 'curator', role: admin ? ROLE.ADMIN : ROLE.USER },
    access_token: 'test',
    token_type: 'Bearer',
    access_expires_at: 4_000_000_000,
    session: {
      sid,
      current: true,
      login_method: 'password',
      ip: '',
      user_agent: '',
      created_at: 1,
      last_active_at: 1,
      expires_at: 4_000_000_000,
    },
  })
}

function renderHistory(
  options: {
    admin?: boolean
    kind?: 'drawing' | 'fingerprint'
    items?: object[]
    collection?: () => object
  } = {}
) {
  const admin = options.admin ?? true
  signIn('current', admin)
  const get = vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path === endpoint) {
      return {
        data: { success: true, data: options.collection?.() ?? gallery },
      }
    }
    if (path === history) {
      return {
        data: {
          success: true,
          data: { items: options.items ?? [round], next: '' },
        },
      }
    }
    return {
      data: {
        success: true,
        data: { round, snapshot: { prompt: 'Private prompt' } },
      },
    }
  })
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: true, data: preview } })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const user = userEvent.setup()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  render(
    <QueryClientProvider client={client}>
      <DetectionHistory
        kind={options.kind ?? 'drawing'}
        canViewAll={admin}
        mine={false}
        onMine={vi.fn()}
        preset=''
        onDetail={vi.fn()}
      />
    </QueryClientProvider>
  )
  return { user, get, post, put }
}

afterEach(() => {
  useAuthStore.getState().auth.reset()
  vi.restoreAllMocks()
})

it.each([{ admin: false }, { kind: 'fingerprint' as const }])(
  'hides all management controls and requests for %o',
  async (options) => {
    const { get, post } = renderHistory(options)
    expect(
      await screen.findByRole('button', { name: /draw-model/ })
    ).toBeVisible()
    expect(
      screen.queryByRole('button', { name: manage })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Set as featured' })
    ).not.toBeInTheDocument()
    expect(get.mock.calls.map(([path]) => path)).not.toContain(endpoint)
    expect(post).not.toHaveBeenCalled()
  }
)

it('offers only uncollected eligible drawings and cancels the isolated preview without publishing', async () => {
  const { user, post } = renderHistory({
    items: [
      round,
      { ...round, id: '2'.repeat(32), feature: { eligible: false } },
      {
        ...round,
        id: '3'.repeat(32),
        feature: { eligible: true, featured_id: first.id },
      },
    ],
  })
  expect(await screen.findByText('In collection')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Set as featured' }))
  const dialog = await screen.findByRole('dialog', { name: 'Set as featured' })
  expect(
    await within(dialog).findByRole('textbox', { name: 'Display name' })
  ).toHaveValue(preview.title)
  expect(within(dialog).getByText(visibility)).toBeVisible()
  expect(within(dialog).getByText(round.group)).toBeVisible()
  expect(within(dialog).getByText(round.model)).toBeVisible()
  expect(within(dialog).getByText('Cover')).toBeVisible()
  const frame = dialog.querySelector('iframe')
  expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
  expect(decodeURIComponent(frame?.getAttribute('src') ?? '')).toContain(
    'Public artwork'
  )
  expect(dialog).not.toHaveTextContent('Private prompt')
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
  expect(post.mock.calls.map(([url, body]) => [url, body])).toEqual([
    [`${endpoint}/preview`, { round_id: round.id }],
  ])
})

it('publishes only a validated name and the reviewed version, without resubmitting artwork or metadata', async () => {
  const { user, post } = renderHistory()
  await user.click(
    await screen.findByRole('button', { name: 'Set as featured' })
  )
  const name = await screen.findByRole('textbox', { name: 'Display name' })
  const submit = screen.getByRole('button', { name: 'Publish artwork' })
  for (const value of ['   ', '🌊'.repeat(81)]) {
    fireEvent.change(name, { target: { value } })
    await user.click(submit)
    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'))
    expect(name).toHaveFocus()
    expect(post).toHaveBeenCalledTimes(1)
  }
  const title = '🌊'.repeat(80)
  fireEvent.change(name, { target: { value: ` ${title} ` } })
  await user.click(submit)
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
  expect(post.mock.calls[1].slice(0, 2)).toEqual([
    endpoint,
    { round_id: round.id, title, revision: 7, version: preview.version },
  ])
})

it('disables duplicate submissions and keeps the title draft when publication fails', async () => {
  const { user, post } = renderHistory()
  const success = vi.spyOn(toast, 'success')
  await user.click(
    await screen.findByRole('button', { name: 'Set as featured' })
  )
  const name = await screen.findByRole('textbox', { name: 'Display name' })
  await user.clear(name)
  await user.type(name, 'My draft')
  const { finish, pending } = pendingWrite()
  post.mockImplementationOnce(async () => {
    await pending
    return { data: { success: false, message: 'Invalid parameters' } }
  })
  await user.click(screen.getByRole('button', { name: 'Publish artwork' }))
  try {
    expect(
      await screen.findByRole('button', { name: 'Saving...' })
    ).toBeDisabled()
    expect(name).toBeDisabled()
    await user.keyboard('{Escape}')
  } finally {
    finish()
  }
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Invalid parameters'
  )
  expect(name).toHaveValue('My draft')
  expect(screen.getByRole('button', { name: 'Publish artwork' })).toBeEnabled()
  expect(success).not.toHaveBeenCalled()
})

it('binds a captured cover to the reviewed version and preserves only the name across a conflicting preview reload', async () => {
  const { user, post } = renderHistory()
  await user.click(
    await screen.findByRole('button', { name: 'Set as featured' })
  )
  const name = await screen.findByRole('textbox', { name: 'Display name' })
  await user.type(name, ' at night')
  const frame = screen.getByTitle<HTMLIFrameElement>(
    'Interactive drawing preview'
  )
  const source = decodeURIComponent(frame.src)
  const instance = source.match(/data-instance="([^"]+)"/)?.[1]
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'null',
        source: frame.contentWindow,
        data: {
          type: 'featured-cover',
          instance,
          version: preview.version,
          png,
        },
      })
    )
  })
  const cover = screen.getByRole('img', { name: 'Beacon at night' })
  expect(cover).toHaveAttribute('src', `data:image/png;base64,${png}`)
  const refreshed = {
    ...preview,
    content: '<html>New drawing</html>',
    revision: 9,
    version: 'b'.repeat(64),
  }
  post
    .mockRejectedValueOnce({ response: { status: 409 } })
    .mockResolvedValueOnce({ data: { success: true, data: refreshed } })
  const publish = screen.getByRole('button', { name: 'Publish artwork' })
  await user.click(publish)
  const reload = await screen.findByRole('button', { name: 'Reload' })
  expect(publish).toBeDisabled()
  expect(post.mock.calls[1][1]).toMatchObject({
    version: preview.version,
    cover: png,
  })
  await user.click(reload)
  await waitFor(() => expect(frame).not.toBeInTheDocument())
  expect(cover).not.toBeInTheDocument()
  expect(name).toHaveValue('Beacon at night')
  await user.click(publish)
  await waitFor(() => expect(post).toHaveBeenCalledTimes(4))
  expect(post.mock.calls[3][1]).toEqual({
    round_id: round.id,
    title: 'Beacon at night',
    version: refreshed.version,
    revision: 9,
  })
})

it('shows the GIF with a static cover but leaves storage of its first frame to the server', async () => {
  const { user, post } = renderHistory()
  const gif = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  post.mockResolvedValueOnce({
    data: { success: true, data: { ...preview, format: 'gif', content: gif } },
  })
  const context: Pick<CanvasRenderingContext2D, 'drawImage'> = {
    drawImage: vi.fn(),
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as CanvasRenderingContext2D
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    `data:image/png;base64,${png}`
  )
  await user.click(
    await screen.findByRole('button', { name: 'Set as featured' })
  )
  const cover = await screen.findByRole('img', { name: preview.title })
  fireEvent.load(cover)
  expect(cover).toHaveAttribute('src', `data:image/png;base64,${png}`)
  expect(
    screen.getByRole('img', { name: 'Detection artwork' })
  ).toHaveAttribute('src', `data:image/gif;base64,${gif}`)
  await user.click(screen.getByRole('button', { name: 'Publish artwork' }))
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
  expect(post.mock.calls[1][1]).not.toHaveProperty('cover')
})

it('removes the preview and all editing controls when the publish request reports lost access', async () => {
  const { user, post } = renderHistory()
  await user.click(
    await screen.findByRole('button', { name: 'Set as featured' })
  )
  const frame = await screen.findByTitle('Interactive drawing preview')
  post.mockRejectedValueOnce({
    response: { status: 403, data: { message: 'Permission denied' } },
  })
  await user.click(screen.getByRole('button', { name: 'Publish artwork' }))
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent('Permission denied')
  )
  expect(frame).not.toBeInTheDocument()
  expect(
    screen.queryByRole('textbox', { name: 'Display name' })
  ).not.toBeInTheDocument()
})

it('drops the preview and rechecks row eligibility when the administrator session changes', async () => {
  const items = [round]
  const { user } = renderHistory({ items })
  await user.click(
    await screen.findByRole('button', { name: 'Set as featured' })
  )
  const name = await screen.findByRole('textbox', { name: 'Display name' })
  await user.type(name, ' draft')
  items.length = 0
  act(() => signIn('other'))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(name).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Set as featured' })
  ).not.toBeInTheDocument()
  expect(await screen.findByText('No detection records')).toBeVisible()
})

it('allows retrying a failed management read and shows an empty state without editable rows', async () => {
  const { user, get } = renderHistory({
    items: [],
    collection: () => ({ revision: 1, items: [], default_id: '' }),
  })
  await screen.findByText('No detection records')
  get.mockResolvedValueOnce({
    data: { success: false, message: 'Gallery unavailable' },
  })
  await user.click(screen.getByRole('button', { name: manage }))
  const failure = await screen.findByRole('alert')
  expect(failure).toHaveTextContent('Gallery unavailable')
  await user.click(within(failure).getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('No data')).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Save changes' })
  ).not.toBeInTheDocument()
})

it('reorders with the keyboard and saves the full published order with an independent default', async () => {
  const { user, put } = renderHistory({ items: [] })
  await user.click(screen.getByRole('button', { name: manage }))
  const list = await screen.findByRole('list', { name: 'Published' })
  const handle = within(list).getByRole('button', {
    name: 'Drag Beacon to reorder',
  })
  expect(
    within(list).getByRole('button', { name: 'Move Beacon up' })
  ).toBeDisabled()
  handle.focus()
  await user.keyboard('{ArrowUp}{ArrowDown}{ArrowDown}')
  const rows = within(list).getAllByRole('listitem')
  expect(rows).toHaveLength(2)
  expect(rows[0]).toHaveTextContent(second.title)
  expect(rows[1]).toHaveTextContent('Default')
  expect(handle).toHaveFocus()
  await user.click(
    within(rows[0]).getByRole('button', { name: 'Set as default' })
  )
  expect(
    within(rows[0]).getByRole('button', { name: 'Default' })
  ).toHaveAttribute('aria-pressed', 'true')
  expect(within(rows[1]).getByRole('button', { name: 'Rename' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
  expect(put.mock.calls[0].slice(0, 2)).toEqual([
    `${endpoint}/layout`,
    { ids: [second.id, first.id], default_id: second.id, revision: 7 },
  ])
})

it('keeps the conflicted order until an explicit reload brings in the newer list and revision', async () => {
  let snapshot = gallery
  const { user, put } = renderHistory({ items: [], collection: () => snapshot })
  put.mockRejectedValueOnce({ response: { status: 409 } })
  await user.click(screen.getByRole('button', { name: manage }))
  await user.click(
    await screen.findByRole('button', { name: 'Move Beacon down' })
  )
  await user.click(screen.getByRole('button', { name: 'Save changes' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'This gallery has changed.'
  )
  const published = screen.getByRole('list', { name: 'Published' })
  expect(within(published).getAllByRole('listitem')[0]).toHaveTextContent(
    second.title
  )
  expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  snapshot = {
    ...gallery,
    items: [{ ...first, title: 'Lighthouse' }, second],
    revision: 9,
  }
  await user.click(screen.getByRole('button', { name: 'Reload' }))
  await user.click(
    await screen.findByRole('button', { name: 'Move Lighthouse down' })
  )
  await user.click(screen.getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
  expect(put.mock.calls[1][1]).toEqual({
    ids: [second.id, first.id],
    default_id: first.id,
    revision: 9,
  })
})

it('unlocks item actions without requiring a save after reverting the draft to the original layout', async () => {
  const { user, put } = renderHistory({ items: [] })
  await user.click(screen.getByRole('button', { name: manage }))
  await user.click(
    await screen.findByRole('button', { name: 'Move Beacon down' })
  )
  await user.click(screen.getByRole('button', { name: 'Move Beacon up' }))
  expect(
    screen.queryByRole('button', { name: 'Save changes' })
  ).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Republish' })).toBeEnabled()
  expect(put).not.toHaveBeenCalled()
})

it('edits featured names and confirms visibility in the management page', async () => {
  signIn('admin')
  const user = userEvent.setup()
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: gallery },
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FeaturedManagement />
    </QueryClientProvider>
  )
  const hiddenItems = await screen.findByRole('list', { name: 'Unpublished' })
  await user.click(within(hiddenItems).getByRole('button', { name: 'Rename' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('textbox', { name: 'Display name' })).toHaveValue(
    'Bay'
  )
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  await user.click(screen.getByRole('button', { name: 'Remove Beacon' }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(screen.getByRole('button', { name: 'Unpublish' })).toBeVisible()
})

it('renames a retained copy without reloading its expired history or changing its publication state', async () => {
  const { user, get, put } = renderHistory({ items: [] })
  await user.click(screen.getByRole('button', { name: manage }))
  const hiddenItems = await screen.findByRole('list', { name: 'Unpublished' })
  await user.click(within(hiddenItems).getByRole('button', { name: 'Rename' }))
  const name = await screen.findByRole('textbox', { name: 'Display name' })
  expect(name).toHaveValue(hidden.title)
  await user.clear(name)
  await user.type(name, '  Dusk  {Enter}')
  await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
  expect(put.mock.calls[0].slice(0, 2)).toEqual([
    `${endpoint}/${hidden.id}`,
    { revision: 7, title: 'Dusk' },
  ])
  expect(
    get.mock.calls.every(([url]) => url === endpoint || url === history)
  ).toBe(true)
})

it('confirms unpublishing and reflects the server-selected default before republishing a retained copy', async () => {
  let snapshot = gallery
  const { user, put, post } = renderHistory({
    items: [],
    collection: () => snapshot,
  })
  await user.click(screen.getByRole('button', { name: manage }))
  await user.click(await screen.findByRole('button', { name: 'Remove Beacon' }))
  const confirmation = await screen.findByRole('alertdialog', {
    name: 'Unpublish',
  })
  expect(confirmation).toHaveTextContent('Beacon')
  expect(put).not.toHaveBeenCalled()
  snapshot = {
    items: [
      second,
      { ...first, published: false },
      { ...hidden, can_publish: false },
    ],
    default_id: second.id,
    revision: 8,
  }
  await user.click(
    within(confirmation).getByRole('button', { name: 'Unpublish' })
  )
  await waitFor(() => expect(confirmation).not.toBeInTheDocument())
  const published = await screen.findByRole('list', { name: 'Published' })
  await waitFor(() =>
    expect(within(published).getByRole('listitem')).toHaveTextContent(
      second.title
    )
  )
  expect(published).toHaveTextContent('Default')
  const unpublished = screen.getByRole('list', { name: 'Unpublished' })
  const [retained, restricted] = within(unpublished).getAllByRole('listitem')
  expect(
    within(restricted).getByRole('button', { name: 'Republish' })
  ).toBeDisabled()
  await user.click(within(retained).getByRole('button', { name: 'Republish' }))
  const republish = await screen.findByRole('alertdialog', {
    name: 'Republish',
  })
  expect(republish).toHaveTextContent(visibility)
  await user.click(within(republish).getByRole('button', { name: 'Republish' }))
  await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
  expect(put.mock.calls.map(([url, body]) => [url, body])).toEqual([
    [`${endpoint}/${first.id}`, { revision: 7, published: false }],
    [`${endpoint}/${first.id}`, { revision: 8, published: true }],
  ])
  expect(post).not.toHaveBeenCalled()
})

it('locks the confirmation until the last published artwork is withdrawn and leaves no default', async () => {
  let snapshot = { ...gallery, items: [first] }
  const { user, put } = renderHistory({ items: [], collection: () => snapshot })
  const { finish, pending } = pendingWrite()
  put.mockImplementationOnce(async () => {
    await pending
    snapshot = {
      revision: 8,
      default_id: '',
      items: [{ ...first, published: false }],
    }
    return { data: { success: true } }
  })
  await user.click(screen.getByRole('button', { name: manage }))
  await user.click(await screen.findByRole('button', { name: 'Remove Beacon' }))
  const confirmation = await screen.findByRole('alertdialog')
  const unpublish = within(confirmation).getByRole('button', {
    name: 'Unpublish',
  })
  await user.click(unpublish)
  try {
    await waitFor(() => expect(unpublish).toBeDisabled())
    expect(
      within(confirmation).getByRole('button', { name: 'Cancel' })
    ).toBeDisabled()
  } finally {
    finish()
  }
  expect(await screen.findByRole('button', { name: 'Republish' })).toBeEnabled()
  expect(
    screen.queryByRole('list', { name: 'Published' })
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Default' })
  ).not.toBeInTheDocument()
})

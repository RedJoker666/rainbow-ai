import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/http-client'

import { DrawingPresetSettings } from '../drawing-preset-settings'

const endpoint = '/api/option/model-detection/drawing/presets'
const existingPreset = {
  id: 'flamingo-bike',
  version: '2',
  title: 'Flamingos on a tandem bicycle',
  prompt: 'Draw two flamingos',
  checks: ['flamingo_pair'],
  enabled: true,
}

function renderSettings() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <DrawingPresetSettings />
    </QueryClientProvider>
  )
}

afterEach(() => vi.restoreAllMocks())

it('saves only editable preset fields when an administrator adds a drawing prompt', async () => {
  const user = userEvent.setup()
  const editable = {
    title: 'Ring',
    prompt: 'Draw one animated ring',
    checks: ['Ring rotates', 'Ring stays centered'],
    enabled: true,
  }
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { presets: [existingPreset] } },
  })
  const put = vi.spyOn(api, 'put').mockResolvedValue({
    data: {
      success: true,
      data: {
        presets: [existingPreset, { ...editable, id: 'ring', version: '3' }],
      },
    },
  })
  renderSettings()
  await user.click(screen.getByRole('button', { name: 'Drawing prompt bank' }))
  const dialog = await screen.findByRole('dialog', {
    name: 'Drawing prompt bank',
  })
  await user.click(
    await within(dialog).findByRole('button', { name: 'Add drawing prompt' })
  )
  const draft = within(dialog).getByRole('group', { name: 'Drawing prompt 2' })
  fireEvent.change(
    within(draft).getByRole('textbox', { name: 'Prompt title' }),
    {
      target: { value: editable.title },
    }
  )
  fireEvent.change(within(draft).getByRole('textbox', { name: 'Prompt' }), {
    target: { value: editable.prompt },
  })
  fireEvent.change(
    within(draft).getByRole('textbox', { name: 'Visual checks' }),
    {
      target: { value: editable.checks.join('\n') },
    }
  )
  await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
  expect(put).toHaveBeenCalledWith(endpoint, {
    presets: [
      {
        id: existingPreset.id,
        title: existingPreset.title,
        prompt: existingPreset.prompt,
        checks: existingPreset.checks,
        enabled: true,
      },
      editable,
    ],
  })
  await waitFor(() => expect(dialog).not.toBeInTheDocument())
})

it('keeps the edited prompt and open dialog when saving fails', async () => {
  const user = userEvent.setup()
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { presets: [existingPreset] } },
  })
  vi.spyOn(api, 'put').mockResolvedValue({
    data: { success: false, message: 'Invalid parameters' },
  })
  renderSettings()
  await user.click(screen.getByRole('button', { name: 'Drawing prompt bank' }))
  const dialog = await screen.findByRole('dialog', {
    name: 'Drawing prompt bank',
  })
  const prompt = await within(dialog).findByRole('textbox', { name: 'Prompt' })
  fireEvent.change(prompt, {
    target: { value: 'Draw two flamingos at sunset' },
  })
  await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(
    'Invalid parameters'
  )
  expect(prompt).toHaveValue('Draw two flamingos at sunset')
  expect(
    within(dialog).getByRole('button', { name: 'Save changes' })
  ).toBeEnabled()
})

it('offers a retry instead of an editable empty bank after the initial load fails', async () => {
  const user = userEvent.setup()
  vi.spyOn(api, 'get')
    .mockResolvedValueOnce({ data: { success: false } })
    .mockResolvedValueOnce({
      data: { success: true, data: { presets: [existingPreset] } },
    })
  renderSettings()
  await user.click(screen.getByRole('button', { name: 'Drawing prompt bank' }))
  const dialog = await screen.findByRole('dialog', {
    name: 'Drawing prompt bank',
  })
  const error = await within(dialog).findByRole('alert')
  expect(
    within(dialog).queryByRole('button', { name: 'Save changes' })
  ).not.toBeInTheDocument()
  await user.click(within(error).getByRole('button', { name: 'Retry' }))
  expect(
    await within(dialog).findByRole('textbox', { name: 'Prompt title' })
  ).toHaveValue(existingPreset.title)
})

it('flags an empty title instead of sending an invalid draft', async () => {
  const user = userEvent.setup()
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { presets: [existingPreset] } },
  })
  const put = vi.spyOn(api, 'put')
  renderSettings()
  await user.click(screen.getByRole('button', { name: 'Drawing prompt bank' }))
  const dialog = await screen.findByRole('dialog', {
    name: 'Drawing prompt bank',
  })
  const title = await within(dialog).findByRole('textbox', {
    name: 'Prompt title',
  })
  await user.clear(title)
  await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
  expect(await within(dialog).findByText('Required')).toBeVisible()
  expect(title).toHaveAttribute('aria-invalid', 'true')
  expect(title).toHaveFocus()
  expect(put).not.toHaveBeenCalled()
})

it('toggling a preset preserves its existing visual check entries', async () => {
  const user = userEvent.setup()
  const preset = {
    ...existingPreset,
    checks: ['Both birds visible\nthroughout'],
  }
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { presets: [preset] } },
  })
  const put = vi.spyOn(api, 'put').mockResolvedValue({
    data: { success: true, data: { presets: [{ ...preset, enabled: false }] } },
  })
  renderSettings()
  await user.click(screen.getByRole('button', { name: 'Drawing prompt bank' }))
  const dialog = await screen.findByRole('dialog', {
    name: 'Drawing prompt bank',
  })
  const enabled = await within(dialog).findByRole('switch', { name: 'Enabled' })
  await user.click(enabled)
  expect(enabled).not.toBeChecked()
  await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
  expect(put).toHaveBeenCalledWith(endpoint, {
    presets: [
      {
        id: preset.id,
        title: preset.title,
        prompt: preset.prompt,
        checks: preset.checks,
        enabled: false,
      },
    ],
  })
})

it('waits for the latest bank before allowing edits after reopening', async () => {
  const user = userEvent.setup()
  const newTitle = 'Flamingos by the lake'
  let finishRead: () => void = () => {}
  const pending = new Promise<void>((resolve) => {
    finishRead = resolve
  })
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValueOnce({
      data: { success: true, data: { presets: [existingPreset] } },
    })
    .mockImplementationOnce(async () => {
      await pending
      return {
        data: {
          success: true,
          data: { presets: [{ ...existingPreset, title: newTitle }] },
        },
      }
    })
  renderSettings()
  const trigger = screen.getByRole('button', { name: 'Drawing prompt bank' })
  await user.click(trigger)
  const first = await screen.findByRole('dialog', {
    name: 'Drawing prompt bank',
  })
  expect(
    await within(first).findByRole('textbox', { name: 'Prompt title' })
  ).toHaveValue(existingPreset.title)
  await user.keyboard('{Escape}')
  await waitFor(() => expect(first).not.toBeInTheDocument())
  await user.click(trigger)
  const second = await screen.findByRole('dialog', {
    name: 'Drawing prompt bank',
  })
  try {
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    expect(
      within(second).queryByRole('button', { name: 'Save changes' })
    ).not.toBeInTheDocument()
  } finally {
    finishRead()
  }
  expect(
    await within(second).findByRole('textbox', { name: 'Prompt title' })
  ).toHaveValue(newTitle)
})

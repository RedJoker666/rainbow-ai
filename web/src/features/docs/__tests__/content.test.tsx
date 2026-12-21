/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen, within } from '@testing-library/react'
import { it, expect } from 'vitest'

import signInScreenshot from '../assets/rainbow-sign-in.webp'
import { AgentSetup } from '../components/AgentSetup'
import { ProtocolReference } from '../components/ProtocolReference'
import { QuickStart } from '../components/QuickStart'
import { ScreenshotSlot } from '../components/ScreenshotSlot'

it('orders wallet redemption before key creation and ends with checking actual usage', async () => {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <QuickStart showRegistration />,
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  render(<RouterProvider router={router} />)

  const steps = (await screen.findAllByRole('listitem')).filter((step) =>
    within(step).queryByRole('heading', { level: 3 })
  )
  expect(
    steps.map(
      (step) => within(step).getByRole('heading', { level: 3 }).textContent
    )
  ).toEqual([
    'Sign up or sign in',
    'Redeem wallet credits',
    'Create API Key',
    'Connect an Agent',
    'Check usage logs',
  ])
  expect(
    within(steps[1]).getByRole('link', { name: 'Wallet' })
  ).toHaveAttribute('href', '/wallet')
  expect(
    within(steps[1]).getByText(/1:1.*CNY 10.*USD 10 in API usage credits/)
  ).toBeVisible()
  expect(
    within(steps[2]).getByRole('link', { name: 'API Keys' })
  ).toHaveAttribute('href', '/keys')
  expect(within(steps[4]).getByText(/send a test message/i)).toBeVisible()
  expect(
    within(steps[4]).getByRole('link', { name: 'Usage Logs' })
  ).toHaveAttribute('href', '/usage-logs/common')
  const usageScreenshot = within(steps[4]).getByRole('img', {
    name: 'Usage Logs — Example',
  })
  expect(usageScreenshot).toHaveAttribute('width', '1296')
  expect(usageScreenshot).toHaveAttribute('height', '810')
  const agentStep = within(steps[3])
  expect(agentStep.queryByRole('link')).not.toBeInTheDocument()
  expect(
    agentStep.getAllByRole('img').map((image) => image.getAttribute('alt'))
  ).toEqual([
    'Magpie provider form: protocol, Base URL, key, and model',
    'Magpie Agents: model selection',
  ])
  expect(
    agentStep.getByText(/automatically without signing in again/i)
  ).toBeVisible()
  expect(
    within(steps[0]).getByRole('img', { name: 'Sign-in page' })
  ).toHaveAttribute('src', signInScreenshot)
  const keySteps = within(steps[2]).getAllByRole('listitem')
  expect(
    keySteps.map((step) => within(step).getByRole('heading').textContent)
  ).toEqual(['Create API Key', 'Copy API URL', 'Copy Key'])
  for (const image of [
    within(steps[1]).getByRole('img'),
    ...keySteps.map((step) => within(step).getByRole('img')),
  ]) {
    expect(image).toHaveAttribute('width', '1296')
    expect(image).toHaveAttribute('height', '810')
  }
})

it.each([
  {
    title: 'Codex / GPT',
    baseUrl: 'https://api.rainbowai.one/v1',
    paths: ['/v1/responses'],
  },
  {
    title: 'Claude Code / Claude',
    baseUrl: 'https://api.rainbowai.one',
    paths: ['/v1/messages'],
  },
  {
    title: 'Grok',
    baseUrl: 'https://api.rainbowai.one/v1',
    paths: ['/v1/chat/completions', '/v1/responses'],
  },
  {
    title: 'DeepSeek / GLM / Kimi / Qwen',
    baseUrl: 'https://api.rainbowai.one/v1',
    paths: ['/v1/chat/completions'],
  },
])(
  'shows the RainbowAI Base URL and full request URLs for $title',
  ({ title, baseUrl, paths }) => {
    render(<ProtocolReference />)

    const card = within(screen.getByRole('article', { name: title }))
    expect(card.getByText('Base URL')).toBeVisible()
    expect(card.getByText(baseUrl)).toBeVisible()
    for (const path of paths) {
      expect(card.getByText(`POST ${path}`)).toBeVisible()
      expect(card.getByText(`https://api.rainbowai.one${path}`)).toBeVisible()
    }
  }
)

it.each([
  ['codex', 'Codex', 'https://api.rainbowai.one/v1'],
  ['claude-code', 'Claude', 'https://api.rainbowai.one'],
] as const)(
  'shows both %s provider setup paths and the client-specific Base URL',
  (agent, application, baseUrl) => {
    render(<AgentSetup agent={agent} />)

    expect(
      screen.getByRole('heading', { level: 3, name: 'Magpie' })
    ).toBeVisible()
    expect(
      screen.getByRole('heading', { level: 3, name: 'CC Switch' })
    ).toBeVisible()
    expect(screen.getByText(baseUrl)).toBeVisible()
    expect(
      screen.getByText(`Choose ${application}`, { exact: false })
    ).toBeVisible()
    for (const tool of ['Magpie', 'CC Switch']) {
      const section = screen.getByRole('region', { name: tool })
      const steps = within(section).getAllByRole('listitem')
      expect(steps).toHaveLength(2)
      expect(steps[0]).toHaveTextContent('Add Provider')
      expect(steps[1]).toHaveTextContent('Select Model')
      expect(steps[1]).toHaveTextContent(tool)
    }
    expect(
      screen.getByText(/start a new session and send a test message/i)
    ).toBeVisible()
    expect(screen.getAllByRole('figure')).toHaveLength(4)
    const magpie = within(screen.getByRole('region', { name: 'Magpie' }))
    if (agent === 'codex') {
      const steps = magpie.getAllByRole('listitem')
      expect(
        within(steps[0]).getByRole('img', {
          name: 'Magpie provider form: protocol, Base URL, key, and model',
        })
      ).toBeVisible()
      expect(
        within(steps[1]).getByRole('img', {
          name: 'Magpie Agents: model selection',
        })
      ).toBeVisible()
      expect(steps[1]).toHaveTextContent(
        /automatically without signing in again/i
      )
    } else {
      expect(magpie.queryByRole('img')).not.toBeInTheDocument()
    }
    expect(
      within(screen.getByRole('region', { name: 'CC Switch' })).queryByRole(
        'img'
      )
    ).not.toBeInTheDocument()
  }
)

it('gives a custom Agent a direct setup example without embedding credentials', () => {
  const { container } = render(<AgentSetup agent='custom' />)

  expect(container.querySelector('pre code')).toHaveTextContent(
    'BASE_URL = "https://api.rainbowai.one/v1"'
  )
  expect(container.querySelector('pre code')).toHaveTextContent(
    'MODEL_ID = "your-model-id"'
  )
  expect(container.querySelector('pre code')).toHaveTextContent(
    'PROTOCOL = "responses"'
  )
  expect(container.querySelector('pre code')).toHaveTextContent(
    'API_KEY = env("RAINBOW_API_KEY")'
  )
  expect(
    screen.queryByRole('heading', { name: /Magpie|CC Switch/ })
  ).not.toBeInTheDocument()
})

it('keeps the caption when a screenshot is absent and shows alt text when an asset is supplied', () => {
  const { rerender, container } = render(
    <ScreenshotSlot id='redeem-guide' caption='Wallet redemption form' />
  )
  expect(screen.getByText('Wallet redemption form')).toBeVisible()
  expect(container.querySelector('img')).not.toBeInTheDocument()

  rerender(
    <ScreenshotSlot
      id='redeem-guide'
      caption='Wallet redemption form'
      image={{
        src: '/test-wallet.png',
        alt: 'Blank code field next to Redeem',
      }}
    />
  )
  expect(
    screen.getByRole('img', { name: 'Blank code field next to Redeem' })
  ).toHaveAttribute('src', '/test-wallet.png')
  expect(screen.getByText('Wallet redemption form')).toBeVisible()
})

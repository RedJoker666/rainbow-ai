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
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest'

import { ThemeProvider } from '@/context/theme-provider'
import * as authApi from '@/features/auth/api'
import type { SystemStatus } from '@/features/auth/types'
import { DEFAULT_LOGO } from '@/lib/constants'
import { MODEL_PROVIDERS } from '@/lib/model-provider'
import { THEME_STORAGE_KEYS } from '@/lib/theme-storage'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { SignIn } from '../index'

const authState = vi.hoisted(() => ({
  status: null as SystemStatus | null,
  scene: undefined as 'rainbow' | 'planet' | undefined,
}))

const turnstileRender = vi.fn(
  (element: HTMLElement, _options: Record<string, unknown>) => {
    element.setAttribute('role', 'group')
    element.setAttribute('aria-label', 'Cloudflare challenge')
  }
)

vi.mock('@tanstack/react-router', () => ({
  Link: (props: { to: string; children: ReactNode; className?: string }) => (
    <a href={props.to} className={props.className}>
      {props.children}
    </a>
  ),
  useSearch: () => ({ redirect: undefined, scene: authState.scene }),
}))

vi.mock('@/features/auth/components/terms-footer', () => ({
  TermsFooter: () => null,
}))

vi.mock('@/features/auth/hooks/use-auth-redirect', () => ({
  useAuthRedirect: () => ({
    handleLoginResult: vi.fn().mockResolvedValue(true),
  }),
}))

vi.mock('@/hooks/use-status', () => ({
  useStatus: () => ({ status: authState.status }),
}))

function renderSignIn(status: SystemStatus = authState.status ?? {}) {
  authState.status = status
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeProvider>
        <SignIn />
      </ThemeProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  useSystemConfigStore.setState({ loading: false })
  authState.status = {
    register_enabled: true,
    turnstile_check: true,
    turnstile_site_key: 'public-site-key',
    github_oauth: true,
    github_client_id: 'public-client-id',
  }
  window.turnstile = { render: turnstileRender }
})

afterEach(() => {
  cleanup()
  useSystemConfigStore.setState(useSystemConfigStore.getInitialState())
  localStorage.removeItem('system-config-storage')
  localStorage.removeItem(THEME_STORAGE_KEYS.mode)
  document.documentElement.classList.remove('light', 'dark')
  delete window.turnstile
  authState.status = null
  authState.scene = undefined
  vi.restoreAllMocks()
})

it('uses the saved theme and switches to light mode without clearing the form', async () => {
  localStorage.setItem(THEME_STORAGE_KEYS.mode, 'dark')
  const user = userEvent.setup()
  renderSignIn({})

  const username = screen.getByRole('textbox', { name: 'Username or Email' })
  expect(username.closest('.dark')).toBe(document.documentElement)
  await user.type(username, 'alice')
  await user.click(screen.getByRole('button', { name: 'Toggle theme' }))
  await user.click(screen.getByRole('menuitem', { name: 'Light' }))

  expect(document.documentElement).toHaveClass('light')
  expect(username.closest('.dark')).toBeNull()
  expect(username).toHaveValue('alice')
  expect(localStorage.getItem(THEME_STORAGE_KEYS.mode)).toBe('light')
})

it('keeps the full rainbow scene when switching from night to daylight', async () => {
  const stylesDirectory = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../styles'
  )
  const style = document.createElement('style')
  style.textContent = ['sign-in.css', 'sign-in-rainbow.css']
    .map((file) => readFileSync(resolve(stylesDirectory, file), 'utf8'))
    .join('\n')
  document.head.append(style)

  try {
    localStorage.setItem(THEME_STORAGE_KEYS.mode, 'dark')
    const user = userEvent.setup()
    const { container } = renderSignIn({})
    const scene = container.querySelector('.rainbow-scene')
    const artwork = scene?.querySelector('.rainbow-art')
    assert(scene && artwork, 'Expected the rainbow artwork')
    const { width, top, translate, backgroundImage } = getComputedStyle(artwork)
    const { overflow } = getComputedStyle(scene)

    await user.click(screen.getByRole('button', { name: 'Toggle theme' }))
    await user.click(screen.getByRole('menuitem', { name: 'Light' }))

    const dayCanvas = getComputedStyle(artwork)
    const dayScene = getComputedStyle(scene)
    expect(document.documentElement).toHaveClass('light')
    expect(backgroundImage).toContain('rainbow-lake.webp')
    expect(dayCanvas.backgroundImage).toContain('rainbow-lake-day.webp')
    expect(Number.parseFloat(width)).toBeGreaterThan(100)
    expect(dayCanvas.width).toBe(width)
    expect(dayCanvas.top).toBe(top)
    expect(dayCanvas.translate).toBe(translate)
    expect(dayScene.overflow).toBe(overflow)
  } finally {
    style.remove()
  }
})

it('places credentials, registration, Turnstile, and alternative sign-in in order', async () => {
  renderSignIn()

  const username = screen.getByRole('textbox', { name: 'Username or Email' })
  const password = screen.getByPlaceholderText('Enter password')
  const signIn = screen.getByRole('button', { name: 'Sign in' })
  const signUp = screen.getByRole('link', { name: 'Sign up' })
  const cloudflare = await screen.findByRole('group', {
    name: 'Cloudflare challenge',
  })
  const alternativeLogin = screen.getByText('Or continue with')
  const github = screen.getByRole('button', { name: /Continue with GitHub/ })
  const orderedElements = [
    username,
    password,
    signIn,
    signUp,
    cloudflare,
    alternativeLogin,
    github,
  ]

  expect(signUp).toHaveAttribute('href', '/sign-up')
  expect(
    orderedElements.every(
      (element, index) =>
        index === orderedElements.length - 1 ||
        Boolean(
          element.compareDocumentPosition(orderedElements[index + 1]) &
          Node.DOCUMENT_POSITION_FOLLOWING
        )
    )
  ).toBe(true)
  expect(turnstileRender).toHaveBeenCalledWith(
    expect.any(HTMLElement),
    expect.objectContaining({ size: 'flexible' })
  )
  expect(turnstileRender.mock.calls.at(-1)?.[0]).toHaveClass('w-full')
})

it.each([
  {
    name: 'registration disabled',
    status: { register_enabled: false },
  },
  {
    name: 'self-use mode enabled',
    status: { self_use_mode_enabled: true },
  },
])('omits the registration prompt when $name', ({ status }) => {
  renderSignIn(status)

  expect(
    screen.queryByRole('link', { name: 'Sign up' })
  ).not.toBeInTheDocument()
  expect(
    screen.getByRole('textbox', { name: 'Username or Email' })
  ).toBeVisible()
})

it('keeps registration and alternative sign-in available when password login is disabled', () => {
  renderSignIn({
    register_enabled: true,
    password_login_enabled: false,
    turnstile_check: true,
    turnstile_site_key: 'public-site-key',
    github_oauth: true,
    github_client_id: 'public-client-id',
  })

  const signUp = screen.getByRole('link', { name: 'Sign up' })
  const alternativeLogin = screen.getByText('Or continue with')
  const github = screen.getByRole('button', { name: /Continue with GitHub/ })

  expect(
    screen.queryByRole('textbox', { name: 'Username or Email' })
  ).toBeNull()
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull()
  expect(
    screen.queryByRole('group', { name: 'Cloudflare challenge' })
  ).toBeNull()
  expect(
    signUp.compareDocumentPosition(alternativeLogin) &
      Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy()
  expect(
    alternativeLogin.compareDocumentPosition(github) &
      Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy()
})

it('submits the Turnstile token after the user completes the flexible challenge', async () => {
  const loginRequest = vi.spyOn(authApi, 'login').mockResolvedValue({
    success: true,
    message: '',
    data: {
      require_verification: true,
      flow_token: 'login-flow',
      expires_at: 9999999999,
      methods: [],
    },
  })
  const user = userEvent.setup()
  renderSignIn()

  await waitFor(() => expect(turnstileRender).toHaveBeenCalled())
  const widgetOptions = turnstileRender.mock.calls.at(-1)?.[1]
  expect(widgetOptions?.size).toBe('flexible')
  const turnstileCallback = widgetOptions?.callback
  expect(typeof turnstileCallback).toBe('function')
  act(() => {
    if (typeof turnstileCallback === 'function') {
      turnstileCallback('verified-token')
    }
  })

  await user.type(
    screen.getByRole('textbox', { name: 'Username or Email' }),
    'alice'
  )
  await user.type(screen.getByPlaceholderText('Enter password'), 'secret')
  await user.click(screen.getByRole('button', { name: 'Sign in' }))

  await waitFor(() =>
    expect(loginRequest).toHaveBeenCalledWith({
      username: 'alice',
      password: 'secret',
      turnstile: 'verified-token',
      passwordEncryptionEnabled: false,
    })
  )
})

const scenes = [
  { scene: undefined, artwork: '.rainbow-scene' },
  { scene: 'rainbow' as const, artwork: '.rainbow-scene' },
  { scene: 'planet' as const, artwork: '.planet-scene' },
]

it.each(scenes)(
  'loops the full provider list in the same order on $artwork',
  ({ scene }) => {
    authState.scene = scene
    const { container } = renderSignIn({})
    const brands = MODEL_PROVIDERS.map(
      (provider) => provider.label ?? provider.name
    )
    const labels = Array.from(
      container.querySelectorAll('.provider-logos-track [role="img"]'),
      (icon) => icon.getAttribute('aria-label')
    )
    const firstPass = labels.slice(0, brands.length)
    for (const brand of brands) {
      expect(firstPass).toContainEqual(expect.stringContaining(brand))
    }
    expect(labels.slice(brands.length)).toEqual(firstPass)
  }
)

it('renders the slogan as a display tagline with decorative rules hidden from assistive tech', () => {
  const { container } = renderSignIn({})
  const tagline = container.querySelector('.sign-in-tagline')
  expect(tagline).toHaveTextContent('One API. A Spectrum of Intelligence.')
  expect(tagline).toHaveClass('hidden', 'lg:flex')
  const rules = container.querySelectorAll('.sign-in-tagline-rule')
  expect(rules).toHaveLength(2)
  for (const rule of rules) {
    expect(rule).toHaveAttribute('aria-hidden', 'true')
  }
})

it('identifies the supplier and model on hover and hides the name when leaving', async () => {
  const user = userEvent.setup()
  renderSignIn({})

  for (const name of [
    'Anthropic · Claude',
    'Google · Gemini',
    'xAI · Grok',
    'DeepSeek',
  ]) {
    const logo = screen.getByRole('img', { name })
    await user.hover(logo)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(name)
    await user.unhover(logo)
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
  }
})

it.each(scenes)(
  'shows the configured brand and sign-in form with keyboard motion controls on $artwork',
  async ({ scene, artwork }) => {
    const user = userEvent.setup()
    authState.scene = scene
    useSystemConfigStore.getState().setConfig({ systemName: 'Studio-2' })
    const { container } = renderSignIn({})
    expect(container.querySelector(artwork)).toBeVisible()
    expect(container.querySelector('.sign-in-page')).toHaveAttribute(
      'data-scene',
      scene === 'planet' ? 'planet' : 'rainbow'
    )
    expect(screen.getByRole('link', { name: 'Studio-2' })).toBeVisible()
    expect(
      screen.getByRole('textbox', { name: 'Username or Email' })
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled()
    const resume = screen.getByRole('button', { name: 'Resume animation' })
    const page = container.querySelector('.sign-in-page')
    expect(page).toHaveAttribute('data-paused', 'true')
    resume.focus()
    await user.keyboard('{Enter}')
    expect(page).toHaveAttribute('data-paused', 'false')
    expect(
      screen.getByRole('button', { name: 'Pause animation' })
    ).toHaveFocus()
    await user.keyboard(' ')
    expect(page).toHaveAttribute('data-paused', 'true')
    expect(
      screen.getByRole('button', { name: 'Resume animation' })
    ).toHaveFocus()
  }
)

it('keeps keyboard navigation, password manager hints and password masking when pasting credentials', async () => {
  const user = userEvent.setup()
  renderSignIn({})
  const username = screen.getByRole('textbox', { name: 'Username or Email' })
  const password = screen.getByLabelText('Password')
  expect(username).toHaveAttribute('autocomplete', 'username')
  expect(password).toHaveAttribute('autocomplete', 'current-password')
  await user.click(username)
  await user.paste('alice')
  await user.tab()
  expect(password).toHaveFocus()
  await user.paste('test passphrase')
  expect(password).toHaveValue('test passphrase')
  expect(password).toHaveAttribute('type', 'password')
  await user.click(screen.getByRole('button', { name: 'Show password' }))
  expect(password).toHaveAttribute('type', 'text')
  await user.click(screen.getByRole('button', { name: 'Hide password' }))
  expect(password).toHaveAttribute('type', 'password')
})

it('updates the home link logo, site name and welcome text without clearing form input', async () => {
  const user = userEvent.setup()
  useSystemConfigStore.setState({ loading: true })
  renderSignIn({})
  expect(screen.queryByText('Log in to New API')).not.toBeInTheDocument()
  const username = screen.getByRole('textbox', { name: 'Username or Email' })
  await user.type(username, 'alice')

  for (const name of ['RainbowAI', 'Studio-2']) {
    const src = `/brands/${name}.png`
    act(() => {
      useSystemConfigStore.getState().setConfig({ systemName: name, logo: src })
      useSystemConfigStore.setState({ loading: false, loadedLogoUrl: src })
    })
    const home = screen.getByRole('link', { name })
    expect(home).toHaveAttribute('href', '/')
    expect(within(home).getByRole('presentation')).toHaveAttribute('src', src)
    expect(screen.getByText(`Log in to ${name}`)).toBeVisible()
    expect(
      screen.getByRole('textbox', { name: 'Username or Email' })
    ).toHaveValue('alice')
  }
})

it('truncates a long site name and keeps the language menu accessible', async () => {
  const user = userEvent.setup()
  const name = 'RainbowAI International Research and Development Platform'
  useSystemConfigStore.getState().setConfig({ systemName: name })
  renderSignIn({})

  const home = screen.getByRole('link', { name })
  expect(home).toHaveClass('min-w-0')
  expect(within(home).getByTitle(name)).toHaveClass('truncate')
  const languages = screen.getByRole('button', { name: 'Change language' })
  await user.click(languages)
  expect(await screen.findByRole('menu')).toBeVisible()
  expect(languages).toHaveAttribute('aria-expanded', 'true')
})

it('uses the system logo if the configured image fails and accepts a later replacement', () => {
  useSystemConfigStore
    .getState()
    .setConfig({ logo: '/missing.svg', systemName: 'My Portal' })
  renderSignIn({})
  const logo = within(
    screen.getByRole('link', { name: 'My Portal' })
  ).getByRole('presentation')
  fireEvent.error(logo)
  expect(logo).toHaveAttribute('src', DEFAULT_LOGO)
  act(() => useSystemConfigStore.getState().setConfig({ logo: '/updated.svg' }))
  expect(logo).toHaveAttribute('src', '/updated.svg')
})

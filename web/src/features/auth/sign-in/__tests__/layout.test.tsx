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
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import * as authApi from '@/features/auth/api'
import type { SystemStatus } from '@/features/auth/types'

import { SignIn } from '../index'

const authState = vi.hoisted(() => ({ status: null as SystemStatus | null }))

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
  useSearch: () => ({ redirect: undefined }),
}))

vi.mock('@/features/auth/auth-layout', () => ({
  AuthLayout: (props: { children: ReactNode }) => <div>{props.children}</div>,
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
  return render(<SignIn />)
}

beforeEach(() => {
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
  delete window.turnstile
  authState.status = null
  vi.restoreAllMocks()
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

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
import { PauseIcon, PlayIcon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { Link, useSearch } from '@tanstack/react-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { LanguageSwitcher } from '@/components/language-switcher'
import { HeaderLogo } from '@/components/layout/components/header-logo'
import { ThemeSwitch } from '@/components/theme-switch'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useStatus } from '@/hooks/use-status'
import { useSystemConfig } from '@/hooks/use-system-config'
import { DEFAULT_LOGO } from '@/lib/constants'

import '@/styles/sign-in.css'
import '@/styles/sign-in-rainbow.css'

import { TermsFooter } from '../components/terms-footer'
import { ProviderLogos } from './components/ProviderLogos'
import { UserAuthForm } from './components/user-auth-form'

export function SignIn() {
  const { t } = useTranslation()
  const { redirect, scene = 'rainbow' } = useSearch({
    from: '/(auth)/sign-in',
  })
  const { status } = useStatus()
  const { systemName, logo, loading, logoLoaded } = useSystemConfig()
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const [paused, setPaused] = useState<boolean>()
  const isPaused = paused ?? reducedMotion
  const motionLabel = isPaused ? t('Resume animation') : t('Pause animation')

  const brandLogo = loading ? (
    <Skeleton className='size-full rounded-full' />
  ) : (
    <HeaderLogo
      src={logo}
      fallbackSrc={DEFAULT_LOGO}
      alt=''
      loading={loading}
      logoLoaded={logoLoaded}
      className='size-full rounded-none object-contain'
    />
  )

  return (
    <div
      data-scene={scene}
      data-paused={isPaused}
      className='sign-in-page text-foreground relative isolate flex min-h-svh flex-col overflow-clip'
    >
      <header className='relative z-10 flex items-center justify-between gap-3 px-5 py-4 sm:px-10 sm:py-7 lg:px-[4%]'>
        <Link
          to='/'
          className='focus-visible:ring-ring flex min-w-0 items-center gap-2 rounded-lg text-[21px] font-semibold tracking-tight outline-none focus-visible:ring-2 sm:text-[23px]'
        >
          <span className='size-8 shrink-0 sm:size-9'>{brandLogo}</span>
          {loading ? (
            <Skeleton className='h-6 w-24' />
          ) : (
            <span className='truncate' title={systemName}>
              {systemName}
            </span>
          )}
        </Link>
        <div className='dark:text-muted-foreground flex shrink-0 items-center gap-1.5'>
          <Button
            type='button'
            variant='ghost'
            size='icon-lg'
            onClick={() => setPaused(!isPaused)}
            aria-label={motionLabel}
            title={motionLabel}
          >
            <HugeiconsIcon icon={isPaused ? PlayIcon : PauseIcon} aria-hidden />
          </Button>
          <ThemeSwitch />
          <LanguageSwitcher />
        </div>
      </header>

      <main className='sign-in-layout relative mx-auto my-auto grid w-full max-w-[1640px] grid-cols-1 items-center justify-items-center px-6 sm:px-10'>
        {scene === 'rainbow' ? (
          <div className='rainbow-scene' aria-hidden='true'>
            <div className='rainbow-art'>
              <span className='rainbow-trail' />
              <span className='rainbow-trail' />
              <span className='rainbow-trail' />
              <span className='rainbow-star' />
              <span className='rainbow-ripple' />
              <span className='rainbow-ripple' />
            </div>
          </div>
        ) : (
          <div className='planet-scene' aria-hidden='true'>
            <div className='planet-art'>
              <div className='planet-orbit'>
                <span />
                <span />
                <span />
              </div>
            </div>
          </div>
        )}

        <div className='sign-in-models grid w-full min-w-0 justify-items-center gap-6'>
          <div className='sign-in-tagline hidden lg:flex'>
            <span className='sign-in-tagline-rule' aria-hidden='true' />
            <p className='sign-in-tagline-text'>
              {t('One API. A Spectrum of Intelligence.')}
            </p>
            <span className='sign-in-tagline-rule' aria-hidden='true' />
          </div>
          <ProviderLogos />
        </div>

        <section className='sign-in-panel relative grid w-full max-w-[380px] min-w-0 grid-cols-1 gap-8'>
          <div className='space-y-2.5'>
            <h1 className='text-[30px] leading-tight font-semibold tracking-tight sm:text-[36px]'>
              {t('Welcome back')}
            </h1>
            {loading ? (
              <Skeleton className='h-5 w-40' />
            ) : (
              <p className='text-muted-foreground text-sm wrap-anywhere sm:text-[15px]'>
                {t('Log in to {{name}}', { name: systemName })}
              </p>
            )}
          </div>
          <UserAuthForm
            redirectTo={redirect}
            showRegistrationPrompt={
              !status?.self_use_mode_enabled &&
              status?.register_enabled !== false
            }
          />

          <TermsFooter
            variant='sign-in'
            status={status}
            className='text-center'
          />
        </section>
      </main>
    </div>
  )
}

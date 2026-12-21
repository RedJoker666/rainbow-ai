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
import { Link } from '@tanstack/react-router'
import { ArrowDown, BookOpen, ChevronDown } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { PublicLayout } from '@/components/layout/components/public-layout'
import { Button, buttonVariants } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { useStatus } from '@/hooks/use-status'

import { Faq } from './components/Faq'
import { ProtocolReference } from './components/ProtocolReference'
import { QuickStart } from './components/QuickStart'

type Chapter = { id: string; title: string }

function ChapterLinks(props: { chapters: readonly Chapter[] }) {
  const { t } = useTranslation()

  return (
    <nav aria-label={t('On this page')}>
      <ol className='space-y-0.5'>
        {props.chapters.map((chapter, index) => (
          <li key={chapter.id}>
            <Link
              to='/docs'
              hash={chapter.id}
              activeOptions={{ exact: true, includeHash: true }}
              className='text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring data-[status=active]:bg-primary/10 data-[status=active]:text-foreground flex min-h-10 items-center gap-3 rounded-md px-2.5 py-2 text-sm leading-snug focus-visible:ring-2 focus-visible:outline-none data-[status=active]:font-medium'
            >
              <span aria-hidden='true' className='shrink-0 font-mono text-xs'>
                {String(index + 1).padStart(2, '0')}
              </span>
              <span className='min-w-0 wrap-anywhere'>{chapter.title}</span>
            </Link>
          </li>
        ))}
      </ol>
    </nav>
  )
}

export function DocsPage() {
  const { t } = useTranslation()
  const { status } = useStatus()
  const showRegistration =
    !status?.self_use_mode_enabled && status?.register_enabled !== false
  const chapters: (Chapter & { content: ReactNode })[] = [
    {
      id: 'quick-start',
      title: t('Quick start'),
      content: <QuickStart showRegistration={showRegistration} />,
    },
    {
      id: 'protocols',
      title: t('Protocol reference'),
      content: <ProtocolReference />,
    },
    { id: 'faq', title: t('FAQ'), content: <Faq /> },
  ]

  return (
    <PublicLayout>
      <div className='mx-auto grid max-w-6xl gap-12 pb-14 md:pt-5 lg:grid-cols-[13rem_minmax(0,1fr)] xl:gap-16'>
        <aside className='hidden min-w-0 lg:block'>
          <div className='border-border sticky top-24 border-s ps-3'>
            <p className='text-muted-foreground px-2.5 pb-3 font-mono text-xs font-medium tracking-wider uppercase'>
              {t('On this page')}
            </p>
            <ChapterLinks chapters={chapters} />
          </div>
        </aside>

        <article className='min-w-0'>
          <header className='border-border bg-card relative isolate overflow-hidden rounded-2xl border px-5 py-8 sm:px-9 sm:py-11'>
            <div
              aria-hidden='true'
              className='bg-primary/8 pointer-events-none absolute -end-24 -top-32 -z-10 size-72 rotate-45 rounded-[3rem] ring-1 ring-current/10 sm:size-96'
            />
            <p className='text-muted-foreground flex items-center gap-2 font-mono text-xs font-medium tracking-wider uppercase'>
              <BookOpen aria-hidden='true' className='size-4' />
              {t('Docs')}
            </p>
            <h1 className='mt-3 font-serif text-4xl leading-tight font-medium tracking-tight wrap-anywhere sm:text-5xl'>
              {t('Connect your first agent')}
            </h1>
            <p className='text-muted-foreground mt-3 max-w-xl text-sm leading-relaxed sm:text-base'>
              {t(
                'Redeem credits, create an API key, and verify your first request from Codex, Claude Code, or your own agent.'
              )}
            </p>
            <Link
              to='/docs'
              hash='quick-start'
              className={buttonVariants({ className: 'mt-5 min-h-9' })}
            >
              {t('Get started')}
              <ArrowDown aria-hidden='true' data-icon='inline-end' />
            </Link>
          </header>

          <Collapsible className='border-border mt-5 rounded-xl border p-1 lg:hidden'>
            <CollapsibleTrigger
              render={
                <Button
                  variant='ghost'
                  className='group w-full justify-between'
                />
              }
            >
              {t('On this page')}
              <ChevronDown
                aria-hidden='true'
                className='group-aria-expanded:rotate-180 motion-safe:transition-transform'
              />
            </CollapsibleTrigger>
            <CollapsibleContent className='px-1 pb-1'>
              <ChapterLinks chapters={chapters} />
            </CollapsibleContent>
          </Collapsible>

          <div className='mt-10 space-y-12 sm:space-y-16'>
            {chapters.map((chapter, index) => (
              <section
                key={chapter.id}
                aria-labelledby={chapter.id}
                className='border-border border-t pt-5'
              >
                <h2
                  id={chapter.id}
                  tabIndex={-1}
                  className='flex scroll-mt-24 items-baseline gap-3 text-2xl font-semibold tracking-tight wrap-anywhere sm:text-3xl'
                >
                  <span
                    aria-hidden='true'
                    className='text-muted-foreground shrink-0 font-mono text-sm font-normal'
                  >
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span className='min-w-0'>{chapter.title}</span>
                </h2>
                <div className='text-muted-foreground [&_h3]:text-foreground mt-5 text-sm leading-relaxed'>
                  {chapter.content}
                </div>
              </section>
            ))}
          </div>
        </article>
      </div>
    </PublicLayout>
  )
}

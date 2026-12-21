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
import { Fragment, useId, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Card, CardContent, CardHeader } from '@/components/ui/card'

import {
  CODEX_WIRE_API,
  GATEWAY_EXAMPLE,
  OPENAI_BASE_URL_EXAMPLE,
} from './protocol-examples'

const RESPONSES_PATH = '/v1/responses'
const MESSAGES_PATH = '/v1/messages'
const CHAT_COMPLETIONS_PATH = '/v1/chat/completions'

type ProtocolCardProps = {
  title: string
  description: ReactNode
  baseUrl: string
  paths: readonly string[]
}

function ProtocolCard(props: ProtocolCardProps) {
  const { t } = useTranslation()
  const titleId = useId()

  return (
    <article aria-labelledby={titleId} className='min-w-0'>
      <Card className='h-full'>
        <CardHeader>
          <h3 id={titleId} className='text-base font-semibold'>
            {props.title}
          </h3>
          <p className='text-muted-foreground text-sm leading-relaxed wrap-anywhere'>
            {props.description}
          </p>
        </CardHeader>
        <CardContent>
          <dl className='border-border space-y-3 border-t pt-3'>
            <div>
              <dt className='text-muted-foreground text-xs'>{t('Base URL')}</dt>
              <dd>
                <code className='text-xs wrap-anywhere'>{props.baseUrl}</code>
              </dd>
            </div>
            {props.paths.map((path) => (
              <Fragment key={path}>
                <div>
                  <dt className='text-muted-foreground text-xs'>
                    {t('Request endpoint')}
                  </dt>
                  <dd>
                    <code className='text-xs wrap-anywhere'>{`POST ${path}`}</code>
                  </dd>
                </div>
                <div>
                  <dt className='text-muted-foreground text-xs'>
                    {t('Full request URL')}
                  </dt>
                  <dd>
                    <code className='text-xs wrap-anywhere'>{`${GATEWAY_EXAMPLE}${path}`}</code>
                  </dd>
                </div>
              </Fragment>
            ))}
          </dl>
        </CardContent>
      </Card>
    </article>
  )
}

export function ProtocolReference() {
  const { t } = useTranslation()

  return (
    <div className='space-y-4'>
      <p>
        {t(
          'Use the Base URL in your client’s settings, not the full request URL. Replace the example with your route address, keeping any gateway path prefix.'
        )}
      </p>
      <div className='grid gap-3 md:grid-cols-2'>
        <ProtocolCard
          title='Codex / GPT'
          description={
            <>
              {t('Use OpenAI Responses with exactly one trailing /v1.')}{' '}
              <code className='text-xs'>{CODEX_WIRE_API}</code>
            </>
          }
          baseUrl={OPENAI_BASE_URL_EXAMPLE}
          paths={[RESPONSES_PATH]}
        />
        <ProtocolCard
          title='Claude Code / Claude'
          description={t(
            'Use Anthropic Messages. Claude Code adds /v1/messages to the route root.'
          )}
          baseUrl={GATEWAY_EXAMPLE}
          paths={[MESSAGES_PATH]}
        />
        <ProtocolCard
          title='Grok'
          description={t(
            'Choose Chat Completions or Responses only if the model details list that protocol.'
          )}
          baseUrl={OPENAI_BASE_URL_EXAMPLE}
          paths={[CHAT_COMPLETIONS_PATH, RESPONSES_PATH]}
        />
        <ProtocolCard
          title='DeepSeek / GLM / Kimi / Qwen'
          description={t(
            'Chat Completions is one example. Check the model details and use the Base URL your client expects for the selected protocol.'
          )}
          baseUrl={OPENAI_BASE_URL_EXAMPLE}
          paths={[CHAT_COMPLETIONS_PATH]}
        />
      </div>
    </div>
  )
}

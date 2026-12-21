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
import { useTranslation } from 'react-i18next'

import magpieCodexModel from '../assets/magpie-codex-model.webp'
import magpieCodexProvider from '../assets/magpie-codex-provider.webp'
import {
  CODEX_WIRE_API,
  GATEWAY_EXAMPLE,
  OPENAI_BASE_URL_EXAMPLE,
} from './protocol-examples'
import { ScreenshotSlot } from './ScreenshotSlot'

const CUSTOM_AGENT_EXAMPLE = [
  'PROTOCOL = "responses"',
  `BASE_URL = "${OPENAI_BASE_URL_EXAMPLE}"`,
  'MODEL_ID = "your-model-id"',
  'API_KEY = env("RAINBOW_API_KEY")',
].join('\n')

function CustomAgentSetup() {
  const { t } = useTranslation()

  return (
    <div className='space-y-3'>
      <p>
        {t(
          'Connect directly with an SDK or HTTP client. Choose a protocol your Agent and model both support, set its Base URL, and enter a model ID allowed by your key.'
        )}
      </p>
      <h3 className='font-semibold'>{t('Example configuration')}</h3>
      <pre className='bg-muted/50 border-border rounded-lg border p-3 text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap'>
        <code>{CUSTOM_AGENT_EXAMPLE}</code>
      </pre>
      <p>
        {t(
          'Replace the example address and model ID. Load the API key from an environment variable or secret store, not from source code.'
        )}
      </p>
    </div>
  )
}

export function MagpieSetupSteps(props: {
  agent: 'codex' | 'claude-code'
  idPrefix: string
}) {
  const { t } = useTranslation()
  const isCodex = props.agent === 'codex'
  const client = isCodex ? 'Codex' : 'Claude Code'
  const providerCaption = t(
    'Magpie provider form: protocol, Base URL, key, and model'
  )
  const modelCaption = t('Magpie Agents: model selection')

  return (
    <ol className='ms-5 list-decimal space-y-3'>
      <li className='space-y-2'>
        <strong>{t('Add Provider')}: </strong>
        {isCodex
          ? t(
              'In Magpie’s Providers tab, add a provider and enter a name and ID. Select OpenAI Responses, enter the Base URL with one trailing /v1, and add your API key under Accounts. Fetch and test the models, select the ones you need, and save. Keep certificate verification enabled.'
            )
          : t(
              'Add a provider with the protocol and Base URL above, then enter your gateway API key and a supported model ID.'
            )}
        <ScreenshotSlot
          id={`screenshot-${props.idPrefix}-magpie-provider`}
          caption={providerCaption}
          image={
            isCodex
              ? {
                  src: magpieCodexProvider,
                  alt: providerCaption,
                  width: 1296,
                  height: 810,
                }
              : undefined
          }
        />
      </li>
      <li className='space-y-2'>
        <strong>{t('Select Model')}: </strong>
        {isCodex
          ? t(
              'In Magpie, open Agent → Codex → Model list, then choose the models from the provider you just added.'
            )
          : t(
              'In Magpie, open Agents → {{client}} and select the model from the provider you just added.',
              { client }
            )}
        <ScreenshotSlot
          id={`screenshot-${props.idPrefix}-magpie-model`}
          caption={modelCaption}
          image={
            isCodex
              ? {
                  src: magpieCodexModel,
                  alt: modelCaption,
                  width: 1296,
                  height: 810,
                }
              : undefined
          }
        />
        {isCodex && (
          <p>
            {t(
              'Reopen Codex. Its model list refreshes automatically without signing in again. Use /model in Codex to select one of the models you enabled.'
            )}
          </p>
        )}
      </li>
    </ol>
  )
}

export function AgentSetup(props: {
  agent: 'codex' | 'claude-code' | 'custom'
}) {
  const { t } = useTranslation()

  if (props.agent === 'custom') return <CustomAgentSetup />

  const isCodex = props.agent === 'codex'
  const app = isCodex ? 'Codex' : 'Claude'

  return (
    <div className='space-y-5'>
      <div className='space-y-2'>
        <p>
          {isCodex
            ? t('Use OpenAI Responses with exactly one trailing /v1.')
            : t(
                'Use Anthropic Messages. Claude Code adds /v1/messages to the route root.'
              )}
        </p>
        <p className='flex flex-wrap items-baseline gap-x-2 gap-y-1'>
          <strong>{t('Base URL')}</strong>
          <code className='bg-muted rounded px-2 py-1 text-xs wrap-anywhere'>
            {isCodex ? OPENAI_BASE_URL_EXAMPLE : GATEWAY_EXAMPLE}
          </code>
          {isCodex && (
            <code className='bg-muted rounded px-2 py-1 text-xs wrap-anywhere'>
              {CODEX_WIRE_API}
            </code>
          )}
        </p>
      </div>
      <p>
        {t(
          'Choose either Magpie or CC Switch. Add the provider and configure the Agent model in the same tool.'
        )}
      </p>
      <section aria-label='Magpie' className='space-y-2'>
        <h3 className='font-semibold'>Magpie</h3>
        <MagpieSetupSteps agent={props.agent} idPrefix={props.agent} />
      </section>
      <section aria-label='CC Switch' className='space-y-2'>
        <h3 className='font-semibold'>{t('CC Switch')}</h3>
        <ol className='ms-5 list-decimal space-y-1'>
          <li>
            <strong>{t('Add Provider')}: </strong>
            {t(
              'In API Keys, open your key’s row menu and select “{{switchLabel}}”.',
              { switchLabel: t('CC Switch') }
            )}{' '}
            {t(
              'Choose {{app}}, set “{{modelLabel}}”, and select “{{openLabel}}” to import the provider.',
              {
                app,
                modelLabel: t('Primary Model'),
                openLabel: t('Open CC Switch'),
              }
            )}{' '}
            {t(
              'For manual setup, add a custom provider in CC Switch. Enter the Base URL above, your gateway API key, and a supported model ID.'
            )}
          </li>
          <li>
            <strong>{t('Select Model')}: </strong>
            {t(
              'In CC Switch, open {{app}}, verify the Base URL and primary model in the provider settings, then enable the provider.',
              { app }
            )}
          </li>
        </ol>
        <div className='grid gap-2 sm:grid-cols-2'>
          <ScreenshotSlot
            id={`screenshot-${props.agent}-cc-switch-import`}
            caption={t('CC Switch import dialog on the API Keys page')}
          />
          <ScreenshotSlot
            id={`screenshot-${props.agent}-cc-switch-manual`}
            caption={t('CC Switch manual provider form')}
          />
        </div>
      </section>
      <p>
        {t(
          'Start a new session and send a test message, then confirm the request in Usage Logs.'
        )}
      </p>
    </div>
  )
}

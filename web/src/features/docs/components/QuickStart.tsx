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
import { useTranslation } from 'react-i18next'

import apiAddressesScreenshot from '../assets/rainbow-api-addresses.webp'
import copyApiKeyScreenshot from '../assets/rainbow-copy-api-key.webp'
import createApiKeyScreenshot from '../assets/rainbow-create-api-key.webp'
import signInScreenshot from '../assets/rainbow-sign-in.webp'
import usageLogsScreenshot from '../assets/rainbow-usage-logs.webp'
import walletRedemptionScreenshot from '../assets/rainbow-wallet-redemption.webp'
import { MagpieSetupSteps } from './AgentSetup'
import { ScreenshotSlot } from './ScreenshotSlot'

const linkStyle = 'text-primary font-medium underline underline-offset-4'

export function QuickStart(props: { showRegistration: boolean }) {
  const { t } = useTranslation()
  const usageLogsCaption = `${t('Usage Logs')} — ${t('Example')}`

  return (
    <ol className='border-border marker:text-primary ms-4 list-decimal space-y-6 border-s ps-5 marker:font-semibold'>
      <li className='space-y-2'>
        <h3 className='font-semibold'>
          {props.showRegistration ? t('Sign up or sign in') : t('Sign in')}
        </h3>
        <div className='flex flex-wrap gap-x-4 gap-y-1'>
          {props.showRegistration && (
            <Link to='/sign-up' className={linkStyle}>
              {t('Sign up')}
            </Link>
          )}
          <Link to='/sign-in' className={linkStyle}>
            {t('Sign in')}
          </Link>
        </div>
        <ScreenshotSlot
          id='screenshot-sign-in'
          caption={t('Sign-in page')}
          image={{
            src: signInScreenshot,
            alt: t('Sign-in page'),
            width: 1296,
            height: 810,
          }}
        />
      </li>
      <li className='space-y-2'>
        <h3 className='font-semibold'>{t('Redeem wallet credits')}</h3>
        <p>
          {t(
            'Top-ups follow a 1:1 rate: CNY 10 adds USD 10 in API usage credits.'
          )}
        </p>
        <p>
          {t(
            'If redemption is enabled, find “{{codeLabel}}” in your wallet, enter your code, select “{{redeemLabel}}”, and confirm your balance has increased.',
            { codeLabel: t('Have a Code?'), redeemLabel: t('Redeem') }
          )}
        </p>
        <Link to='/wallet' className={linkStyle}>
          {t('Wallet')}
        </Link>
        <ScreenshotSlot
          id='screenshot-wallet-redemption'
          caption={t('Wallet redemption field and button')}
          image={{
            src: walletRedemptionScreenshot,
            alt: t('Wallet redemption field and button'),
            width: 1296,
            height: 810,
          }}
        />
      </li>
      <li className='space-y-2'>
        <h3 className='font-semibold'>{t('Create API Key')}</h3>
        <div className='flex flex-wrap gap-x-4 gap-y-1'>
          <Link to='/keys' className={linkStyle}>
            {t('API Keys')}
          </Link>
          <a href='#protocols' className={linkStyle}>
            {t('Protocol reference')}
          </a>
        </div>
        <ol className='ms-5 list-decimal space-y-4'>
          <li className='space-y-2'>
            <h4 className='font-semibold'>{t('Create API Key')}</h4>
            <p>
              {t(
                'Open “{{create}}”, enter a name, select a group (for example, {{group}}), then click “{{save}}”.',
                {
                  create: t('Create API Key'),
                  group: 'GPT-PRO 企业组',
                  save: t('Save changes'),
                }
              )}
            </p>
            <ScreenshotSlot
              id='screenshot-create-key'
              caption={t('Group')}
              image={{
                src: createApiKeyScreenshot,
                alt: t('Group'),
                width: 1296,
                height: 810,
              }}
            />
          </li>
          <li className='space-y-2'>
            <h4 className='font-semibold'>{t('Copy API URL')}</h4>
            <p>
              {t(
                'Open “{{addressesLabel}}”, choose a route, and use “{{copyLabel}}”. This copies the listed address as shown. Check the protocol reference before pasting it into your client.',
                {
                  addressesLabel: t('API Addresses'),
                  copyLabel: t('Copy API URL'),
                }
              )}
            </p>
            <ScreenshotSlot
              id='screenshot-api-addresses'
              caption={t('API address list and route copy action')}
              image={{
                src: apiAddressesScreenshot,
                alt: t('API address list and route copy action'),
                width: 1296,
                height: 810,
              }}
            />
          </li>
          <li className='space-y-2'>
            <h4 className='font-semibold'>{t('Copy Key')}</h4>
            <p>
              {t(
                'In the new key’s row menu (…), select “{{copy}}”. Keep the copied key private.',
                { copy: t('Copy Key') }
              )}
            </p>
            <ScreenshotSlot
              id='screenshot-create-copy-key'
              caption={t('Copy Key')}
              image={{
                src: copyApiKeyScreenshot,
                alt: t('Copy Key'),
                width: 1296,
                height: 810,
              }}
            />
          </li>
        </ol>
      </li>
      <li className='space-y-2'>
        <h3 className='font-semibold'>{t('Connect an Agent')}</h3>
        <p>
          {t(
            'Choose either Magpie or CC Switch. Add the provider and configure the Agent model in the same tool.'
          )}
        </p>
        <h4 className='font-semibold'>Magpie · Codex</h4>
        <MagpieSetupSteps agent='codex' idPrefix='quick-start-codex' />
      </li>
      <li className='space-y-2'>
        <h3 className='font-semibold'>{t('Check usage logs')}</h3>
        <p>
          {t(
            'Send a test message in a new Agent session. Then find the request by time and model in the usage logs.'
          )}
        </p>
        <Link
          to='/usage-logs/$section'
          params={{ section: 'common' }}
          className={linkStyle}
        >
          {t('Usage Logs')}
        </Link>
        <ol className='ms-5 list-decimal space-y-1'>
          <li>
            {t('Time range')} + {t('Model Name')} → {t('Search')}
          </li>
          <li>
            {t('Time')} · {t('Input Tokens')} · {t('Output Tokens')} ·{' '}
            {t('Cost')} · {t('Duration')}
          </li>
        </ol>
        <ScreenshotSlot
          id='screenshot-usage-logs'
          caption={usageLogsCaption}
          image={{
            src: usageLogsScreenshot,
            alt: usageLogsCaption,
            width: 1296,
            height: 810,
          }}
        />
      </li>
    </ol>
  )
}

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

import { EmptyState } from '@/components/empty-state'
import { Main } from '@/components/layout'
import { useStatus } from '@/hooks/use-status'
import { isValidQQGroupShareLink } from '@/lib/qq-group-share-link'

export function QQGroupPage() {
  const { t } = useTranslation()
  const { status } = useStatus()
  const shareURL = status?.qq_group_share_url

  if (!shareURL || !isValidQQGroupShareLink(shareURL)) {
    return (
      <Main>
        <div className='flex flex-1 items-center justify-center px-3 py-6 sm:px-4'>
          <EmptyState title={t('QQ group is not configured')} />
        </div>
      </Main>
    )
  }

  return (
    <Main>
      <div className='flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3 sm:p-4'>
        <h1 className='text-lg font-semibold'>{t('QQ Group')}</h1>
        {/* allow-same-origin is required for the QQ share page to render its QR; the frame is cross-origin, so it cannot access this app. */}
        <iframe
          src={shareURL}
          title={t('QQ Group')}
          className='min-h-[70vh] w-full flex-1 rounded-lg border'
          // oxlint-disable-next-line react/iframe-missing-sandbox -- cross-origin QQ page needs both allow-scripts and allow-same-origin to render its QR
          sandbox='allow-forms allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-scripts allow-top-navigation-by-user-activation'
        />
        <a
          href={shareURL}
          target='_blank'
          rel='noopener noreferrer'
          className='text-primary text-sm font-medium underline-offset-4 hover:underline'
        >
          {t('Open in new window')}
        </a>
      </div>
    </Main>
  )
}

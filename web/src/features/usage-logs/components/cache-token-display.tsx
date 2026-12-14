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
import { Archive01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { formatNumber, formatTokens } from '@/lib/format'

export function CacheTokenDisplay(props: {
  cacheReadTokens: number | null
  cacheWriteTokens: number
  hitRate: number | null
}) {
  const { t } = useTranslation()

  return (
    <span className='inline-flex min-w-0 flex-wrap items-center gap-1'>
      {props.cacheReadTokens != null && (
        <span
          className='text-muted-foreground/60 inline-flex items-center gap-0.5 tabular-nums'
          title={t('Cache Read')}
        >
          <HugeiconsIcon
            icon={Archive01Icon}
            className='size-3 shrink-0 text-violet-500 dark:text-violet-400'
            strokeWidth={2}
            role='img'
            aria-label={t('Cache Read')}
          />
          {props.cacheReadTokens === 0
            ? '0'
            : formatTokens(props.cacheReadTokens)}
        </span>
      )}
      {props.hitRate != null && (
        <Badge
          variant='secondary'
          className='h-4 shrink-0 px-1 py-0 text-[10px] leading-none tabular-nums'
        >
          {t('Hit {{percent}}%', { percent: Math.round(props.hitRate) })}
        </Badge>
      )}
      {props.cacheWriteTokens > 0 && (
        <span className='text-muted-foreground/60 tabular-nums'>
          ↑ {formatNumber(props.cacheWriteTokens)}
        </span>
      )}
    </span>
  )
}

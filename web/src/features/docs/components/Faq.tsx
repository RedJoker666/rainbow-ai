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

export function Faq() {
  const { t } = useTranslation()

  return (
    <div className='divide-border divide-y'>
      <div className='space-y-1 pb-4'>
        <h3 className='font-semibold'>{t('Why is my API key rejected?')}</h3>
        <p>
          {t(
            'Check that the key is enabled and has not expired, and that you pasted the full key into the API key field rather than the address field.'
          )}
        </p>
      </div>
      <div className='space-y-1 py-4'>
        <h3 className='font-semibold'>
          {t('What if the endpoint is not found?')}
        </h3>
        <p>
          {t(
            'Check that the client’s protocol matches the endpoint. Keep any gateway path prefix, and do not paste a full request URL into the Base URL field.'
          )}
        </p>
      </div>
      <div className='space-y-1 py-4'>
        <h3 className='font-semibold'>
          {t('Why can’t I use a listed model?')}
        </h3>
        <p>
          {t(
            'A listing does not grant access. Check that the key can use the model, your account has enough credit, and the model supports the selected protocol.'
          )}
        </p>
        <Link
          to='/pricing'
          className='text-primary font-medium underline underline-offset-4'
        >
          {t('Model Square')}
        </Link>
      </div>
    </div>
  )
}

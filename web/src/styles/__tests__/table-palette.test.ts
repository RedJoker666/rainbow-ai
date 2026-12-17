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
import { resolve } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

const themeStyles = ['theme.css', 'theme-presets.css']
  .map((file) => readFileSync(resolve(import.meta.dirname, '..', file), 'utf8'))
  .join('\n')

const tableColors = [
  '--table-row',
  '--table-header',
  '--table-header-hover',
  '--table-disabled',
  '--table-disabled-hover',
  '--table-disabled-border',
]

describe('table palette', () => {
  afterEach(() => {
    document.head.querySelector('[data-table-palette-test]')?.remove()
    document.documentElement.removeAttribute('style')
    document.documentElement.classList.remove('dark')
    delete document.body.dataset.themePreset
  })

  it.each(['light', 'dark'])(
    'derives table colors on the %s preset instead of inheriting the root colors',
    (mode) => {
      const stylesheet = document.createElement('style')
      stylesheet.dataset.tablePaletteTest = ''
      stylesheet.textContent = themeStyles
      document.head.append(stylesheet)
      document.documentElement.classList.toggle('dark', mode === 'dark')

      // jsdom does not resolve var() inside custom properties. Use an ancestor
      // override to detect whether the preset recomputes or inherits each color.
      const rootStyle = getComputedStyle(document.documentElement)
      const recipes = tableColors.map((token) => {
        const recipe = rootStyle.getPropertyValue(token)
        expect(recipe, token).not.toBe('')
        return [token, recipe] as const
      })
      for (const token of tableColors) {
        document.documentElement.style.setProperty(token, 'magenta')
      }
      expect(
        getComputedStyle(document.body).getPropertyValue('--table-row')
      ).toBe('magenta')

      document.body.dataset.themePreset = 'rainbowai'

      const presetStyle = getComputedStyle(document.body)
      expect(presetStyle.getPropertyValue('--table-row')).toBe('var(--card)')
      for (const [token, recipe] of recipes) {
        expect(presetStyle.getPropertyValue(token), token).toBe(recipe)
      }
    }
  )
})

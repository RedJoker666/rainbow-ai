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
export function isValidQQGroupShareLink(value: string): boolean {
  if (value === '') return true
  if (value !== value.trim() || !/^https:\/\//i.test(value)) return false
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0
    if (codePoint <= 0x1f || codePoint === 0x7f || character === '\\') {
      return false
    }
  }

  try {
    const url = new URL(value)
    if (
      url.protocol !== 'https:' ||
      (url.port !== '' && url.port !== '443') ||
      url.username !== '' ||
      url.password !== ''
    ) {
      return false
    }
    if (url.hostname === 'qun.qq.com') {
      return url.pathname === '/universal-share/share'
    }
    return (
      url.hostname === 'qm.qq.com' && /^\/q\/[A-Za-z0-9]+$/.test(url.pathname)
    )
  } catch {
    return false
  }
}

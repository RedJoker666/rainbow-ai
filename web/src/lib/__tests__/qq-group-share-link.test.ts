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
import { expect, test } from 'vitest'

import { isValidQQGroupShareLink } from '../qq-group-share-link'

test.each([
  [
    'valid share link',
    'https://qun.qq.com/universal-share/share?ac=1&authKey=abc&busi_data=xyz&svctype=5',
    true,
  ],
  ['valid short share link', 'https://qm.qq.com/q/y3q2PsdHuo', true],
  ['empty is allowed', '', true],
  ['plain http is rejected', 'http://qun.qq.com/universal-share/share', false],
  [
    'other host is rejected',
    'https://example.com/universal-share/share',
    false,
  ],
  ['other path is rejected', 'https://qun.qq.com/other', false],
  [
    'short link with other path is rejected',
    'https://qm.qq.com/other/y3q2PsdHuo',
    false,
  ],
  [
    'short link with invalid code is rejected',
    'https://qm.qq.com/q/y3q2-PsdHuo',
    false,
  ],
  [
    'credentials are rejected',
    'https://user:pass@qun.qq.com/universal-share/share',
    false,
  ],
  [
    'lookalike host is rejected',
    'https://qun.qq.com.evil.example/universal-share/share',
    false,
  ],
  [
    'non-default port is rejected',
    'https://qun.qq.com:8443/universal-share/share',
    false,
  ],
  [
    'surrounding whitespace is rejected',
    ' https://qun.qq.com/universal-share/share',
    false,
  ],
])('%s', (_, value, expected) => {
  expect(isValidQQGroupShareLink(value)).toBe(expected)
})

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
import { describe, expect, it } from 'vitest'

import type { LogOtherData } from '../../types'
import { getCacheTokenSummary } from '../cache-hit-rate'

describe('getCacheTokenSummary', () => {
  it('prefers the reliable explicit total input count', () => {
    const result = getCacheTokenSummary(30_000, {
      cache_tokens: 24_600,
      input_tokens_total: 32_800,
      usage_semantic: 'anthropic',
      cache_creation_tokens: 900,
    })

    expect(result.hitRate).toBe(75)
  })

  it('uses prompt tokens when the recorded usage includes cached input', () => {
    const result = getCacheTokenSummary(32_800, {
      cache_tokens: 24_600,
      usage_semantic: 'openai',
    })

    expect(result.hitRate).toBe(75)
  })

  it('includes separate Anthropic cache read and write tokens once', () => {
    const result = getCacheTokenSummary(300, {
      cache_tokens: 500,
      cache_creation_tokens: 200,
      usage_semantic: 'anthropic',
    })

    expect(result.hitRate).toBe(50)
    expect(result.cacheWriteTokens).toBe(200)
  })

  it('treats absent Anthropic cache writes as zero when usage semantics are known', () => {
    const result = getCacheTokenSummary(300, {
      cache_tokens: 500,
      usage_semantic: 'anthropic',
    })

    expect(result.hitRate).toBe(62.5)
  })

  it('supports legacy Anthropic logs marked as Claude', () => {
    const result = getCacheTokenSummary(300, {
      claude: true,
      cache_tokens: 500,
      cache_creation_tokens: 200,
    })

    expect(result.hitRate).toBe(50)
  })

  it('shows full cache hits and explicit zero hits', () => {
    expect(
      getCacheTokenSummary(100, { cache_tokens: 100, usage_semantic: 'openai' })
        .hitRate
    ).toBe(100)
    expect(
      getCacheTokenSummary(100, { cache_tokens: 0, usage_semantic: 'openai' })
        .hitRate
    ).toBe(0)
  })

  it('uses prompt tokens for logs whose usage semantic is absent (OpenAI default)', () => {
    const result = getCacheTokenSummary(1200, { cache_tokens: 300 })

    expect(result.hitRate).toBe(25)
  })

  it.each([
    ['missing cache read count', { usage_semantic: 'openai' }],
    ['zero total input', { cache_tokens: 0, usage_semantic: 'openai' }],
    ['unknown usage semantic', { cache_tokens: 10, usage_semantic: 'other' }],
    [
      'cache read exceeds total input',
      { cache_tokens: 101, usage_semantic: 'openai' },
    ],
  ])('omits the percentage for %s', (_name, other) => {
    const result = getCacheTokenSummary(0, other as LogOtherData)

    expect(result.hitRate).toBeNull()
  })
})

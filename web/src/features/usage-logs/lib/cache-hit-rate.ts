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
import type { LogOtherData } from '../types'

export interface CacheTokenSummary {
  cacheReadTokens: number | null
  cacheWriteTokens: number
  hitRate: number | null
}

function validTokenCount(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    return null
  }
  return value
}

function getCacheWriteTokenCount(other: LogOtherData): number | null {
  if (other.cache_write_tokens != null) {
    return validTokenCount(other.cache_write_tokens)
  }

  const split5m = validTokenCount(other.cache_creation_tokens_5m)
  const split1h = validTokenCount(other.cache_creation_tokens_1h)
  const hasSplitValues =
    other.cache_creation_tokens_5m != null ||
    other.cache_creation_tokens_1h != null

  if (hasSplitValues) {
    if (
      (other.cache_creation_tokens_5m != null && split5m == null) ||
      (other.cache_creation_tokens_1h != null && split1h == null)
    ) {
      return null
    }
    const splitTotal = (split5m ?? 0) + (split1h ?? 0)
    return Number.isSafeInteger(splitTotal) ? splitTotal : null
  }

  if (other.cache_creation_tokens != null) {
    return validTokenCount(other.cache_creation_tokens)
  }
  return 0
}

function getTotalInputTokens(
  promptTokens: number,
  other: LogOtherData
): number | null {
  if (other.input_tokens_total != null) {
    return validTokenCount(other.input_tokens_total)
  }

  const prompt = validTokenCount(promptTokens)
  if (prompt == null) return null

  const semantic = other.usage_semantic
  const isAnthropic =
    semantic === 'anthropic' || (semantic == null && other.claude === true)
  if (!isAnthropic) {
    // The log writer only records usage_semantic for Anthropic; absent
    // semantic means the default OpenAI accounting where prompt_tokens
    // already includes cached input.
    if (semantic === 'openai' || semantic == null) {
      return prompt
    }
    return null
  }

  const cacheRead = validTokenCount(other.cache_tokens)
  const cacheWrite = getCacheWriteTokenCount(other)
  if (cacheRead == null || cacheWrite == null) return null
  const total = prompt + cacheRead + cacheWrite
  return Number.isSafeInteger(total) ? total : null
}

export function getCacheTokenSummary(
  promptTokens: number,
  other: LogOtherData | null
): CacheTokenSummary {
  const cacheReadTokens = other ? validTokenCount(other.cache_tokens) : null
  const cacheWriteTokens = other ? (getCacheWriteTokenCount(other) ?? 0) : 0

  if (cacheReadTokens == null || !other) {
    return { cacheReadTokens, cacheWriteTokens, hitRate: null }
  }

  const totalInputTokens = getTotalInputTokens(promptTokens, other)
  if (
    totalInputTokens == null ||
    totalInputTokens <= 0 ||
    cacheReadTokens > totalInputTokens
  ) {
    return { cacheReadTokens, cacheWriteTokens, hitRate: null }
  }

  return {
    cacheReadTokens,
    cacheWriteTokens,
    hitRate: (cacheReadTokens / totalInputTokens) * 100,
  }
}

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
import { useEffect, useRef, useState } from 'react'

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { getLobeIcon } from '@/lib/lobe-icon'
import { MODEL_PROVIDERS } from '@/lib/model-provider'

const featured = new Set([
  'OpenAI',
  'Anthropic',
  'Gemini',
  'DeepSeek',
  'xAI',
  'Qwen',
  'Mistral',
])
const brands = [
  ...MODEL_PROVIDERS.filter((provider) => featured.has(provider.name)),
  ...MODEL_PROVIDERS.filter((provider) => !featured.has(provider.name)),
]

// Some marks represent a model family rather than its developer.
const developers: Readonly<Record<string, string>> = {
  Gemini: 'Google',
  Qwen: 'Alibaba Cloud',
  Wan: 'Alibaba Cloud',
  Doubao: 'ByteDance',
  Jimeng: 'ByteDance',
  Yi: '01.AI',
  InternLM: 'Shanghai AI Laboratory',
  MiMo: 'Xiaomi',
  Kling: 'Kuaishou',
  Vidu: 'ShengShu Technology',
}

export function ProviderLogos() {
  const viewport = useRef<HTMLDivElement>(null)
  const sequence = useRef<HTMLDivElement>(null)
  const [limit, setLimit] = useState(
    typeof IntersectionObserver === 'undefined' ? brands.length : featured.size
  )

  // A background tab can skip ahead, so watch every unloaded slot.
  useEffect(() => {
    if (!sequence.current || limit >= brands.length) return
    const slots = [...sequence.current.children]

    const observer = new IntersectionObserver(
      (entries) => {
        const next = entries.find((entry) => entry.isIntersecting)
        if (next) setLimit(slots.indexOf(next.target) + featured.size)
      },
      { root: viewport.current, rootMargin: '0px 160px' }
    )
    for (const slot of slots.slice(limit)) observer.observe(slot)
    return () => observer.disconnect()
  }, [limit])

  const logos = brands.map((brand, index) => {
    const provider = developers[brand.name] ?? brand.name
    const model = brand.label ?? brand.name
    const name =
      provider.toLowerCase() === model.toLowerCase()
        ? model
        : `${provider} · ${model}`

    return (
      <TooltipTrigger
        key={brand.name}
        render={<div className='provider-logo' role='img' aria-label={name} />}
        delay={0}
        closeOnClick={false}
        payload={name}
      >
        {index < limit && getLobeIcon(brand.icon, 28)}
      </TooltipTrigger>
    )
  })

  return (
    <Tooltip disableHoverablePopup>
      {({ payload }) => (
        <>
          <div ref={viewport} className='provider-logos'>
            <div className='provider-logos-track'>
              <div ref={sequence} className='flex'>
                {logos}
              </div>
              <div className='flex' aria-hidden='true'>
                {logos}
              </div>
            </div>
          </div>
          <TooltipContent
            role='tooltip'
            side='bottom'
            sideOffset={2}
            className='pointer-events-none rounded-lg bg-[#202b48] text-[13px] font-medium text-white shadow-lg ring-1 ring-white/10 [--foreground:#202b48] ring-inset'
          >
            {typeof payload === 'string' && payload}
          </TooltipContent>
        </>
      )}
    </Tooltip>
  )
}

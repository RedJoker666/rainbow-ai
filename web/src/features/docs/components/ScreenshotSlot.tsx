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
import { ImageIcon } from 'lucide-react'

type ScreenshotSlotProps = {
  id: string
  caption: string
  image?: { src: string; alt: string; width?: number; height?: number }
}

export function ScreenshotSlot(props: ScreenshotSlotProps) {
  return (
    <figure
      id={props.id}
      className='border-border bg-muted/30 text-muted-foreground flex min-w-0 flex-col gap-2 rounded-lg border border-dashed p-3 text-xs'
    >
      {props.image ? (
        <img
          className='h-auto max-w-full rounded-md'
          src={props.image.src}
          alt={props.image.alt}
          width={props.image.width}
          height={props.image.height}
          loading='lazy'
          decoding='async'
        />
      ) : null}
      <figcaption className='flex items-start gap-2 leading-relaxed'>
        {!props.image && (
          <ImageIcon className='mt-0.5 size-4 shrink-0' aria-hidden='true' />
        )}
        <span>{props.caption}</span>
      </figcaption>
    </figure>
  )
}

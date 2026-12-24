import { Loader2 } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'

import { getPaymentMethodBrand } from '../lib/payment-brand'

import '@/styles/wallet-payment.css'

interface PaymentMethodActionProps {
  name: string
  type: string
  icon: ReactNode
  customIcon?: boolean
  loading: boolean
  disabled: boolean
  disabledReason?: string
  disabledLabel?: string
  onClick: () => void
}

export function PaymentMethodAction(props: PaymentMethodActionProps) {
  const { brand, color } = getPaymentMethodBrand(props.type)
  const button = (
    <Button
      className='wallet-payment-action h-auto min-h-18 min-w-0 gap-2 px-2 py-3 text-center whitespace-normal sm:gap-3 sm:px-4'
      data-payment-brand={brand}
      style={
        color
          ? ({ '--payment-brand-color': color } as CSSProperties)
          : undefined
      }
      disabled={props.disabled}
      aria-busy={props.loading || undefined}
      aria-label={
        props.disabledReason
          ? `${props.name}. ${props.disabledReason}`
          : props.name
      }
      title={props.disabledReason}
      onClick={props.onClick}
    >
      <span
        className='flex size-7 shrink-0 items-center justify-center sm:size-9'
        aria-hidden={props.loading || !props.customIcon || undefined}
      >
        {props.loading ? (
          <Loader2 className='size-7 motion-safe:animate-spin sm:size-9' />
        ) : (
          props.icon
        )}
      </span>
      <span className='min-w-0 wrap-anywhere'>
        <span className='block text-base leading-tight font-semibold sm:text-xl'>
          {props.name}
        </span>
        {props.disabledLabel && (
          <span className='mt-0.5 block text-xs font-normal'>
            {props.disabledLabel}
          </span>
        )}
      </span>
    </Button>
  )

  if (!props.disabledReason) return button

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger render={button} />
        <TooltipContent>{props.disabledReason}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

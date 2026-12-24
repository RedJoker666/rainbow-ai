import { PAYMENT_ICON_COLORS } from '../constants'

export function getPaymentMethodBrand(type: string) {
  if (Object.hasOwn(PAYMENT_ICON_COLORS, type)) {
    const brand = type as keyof typeof PAYMENT_ICON_COLORS
    return { brand, color: PAYMENT_ICON_COLORS[brand] }
  }
  return { brand: 'neutral', color: undefined }
}

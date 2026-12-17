/**
 * Utilidades centralizadas para calcular el tiempo estimado de entrega.
 *
 * Regla vigente:
 * - Retiro en local (pickup): tiempo de preparación de la tienda.
 * - Envío a domicilio (delivery): tiempo de preparación de la tienda + DELIVERY_TRANSIT_MINUTES (15 min).
 */

export const DEFAULT_PREPARATION_MINUTES = 30
export const DELIVERY_TRANSIT_MINUTES = 15

export interface BusinessDeliveryTimeSource {
  defaultDeliveryTime?: number | string | null
  deliveryTime?: number | string | null
}

export function getBusinessPreparationMinutes(
  business?: BusinessDeliveryTimeSource | null
): number {
  const raw = business?.defaultDeliveryTime ?? business?.deliveryTime
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_PREPARATION_MINUTES
  }
  return Math.max(5, Math.round(parsed))
}

export function getImmediateEstimatedMinutes(
  business: BusinessDeliveryTimeSource | null | undefined,
  deliveryType: 'delivery' | 'pickup' | '' | null | undefined
): number {
  const prepMinutes = getBusinessPreparationMinutes(business)
  if (deliveryType === 'pickup') {
    return prepMinutes
  }
  return prepMinutes + DELIVERY_TRANSIT_MINUTES
}

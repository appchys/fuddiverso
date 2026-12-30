import { BankAccount, Business } from '@/types'
import { normalizeEcuadorianPhone, validateEcuadorianPhone } from '@/lib/validation'

export const FUDDI_BANK_ACCOUNTS: BankAccount[] = [
  {
    id: 'pichincha',
    bankName: 'Banco Pichincha',
    accountType: 'Ahorros',
    accountNumber: '2203257517',
    accountHolder: 'Pedro Sánchez León',
    idNumber: '0929057636'
  },
  {
    id: 'pacifico',
    bankName: 'Banco del Pacífico',
    accountType: 'Ahorros',
    accountNumber: '1063889358',
    accountHolder: 'Pedro Sánchez León',
    idNumber: '0929057636'
  },
  {
    id: 'guayaquil',
    bankName: 'Banco Guayaquil',
    accountType: 'Ahorros',
    accountNumber: '0030697477',
    accountHolder: 'Pedro Sánchez León',
    idNumber: '0929057636'
  },
  {
    id: 'produbanco',
    bankName: 'Banco Produbanco',
    accountType: 'Ahorros',
    accountNumber: '20059842774',
    accountHolder: 'Pedro Sánchez León',
    idNumber: '0929057636'
  }
]

export function isDarkColor(hex?: string): boolean {
  if (!hex) return false
  const c = hex.replace('#', '')
  if (c.length !== 6) return false
  const r = parseInt(c.slice(0, 2), 16)
  const g = parseInt(c.slice(2, 4), 16)
  const b = parseInt(c.slice(4, 6), 16)
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  return luminance < 0.55
}

export function getProductId(item: any): string {
  if (item.productId) return item.productId
  if (item.isCombo && typeof item.id === 'string' && item.id.includes('-combo-')) {
    return item.id.split('-combo-')[0]
  }
  if (typeof item.id === 'string' && item.id.startsWith('qr-')) {
    return item.id.split('-')[0]
  }
  return item.id
}

export function parseLatLong(latlong?: string | null): { lat: number; lng: number } | null {
  if (!latlong || typeof latlong !== 'string' || latlong.startsWith('pluscode:')) {
    return null
  }
  const parts = latlong.split(',').map((coord) => parseFloat(coord.trim()))
  if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    return null
  }
  return { lat: parts[0], lng: parts[1] }
}

export function formatLocalDate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function formatLocalTime(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${hours}:${minutes}`
}

export function buildImmediateSchedule(
  estimatedMinutes: number,
  now: Date = new Date()
): { scheduledDate: string; scheduledTime: string } {
  const deliveryTime = new Date(now.getTime() + estimatedMinutes * 60 * 1000)
  return {
    scheduledDate: formatLocalDate(deliveryTime),
    scheduledTime: formatLocalTime(deliveryTime)
  }
}

export function getCartSubtotal(cartItems: any[]): number {
  return (cartItems || []).reduce((sum: number, item: any) => sum + (item.price * item.quantity), 0)
}

export function evaluateFreeDeliveryCampaign(params: {
  campaign?: Business['freeDeliveryCampaign'] | null
  deliveryType: '' | 'delivery' | 'pickup'
  hasSelectedLocation: boolean
  selectedZoneId: string | null
  subtotal: number
}): { isActive: boolean; missingAmount: number } {
  const { campaign, deliveryType, hasSelectedLocation, selectedZoneId, subtotal } = params
  if (!campaign?.isActive || deliveryType !== 'delivery' || !hasSelectedLocation) {
    return { isActive: false, missingAmount: 0 }
  }

  const today = formatLocalDate(new Date())
  if (campaign.startDate && today < campaign.startDate) {
    return { isActive: false, missingAmount: 0 }
  }
  if (campaign.endDate && today > campaign.endDate) {
    return { isActive: false, missingAmount: 0 }
  }

  if (campaign.applicableZoneIds && campaign.applicableZoneIds.length > 0) {
    if (!selectedZoneId || !campaign.applicableZoneIds.includes(selectedZoneId)) {
      return { isActive: false, missingAmount: 0 }
    }
  }

  if (campaign.minimumOrderAmount && campaign.minimumOrderAmount > 0 && subtotal < campaign.minimumOrderAmount) {
    return {
      isActive: false,
      missingAmount: campaign.minimumOrderAmount - subtotal
    }
  }

  return { isActive: true, missingAmount: 0 }
}

export function computeOrderTotals(params: {
  subtotal: number
  deliveryCost: number
  isFreeDeliveryActive: boolean
  availableCredits: number
  useCredits?: boolean
  creditsAmount?: number
  useAutoMaxCredits?: boolean
}): {
  subtotal: number
  deliveryCost: number
  clientDeliveryCost: number
  totalBeforeCredits: number
  creditToApply: number
  total: number
} {
  const {
    subtotal,
    deliveryCost,
    isFreeDeliveryActive,
    availableCredits,
    useCredits,
    creditsAmount,
    useAutoMaxCredits = false
  } = params

  const clientDeliveryCost = isFreeDeliveryActive ? 0 : deliveryCost
  const totalBeforeCredits = subtotal + clientDeliveryCost

  const rawCredit = useCredits
    ? (useAutoMaxCredits
        ? Math.min(availableCredits, totalBeforeCredits)
        : (creditsAmount || 0))
    : 0

  const creditToApply = useCredits
    ? Math.round(Math.min(rawCredit, availableCredits, totalBeforeCredits) * 100) / 100
    : 0

  const total = Math.max(0, totalBeforeCredits - creditToApply)

  return {
    subtotal,
    deliveryCost,
    clientDeliveryCost,
    totalBeforeCredits,
    creditToApply,
    total
  }
}

export type CheckoutStepId = 'step-1' | 'step-2' | 'step-3' | 'step-4' | 'cart-items'

export interface EvaluateCheckoutParams {
  unavailableCartItems: any[]
  customerData: { phone: string; name: string }
  phoneConfirmation: string
  requirePhoneConfirmation?: boolean
  showNameField: boolean
  hasAuthenticatedUser: boolean
  hasClientFound: boolean
  timingData: { type: '' | 'immediate' | 'scheduled'; scheduledDate: string; scheduledTime: string }
  storeOpenNow: boolean
  canOrderNow: boolean
  isSharedMultiStoreCart: boolean
  isScheduledTimeOpen: boolean
  cartAvailableForSchedule: boolean
  deliveryData: { type: '' | 'delivery' | 'pickup'; address: string }
  selectedLocation: { tarifa?: string | number | null } | null
  isLocationDeliveryAvailable: boolean
  isLocationOutOfCoverage: boolean
  locationDeliveryUnavailableReason: string | null
  calculatingTariff: boolean
  total: number
  paymentData: { method: string; selectedBank?: string; receiptImageUrl?: string | null }
  acceptsCash: boolean
  acceptsTransfer: boolean
  hasSelectedStoreAccount: boolean
  now?: Date
}

export interface CheckoutEvaluationResult {
  stepOk: { 1: boolean; 2: boolean; 3: boolean; 4: boolean }
  maxVisibleStep: 1 | 2 | 3 | 4
  blockingIssue: { stepId: CheckoutStepId; reason: string } | null
  stepErrors: {
    1: Record<string, string>
    2: Record<string, string>
    3: Record<string, string>
    4: Record<string, string>
  }
}

/**
 * Fuente única de verdad para validar los 4 pasos del checkout:
 * unifica toggleSection, validateStep, getMaxVisibleStep y checkoutBlockingIssue.
 */
export function evaluateCheckout(params: EvaluateCheckoutParams): CheckoutEvaluationResult {
  const {
    unavailableCartItems,
    customerData,
    phoneConfirmation,
    requirePhoneConfirmation = false,
    showNameField,
    hasAuthenticatedUser,
    hasClientFound,
    timingData,
    storeOpenNow,
    canOrderNow,
    isSharedMultiStoreCart,
    isScheduledTimeOpen,
    cartAvailableForSchedule,
    deliveryData,
    selectedLocation,
    isLocationDeliveryAvailable,
    isLocationOutOfCoverage,
    locationDeliveryUnavailableReason,
    calculatingTariff,
    total,
    paymentData,
    acceptsCash,
    acceptsTransfer,
    hasSelectedStoreAccount,
    now = new Date()
  } = params

  const stepErrors: CheckoutEvaluationResult['stepErrors'] = {
    1: {},
    2: {},
    3: {},
    4: {}
  }

  // --- Paso 1: Cliente ---
  const rawPhone = (customerData.phone || '').trim()
  const normalizedPhone = normalizeEcuadorianPhone(customerData.phone || '')
  const validPhone = Boolean(rawPhone && validateEcuadorianPhone(normalizedPhone))

  if (!rawPhone) {
    stepErrors[1].phone = 'El teléfono es requerido'
  } else if (!validPhone) {
    stepErrors[1].phone = 'Ingrese un número de celular ecuatoriano válido'
  }

  if (showNameField && !customerData.name.trim()) {
    stepErrors[1].name = 'El nombre es requerido'
  }

  const needsPhoneConfirmation = Boolean(showNameField && !hasClientFound && requirePhoneConfirmation)
  let phoneConfirmationOk = true
  if (needsPhoneConfirmation) {
    const normalizedConfirm = normalizeEcuadorianPhone(phoneConfirmation || '')
    if (!phoneConfirmation.trim()) {
      stepErrors[1].phoneConfirmation = 'Por favor confirma tu número de celular'
      phoneConfirmationOk = false
    } else if (normalizedConfirm !== normalizedPhone) {
      stepErrors[1].phoneConfirmation = 'Los números no coinciden'
      phoneConfirmationOk = false
    }
  }

  const hasCustomerIdentity = Boolean(
    hasAuthenticatedUser || hasClientFound || customerData.name.trim()
  )
  const step1Ok = validPhone && hasCustomerIdentity && phoneConfirmationOk && (!showNameField || Boolean(customerData.name.trim()))

  // --- Paso 2: Horario ---
  let scheduledTooSoon = false
  if (timingData.type === 'scheduled' && timingData.scheduledDate && timingData.scheduledTime) {
    const scheduledDateTime = new Date(`${timingData.scheduledDate}T${timingData.scheduledTime}`)
    if (!Number.isNaN(scheduledDateTime.getTime())) {
      const minScheduledTime = new Date(now.getTime() + 29 * 60 * 1000)
      if (scheduledDateTime < minScheduledTime) {
        scheduledTooSoon = true
      }
    }
  }

  if (!timingData.type) {
    stepErrors[2].timing = 'Selecciona cuándo prefieres recibir tu pedido'
  } else if (timingData.type === 'immediate') {
    if (!storeOpenNow) {
      stepErrors[2].timing = isSharedMultiStoreCart
        ? 'Alguna de las tiendas de tu pedido está cerrada en este momento'
        : 'La tienda está cerrada en este momento'
    } else if (!canOrderNow) {
      stepErrors[2].timing = 'Algún producto no está disponible en este momento'
    }
  } else if (timingData.type === 'scheduled') {
    if (!timingData.scheduledDate || !timingData.scheduledTime) {
      stepErrors[2].timing = 'Completa la fecha y hora programada'
    } else if (scheduledTooSoon) {
      stepErrors[2].timing = 'La hora programada debe ser al menos 30 minutos después de la hora actual'
    } else if (!isScheduledTimeOpen) {
      stepErrors[2].timing = isSharedMultiStoreCart
        ? 'El horario seleccionado no coincide con la atención de todas las tiendas del pedido'
        : 'La tienda está cerrada en el horario seleccionado'
    } else if (!cartAvailableForSchedule) {
      stepErrors[2].timing = 'Algunos productos de tu carrito no están disponibles para esta fecha'
    }
  }

  const step2Ok = Object.keys(stepErrors[2]).length === 0

  // --- Paso 3: Entrega ---
  const hasValidTariff = Boolean(
    selectedLocation &&
    selectedLocation.tarifa != null &&
    selectedLocation.tarifa !== '' &&
    Number(selectedLocation.tarifa) >= 0
  )

  if (!deliveryData.type) {
    stepErrors[3].deliveryType = 'Selecciona un tipo de entrega'
  } else if (deliveryData.type === 'delivery') {
    if (!selectedLocation) {
      stepErrors[3].address = 'La dirección es requerida para delivery'
    } else if (!isLocationDeliveryAvailable || isLocationOutOfCoverage) {
      stepErrors[3].address =
        locationDeliveryUnavailableReason === 'no_deliveries_in_zone'
          ? 'No hay repartidores disponibles en tu zona'
          : 'La ubicación seleccionada está fuera de cobertura'
    } else if (!calculatingTariff && !hasValidTariff) {
      stepErrors[3].address = 'No se pudo calcular la tarifa de envío'
    }
  }

  const step3Ok =
    Object.keys(stepErrors[3]).length === 0 &&
    (deliveryData.type === 'pickup' || (deliveryData.type === 'delivery' && Boolean(selectedLocation) && (calculatingTariff || hasValidTariff)))

  // --- Paso 4: Pago ---
  if (total > 0) {
    if (!paymentData.method) {
      stepErrors[4].paymentMethod = 'Selecciona un método de pago'
    } else if (paymentData.method === 'cash' && !acceptsCash) {
      stepErrors[4].paymentMethod = 'Esta tienda no acepta pagos en efectivo'
    } else if (paymentData.method === 'transfer') {
      if (!acceptsTransfer) {
        stepErrors[4].paymentMethod = 'Esta tienda no acepta pagos por transferencia'
      }
      if (!hasSelectedStoreAccount && !paymentData.selectedBank) {
        stepErrors[4].selectedBank = 'Selecciona una cuenta bancaria para la transferencia'
      }
      if (!paymentData.receiptImageUrl) {
        stepErrors[4].receiptImage = 'Sube el comprobante de transferencia para continuar'
      }
    }
  }

  const step4Ok = Object.keys(stepErrors[4]).length === 0

  // --- Máximo paso visible ---
  let maxVisibleStep: 1 | 2 | 3 | 4 = 1
  if (step1Ok) {
    maxVisibleStep = 2
    if (step2Ok) {
      maxVisibleStep = 3
      if (step3Ok) {
        maxVisibleStep = 4
      }
    }
  }

  // --- Primer requisito bloqueante ---
  let blockingIssue: CheckoutEvaluationResult['blockingIssue'] = null

  if (unavailableCartItems.length > 0) {
    const names = unavailableCartItems
      .map((i: any) => i.variantName || i.productName || i.name)
      .filter(Boolean)
      .slice(0, 2)
      .join(', ')
    blockingIssue = {
      stepId: 'cart-items',
      reason: `Hay productos no disponibles en tu pedido${names ? ` (${names})` : ''}. Quítalos desde el carrito para continuar.`
    }
  } else if (!rawPhone) {
    blockingIssue = { stepId: 'step-1', reason: 'Ingresa tu número de celular en el Paso 1.' }
  } else if (!validPhone) {
    blockingIssue = { stepId: 'step-1', reason: 'Ingresa un número de celular ecuatoriano válido (10 dígitos empezando con 09) en el Paso 1.' }
  } else if (showNameField && !customerData.name.trim()) {
    blockingIssue = { stepId: 'step-1', reason: 'Ingresa tu nombre completo en el Paso 1.' }
  } else if (!phoneConfirmationOk) {
    blockingIssue = { stepId: 'step-1', reason: 'Confirma tu número de celular en el Paso 1 para continuar.' }
  } else if (!step1Ok) {
    blockingIssue = { stepId: 'step-1', reason: 'Completa tus datos en el Paso 1.' }
  } else if (!timingData.type) {
    blockingIssue = { stepId: 'step-2', reason: 'Selecciona el horario de tu pedido (Inmediato o Programar) en el Paso 2.' }
  } else if (timingData.type === 'immediate' && !storeOpenNow) {
    blockingIssue = {
      stepId: 'step-2',
      reason: isSharedMultiStoreCart
        ? 'Alguna de las tiendas del pedido está fuera de horario de atención inmediata. Elige "Programar" en el Paso 2.'
        : 'La tienda cerró su horario de atención inmediata. Elige "Programar" en el Paso 2.'
    }
  } else if (timingData.type === 'immediate' && !canOrderNow) {
    blockingIssue = { stepId: 'step-2', reason: 'Algún producto no está disponible en este momento. Elige "Programar" en el Paso 2.' }
  } else if (timingData.type === 'scheduled' && (!timingData.scheduledDate || !timingData.scheduledTime)) {
    blockingIssue = { stepId: 'step-2', reason: 'Selecciona la fecha y hora en el Paso 2.' }
  } else if (timingData.type === 'scheduled' && scheduledTooSoon) {
    blockingIssue = { stepId: 'step-2', reason: 'La hora programada debe ser al menos 30 minutos después de la hora actual en el Paso 2.' }
  } else if (timingData.type === 'scheduled' && !isScheduledTimeOpen) {
    blockingIssue = {
      stepId: 'step-2',
      reason: isSharedMultiStoreCart
        ? 'La fecha y hora elegidas no coinciden con el horario compartido de las tiendas del pedido. Ajusta el horario en el Paso 2.'
        : 'La tienda está cerrada en la fecha y hora elegidas. Ajusta el horario en el Paso 2.'
    }
  } else if (timingData.type === 'scheduled' && !cartAvailableForSchedule) {
    blockingIssue = { stepId: 'step-2', reason: 'Algún producto no está disponible para la fecha u hora elegida en el Paso 2.' }
  } else if (!deliveryData.type) {
    blockingIssue = { stepId: 'step-3', reason: 'Selecciona el tipo de entrega (Domicilio o Retiro en tienda) en el Paso 3.' }
  } else if (deliveryData.type === 'delivery' && !selectedLocation) {
    blockingIssue = { stepId: 'step-3', reason: 'Selecciona una dirección de entrega en el Paso 3.' }
  } else if (deliveryData.type === 'delivery' && (!isLocationDeliveryAvailable || isLocationOutOfCoverage)) {
    blockingIssue = {
      stepId: 'step-3',
      reason: locationDeliveryUnavailableReason === 'no_deliveries_in_zone'
        ? 'No hay repartidores disponibles en tu zona. Cambia de ubicación o elige Retiro en tienda en el Paso 3.'
        : 'La ubicación seleccionada está fuera de cobertura. Elige otra dirección o Retiro en tienda en el Paso 3.'
    }
  } else if (deliveryData.type === 'delivery' && !calculatingTariff && !hasValidTariff) {
    blockingIssue = { stepId: 'step-3', reason: 'No se pudo calcular la tarifa de envío. Vuelve a seleccionar tu ubicación en el Paso 3.' }
  } else if (total > 0 && !paymentData.method) {
    blockingIssue = { stepId: 'step-4', reason: 'Selecciona un método de pago en el Paso 4.' }
  } else if (total > 0 && paymentData.method === 'cash' && !acceptsCash) {
    blockingIssue = { stepId: 'step-4', reason: 'Esta tienda no acepta pagos en efectivo. Elige transferencia en el Paso 4.' }
  } else if (total > 0 && paymentData.method === 'transfer' && !acceptsTransfer) {
    blockingIssue = { stepId: 'step-4', reason: 'Esta tienda no acepta pagos por transferencia. Elige efectivo en el Paso 4.' }
  } else if (total > 0 && paymentData.method === 'transfer' && !hasSelectedStoreAccount && !paymentData.selectedBank) {
    blockingIssue = { stepId: 'step-4', reason: 'Selecciona una cuenta bancaria en el Paso 4.' }
  } else if (total > 0 && paymentData.method === 'transfer' && !paymentData.receiptImageUrl) {
    blockingIssue = { stepId: 'step-4', reason: 'Sube el comprobante de transferencia en el Paso 4 para continuar.' }
  }

  return {
    stepOk: { 1: step1Ok, 2: step2Ok, 3: step3Ok, 4: step4Ok },
    maxVisibleStep,
    blockingIssue,
    stepErrors
  }
}

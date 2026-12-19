import { BankAccount, Business } from '@/types'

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

  const today = new Date().toISOString().split('T')[0]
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

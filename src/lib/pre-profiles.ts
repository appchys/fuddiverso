export interface PreProfileOtherLink {
  label: string
  url: string
}

export interface PublicPreProfile {
  id: string
  slug: string
  name: string
  category: string
  sector: string
  address: string
  shortAddress?: string
  phone: string
  internationalPhone?: string
  whatsapp?: string
  whatsapps?: string[]
  email?: string
  website?: string
  instagram?: string
  facebook?: string
  tiktok?: string
  otherLinks?: PreProfileOtherLink[]
  description?: string
  openingHours?: string[]
  priceLevel?: string
  services?: string[]
  googleMapsUri?: string
  rating?: number | null
  userRatingCount?: number | null
  image: string
  photoAttribution?: { displayName: string; uri: string } | null
  location: { lat: number; lng: number } | null
  source: 'manual' | 'openstreetmap'
  osmId?: string
  googlePlaceId?: string
  published: boolean
}

export interface SuggestedFuddiProduct {
  id: string
  slug?: string
  name: string
  description: string
  price: number
  image: string
  businessId: string
  businessName: string
  businessUsername: string
  businessImage?: string
  category?: string
}

export const FUDDI_ADMIN_WHATSAPP = '593984612236'

/**
 * Convierte un nombre o texto en un slug URL limpio (solo minúsculas y números,
 * igual que el formato de username de tiendas en Fuddi).
 */
export function slugifyPreProfileName(text: string): string {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 60)
}

/**
 * Normaliza un número ecuatoriano a formato comparable de 10 dígitos locales (ej. "0969918522")
 * o dígitos limpios si es fijo/internacional.
 */
export function normalizePhoneDigits(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('593') && digits.length >= 11) {
    const rest = digits.slice(3)
    return rest.startsWith('0') ? rest : `0${rest}`
  }
  if (digits.length === 9 && digits.startsWith('9')) {
    return `0${digits}`
  }
  return digits
}

/**
 * Determina si un teléfono corresponde a un número celular ecuatoriano (09XXXXXXXX o +593 9XXXXXXXX).
 */
export function isMobilePhoneForWhatsApp(raw: string): boolean {
  const digits = String(raw || '').replace(/\D/g, '')
  if (!digits) return false
  if (/^09\d{8}$/.test(digits)) return true
  if (/^9\d{8}$/.test(digits)) return true
  if (/^5939\d{8}$/.test(digits)) return true
  if (/^59309\d{8}$/.test(digits)) return true
  return false
}

/**
 * Convierte un número celular a formato internacional wa.me (ej. "593969918522").
 */
export function toWhatsAppNumber(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '')
  if (!digits) return ''
  if (/^5939\d{8}$/.test(digits)) return digits
  if (/^59309\d{8}$/.test(digits)) return `593${digits.slice(4)}`
  if (/^09\d{8}$/.test(digits)) return `593${digits.slice(1)}`
  if (/^9\d{8}$/.test(digits)) return `593${digits}`
  return digits
}

export function buildBusinessMenuWhatsAppUrl(phone: string, businessName: string): string {
  const waNum = toWhatsAppNumber(phone)
  if (!waNum) return ''
  const text = `¡Hola ${businessName}! Vi tu negocio en Fuddi y me gustaría conocer tu menú 😊`
  return `https://wa.me/${waNum}?text=${encodeURIComponent(text)}`
}

export function buildClaimBusinessWhatsAppUrl(businessName: string, slug?: string): string {
  const suffix = slug ? ` (fuddi.shop/${slug})` : ''
  const text = `¡Hola Fuddi! Soy dueño de "${businessName}"${suffix} y quiero reclamar mi local para activar mi menú y pedidos en Fuddi.`
  return `https://wa.me/${FUDDI_ADMIN_WHATSAPP}?text=${encodeURIComponent(text)}`
}

/**
 * Compara si dos números telefónicos corresponden al mismo número (tolerando +593, 0 inicial, espacios, guiones).
 */
export function phonesMatch(phoneA: string, phoneB: string): boolean {
  const a = normalizePhoneDigits(phoneA)
  const b = normalizePhoneDigits(phoneB)
  if (!a || !b || a.length < 7 || b.length < 7) return false
  if (a === b) return true
  const tailA = a.slice(-9)
  const tailB = b.slice(-9)
  return tailA.length === 9 && tailA === tailB
}

export function sanitizeOtherLinks(raw: unknown): PreProfileOtherLink[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item: any) => ({
      label: typeof item?.label === 'string' ? item.label.trim().slice(0, 60) : '',
      url: typeof item?.url === 'string' ? item.url.trim().slice(0, 300) : '',
    }))
    .filter((item) => Boolean(item.url))
    .slice(0, 10)
}

/**
 * Sanitiza y deduplica una lista de números de celular/WhatsApp manteniendo su orden.
 */
export function sanitizeWhatsAppList(
  rawList: unknown,
  fallbackWhatsapp?: string,
  fallbackPhone?: string
): string[] {
  const candidates: string[] = []
  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      if (typeof item === 'string' && item.trim()) {
        candidates.push(item.trim().slice(0, 40))
      }
    }
  }
  if (typeof fallbackWhatsapp === 'string' && fallbackWhatsapp.trim()) {
    candidates.push(fallbackWhatsapp.trim().slice(0, 40))
  }
  if (
    typeof fallbackPhone === 'string' &&
    fallbackPhone.trim() &&
    isMobilePhoneForWhatsApp(fallbackPhone)
  ) {
    candidates.push(fallbackPhone.trim().slice(0, 40))
  }

  const seen = new Set<string>()
  const result: string[] = []
  for (const num of candidates) {
    const key = normalizePhoneDigits(num)
    if (!key || seen.has(key)) continue
    seen.add(key)
    result.push(num)
    if (result.length >= 10) break
  }
  return result
}

/**
 * Devuelve todos los números celulares únicos del pre-perfil para contacto por WhatsApp.
 */
export function getProfileMobileNumbers(profile: {
  whatsapps?: string[]
  whatsapp?: string
  phone?: string
}): string[] {
  return sanitizeWhatsAppList(profile.whatsapps, profile.whatsapp, profile.phone).filter((n) =>
    isMobilePhoneForWhatsApp(n)
  )
}

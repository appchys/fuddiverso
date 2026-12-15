export type ProspectStatus = 'none' | 'contacted' | 'negotiating' | 'discarded'

export interface FuddiStoreLite {
  id: string
  name: string
  username: string
  phone: string
  normalizedPhone: string
  googlePlaceId: string
  coords: { lat: number; lng: number } | null
  isActive: boolean
  isHidden: boolean
  hasImage: boolean
  hasLocation: boolean
  image: string
}

export type FuddiMatchType = 'exact_place_id' | 'phone' | 'proximity_name'

export interface FuddiMatchResult {
  matchType: FuddiMatchType
  confidence: 'exact' | 'high' | 'possible'
  store: FuddiStoreLite
  distanceMeters?: number
}

const GENERIC_RESTAURANT_WORDS = new Set([
  'restaurante',
  'restaurant',
  'picanteria',
  'chifa',
  'asadero',
  'cevicheria',
  'cafeteria',
  'cafe',
  'panaderia',
  'pasteleria',
  'bakery',
  'pizzeria',
  'pizza',
  'hamburgueseria',
  'burger',
  'bar',
  'grill',
  'bistro',
  'fast',
  'food',
  'comida',
  'rapida',
  'comedor',
  'local',
  'tienda',
  'delicias',
  'sabor',
  'sabores',
  'casa',
  'don',
  'dona',
  'el',
  'la',
  'los',
  'las',
  'de',
  'del',
  'en',
  'y',
  'al',
  'con',
  'ecuador',
  'ec',
  'sa',
  'cia',
  'ltda',
])

/**
 * Normaliza un número de teléfono/WhatsApp para cruce confiable (especialmente Ecuador).
 * Devuelve los últimos 9 dígitos para celulares ecuatorianos (9XXXXXXXX) o los dígitos limpios.
 */
export function normalizePhoneForMatch(raw: string): string {
  if (!raw) return ''
  let digits = raw.replace(/\D/g, '')
  if (!digits) return ''

  // Quitar prefijo internacional Ecuador: 00593 o 593
  if (digits.startsWith('00593')) {
    digits = digits.slice(5)
  } else if (digits.startsWith('593') && digits.length >= 11) {
    digits = digits.slice(3)
  }

  // Quitar 0 inicial en celulares ecuatorianos (09XXXXXXXX -> 9XXXXXXXX)
  if (digits.length === 10 && digits.startsWith('09')) {
    digits = digits.slice(1)
  }

  // Teléfonos muy cortos no son confiables para cruce
  if (digits.length < 7) return ''
  return digits
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractKeywords(name: string): string[] {
  const normalized = normalizeText(name)
  if (!normalized) return []
  return normalized
    .split(' ')
    .filter((word) => word.length >= 3 && !GENERIC_RESTAURANT_WORDS.has(word))
}

export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

/**
 * Cruza un restaurante escaneado contra el catálogo de tiendas Fuddi en 3 niveles de precisión:
 * 1. Google place_id (Exacto)
 * 2. Teléfono / WhatsApp normalizado (Muy confiable)
 * 3. Proximidad (<= 45m) + palabras clave del nombre (Posible coincidencia)
 */
export function matchRestaurantWithFuddi(
  candidate: {
    id: string
    name: string
    phone: string
    internationalPhone?: string
    location: { lat: number; lng: number }
  },
  fuddiStores: FuddiStoreLite[]
): FuddiMatchResult | null {
  if (!fuddiStores || fuddiStores.length === 0) return null

  // 1. Nivel 1: Google place_id exacto
  if (candidate.id) {
    const byPlaceId = fuddiStores.find(
      (store) => store.googlePlaceId && store.googlePlaceId === candidate.id
    )
    if (byPlaceId) {
      return {
        matchType: 'exact_place_id',
        confidence: 'exact',
        store: byPlaceId,
      }
    }
  }

  // 2. Nivel 2: Número de WhatsApp / celular normalizado
  const candidatePhone = normalizePhoneForMatch(
    candidate.internationalPhone || candidate.phone
  )
  if (candidatePhone) {
    const byPhone = fuddiStores.find(
      (store) => store.normalizedPhone && store.normalizedPhone === candidatePhone
    )
    if (byPhone) {
      return {
        matchType: 'phone',
        confidence: 'high',
        store: byPhone,
      }
    }
  }

  // 3. Nivel 3: Proximidad (<= 45m) + coincidencia de nombre clave
  const hasCandidateCoords =
    Number.isFinite(candidate.location?.lat) &&
    Number.isFinite(candidate.location?.lng) &&
    (Math.abs(candidate.location.lat) > 0.0001 || Math.abs(candidate.location.lng) > 0.0001)

  if (!hasCandidateCoords) return null

  const candidateKeywords = extractKeywords(candidate.name)
  const candidateNormName = normalizeText(candidate.name)
  let bestProximityMatch: FuddiMatchResult | null = null

  for (const store of fuddiStores) {
    if (!store.coords) continue
    const dist = haversineDistanceMeters(
      candidate.location.lat,
      candidate.location.lng,
      store.coords.lat,
      store.coords.lng
    )
    if (dist > 45) continue

    const storeKeywords = extractKeywords(store.name)
    const storeNormName = normalizeText(store.name)

    const sharedKeywords = candidateKeywords.filter((kw) => storeKeywords.includes(kw))
    const substringMatch =
      candidateNormName.length >= 4 &&
      storeNormName.length >= 4 &&
      (candidateNormName.includes(storeNormName) || storeNormName.includes(candidateNormName))

    if (sharedKeywords.length > 0 || substringMatch) {
      if (
        !bestProximityMatch ||
        dist < (bestProximityMatch.distanceMeters ?? Number.POSITIVE_INFINITY)
      ) {
        bestProximityMatch = {
          matchType: 'proximity_name',
          confidence: 'possible',
          store,
          distanceMeters: Math.round(dist),
        }
      }
    }
  }

  return bestProximityMatch
}

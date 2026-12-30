import type { Product } from '@/types'

export interface WrappedPieceStat {
  label: string
  count: number
}

export interface WrappedTopItem {
  name: string
  count: number
  image: string | null
  productId?: string
}

export interface WrappedFoodiePersona {
  title: string
  subtitle: string
  badge: string
}

export interface StoreWrappedGeneralStats {
  businessId: string
  businessName: string
  businessUsername: string
  businessImage: string | null
  year: number
  available: boolean
  totalOrders: number
  uniqueClients: number
  totalItemsSold: number
  freebiesCount: number
  signaturePiece: WrappedPieceStat | null
  otherPieces: WrappedPieceStat[]
  topCombo: WrappedTopItem | null
  topProduct: WrappedTopItem | null
  topProducts: WrappedTopItem[]
  busiestMonth: { label: string; orders: number } | null
  busiestDay: { label: string; orders: number } | null
  peakHourLabel: string | null
  updatedAtMs: number
}

export interface StoreWrappedPersonalStats {
  isLoggedIn: boolean
  clientFirstName: string | null
  ordersCount: number
  totalItems: number
  signatureUnits: number
  signatureLabel: string | null
  favoriteItem: WrappedTopItem | null
  topItems: WrappedTopItem[]
  otherPieces: WrappedPieceStat[]
  firstOrderDateLabel: string | null
  communitySharePercent: number | null
  favoriteDay: string | null
  busiestMonth: string | null
  foodiePersona: WrappedFoodiePersona | null
  freebiesEarned: number
  fanRank: number | null
  totalStoreClients: number
  topPercent: number | null
}

export interface StoreWrappedResponse {
  ok: boolean
  year: number
  available: boolean
  store: StoreWrappedGeneralStats | null
  personal?: StoreWrappedPersonalStats | null
}

export type WrappedSlideKind =
  | 'cover'
  | 'community_number'
  | 'top_item'
  | 'rhythm'
  | 'personal_summary'
  | 'personal_favorite'
  | 'guest_cta'
  | 'empty_personal'
  | 'poster'

export type WrappedEntrySource = 'banner' | 'direct_link'

export const WRAPPED_SLIDE_META: Record<
  WrappedSlideKind,
  { label: string; shortLabel: string; stepOrder: number }
> = {
  cover: { label: 'Portada', shortLabel: '1. Portada', stepOrder: 1 },
  community_number: { label: 'Dato comunidad', shortLabel: '2. Comunidad', stepOrder: 2 },
  top_item: { label: 'Combo / Plato #1', shortLabel: '3. Top #1', stepOrder: 3 },
  rhythm: { label: 'Ritmo y premios', shortLabel: '4. Ritmo', stepOrder: 4 },
  personal_summary: { label: 'Tu resumen', shortLabel: '5. Tu resumen', stepOrder: 5 },
  guest_cta: { label: 'Invitación login', shortLabel: '5. Login', stepOrder: 5 },
  empty_personal: { label: 'Sin pedidos aún', shortLabel: '5. Sin pedidos', stepOrder: 5 },
  personal_favorite: { label: 'Tu ADN Foodie', shortLabel: '6. ADN Foodie', stepOrder: 6 },
  poster: { label: 'Póster final', shortLabel: 'Final (Póster)', stepOrder: 7 },
}

export const WRAPPED_SLIDE_FUNNEL_ORDER: WrappedSlideKind[] = [
  'cover',
  'community_number',
  'top_item',
  'rhythm',
  'personal_summary',
  'guest_cta',
  'empty_personal',
  'personal_favorite',
  'poster',
]

export function isValidWrappedSlideKind(v: unknown): v is WrappedSlideKind {
  return (
    typeof v === 'string' &&
    Object.prototype.hasOwnProperty.call(WRAPPED_SLIDE_META, v)
  )
}

export interface AdminWrappedFunnelStep {
  slideKey: WrappedSlideKind
  label: string
  shortLabel: string
  count: number
  percent: number
}

export interface AdminWrappedStoreRow {
  businessId: string
  businessName: string
  businessUsername: string
  businessImage: string | null
  views: number
  uniqueViewers: number
  loggedInViews: number
  guestViews: number
  completedViews: number
  completionRate: number
  sharedCount: number
  downloadedCount: number
  avgSlidesReached: number
}

export interface AdminWrappedViewRow {
  viewId: string
  businessId: string
  businessName: string
  businessUsername: string
  clientId: string | null
  clientName: string | null
  clientPhone: string | null
  isLoggedIn: boolean
  visitorId: string | null
  viewerKey: string
  maxSlideIndex: number
  maxSlideNumber: number
  totalSlides: number
  maxSlideKey: WrappedSlideKind
  maxSlideLabel: string
  visitedSlides: WrappedSlideKind[]
  completed: boolean
  hasPersonalData: boolean
  personalOrdersCount: number | null
  shared: boolean
  downloadedPoster: boolean
  loginClicked: boolean
  entrySource: WrappedEntrySource
  durationSec: number
  startedAt: string
  lastSeenAt: string
}

export interface AdminWrappedMetrics {
  summary: {
    totalViews: number
    uniqueViewers: number
    loggedInViews: number
    guestViews: number
    completedViews: number
    completionRate: number
    sharedCount: number
    downloadedCount: number
    loginClicks: number
    avgSlidesReached: number
    avgDurationSec: number
  }
  funnel: AdminWrappedFunnelStep[]
  byStore: AdminWrappedStoreRow[]
  recentViews: AdminWrappedViewRow[]
}

export interface WrappedOrderItemInput {
  id?: string
  productId?: string
  name?: string
  variant?: string | { name?: string }
  variantName?: string
  quantity?: number | string
  isCombo?: boolean
  comboSelection?: Record<string, number>
  product?: { id?: string; name?: string; image?: string }
}

const ECUADOR_OFFSET_MS = -5 * 60 * 60 * 1000
const EMOJI_AND_SYMBOLS_REGEX = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF]|[\uFE0F]/g
const NON_COUNT_CULINARY_REGEX =
  /^(?:3\s+leches|tres\s+leches|4\s+quesos|cuatro\s+quesos|5\s+quesos|cinco\s+quesos|7\s*up|\d+\s*(?:ml|cc|gr|g|oz|l|lt|lts|litro|litros)\b)/i
const PACK_VARIANT_REGEX =
  /(?:cajita|caja|box|paquete|pack|porci[oó]n)\s*(?:de\s*)?(\d{1,3})\s*(?:unidades|unid|uds|pcs|piezas)?/i
const LEADING_COUNT_REGEX = /(?:^|\s)(\d{1,3})\s*(?:x|\*)?\s+([a-záéíóúñ][a-záéíóúñ\s]{2,})/i
const COMBO_PAIR_REGEX = /\d+\s+[a-záéíóúñ]+\s+y\s+\d+\s+[a-záéíóúñ]+/i

export const SPANISH_MONTHS = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
]

export const SPANISH_DAYS = [
  'Domingo',
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
]

export function getWrappedYear(now: Date = new Date()): number {
  const ec = new Date(now.getTime() + ECUADOR_OFFSET_MS)
  const year = ec.getUTCFullYear()
  const monthIndex = ec.getUTCMonth() // 0 = enero
  const day = ec.getUTCDate()
  if (monthIndex === 0 && day <= 20) {
    return year - 1
  }
  return year
}

export function getEcuadorDateParts(ms: number): {
  year: number
  monthIndex: number
  dayOfWeek: number
  hour: number
} {
  const ec = new Date(ms + ECUADOR_OFFSET_MS)
  return {
    year: ec.getUTCFullYear(),
    monthIndex: ec.getUTCMonth(),
    dayOfWeek: ec.getUTCDay(),
    hour: ec.getUTCHours(),
  }
}

export function formatSpanishShortDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const ec = new Date(ms + ECUADOR_OFFSET_MS)
  const day = ec.getUTCDate()
  const monthName = (SPANISH_MONTHS[ec.getUTCMonth()] || '').toLowerCase()
  if (!day || !monthName) return ''
  return `${day} de ${monthName}`
}

export function getItemVariantString(item: WrappedOrderItemInput): string {
  if (typeof item.variantName === 'string' && item.variantName.trim()) {
    return item.variantName.trim()
  }
  if (typeof item.variant === 'string' && item.variant.trim()) {
    return item.variant.trim()
  }
  if (item.variant && typeof item.variant === 'object' && typeof item.variant.name === 'string') {
    return item.variant.name.trim()
  }
  return ''
}

export function isFreebieItem(item: {
  id?: string
  productId?: string
  name?: string
  variant?: string | { name?: string }
  variantName?: string
}): boolean {
  const pid = String(item.productId || item.id || '').trim().toLowerCase()
  if (pid === 'premio') return true
  const rawName = String(item.name || '').trim()
  if (rawName.indexOf('🎁') !== -1) return true
  if (/\bgratis\b/i.test(rawName)) return true
  const variant = getItemVariantString(item as WrappedOrderItemInput)
  if (variant.indexOf('🎁') !== -1 || /\bgratis\b/i.test(variant)) return true
  return false
}

export function cleanDisplayItemName(raw: string): string {
  return String(raw || '')
    .replace(EMOJI_AND_SYMBOLS_REGEX, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const WRAPPED_STOP_WORDS = new Set([
  'de',
  'del',
  'la',
  'el',
  'los',
  'las',
  'y',
  'con',
  'en',
  'para',
  'por',
  'clasico',
  'clasica',
  'clasicos',
  'clasicas',
  'variado',
  'variada',
  'variados',
  'variadas',
  'surtido',
  'surtida',
  'surtidos',
  'surtidas',
  'especial',
  'especiales',
  'premium',
  'combo',
  'mix',
  'box',
])

function stripAccentsLower(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[áàâäã]/g, 'a')
    .replace(/[éèêë]/g, 'e')
    .replace(/[íìîï]/g, 'i')
    .replace(/[óòôöõ]/g, 'o')
    .replace(/[úùûü]/g, 'u')
    .replace(/ñ/g, 'n')
    .replace(/\s+/g, ' ')
    .trim()
}

function stemCandidates(token: string): string[] {
  const out: string[] = [token]
  if (token.length > 3 && /s$/.test(token)) {
    out.push(token.slice(0, -1))
  }
  if (token.length > 4 && /(?:l|r|n|d|z|s)es$/.test(token)) {
    out.push(token.slice(0, -2))
  }
  return out
}

function extractSignificantTokenGroups(text: string): string[][] {
  const norm = stripAccentsLower(text).replace(/[^a-z0-9\s]/g, ' ')
  const rawTokens = norm.split(/\s+/).filter(Boolean)
  const groups: string[][] = []
  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i]
    if (/^\d+$/.test(tok)) continue
    if (WRAPPED_STOP_WORDS.has(tok)) continue
    groups.push(stemCandidates(tok))
  }
  return groups
}

function normalizeOptionListVariant(variant: string): string {
  const match = variant.match(/^([a-zA-ZáéíóúÁÉÍÓÚñÑ\s]{2,24}):\s*(.+)$/)
  if (!match) return variant
  const prefix = match[1].trim()
  if (/^combo$/i.test(prefix)) return variant
  const rest = match[2].trim()
  if (rest.indexOf(',') === -1) return variant
  const parts = rest
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length < 2) return variant
  const sorted = parts.slice().sort((a, b) =>
    stripAccentsLower(a).localeCompare(stripAccentsLower(b))
  )
  return `${prefix}: ${sorted.join(', ')}`
}

export function normalizeWrappedItemKey(displayName: string): string {
  return stripAccentsLower(cleanDisplayItemName(displayName))
}

export function formatWrappedItemName(
  productName: string,
  variantName?: string | null
): string {
  const cleanProd = cleanDisplayItemName(productName)
  const rawCleanVar = cleanDisplayItemName(String(variantName || ''))
  const cleanVar = rawCleanVar ? normalizeOptionListVariant(rawCleanVar) : ''

  if (!cleanVar) return cleanProd
  if (!cleanProd) return cleanVar

  if (/^combo\s*:/i.test(cleanVar) && cleanVar.length > 48) {
    return cleanProd
  }

  const normProd = stripAccentsLower(cleanProd)
  const normVar = stripAccentsLower(cleanVar)

  if (normVar === normProd) return cleanProd
  if (normVar.indexOf(normProd) !== -1) return cleanVar
  if (normProd.indexOf(normVar) !== -1) return cleanProd

  const prodTokenGroups = extractSignificantTokenGroups(cleanProd)
  const varStemsSet = new Set<string>()
  const varTokenGroups = extractSignificantTokenGroups(cleanVar)
  for (let i = 0; i < varTokenGroups.length; i++) {
    for (let j = 0; j < varTokenGroups[i].length; j++) {
      varStemsSet.add(varTokenGroups[i][j])
    }
  }

  if (prodTokenGroups.length > 0) {
    let matchedCount = 0
    for (let i = 0; i < prodTokenGroups.length; i++) {
      const candidates = prodTokenGroups[i]
      let matched = false
      for (let j = 0; j < candidates.length; j++) {
        if (varStemsSet.has(candidates[j])) {
          matched = true
          break
        }
      }
      if (matched) matchedCount += 1
    }
    if (matchedCount === prodTokenGroups.length) {
      return cleanVar
    }
    if (cleanVar.indexOf('+') !== -1 && matchedCount >= 1) {
      return cleanVar
    }
  }

  return `${cleanProd} · ${cleanVar}`
}

export function normalizePieceLabel(raw: string, contextHint: string = ''): string {
  const combinedHint = `${raw || ''} ${contextHint || ''}`.toLowerCase()
  let s = String(raw || '')
    .toLowerCase()
    .replace(EMOJI_AND_SYMBOLS_REGEX, '')
    .replace(/\b(?:gratis|premio|promo|extra|porci[oó]n(?:es)?|unidad(?:es)?|uds?|pcs|piezas?)\b/gi, '')
    .replace(
      /\bde\s+(?:carne|pollo|cerdo|queso|camar[oó]n|tocino|bbq|teriyaki|cangrejo|oreo|galak|manjar|nutella|avellana|kinder)\b/gi,
      ''
    )
    .replace(
      /\b(?:bbq|teriyaki|classic|cl[aá]sic[oa]s?|premium|especial(?:es)?|variad[oa]s?|surtid[oa]s?)\b/gi,
      ''
    )
    .replace(/[¡!¿?()\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!s || s.length < 3) return ''
  if (NON_COUNT_CULINARY_REGEX.test(s)) return ''

  if (/wantan/i.test(s)) return 'wantancitos'
  if (/teque[nñ]/i.test(s)) return 'tequeños'
  if (/korokke/i.test(s)) return 'korokkes'
  if (/ar(?:o|ito)s?(?:\s+de\s+cebolla)?/i.test(s)) return 'aros de cebolla'

  // Distinguir estrictamente cinnamon rolls vs rolls de sushi
  if (/cinnamon|cinna\s*roll|mini\s*rolls?/i.test(s) || (/cinnamon/i.test(combinedHint) && /roll/i.test(s))) {
    return 'cinnamon rolls'
  }
  if (
    /sushi|california|tempura|philadelphia|maki|kamikama|nigiri/i.test(s) ||
    (/sushi/i.test(combinedHint) && /roll/i.test(s))
  ) {
    return 'rolls de sushi'
  }

  return s
}

function extractPiecesFromText(text: string, contextHint: string = ''): WrappedPieceStat[] {
  const cleanedFull = String(text || '')
    .replace(EMOJI_AND_SYMBOLS_REGEX, '')
    .replace(/^mix\s+de\s+/i, '')
    .replace(/^combo\s+(?:de\s+)?/i, '')
    .trim()

  if (!cleanedFull) return []
  if (NON_COUNT_CULINARY_REGEX.test(cleanedFull)) return []

  const parts = cleanedFull.split(/\s*(?:\+|,|\s+y\s+)\s*/i).filter(Boolean)
  const results: WrappedPieceStat[] = []

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i].trim()
    if (!part || NON_COUNT_CULINARY_REGEX.test(part)) continue

    const match = part.match(LEADING_COUNT_REGEX)
    if (!match) continue

    const count = parseInt(match[1], 10)
    const rest = match[2].trim()
    if (count <= 0 || count > 300) continue
    if (NON_COUNT_CULINARY_REGEX.test(`${count} ${rest}`)) continue
    if (/^(?:ml|cc|gr|g|oz|l|lt|lts|litro|litros|leches|quesos|up)\b/i.test(rest)) continue

    const label = normalizePieceLabel(rest, contextHint)
    if (label) {
      results.push({ label, count })
    }
  }

  return results
}

function getSafeQuantity(rawQty: number | string | undefined): number {
  const n = Number(rawQty)
  if (!Number.isFinite(n) || n <= 0) return 1
  return Math.min(500, Math.round(n))
}

export function extractPiecesFromItem(
  item: WrappedOrderItemInput,
  catalogProduct?: Partial<Product> | null
): WrappedPieceStat[] {
  const qty = getSafeQuantity(item.quantity)
  const rawName = String(item.name || item.product?.name || '').trim()
  const variantStr = getItemVariantString(item)
  const contextHint = `${catalogProduct?.category || ''} ${catalogProduct?.name || ''}`
  const results: WrappedPieceStat[] = []

  const pushPiece = (label: string, count: number) => {
    if (!label || !Number.isFinite(count) || count <= 0) return
    results.push({ label, count: Math.round(count) })
  }

  // 1. Ingredientes explícitos en la variante del catálogo
  if (catalogProduct && Array.isArray(catalogProduct.variants) && variantStr) {
    const lowerVar = variantStr.toLowerCase()
    const matchedVar = catalogProduct.variants.find(
      (v) => typeof v?.name === 'string' && v.name.trim().toLowerCase() === lowerVar
    )
    if (matchedVar && Array.isArray(matchedVar.ingredients) && matchedVar.ingredients.length > 0) {
      for (let i = 0; i < matchedVar.ingredients.length; i++) {
        const ing = matchedVar.ingredients[i]
        const ingLabel = normalizePieceLabel(String(ing?.name || ''), contextHint)
        const ingQty = Number(ing?.quantity) || 1
        if (ingLabel && ingQty > 0) {
          pushPiece(ingLabel, ingQty * qty)
        }
      }
      if (results.length > 0) return results
    }
  }

  // 2. comboSelection (ej. Arma tu Mix)
  if (item.comboSelection && typeof item.comboSelection === 'object') {
    const entries = Object.entries(item.comboSelection)
    for (let i = 0; i < entries.length; i++) {
      const [vName, rawVQty] = entries[i]
      const vQty = Number(rawVQty) || 0
      if (vQty <= 0) continue

      let resolvedFromVar = false
      if (catalogProduct && Array.isArray(catalogProduct.variants)) {
        const lowerV = vName.trim().toLowerCase()
        const matchedVar = catalogProduct.variants.find(
          (v) => typeof v?.name === 'string' && v.name.trim().toLowerCase() === lowerV
        )
        if (matchedVar && Array.isArray(matchedVar.ingredients) && matchedVar.ingredients.length > 0) {
          for (let j = 0; j < matchedVar.ingredients.length; j++) {
            const ing = matchedVar.ingredients[j]
            const ingLabel = normalizePieceLabel(String(ing?.name || ''), contextHint)
            const ingQty = Number(ing?.quantity) || 1
            if (ingLabel && ingQty > 0) {
              pushPiece(ingLabel, ingQty * vQty * qty)
              resolvedFromVar = true
            }
          }
        }
      }

      if (!resolvedFromVar) {
        const parsed = extractPiecesFromText(vName, contextHint)
        for (let j = 0; j < parsed.length; j++) {
          pushPiece(parsed[j].label, parsed[j].count * vQty * qty)
        }
      }
    }
    if (results.length > 0) return results
  }

  // 3. Variante de caja/pack (ej. "Cajita de 12 unidades")
  const packCandidate = variantStr || rawName
  const packMatch = packCandidate.match(PACK_VARIANT_REGEX)
  if (packMatch && catalogProduct?.name) {
    const packCount = parseInt(packMatch[1], 10)
    const prodLabel = normalizePieceLabel(catalogProduct.name, contextHint)
    if (packCount > 0 && packCount <= 200 && prodLabel) {
      pushPiece(prodLabel, packCount * qty)
      return results
    }
  }

  // 4. Parseo multi-segmento en variante o nombre
  const textCandidate = variantStr || rawName
  const fromText = extractPiecesFromText(textCandidate, contextHint)
  if (fromText.length > 0) {
    for (let i = 0; i < fromText.length; i++) {
      pushPiece(fromText[i].label, fromText[i].count * qty)
    }
    return results
  }

  if (variantStr && rawName && variantStr !== rawName) {
    const fromRawName = extractPiecesFromText(rawName, contextHint)
    if (fromRawName.length > 0) {
      for (let i = 0; i < fromRawName.length; i++) {
        pushPiece(fromRawName[i].label, fromRawName[i].count * qty)
      }
      return results
    }
  }

  // 5. Fallback al producto si no es un premio/regalo
  if (!isFreebieItem(item) && (catalogProduct?.name || rawName)) {
    const fallbackLabel = normalizePieceLabel(catalogProduct?.name || rawName, contextHint)
    if (fallbackLabel) {
      pushPiece(fallbackLabel, qty)
    }
  }

  return results
}

export function isComboLikeItem(
  item: WrappedOrderItemInput,
  catalogProduct?: Partial<Product> | null
): boolean {
  if (isFreebieItem(item)) return false
  if (catalogProduct?.isCombo || item.isCombo) return true
  const cat = String(catalogProduct?.category || '').toLowerCase()
  if (/combo|mix|box/i.test(cat)) return true
  const rawName = String(item.name || item.product?.name || '').trim()
  const variantStr = getItemVariantString(item)
  if (/combo|\bmix\b|\+/i.test(rawName)) return true
  if (/\+|combo|\bmix\b/i.test(variantStr)) return true
  if (COMBO_PAIR_REGEX.test(variantStr || rawName)) return true
  return false
}

export function computeClientFanRank(
  ordersCount: number,
  sortedCountsDesc: number[]
): { fanRank: number | null; totalClients: number; topPercent: number | null } {
  const totalClients = sortedCountsDesc.length
  if (ordersCount <= 0 || totalClients === 0) {
    return { fanRank: null, totalClients, topPercent: null }
  }

  let rank = 1
  for (let i = 0; i < totalClients; i++) {
    if (sortedCountsDesc[i] > ordersCount) {
      rank += 1
    } else {
      break
    }
  }

  const effectiveTotal = Math.max(totalClients, rank)
  const topPercent = Math.max(1, Math.min(100, Math.ceil((rank / effectiveTotal) * 100)))
  return { fanRank: rank, totalClients: effectiveTotal, topPercent }
}

export function getFoodiePersona(hourEc: number): WrappedFoodiePersona {
  if (hourEc >= 6 && hourEc <= 11) {
    return {
      title: 'Madrugador Foodie',
      subtitle: 'Empiezas el día con buen sabor.',
      badge: '6 AM – 12 PM',
    }
  }
  if (hourEc >= 12 && hourEc <= 15) {
    return {
      title: 'Rey del Almuerzo',
      subtitle: 'El mediodía siempre sabe mejor contigo.',
      badge: '12 PM – 4 PM',
    }
  }
  if (hourEc >= 16 && hourEc <= 18) {
    return {
      title: 'Team Media Tarde',
      subtitle: 'Especialista en vencer el antojo de la tarde.',
      badge: '4 PM – 7 PM',
    }
  }
  if (hourEc >= 19 && hourEc <= 23) {
    return {
      title: 'Antojo Nocturno',
      subtitle: 'Cuando cae la noche, se pide rico.',
      badge: '7 PM – 12 AM',
    }
  }
  return {
    title: 'Búho del Sabor',
    subtitle: 'Para los verdaderos antojos sin horario.',
    badge: '12 AM – 6 AM',
  }
}

export function formatHourRangeLabel(startHour24: number): string {
  const fmt = (h: number) => {
    const normalized = ((h % 24) + 24) % 24
    const period = normalized >= 12 ? 'PM' : 'AM'
    const hour12 = normalized % 12 === 0 ? 12 : normalized % 12
    return `${hour12}:00 ${period}`
  }
  return `${fmt(startHour24)} – ${fmt(startHour24 + 2)}`
}

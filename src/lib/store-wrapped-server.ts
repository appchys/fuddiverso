import { unstable_cache } from 'next/cache'
import { Timestamp, type Firestore } from 'firebase-admin/firestore'
import { ensureAdminDb } from '@/lib/firebase-admin'
import { normalizeEcuadorianPhone } from '@/lib/validation'
import { isExcludedClientName, isValidRealClientPhone } from '@/lib/top-clients'
import type { Product } from '@/types'
import {
  SPANISH_DAYS,
  SPANISH_MONTHS,
  StoreWrappedGeneralStats,
  StoreWrappedPersonalStats,
  WrappedOrderItemInput,
  WrappedPieceStat,
  WrappedTopItem,
  cleanDisplayItemName,
  computeClientFanRank,
  extractPiecesFromItem,
  formatHourRangeLabel,
  formatSpanishShortDate,
  formatWrappedItemName,
  getEcuadorDateParts,
  getFoodiePersona,
  getItemVariantString,
  getWrappedYear,
  isComboLikeItem,
  isFreebieItem,
  normalizeWrappedItemKey,
} from '@/lib/store-wrapped'

const SNAPSHOT_COLLECTION = 'storeWrappedSnapshots'
const WRAPPED_SNAPSHOT_VERSION = 2
const SNAPSHOT_TTL_MS = 30 * 60 * 1000 // 30 min
const MIN_ORDERS_FOR_WRAPPED = 3
const INVISIBLE_PHONE_CHARS_REGEX = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g
const FIRESTORE_IN_QUERY_LIMIT = 30

export function sanitizePhoneInput(raw: unknown): string {
  return String(raw || '').replace(INVISIBLE_PHONE_CHARS_REGEX, '').trim()
}

export function buildPhoneQueryVariants(
  normalizedPhones: string[],
  rawPhones: string[] = []
): string[] {
  const variants = new Set<string>()
  for (let i = 0; i < normalizedPhones.length; i++) {
    const ph = sanitizePhoneInput(normalizedPhones[i])
    if (!ph) continue
    variants.add(ph)
    if (/^09\d{8}$/.test(ph)) {
      const noZero = ph.slice(1)
      variants.add(`+593${noZero}`)
      variants.add(`593${noZero}`)
      variants.add(`${ph} `)
      variants.add(`\u202A${ph}\u202C`)
      variants.add(`\u202A+593${noZero}\u202C`)
    }
  }
  for (let i = 0; i < rawPhones.length; i++) {
    const rawStr = String(rawPhones[i] || '').trim()
    if (rawStr) variants.add(rawStr)
    const sanitized = sanitizePhoneInput(rawPhones[i])
    if (sanitized) variants.add(sanitized)
  }
  return Array.from(variants)
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

export interface StoreWrappedInternalSnapshot {
  version: number
  general: StoreWrappedGeneralStats
  clientOrderDistribution: number[]
  catalogImageIndex: Record<string, string>
}

function parseTimestampMs(raw: unknown): number {
  if (!raw) return 0
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? 0 : raw.getTime()
  if (typeof (raw as { toMillis?: () => number }).toMillis === 'function') {
    const ms = (raw as { toMillis: () => number }).toMillis()
    return typeof ms === 'number' && !Number.isNaN(ms) ? ms : 0
  }
  if (typeof (raw as { toDate?: () => Date }).toDate === 'function') {
    const d = (raw as { toDate: () => Date }).toDate()
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d.getTime() : 0
  }
  if (typeof (raw as { seconds?: number }).seconds === 'number') {
    return (raw as { seconds: number }).seconds * 1000
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : 0
  }
  if (typeof raw === 'string') {
    const ms = Date.parse(raw)
    return Number.isNaN(ms) ? 0 : ms
  }
  return 0
}

function getYearBoundsUtc(year: number): { startTs: Timestamp; endTs: Timestamp } {
  // 1 ene 00:00:00 Ecuador (UTC-5) = 05:00:00 UTC
  const start = new Date(Date.UTC(year, 0, 1, 5, 0, 0, 0))
  const end = new Date(Date.UTC(year + 1, 0, 1, 5, 0, 0, 0))
  return {
    startTs: Timestamp.fromDate(start),
    endTs: Timestamp.fromDate(end),
  }
}

function getBestKey(counts: number[]): number | null {
  let bestIdx = -1
  let bestVal = 0
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] > bestVal) {
      bestVal = counts[i]
      bestIdx = i
    }
  }
  return bestIdx >= 0 ? bestIdx : null
}

function resolveCatalogProductForItem(
  item: WrappedOrderItemInput,
  prodById: Map<string, Product>
): Product | null {
  const pid = String(item.productId || item.product?.id || item.id || '').trim()
  if (pid && prodById.has(pid)) return prodById.get(pid) || null
  const rawName = String(item.name || item.product?.name || '').trim().toLowerCase()
  if (!rawName) return null
  let found: Product | null = null
  prodById.forEach((p) => {
    if (found) return
    if (p.name && p.name.trim().toLowerCase() === rawName) {
      found = p
    }
  })
  if (found) return found

  const variantMatches: Product[] = []
  prodById.forEach((p) => {
    if (!Array.isArray(p.variants)) return
    for (let i = 0; i < p.variants.length; i++) {
      const vName = String(p.variants[i]?.name || '').trim().toLowerCase()
      if (vName && vName === rawName) {
        variantMatches.push(p)
        break
      }
    }
  })
  return variantMatches.length === 1 ? variantMatches[0] : null
}

function resolveProductImage(
  item: WrappedOrderItemInput,
  prod: Product | null,
  businessImage: string | null,
  variantStr: string = ''
): string | null {
  const cleanVarLower = String(variantStr || '').trim().toLowerCase()
  if (cleanVarLower && prod && Array.isArray(prod.variants)) {
    for (let i = 0; i < prod.variants.length; i++) {
      const v = prod.variants[i]
      if (
        typeof v?.name === 'string' &&
        v.name.trim().toLowerCase() === cleanVarLower &&
        typeof v.image === 'string' &&
        v.image.trim()
      ) {
        return v.image.trim()
      }
    }
  }
  if (prod?.image && typeof prod.image === 'string') return prod.image
  if (item.product?.image && typeof item.product.image === 'string') return item.product.image
  return businessImage
}

function pickBestPeakHourStart(hourCounts: number[]): number | null {
  let bestStart = -1
  let bestSum = 0
  for (let h = 0; h < 24; h++) {
    const sum = hourCounts[h] + hourCounts[(h + 1) % 24]
    if (sum > bestSum) {
      bestSum = sum
      bestStart = h
    }
  }
  return bestStart >= 0 && bestSum > 0 ? bestStart : null
}

export async function computeStoreWrappedGeneral(
  adminDb: Firestore,
  businessId: string,
  year: number
): Promise<StoreWrappedInternalSnapshot | null> {
  const { startTs, endTs } = getYearBoundsUtc(year)

  const [bizSnap, prodsSnap, ordersSnap, deliveriesSnap] = await Promise.all([
    adminDb.collection('businesses').doc(businessId).get(),
    adminDb.collection('products').where('businessId', '==', businessId).get(),
    adminDb
      .collection('orders')
      .where('businessId', '==', businessId)
      .where('createdAt', '>=', startTs)
      .where('createdAt', '<', endTs)
      .select('status', 'items', 'customer', 'createdAt')
      .get(),
    adminDb.collection('deliveries').select('celular').get(),
  ])

  if (!bizSnap.exists) return null
  const bizData = bizSnap.data() || {}
  const businessName = String(bizData.name || 'Tienda').trim()
  const businessUsername = String(bizData.username || businessId).trim()
  const businessImage =
    typeof bizData.image === 'string' && bizData.image.trim() ? bizData.image.trim() : null

  const excludedPhones = new Set<string>()
  const bizPhone = normalizeEcuadorianPhone(sanitizePhoneInput(bizData.phone))
  if (bizPhone) excludedPhones.add(bizPhone)
  deliveriesSnap.forEach((d) => {
    const ph = normalizeEcuadorianPhone(sanitizePhoneInput(d.data()?.celular))
    if (ph) excludedPhones.add(ph)
  })

  const prodById = new Map<string, Product>()
  const catalogImageIndex: Record<string, string> = {}
  prodsSnap.forEach((d) => {
    const p = { id: d.id, ...(d.data() || {}) } as Product
    prodById.set(d.id, p)
    if (p.image && typeof p.image === 'string') {
      catalogImageIndex[d.id] = p.image
    }
  })

  const pieceCounts = new Map<string, number>()
  const productCounts = new Map<
    string,
    { name: string; count: number; image: string | null; productId?: string }
  >()
  const comboCounts = new Map<
    string,
    { name: string; count: number; image: string | null; productId?: string }
  >()
  const clientOrdersMap = new Map<string, number>()
  const monthCounts = new Array<number>(12).fill(0)
  const dayCounts = new Array<number>(7).fill(0)
  const hourCounts = new Array<number>(24).fill(0)

  let totalOrders = 0
  let totalItemsSold = 0
  let freebiesCount = 0

  ordersSnap.forEach((docSnap) => {
    const data = docSnap.data() || {}
    const status = String(data.status || '').toLowerCase()
    if (status !== 'delivered' && status !== 'entregado') return

    totalOrders += 1

    const cust = (data.customer && typeof data.customer === 'object'
      ? data.customer
      : {}) as Record<string, unknown>
    const custPhone = normalizeEcuadorianPhone(sanitizePhoneInput(cust.phone))
    const custName = String(cust.name || '').trim()
    if (
      custPhone &&
      isValidRealClientPhone(custPhone) &&
      !excludedPhones.has(custPhone) &&
      !isExcludedClientName(custName)
    ) {
      clientOrdersMap.set(custPhone, (clientOrdersMap.get(custPhone) || 0) + 1)
    }

    const createdMs = parseTimestampMs(data.createdAt)
    if (createdMs > 0) {
      const parts = getEcuadorDateParts(createdMs)
      if (parts.monthIndex >= 0 && parts.monthIndex < 12) monthCounts[parts.monthIndex] += 1
      if (parts.dayOfWeek >= 0 && parts.dayOfWeek < 7) dayCounts[parts.dayOfWeek] += 1
      if (parts.hour >= 0 && parts.hour < 24) hourCounts[parts.hour] += 1
    }

    const items = Array.isArray(data.items) ? (data.items as WrappedOrderItemInput[]) : []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (!item || typeof item !== 'object') continue
      const qtyRaw = Number(item.quantity)
      const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.min(500, Math.round(qtyRaw)) : 1
      totalItemsSold += qty

      const freebie = isFreebieItem(item)
      if (freebie) {
        freebiesCount += qty
      }

      const prod = resolveCatalogProductForItem(item, prodById)
      const extractedPieces = extractPiecesFromItem(item, prod)
      for (let j = 0; j < extractedPieces.length; j++) {
        const piece = extractedPieces[j]
        pieceCounts.set(piece.label, (pieceCounts.get(piece.label) || 0) + piece.count)
      }

      if (freebie) continue

      const rawName = String(item.name || item.product?.name || '').trim()
      const displayProdName = cleanDisplayItemName(prod?.name || rawName)
      const variantStr = getItemVariantString(item)
      const itemDisplayName = formatWrappedItemName(displayProdName, variantStr)
      const itemImage = resolveProductImage(item, prod, businessImage, variantStr)

      if (itemDisplayName) {
        const prodKey = normalizeWrappedItemKey(itemDisplayName)
        const existingProd = productCounts.get(prodKey)
        if (existingProd) {
          existingProd.count += qty
          if (!existingProd.image && itemImage) existingProd.image = itemImage
        } else {
          productCounts.set(prodKey, {
            name: itemDisplayName,
            count: qty,
            image: itemImage,
            productId: prod?.id || item.productId || item.id,
          })
        }
      }

      if (isComboLikeItem(item, prod) && itemDisplayName) {
        const comboKey = normalizeWrappedItemKey(itemDisplayName)
        const existingCombo = comboCounts.get(comboKey)
        if (existingCombo) {
          existingCombo.count += qty
          if (!existingCombo.image && itemImage) existingCombo.image = itemImage
        } else {
          comboCounts.set(comboKey, {
            name: itemDisplayName,
            count: qty,
            image: itemImage,
            productId: prod?.id || item.productId || item.id,
          })
        }
      }
    }
  })

  const sortedPieces: WrappedPieceStat[] = Array.from(pieceCounts.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count)

  const signaturePiece = sortedPieces.length > 0 ? sortedPieces[0] : null
  const otherPieces = sortedPieces.slice(1, 4)

  const sortedProducts: WrappedTopItem[] = Array.from(productCounts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)

  const sortedCombos: WrappedTopItem[] = Array.from(comboCounts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 1)

  const busiestMonthIdx = getBestKey(monthCounts)
  const busiestDayIdx = getBestKey(dayCounts)
  const peakHourStart = pickBestPeakHourStart(hourCounts)

  const clientOrderDistribution = Array.from(clientOrdersMap.values()).sort((a, b) => b - a)

  const general: StoreWrappedGeneralStats = {
    businessId,
    businessName,
    businessUsername,
    businessImage,
    year,
    available: totalOrders >= MIN_ORDERS_FOR_WRAPPED,
    totalOrders,
    uniqueClients: clientOrderDistribution.length,
    totalItemsSold,
    freebiesCount,
    signaturePiece,
    otherPieces,
    topCombo: sortedCombos[0] || null,
    topProduct: sortedProducts[0] || null,
    topProducts: sortedProducts,
    busiestMonth:
      busiestMonthIdx !== null
        ? { label: SPANISH_MONTHS[busiestMonthIdx], orders: monthCounts[busiestMonthIdx] }
        : null,
    busiestDay:
      busiestDayIdx !== null
        ? { label: SPANISH_DAYS[busiestDayIdx], orders: dayCounts[busiestDayIdx] }
        : null,
    peakHourLabel: peakHourStart !== null ? formatHourRangeLabel(peakHourStart) : null,
    updatedAtMs: Date.now(),
  }

  const snapshot: StoreWrappedInternalSnapshot = {
    version: WRAPPED_SNAPSHOT_VERSION,
    general,
    clientOrderDistribution,
    catalogImageIndex,
  }

  try {
    await adminDb
      .collection(SNAPSHOT_COLLECTION)
      .doc(`${businessId}_${year}`)
      .set(snapshot)
  } catch (err) {
    console.warn('[store-wrapped-server] No se pudo guardar snapshot:', err)
  }

  return snapshot
}

function isValidInternalSnapshot(data: unknown, expectedYear: number): data is StoreWrappedInternalSnapshot {
  if (!data || typeof data !== 'object') return false
  const s = data as Record<string, unknown>
  if (s.version !== WRAPPED_SNAPSHOT_VERSION) return false
  const g = s.general as Record<string, unknown> | undefined
  if (!g || g.year !== expectedYear || typeof g.updatedAtMs !== 'number') return false
  if (!Array.isArray(s.clientOrderDistribution)) return false
  return true
}

async function readOrComputeSnapshot(
  businessId: string,
  year: number
): Promise<StoreWrappedInternalSnapshot | null> {
  const adminDb = ensureAdminDb()
  if (!adminDb || !businessId) return null

  const docId = `${businessId}_${year}`
  try {
    const snap = await adminDb.collection(SNAPSHOT_COLLECTION).doc(docId).get()
    if (snap.exists) {
      const data = snap.data()
      if (
        isValidInternalSnapshot(data, year) &&
        Date.now() - data.general.updatedAtMs < SNAPSHOT_TTL_MS
      ) {
        return data
      }
    }
  } catch (err) {
    console.warn('[store-wrapped-server] Error leyendo snapshot:', err)
  }

  return computeStoreWrappedGeneral(adminDb, businessId, year)
}

export async function getStoreWrappedSnapshotServer(
  businessId: string,
  year: number = getWrappedYear()
): Promise<StoreWrappedInternalSnapshot | null> {
  const cachedFn = unstable_cache(
    async () => readOrComputeSnapshot(businessId, year),
    ['store-wrapped-v2', businessId, String(year)],
    {
      revalidate: 300,
      tags: ['store-wrapped', `store-wrapped:${businessId}`],
    }
  )
  return cachedFn()
}

export async function getClientStoreWrappedPersonalServer(params: {
  businessId: string
  year: number
  clientId?: string
  phone?: string
  additionalPhones?: string[]
  internalSnapshot: StoreWrappedInternalSnapshot
}): Promise<StoreWrappedPersonalStats | null> {
  const adminDb = ensureAdminDb()
  if (!adminDb) return null

  const normalizedPhoneSet = new Set<string>()
  const rawPhoneSet = new Set<string>()
  const addPhone = (raw?: string) => {
    const rawTrimmed = String(raw || '').trim()
    if (rawTrimmed) rawPhoneSet.add(rawTrimmed)
    const sanitized = sanitizePhoneInput(raw)
    if (sanitized) rawPhoneSet.add(sanitized)
    const np = normalizeEcuadorianPhone(sanitized)
    if (np) normalizedPhoneSet.add(np)
  }

  addPhone(params.phone)
  if (Array.isArray(params.additionalPhones)) {
    for (let i = 0; i < params.additionalPhones.length; i++) {
      addPhone(params.additionalPhones[i])
    }
  }

  let clientFirstName: string | null = null
  const mergeClientDocData = (cData: Record<string, unknown>) => {
    if (!clientFirstName) {
      const rawFullName = String(cData.nombres || '').trim()
      if (rawFullName && !isExcludedClientName(rawFullName)) {
        clientFirstName = rawFullName.split(/\s+/)[0] || null
      }
    }
    addPhone(String(cData.celular || ''))
    if (Array.isArray(cData.additionalPhones)) {
      for (let i = 0; i < cData.additionalPhones.length; i++) {
        addPhone(String(cData.additionalPhones[i] || ''))
      }
    }
  }

  if (params.clientId) {
    try {
      const clientSnap = await adminDb.collection('clients').doc(params.clientId).get()
      if (clientSnap.exists) {
        mergeClientDocData(clientSnap.data() || {})
      }
    } catch (err) {
      console.warn('[store-wrapped-server] Error leyendo cliente por ID:', err)
    }
  }

  const primaryNormalizedPhone = Array.from(normalizedPhoneSet)[0]
  if (primaryNormalizedPhone) {
    try {
      const phoneMatchSnap = await adminDb
        .collection('clients')
        .where('celular', '==', primaryNormalizedPhone)
        .limit(3)
        .get()
      phoneMatchSnap.forEach((docSnap) => {
        mergeClientDocData(docSnap.data() || {})
      })
    } catch (err) {
      console.warn('[store-wrapped-server] Error buscando cliente por celular:', err)
    }
  }

  const normalizedPhones = Array.from(normalizedPhoneSet)
  const rawPhones = Array.from(rawPhoneSet)
  const phoneVariants = buildPhoneQueryVariants(normalizedPhones, rawPhones)
  if (phoneVariants.length === 0) return null

  const phoneChunks = chunkArray(phoneVariants, FIRESTORE_IN_QUERY_LIMIT)
  const { startTs, endTs } = getYearBoundsUtc(params.year)
  const [prodsSnap, ...orderSnaps] = await Promise.all([
    adminDb.collection('products').where('businessId', '==', params.businessId).get(),
    ...phoneChunks.map((chunk) =>
      adminDb
        .collection('orders')
        .where('customer.phone', 'in', chunk)
        .where('createdAt', '>=', startTs)
        .where('createdAt', '<', endTs)
        .orderBy('createdAt', 'desc')
        .select('businessId', 'status', 'items', 'createdAt', 'customer')
        .get()
        .catch((err) => {
          console.error('[store-wrapped-server] Error consultando pedidos del cliente:', err)
          throw err
        })
    ),
  ])

  const prodById = new Map<string, Product>()
  prodsSnap.forEach((d) => {
    prodById.set(d.id, { id: d.id, ...(d.data() || {}) } as Product)
  })

  const seenOrderIds = new Set<string>()
  const storeSignatureLabel = params.internalSnapshot.general.signaturePiece?.label || null
  const storeSignatureCount = params.internalSnapshot.general.signaturePiece?.count || 0
  const businessImage = params.internalSnapshot.general.businessImage

  const personalPieceCounts = new Map<string, number>()
  const favCounts = new Map<
    string,
    { name: string; count: number; image: string | null; productId?: string }
  >()
  const monthCounts = new Array<number>(12).fill(0)
  const dayCounts = new Array<number>(7).fill(0)
  const hourCounts = new Array<number>(24).fill(0)

  let ordersCount = 0
  let totalItems = 0
  let freebiesEarned = 0
  let earliestOrderMs = 0

  for (let sIdx = 0; sIdx < orderSnaps.length; sIdx++) {
    const snap = orderSnaps[sIdx]
    snap.forEach((docSnap) => {
      if (seenOrderIds.has(docSnap.id)) return
      const data = docSnap.data() || {}
      if (data.businessId !== params.businessId) return
      const status = String(data.status || '').toLowerCase()
      if (status !== 'delivered' && status !== 'entregado') return

      seenOrderIds.add(docSnap.id)
      ordersCount += 1

      if (!clientFirstName) {
        const custObj =
          data.customer && typeof data.customer === 'object'
            ? (data.customer as Record<string, unknown>)
            : null
        const fallbackName = String(custObj?.name || '').trim()
        if (fallbackName && !isExcludedClientName(fallbackName)) {
          clientFirstName = fallbackName.split(/\s+/)[0] || null
        }
      }

      const createdMs = parseTimestampMs(data.createdAt)
      if (createdMs > 0) {
        if (earliestOrderMs === 0 || createdMs < earliestOrderMs) {
          earliestOrderMs = createdMs
        }
        const parts = getEcuadorDateParts(createdMs)
        if (parts.monthIndex >= 0 && parts.monthIndex < 12) monthCounts[parts.monthIndex] += 1
        if (parts.dayOfWeek >= 0 && parts.dayOfWeek < 7) dayCounts[parts.dayOfWeek] += 1
        if (parts.hour >= 0 && parts.hour < 24) hourCounts[parts.hour] += 1
      }

      const items = Array.isArray(data.items) ? (data.items as WrappedOrderItemInput[]) : []
      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        if (!item || typeof item !== 'object') continue
        const qtyRaw = Number(item.quantity)
        const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.min(500, Math.round(qtyRaw)) : 1
        totalItems += qty

        const freebie = isFreebieItem(item)
        if (freebie) freebiesEarned += qty

        const prod = resolveCatalogProductForItem(item, prodById)
        const pieces = extractPiecesFromItem(item, prod)
        for (let j = 0; j < pieces.length; j++) {
          const piece = pieces[j]
          if (piece.label && piece.count > 0) {
            personalPieceCounts.set(
              piece.label,
              (personalPieceCounts.get(piece.label) || 0) + piece.count
            )
          }
        }

        if (freebie) continue
        const rawName = String(item.name || item.product?.name || '').trim()
        const variantStr = getItemVariantString(item)
        const favName = formatWrappedItemName(prod?.name || rawName, variantStr)
        if (favName) {
          const key = normalizeWrappedItemKey(favName)
          const img = resolveProductImage(item, prod, businessImage, variantStr)
          const existing = favCounts.get(key)
          if (existing) {
            existing.count += qty
            if (!existing.image && img) existing.image = img
          } else {
            favCounts.set(key, {
              name: favName,
              count: qty,
              image: img,
              productId: prod?.id || item.productId || item.id,
            })
          }
        }
      }
    })
  }

  const sortedPersonalPieces: WrappedPieceStat[] = Array.from(personalPieceCounts.entries())
    .map(([label, count]) => ({ label, count }))
    .filter((p) => p.count > 0)
    .sort((a, b) => b.count - a.count)

  const signatureLabel = storeSignatureLabel || sortedPersonalPieces[0]?.label || null
  const signatureUnits = signatureLabel ? personalPieceCounts.get(signatureLabel) || 0 : 0
  const otherPieces = sortedPersonalPieces
    .filter((p) => p.label !== signatureLabel)
    .slice(0, 2)

  let communitySharePercent: number | null = null
  if (
    signatureUnits > 0 &&
    storeSignatureLabel &&
    signatureLabel === storeSignatureLabel &&
    storeSignatureCount > 0
  ) {
    const pct = Math.round((signatureUnits / storeSignatureCount) * 1000) / 10
    if (pct >= 0.5) communitySharePercent = pct
  }

  const topItems = Array.from(favCounts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
  const favoriteItem = topItems[0] || null
  const firstOrderDateLabel =
    earliestOrderMs > 0 ? formatSpanishShortDate(earliestOrderMs) || null : null
  const bestMonthIdx = getBestKey(monthCounts)
  const bestDayIdx = getBestKey(dayCounts)
  const bestHourIdx = getBestKey(hourCounts)
  const rankInfo = computeClientFanRank(
    ordersCount,
    params.internalSnapshot.clientOrderDistribution
  )

  return {
    isLoggedIn: true,
    clientFirstName,
    ordersCount,
    totalItems,
    signatureUnits,
    signatureLabel,
    favoriteItem,
    topItems,
    otherPieces,
    firstOrderDateLabel,
    communitySharePercent,
    favoriteDay: bestDayIdx !== null ? SPANISH_DAYS[bestDayIdx] : null,
    busiestMonth: bestMonthIdx !== null ? SPANISH_MONTHS[bestMonthIdx] : null,
    foodiePersona: bestHourIdx !== null ? getFoodiePersona(bestHourIdx) : null,
    freebiesEarned,
    fanRank: rankInfo.fanRank,
    totalStoreClients: rankInfo.totalClients,
    topPercent: rankInfo.topPercent,
  }
}

import crypto from 'crypto'
import { revalidateTag } from 'next/cache'
import { unstable_cache } from 'next/cache'
import { Timestamp, type Firestore, type WriteBatch } from 'firebase-admin/firestore'
import { ensureAdminDb } from '@/lib/firebase-admin'
import { getAllowedAdminEmails } from '@/lib/admin-auth'
import { normalizeEcuadorianPhone } from '@/lib/validation'
import { getClientInitials } from '@/lib/avatar-utils'
import {
  TopClientEntry,
  TopClientsPayload,
  formatShortClientName,
  getEcuadorCurrentMonthInfo,
  isExcludedClientName,
  isValidRealClientPhone,
} from '@/lib/top-clients'

const SNAPSHOT_COLLECTION = 'appConfig'
const SNAPSHOT_DOC_ID = 'fuddiverso_top_clients'
const ALL_TIME_COLLECTION = 'leaderboardAllTime'
const MONTHLY_COLLECTION = 'leaderboardMonthly'
const MONTHLY_CLIENTS_SUBCOLLECTION = 'clients'
const LEDGER_COLLECTION = 'leaderboardOrderLedger'
const STATE_COLLECTION = 'leaderboardState'
const STATE_DOC_ID = 'top_clients_sync'

const LEADERBOARD_VERSION = 2
const TOP_CLIENTS_STALE_MS = 10 * 60 * 1000 // 10 min
const EXCLUSIONS_TTL_MS = 6 * 60 * 60 * 1000 // 6 horas
const WATERMARK_OVERLAP_MS = 5 * 60 * 1000 // 5 min
const SEED_LEDGER_WINDOW_MS = 7 * 24 * 60 * 60 * 1000 // 7 días
const MAX_BATCH_OPS = 400
const ECUADOR_OFFSET_MS = -5 * 60 * 60 * 1000

let inFlightSync: Promise<TopClientsPayload | null> | null = null

interface ClientRecord {
  id: string
  nombres: string
  celular: string
  additionalPhones: string[]
  photoURL: string
  email: string
  googleEmail: string
  lastLoginAtMs: number
  updatedAtMs: number
  hasPin: boolean
}

interface LeaderboardDoc {
  ordersCount: number
  storesCount: number
  storeIds: string[]
  displayName: string
  initials: string
  avatarSeed: string
  photoURL: string | null
  lastOrderAtMs: number
}

interface SyncStateDoc {
  version: number
  seeded: boolean
  seededAtMs: number
  lastSyncedOrderMs: number
  lastSyncAtMs: number
  excludedPhones: string[]
  excludedEmails: string[]
  exclusionsUpdatedAtMs: number
}

interface SeedAggregate {
  canonicalPhone: string
  rawName: string
  rawNameFromActiveClient: boolean
  photoURL: string
  ordersCount: number
  stores: Set<string>
  lastOrderAtMs: number
  orderNameCounts: Map<string, { count: number; latestMs: number }>
}

function getEcuadorMonthKeyFromMs(ms: number): string {
  const ec = new Date(ms + ECUADOR_OFFSET_MS)
  const year = ec.getUTCFullYear()
  const monthIndex = ec.getUTCMonth()
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}`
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

function computeAvatarSeed(canonicalPhone: string): string {
  return crypto.createHash('sha256').update(canonicalPhone).digest('hex').slice(0, 12)
}

function cleanNameLength(raw: string): number {
  return String(raw || '')
    .replace(/\([^)]*\)/g, ' ')
    .trim()
    .replace(/\s+/g, ' ').length
}

function shouldReplaceClient(existing: ClientRecord, candidate: ClientRecord): boolean {
  const existingValidName = !isExcludedClientName(existing.nombres)
  const candidateValidName = !isExcludedClientName(candidate.nombres)
  if (candidateValidName !== existingValidName) return candidateValidName

  const existingHasPhoto = Boolean(existing.photoURL)
  const candidateHasPhoto = Boolean(candidate.photoURL)
  if (candidateHasPhoto !== existingHasPhoto) return candidateHasPhoto

  const existingHasLogin = existing.lastLoginAtMs > 0
  const candidateHasLogin = candidate.lastLoginAtMs > 0
  if (candidateHasLogin !== existingHasLogin) return candidateHasLogin
  if (candidateHasLogin && existingHasLogin && candidate.lastLoginAtMs !== existing.lastLoginAtMs) {
    return candidate.lastLoginAtMs > existing.lastLoginAtMs
  }

  if (candidate.hasPin !== existing.hasPin) return candidate.hasPin

  if (candidate.additionalPhones.length !== existing.additionalPhones.length) {
    return candidate.additionalPhones.length > existing.additionalPhones.length
  }

  if (candidate.updatedAtMs !== existing.updatedAtMs) {
    return candidate.updatedAtMs > existing.updatedAtMs
  }

  return cleanNameLength(candidate.nombres) > cleanNameLength(existing.nombres)
}

function pickBestOrderName(
  orderNameCounts: Map<string, { count: number; latestMs: number }>
): string {
  let bestName = ''
  let bestCount = 0
  let bestLatestMs = 0
  orderNameCounts.forEach((stats, name) => {
    if (
      stats.count > bestCount ||
      (stats.count === bestCount && stats.latestMs > bestLatestMs)
    ) {
      bestName = name
      bestCount = stats.count
      bestLatestMs = stats.latestMs
    }
  })
  return bestName
}

function resolveAggregateFinalName(agg: SeedAggregate): string {
  if (agg.rawNameFromActiveClient && !isExcludedClientName(agg.rawName)) {
    return agg.rawName
  }
  const bestOrderName = pickBestOrderName(agg.orderNameCounts)
  if (bestOrderName) {
    return bestOrderName
  }
  return agg.rawName || 'Cliente'
}

function isValidEntry(entry: unknown): entry is TopClientEntry {
  if (!entry || typeof entry !== 'object') return false
  const e = entry as Record<string, unknown>
  return (
    (e.rank === 1 || e.rank === 2 || e.rank === 3) &&
    typeof e.displayName === 'string' &&
    typeof e.initials === 'string' &&
    typeof e.avatarSeed === 'string' &&
    (e.photoURL === null || typeof e.photoURL === 'string') &&
    typeof e.ordersCount === 'number' &&
    typeof e.storesCount === 'number'
  )
}

function isValidPayloadShape(data: unknown): data is TopClientsPayload {
  if (!data || typeof data !== 'object') return false
  const p = data as Record<string, unknown>
  return (
    typeof p.monthKey === 'string' &&
    typeof p.monthLabel === 'string' &&
    typeof p.updatedAtMs === 'number' &&
    Array.isArray(p.monthly) &&
    Array.isArray(p.allTime) &&
    p.monthly.every(isValidEntry) &&
    p.allTime.every(isValidEntry)
  )
}

function safeRevalidateTopClientsTag() {
  try {
    revalidateTag('fuddiverso-top-clients')
  } catch {
    // Puede ejecutarse fuera del contexto de request de Next.js (ej. scripts o background)
  }
}

async function commitInChunks(
  adminDb: Firestore,
  operations: Array<(batch: WriteBatch) => void>
): Promise<void> {
  for (let i = 0; i < operations.length; i += MAX_BATCH_OPS) {
    const chunk = operations.slice(i, i + MAX_BATCH_OPS)
    const batch = adminDb.batch()
    for (let j = 0; j < chunk.length; j++) {
      chunk[j](batch)
    }
    await batch.commit()
  }
}

async function fetchInternalExclusions(adminDb: Firestore): Promise<{
  excludedPhones: string[]
  excludedEmails: string[]
}> {
  const [businessesSnap, deliveriesSnap] = await Promise.all([
    adminDb.collection('businesses').select('phone', 'email', 'adminEmails').get(),
    adminDb.collection('deliveries').select('celular', 'email').get(),
  ])

  const phonesSet = new Set<string>()
  const emailsSet = new Set<string>(getAllowedAdminEmails())

  businessesSnap.forEach((docSnap) => {
    const data = docSnap.data() || {}
    const phone = normalizeEcuadorianPhone(String(data.phone || ''))
    if (phone) phonesSet.add(phone)

    const email = String(data.email || '').trim().toLowerCase()
    if (email) emailsSet.add(email)

    if (Array.isArray(data.adminEmails)) {
      for (let i = 0; i < data.adminEmails.length; i++) {
        const adminEmail = String(data.adminEmails[i] || '').trim().toLowerCase()
        if (adminEmail) emailsSet.add(adminEmail)
      }
    }
  })

  deliveriesSnap.forEach((docSnap) => {
    const data = docSnap.data() || {}
    const phone = normalizeEcuadorianPhone(String(data.celular || ''))
    if (phone) phonesSet.add(phone)

    const email = String(data.email || '').trim().toLowerCase()
    if (email) emailsSet.add(email)
  })

  return {
    excludedPhones: Array.from(phonesSet),
    excludedEmails: Array.from(emailsSet),
  }
}

function toLeaderboardDocFromAggregate(agg: SeedAggregate): LeaderboardDoc {
  const finalRawName = resolveAggregateFinalName(agg)
  const displayName = formatShortClientName(finalRawName)
  const storeIds = Array.from(agg.stores)
  return {
    ordersCount: agg.ordersCount,
    storesCount: storeIds.length,
    storeIds,
    displayName,
    initials: getClientInitials(displayName),
    avatarSeed: computeAvatarSeed(agg.canonicalPhone),
    photoURL: agg.photoURL || null,
    lastOrderAtMs: agg.lastOrderAtMs,
  }
}

function docsToTopEntries(
  docs: Array<FirebaseFirestore.QueryDocumentSnapshot | FirebaseFirestore.DocumentSnapshot>
): TopClientEntry[] {
  const parsed: LeaderboardDoc[] = []
  for (let i = 0; i < docs.length; i++) {
    const data = docs[i].data()
    if (!data) continue
    const ordersCount = typeof data.ordersCount === 'number' ? data.ordersCount : 0
    if (ordersCount <= 0) continue
    parsed.push({
      ordersCount,
      storesCount: typeof data.storesCount === 'number' ? data.storesCount : 0,
      storeIds: Array.isArray(data.storeIds) ? data.storeIds : [],
      displayName: typeof data.displayName === 'string' ? data.displayName : 'Cliente',
      initials: typeof data.initials === 'string' ? data.initials : 'CL',
      avatarSeed: typeof data.avatarSeed === 'string' ? data.avatarSeed : 'default',
      photoURL: typeof data.photoURL === 'string' && data.photoURL ? data.photoURL : null,
      lastOrderAtMs: typeof data.lastOrderAtMs === 'number' ? data.lastOrderAtMs : 0,
    })
  }

  return parsed
    .sort(
      (a, b) =>
        b.ordersCount - a.ordersCount ||
        b.storesCount - a.storesCount ||
        b.lastOrderAtMs - a.lastOrderAtMs
    )
    .slice(0, 3)
    .map((item, idx) => ({
      rank: (idx + 1) as 1 | 2 | 3,
      displayName: item.displayName,
      initials: item.initials,
      avatarSeed: item.avatarSeed,
      photoURL: item.photoURL,
      ordersCount: item.ordersCount,
      storesCount: item.storesCount,
    }))
}

async function readTopEntriesFromLeaderboards(
  adminDb: Firestore,
  monthKey: string
): Promise<{ monthly: TopClientEntry[]; allTime: TopClientEntry[] }> {
  const [monthlySnap, allTimeSnap] = await Promise.all([
    adminDb
      .collection(MONTHLY_COLLECTION)
      .doc(monthKey)
      .collection(MONTHLY_CLIENTS_SUBCOLLECTION)
      .orderBy('ordersCount', 'desc')
      .limit(10)
      .get(),
    adminDb.collection(ALL_TIME_COLLECTION).orderBy('ordersCount', 'desc').limit(10).get(),
  ])

  return {
    monthly: docsToTopEntries(monthlySnap.docs),
    allTime: docsToTopEntries(allTimeSnap.docs),
  }
}

export function isTopClientsSnapshotStale(
  payload: TopClientsPayload | null,
  nowMs: number = Date.now()
): boolean {
  if (!payload) return true
  const { monthKey } = getEcuadorCurrentMonthInfo(new Date(nowMs))
  if (payload.monthKey !== monthKey) return true
  return nowMs - payload.updatedAtMs > TOP_CLIENTS_STALE_MS
}

export async function seedTopClientsLeaderboard(adminDb: Firestore): Promise<TopClientsPayload> {
  const nowMs = Date.now()
  const { monthKey, monthLabel, monthStartUtcMs } = getEcuadorCurrentMonthInfo(new Date(nowMs))
  const ledgerCutoffMs = nowMs - SEED_LEDGER_WINDOW_MS

  const [ordersSnap, clientsSnap, exclusions] = await Promise.all([
    adminDb
      .collection('orders')
      .where('status', 'in', ['delivered', 'entregado'])
      .select('customer', 'businessId', 'createdAt', 'updatedAt', 'deliveredAt')
      .get(),
    adminDb
      .collection('clients')
      .select(
        'nombres',
        'celular',
        'additionalPhones',
        'photoURL',
        'email',
        'googleEmail',
        'lastLoginAt',
        'updatedAt',
        'createdAt',
        'pinHash'
      )
      .get(),
    fetchInternalExclusions(adminDb),
  ])

  const excludedPhonesSet = new Set(exclusions.excludedPhones)
  const excludedEmailsSet = new Set(exclusions.excludedEmails)

  const idToClient = new Map<string, ClientRecord>()
  const phoneToClient = new Map<string, ClientRecord>()

  clientsSnap.forEach((docSnap) => {
    const data = docSnap.data() || {}
    const additionalPhones = Array.isArray(data.additionalPhones)
      ? Array.from(
          new Set(
            data.additionalPhones
              .map((p: unknown) => normalizeEcuadorianPhone(String(p || '')))
              .filter(Boolean)
          )
        )
      : []

    const record: ClientRecord = {
      id: docSnap.id,
      nombres: String(data.nombres || '').trim(),
      celular: normalizeEcuadorianPhone(String(data.celular || '')),
      additionalPhones,
      photoURL: String(data.photoURL || '').trim(),
      email: String(data.email || '').trim().toLowerCase(),
      googleEmail: String(data.googleEmail || '').trim().toLowerCase(),
      lastLoginAtMs: parseTimestampMs(data.lastLoginAt),
      updatedAtMs: parseTimestampMs(data.updatedAt) || parseTimestampMs(data.createdAt),
      hasPin: Boolean(data.pinHash),
    }

    idToClient.set(record.id, record)

    const phones = [record.celular, ...record.additionalPhones].filter(Boolean)
    for (let i = 0; i < phones.length; i++) {
      const phone = phones[i]
      const existing = phoneToClient.get(phone)
      if (!existing || shouldReplaceClient(existing, record)) {
        phoneToClient.set(phone, record)
      }
    }
  })

  const allTimeMap = new Map<string, SeedAggregate>()
  const monthMap = new Map<string, SeedAggregate>()
  const ledgerEntries: Array<{
    orderId: string
    phone: string
    monthKey: string
    businessId: string
  }> = []

  const upsertAggregate = (
    map: Map<string, SeedAggregate>,
    canonicalPhone: string,
    rawName: string,
    isActiveClientName: boolean,
    orderCustomerName: string,
    photoURL: string,
    businessId: string,
    orderTs: number
  ) => {
    const validOrderName = !isExcludedClientName(orderCustomerName) ? orderCustomerName : ''
    const existing = map.get(canonicalPhone)
    if (existing) {
      existing.ordersCount += 1
      if (businessId) existing.stores.add(businessId)
      if (orderTs > existing.lastOrderAtMs) existing.lastOrderAtMs = orderTs
      if (!existing.photoURL && photoURL) existing.photoURL = photoURL
      if (isActiveClientName && !existing.rawNameFromActiveClient && !isExcludedClientName(rawName)) {
        existing.rawName = rawName
        existing.rawNameFromActiveClient = true
      } else if (!existing.rawName && rawName) {
        existing.rawName = rawName
      }
      if (validOrderName) {
        const prev = existing.orderNameCounts.get(validOrderName)
        if (prev) {
          prev.count += 1
          if (orderTs > prev.latestMs) prev.latestMs = orderTs
        } else {
          existing.orderNameCounts.set(validOrderName, { count: 1, latestMs: orderTs })
        }
      }
      return
    }
    const stores = new Set<string>()
    if (businessId) stores.add(businessId)
    const orderNameCounts = new Map<string, { count: number; latestMs: number }>()
    if (validOrderName) {
      orderNameCounts.set(validOrderName, { count: 1, latestMs: orderTs })
    }
    map.set(canonicalPhone, {
      canonicalPhone,
      rawName,
      rawNameFromActiveClient: Boolean(isActiveClientName && !isExcludedClientName(rawName)),
      photoURL,
      ordersCount: 1,
      stores,
      lastOrderAtMs: orderTs,
      orderNameCounts,
    })
  }

  let maxOrderUpdatedMs = nowMs

  ordersSnap.forEach((docSnap) => {
    const data = docSnap.data() || {}
    const cust = (data.customer && typeof data.customer === 'object'
      ? data.customer
      : {}) as Record<string, unknown>

    const orderPhone = normalizeEcuadorianPhone(String(cust.phone || ''))
    const matchedById = cust.id ? idToClient.get(String(cust.id)) : undefined
    const matchedByPhone = orderPhone ? phoneToClient.get(orderPhone) : undefined
    const canonicalByIdPhone = matchedById?.celular
      ? phoneToClient.get(matchedById.celular)
      : undefined
    const matched = canonicalByIdPhone || matchedByPhone || matchedById || null

    const candidatePhones = [
      orderPhone,
      matched?.celular || '',
      ...(matched?.additionalPhones || []),
    ].filter(Boolean)
    if (candidatePhones.some((phone) => excludedPhonesSet.has(phone))) return

    const candidateEmails = [matched?.email || '', matched?.googleEmail || ''].filter(Boolean)
    if (candidateEmails.some((email) => excludedEmailsSet.has(email))) return

    const canonicalPhone = matched?.celular || orderPhone
    if (!isValidRealClientPhone(canonicalPhone)) return

    const orderCustomerName = String(cust.name || '').trim()
    const matchedName = matched?.nombres || ''
    const rawName = !isExcludedClientName(matchedName) ? matchedName : orderCustomerName
    if (isExcludedClientName(rawName)) return

    const isActiveClientName = Boolean(
      matched && matched.lastLoginAtMs > 0 && !isExcludedClientName(matched.nombres)
    )

    const businessId = String(data.businessId || '').trim()
    const createdTs = parseTimestampMs(data.createdAt)
    const deliveredTs = parseTimestampMs(data.deliveredAt)
    const updatedTs = parseTimestampMs(data.updatedAt)
    if (updatedTs > maxOrderUpdatedMs) maxOrderUpdatedMs = updatedTs

    const photoURL = matched?.photoURL || ''

    upsertAggregate(
      allTimeMap,
      canonicalPhone,
      rawName,
      isActiveClientName,
      orderCustomerName,
      photoURL,
      businessId,
      createdTs
    )
    if (createdTs >= monthStartUtcMs) {
      upsertAggregate(
        monthMap,
        canonicalPhone,
        rawName,
        isActiveClientName,
        orderCustomerName,
        photoURL,
        businessId,
        createdTs
      )
    }

    const ledgerTs = deliveredTs || createdTs
    if (ledgerTs >= ledgerCutoffMs) {
      ledgerEntries.push({
        orderId: docSnap.id,
        phone: canonicalPhone,
        monthKey: createdTs > 0 ? getEcuadorMonthKeyFromMs(createdTs) : monthKey,
        businessId,
      })
    }
  })

  const ops: Array<(batch: WriteBatch) => void> = []

  allTimeMap.forEach((agg, phone) => {
    const ref = adminDb.collection(ALL_TIME_COLLECTION).doc(phone)
    const payload = toLeaderboardDocFromAggregate(agg)
    ops.push((batch) => batch.set(ref, payload))
  })

  const monthlyParentRef = adminDb.collection(MONTHLY_COLLECTION).doc(monthKey)
  monthMap.forEach((agg, phone) => {
    const ref = monthlyParentRef.collection(MONTHLY_CLIENTS_SUBCOLLECTION).doc(phone)
    const payload = toLeaderboardDocFromAggregate(agg)
    ops.push((batch) => batch.set(ref, payload))
  })

  for (let i = 0; i < ledgerEntries.length; i++) {
    const entry = ledgerEntries[i]
    const ref = adminDb.collection(LEDGER_COLLECTION).doc(entry.orderId)
    ops.push((batch) =>
      batch.set(ref, {
        phone: entry.phone,
        monthKey: entry.monthKey,
        businessId: entry.businessId,
        counted: true,
      })
    )
  }

  await commitInChunks(adminDb, ops)

  const sortAggregatesToTop = (map: Map<string, SeedAggregate>): TopClientEntry[] =>
    Array.from(map.values())
      .sort(
        (a, b) =>
          b.ordersCount - a.ordersCount ||
          b.stores.size - a.stores.size ||
          b.lastOrderAtMs - a.lastOrderAtMs
      )
      .slice(0, 3)
      .map((agg, idx) => {
        const displayName = formatShortClientName(resolveAggregateFinalName(agg))
        return {
          rank: (idx + 1) as 1 | 2 | 3,
          displayName,
          initials: getClientInitials(displayName),
          avatarSeed: computeAvatarSeed(agg.canonicalPhone),
          photoURL: agg.photoURL || null,
          ordersCount: agg.ordersCount,
          storesCount: agg.stores.size,
        }
      })

  const snapshotPayload: TopClientsPayload = {
    version: LEADERBOARD_VERSION,
    monthKey,
    monthLabel,
    monthly: sortAggregatesToTop(monthMap),
    allTime: sortAggregatesToTop(allTimeMap),
    updatedAtMs: Date.now(),
  }

  const statePayload: SyncStateDoc = {
    version: LEADERBOARD_VERSION,
    seeded: true,
    seededAtMs: nowMs,
    lastSyncedOrderMs: maxOrderUpdatedMs,
    lastSyncAtMs: Date.now(),
    excludedPhones: exclusions.excludedPhones,
    excludedEmails: exclusions.excludedEmails,
    exclusionsUpdatedAtMs: nowMs,
  }

  await Promise.all([
    adminDb.collection(SNAPSHOT_COLLECTION).doc(SNAPSHOT_DOC_ID).set(snapshotPayload),
    adminDb.collection(STATE_COLLECTION).doc(STATE_DOC_ID).set(statePayload),
  ])

  safeRevalidateTopClientsTag()
  return snapshotPayload
}

async function resolveSingleClientForOrder(
  adminDb: Firestore,
  custId: string,
  orderPhone: string
): Promise<ClientRecord | null> {
  const candidates: ClientRecord[] = []
  const seenIds = new Set<string>()

  const pushDoc = (docSnap: FirebaseFirestore.DocumentSnapshot) => {
    if (!docSnap.exists || seenIds.has(docSnap.id)) return
    const data = docSnap.data() || {}
    seenIds.add(docSnap.id)
    candidates.push({
      id: docSnap.id,
      nombres: String(data.nombres || '').trim(),
      celular: normalizeEcuadorianPhone(String(data.celular || '')),
      additionalPhones: Array.isArray(data.additionalPhones)
        ? Array.from(
            new Set(
              data.additionalPhones
                .map((p: unknown) => normalizeEcuadorianPhone(String(p || '')))
                .filter(Boolean)
            )
          )
        : [],
      photoURL: String(data.photoURL || '').trim(),
      email: String(data.email || '').trim().toLowerCase(),
      googleEmail: String(data.googleEmail || '').trim().toLowerCase(),
      lastLoginAtMs: parseTimestampMs(data.lastLoginAt),
      updatedAtMs: parseTimestampMs(data.updatedAt) || parseTimestampMs(data.createdAt),
      hasPin: Boolean(data.pinHash),
    })
  }

  const queries: Array<Promise<void>> = []

  if (custId) {
    queries.push(
      adminDb
        .collection('clients')
        .doc(custId)
        .get()
        .then(pushDoc)
        .catch(() => {})
    )
  }

  if (orderPhone) {
    queries.push(
      adminDb
        .collection('clients')
        .where('celular', '==', orderPhone)
        .limit(3)
        .get()
        .then((snap) => {
          snap.forEach(pushDoc)
        })
        .catch(() => {})
    )
    queries.push(
      adminDb
        .collection('clients')
        .where('additionalPhones', 'array-contains', orderPhone)
        .limit(1)
        .get()
        .then((snap) => {
          snap.forEach(pushDoc)
        })
        .catch(() => {})
    )
  }

  await Promise.all(queries)

  if (candidates.length === 0) return null
  let best = candidates[0]
  for (let i = 1; i < candidates.length; i++) {
    if (shouldReplaceClient(best, candidates[i])) {
      best = candidates[i]
    }
  }
  return best
}

function applyDeltaToDoc(
  current: FirebaseFirestore.DocumentData | undefined,
  canonicalPhone: string,
  delta: number,
  options?: {
    rawName?: string
    photoURL?: string
    businessId?: string
    orderTs?: number
  }
): LeaderboardDoc {
  const prevCount = typeof current?.ordersCount === 'number' ? current.ordersCount : 0
  const ordersCount = Math.max(0, prevCount + delta)

  const storeIdsSet = new Set<string>(Array.isArray(current?.storeIds) ? current.storeIds : [])
  if (delta > 0 && options?.businessId) {
    storeIdsSet.add(options.businessId)
  }
  const storeIds = Array.from(storeIdsSet)

  const prevDisplayName = typeof current?.displayName === 'string' ? current.displayName : ''
  const displayName =
    options?.rawName && options.rawName.trim()
      ? formatShortClientName(options.rawName)
      : prevDisplayName || 'Cliente'

  const prevPhoto = typeof current?.photoURL === 'string' && current.photoURL ? current.photoURL : null
  const photoURL = options?.photoURL ? options.photoURL : prevPhoto

  const prevLastOrderMs = typeof current?.lastOrderAtMs === 'number' ? current.lastOrderAtMs : 0
  const lastOrderAtMs =
    options?.orderTs && options.orderTs > prevLastOrderMs ? options.orderTs : prevLastOrderMs

  return {
    ordersCount,
    storesCount: storeIds.length,
    storeIds,
    displayName,
    initials: getClientInitials(displayName),
    avatarSeed: computeAvatarSeed(canonicalPhone),
    photoURL,
    lastOrderAtMs,
  }
}

async function runIncrementalSync(
  adminDb: Firestore,
  forceSeed: boolean
): Promise<TopClientsPayload | null> {
  const nowMs = Date.now()
  const { monthKey, monthLabel } = getEcuadorCurrentMonthInfo(new Date(nowMs))

  const stateRef = adminDb.collection(STATE_COLLECTION).doc(STATE_DOC_ID)
  const snapshotRef = adminDb.collection(SNAPSHOT_COLLECTION).doc(SNAPSHOT_DOC_ID)

  const [stateSnap, snapshotSnap] = await Promise.all([stateRef.get(), snapshotRef.get()])
  const stateData = stateSnap.exists ? (stateSnap.data() as Partial<SyncStateDoc>) : null

  if (
    forceSeed ||
    !stateData ||
    !stateData.seeded ||
    stateData.version !== LEADERBOARD_VERSION
  ) {
    return seedTopClientsLeaderboard(adminDb)
  }

  let excludedPhones = Array.isArray(stateData.excludedPhones) ? stateData.excludedPhones : []
  let excludedEmails = Array.isArray(stateData.excludedEmails) ? stateData.excludedEmails : []
  let exclusionsUpdatedAtMs =
    typeof stateData.exclusionsUpdatedAtMs === 'number' ? stateData.exclusionsUpdatedAtMs : 0

  if (nowMs - exclusionsUpdatedAtMs > EXCLUSIONS_TTL_MS) {
    const refreshed = await fetchInternalExclusions(adminDb)
    excludedPhones = refreshed.excludedPhones
    excludedEmails = refreshed.excludedEmails
    exclusionsUpdatedAtMs = nowMs
  }

  const excludedPhonesSet = new Set(excludedPhones)
  const excludedEmailsSet = new Set(excludedEmails)

  const lastSyncedOrderMs =
    typeof stateData.lastSyncedOrderMs === 'number' ? stateData.lastSyncedOrderMs : nowMs
  const seededAtMs = typeof stateData.seededAtMs === 'number' ? stateData.seededAtMs : nowMs
  const querySinceMs = Math.max(0, lastSyncedOrderMs - WATERMARK_OVERLAP_MS)

  const recentOrdersSnap = await adminDb
    .collection('orders')
    .where('updatedAt', '>=', Timestamp.fromMillis(querySinceMs))
    .select('status', 'customer', 'businessId', 'createdAt', 'updatedAt', 'deliveredAt')
    .get()

  const existingSnapshot = snapshotSnap.exists ? snapshotSnap.data() : null
  const snapshotMatchesMonth =
    isValidPayloadShape(existingSnapshot) && existingSnapshot.monthKey === monthKey

  let maxOrderUpdatedMs = lastSyncedOrderMs
  recentOrdersSnap.forEach((docSnap) => {
    const updatedMs = parseTimestampMs(docSnap.data()?.updatedAt)
    if (updatedMs > maxOrderUpdatedMs) maxOrderUpdatedMs = updatedMs
  })

  if (recentOrdersSnap.empty && snapshotMatchesMonth) {
    const updatedAtMs = Date.now()
    await Promise.all([
      snapshotRef.set({ updatedAtMs }, { merge: true }),
      stateRef.set(
        {
          lastSyncedOrderMs: maxOrderUpdatedMs,
          lastSyncAtMs: updatedAtMs,
          excludedPhones,
          excludedEmails,
          exclusionsUpdatedAtMs,
        },
        { merge: true }
      ),
    ])
    safeRevalidateTopClientsTag()
    return {
      ...(existingSnapshot as TopClientsPayload),
      updatedAtMs,
    }
  }

  // Leer ledger únicamente para las órdenes recién modificadas
  const ledgerMap = new Map<
    string,
    { phone: string; monthKey: string; businessId: string; counted: boolean }
  >()
  if (!recentOrdersSnap.empty) {
    const ledgerRefs = recentOrdersSnap.docs.map((d) =>
      adminDb.collection(LEDGER_COLLECTION).doc(d.id)
    )
    const ledgerSnaps = await adminDb.getAll(...ledgerRefs)
    for (let i = 0; i < ledgerSnaps.length; i++) {
      const snap = ledgerSnaps[i]
      if (!snap.exists) continue
      const d = snap.data() || {}
      if (d.counted && typeof d.phone === 'string') {
        ledgerMap.set(snap.id, {
          phone: d.phone,
          monthKey: typeof d.monthKey === 'string' ? d.monthKey : monthKey,
          businessId: typeof d.businessId === 'string' ? d.businessId : '',
          counted: true,
        })
      }
    }
  }

  interface PendingAction {
    kind: 'increment' | 'decrement'
    orderId: string
    phone: string
    orderMonthKey: string
    businessId: string
    rawName?: string
    photoURL?: string
    orderTs?: number
  }

  const actions: PendingAction[] = []
  const minEligibleMs = seededAtMs - SEED_LEDGER_WINDOW_MS

  for (let i = 0; i < recentOrdersSnap.docs.length; i++) {
    const docSnap = recentOrdersSnap.docs[i]
    const data = docSnap.data() || {}
    const status = String(data.status || '').toLowerCase()
    const ledgerEntry = ledgerMap.get(docSnap.id)

    if ((status === 'delivered' || status === 'entregado') && !ledgerEntry) {
      const createdTs = parseTimestampMs(data.createdAt)
      const deliveredTs = parseTimestampMs(data.deliveredAt)
      const effectiveTs = deliveredTs || createdTs
      if (effectiveTs < minEligibleMs) continue

      const cust = (data.customer && typeof data.customer === 'object'
        ? data.customer
        : {}) as Record<string, unknown>
      const custId = cust.id ? String(cust.id) : ''
      const orderPhone = normalizeEcuadorianPhone(String(cust.phone || ''))

      const matched = await resolveSingleClientForOrder(adminDb, custId, orderPhone)

      const candidatePhones = [
        orderPhone,
        matched?.celular || '',
        ...(matched?.additionalPhones || []),
      ].filter(Boolean)
      if (candidatePhones.some((p) => excludedPhonesSet.has(p))) continue

      const candidateEmails = [matched?.email || '', matched?.googleEmail || ''].filter(Boolean)
      if (candidateEmails.some((e) => excludedEmailsSet.has(e))) continue

      const canonicalPhone = matched?.celular || orderPhone
      if (!isValidRealClientPhone(canonicalPhone)) continue

      const rawName = matched?.nombres || String(cust.name || '').trim()
      if (isExcludedClientName(rawName)) continue

      const orderMonthKey = createdTs > 0 ? getEcuadorMonthKeyFromMs(createdTs) : monthKey
      actions.push({
        kind: 'increment',
        orderId: docSnap.id,
        phone: canonicalPhone,
        orderMonthKey,
        businessId: String(data.businessId || '').trim(),
        rawName,
        photoURL: matched?.photoURL || '',
        orderTs: createdTs || effectiveTs,
      })
    } else if (status === 'cancelled' && ledgerEntry) {
      actions.push({
        kind: 'decrement',
        orderId: docSnap.id,
        phone: ledgerEntry.phone,
        orderMonthKey: ledgerEntry.monthKey,
        businessId: ledgerEntry.businessId,
      })
    }
  }

  let didMutate = false

  if (actions.length > 0) {
    didMutate = true
    const docRefsMap = new Map<string, FirebaseFirestore.DocumentReference>()

    for (let i = 0; i < actions.length; i++) {
      const act = actions[i]
      const allKey = `${ALL_TIME_COLLECTION}/${act.phone}`
      if (!docRefsMap.has(allKey)) {
        docRefsMap.set(allKey, adminDb.collection(ALL_TIME_COLLECTION).doc(act.phone))
      }
      const monKey = `${MONTHLY_COLLECTION}/${act.orderMonthKey}/${MONTHLY_CLIENTS_SUBCOLLECTION}/${act.phone}`
      if (!docRefsMap.has(monKey)) {
        docRefsMap.set(
          monKey,
          adminDb
            .collection(MONTHLY_COLLECTION)
            .doc(act.orderMonthKey)
            .collection(MONTHLY_CLIENTS_SUBCOLLECTION)
            .doc(act.phone)
        )
      }
    }

    const docKeys = Array.from(docRefsMap.keys())
    const docRefs = docKeys.map((k) => docRefsMap.get(k)!)
    const existingSnaps = docRefs.length > 0 ? await adminDb.getAll(...docRefs) : []

    const stateMap = new Map<string, FirebaseFirestore.DocumentData | undefined>()
    for (let i = 0; i < docKeys.length; i++) {
      stateMap.set(docKeys[i], existingSnaps[i].exists ? existingSnaps[i].data() : undefined)
    }

    const dirtyKeys = new Set<string>()
    const ops: Array<(batch: WriteBatch) => void> = []

    for (let i = 0; i < actions.length; i++) {
      const act = actions[i]
      const delta = act.kind === 'increment' ? 1 : -1
      const allKey = `${ALL_TIME_COLLECTION}/${act.phone}`
      const monKey = `${MONTHLY_COLLECTION}/${act.orderMonthKey}/${MONTHLY_CLIENTS_SUBCOLLECTION}/${act.phone}`

      const nextAll = applyDeltaToDoc(stateMap.get(allKey), act.phone, delta, {
        rawName: act.rawName,
        photoURL: act.photoURL,
        businessId: act.businessId,
        orderTs: act.orderTs,
      })
      stateMap.set(allKey, nextAll)
      dirtyKeys.add(allKey)

      const nextMon = applyDeltaToDoc(stateMap.get(monKey), act.phone, delta, {
        rawName: act.rawName,
        photoURL: act.photoURL,
        businessId: act.businessId,
        orderTs: act.orderTs,
      })
      stateMap.set(monKey, nextMon)
      dirtyKeys.add(monKey)

      const ledgerRef = adminDb.collection(LEDGER_COLLECTION).doc(act.orderId)
      if (act.kind === 'increment') {
        ops.push((batch) =>
          batch.set(ledgerRef, {
            phone: act.phone,
            monthKey: act.orderMonthKey,
            businessId: act.businessId,
            counted: true,
          })
        )
      } else {
        ops.push((batch) => batch.delete(ledgerRef))
      }
    }

    dirtyKeys.forEach((key) => {
      const ref = docRefsMap.get(key)!
      const payload = stateMap.get(key)!
      ops.push((batch) => batch.set(ref, payload))
    })

    await commitInChunks(adminDb, ops)
  }

  let nextPayload: TopClientsPayload
  if (didMutate || !snapshotMatchesMonth) {
    const rankings = await readTopEntriesFromLeaderboards(adminDb, monthKey)
    nextPayload = {
      version: LEADERBOARD_VERSION,
      monthKey,
      monthLabel,
      monthly: rankings.monthly,
      allTime: rankings.allTime,
      updatedAtMs: Date.now(),
    }
    await snapshotRef.set(nextPayload)
  } else {
    const updatedAtMs = Date.now()
    nextPayload = {
      ...(existingSnapshot as TopClientsPayload),
      updatedAtMs,
    }
    await snapshotRef.set({ updatedAtMs }, { merge: true })
  }

  await stateRef.set(
    {
      lastSyncedOrderMs: maxOrderUpdatedMs,
      lastSyncAtMs: Date.now(),
      excludedPhones,
      excludedEmails,
      exclusionsUpdatedAtMs,
    },
    { merge: true }
  )

  safeRevalidateTopClientsTag()
  return nextPayload
}

export async function syncTopClientsIncrementalServer(
  forceSeed = false
): Promise<TopClientsPayload | null> {
  const adminDb = ensureAdminDb()
  if (!adminDb) return null

  if (!inFlightSync) {
    inFlightSync = runIncrementalSync(adminDb, forceSeed).finally(() => {
      inFlightSync = null
    })
  }
  return inFlightSync
}

async function readSnapshotFromFirestore(): Promise<TopClientsPayload | null> {
  const adminDb = ensureAdminDb()
  if (!adminDb) return null

  const { monthKey, monthLabel } = getEcuadorCurrentMonthInfo()
  const snap = await adminDb.collection(SNAPSHOT_COLLECTION).doc(SNAPSHOT_DOC_ID).get()

  if (!snap.exists) {
    return syncTopClientsIncrementalServer()
  }

  const data = snap.data()
  if (!isValidPayloadShape(data) || data.version !== LEADERBOARD_VERSION) {
    return syncTopClientsIncrementalServer()
  }

  if (data.monthKey !== monthKey) {
    // Cambio de mes en Ecuador: leer top 10 del mes actual (O(1)) para no mostrar el mes anterior
    const monthlySnap = await adminDb
      .collection(MONTHLY_COLLECTION)
      .doc(monthKey)
      .collection(MONTHLY_CLIENTS_SUBCOLLECTION)
      .orderBy('ordersCount', 'desc')
      .limit(10)
      .get()
      .catch(() => null)

    return {
      monthKey,
      monthLabel,
      monthly: monthlySnap ? docsToTopEntries(monthlySnap.docs) : [],
      allTime: data.allTime,
      updatedAtMs: data.updatedAtMs,
    }
  }

  return data
}

const getCachedTopClientsSnapshot = unstable_cache(
  async (): Promise<TopClientsPayload | null> => {
    try {
      return await readSnapshotFromFirestore()
    } catch (error) {
      console.error('[top-clients-server] Error leyendo snapshot:', error)
      return null
    }
  },
  ['fuddiverso-top-clients-v2'],
  {
    revalidate: 120,
    tags: ['fuddiverso-top-clients'],
  }
)

export async function getTopClientsSnapshotServer(): Promise<TopClientsPayload | null> {
  return getCachedTopClientsSnapshot()
}

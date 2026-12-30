import { cache } from 'react'
import { unstable_cache } from 'next/cache'
import { ensureAdminDb } from '@/lib/firebase-admin'
import { getTopClientsSnapshotServer } from '@/lib/top-clients-server'
import type { GlobalProductReviewItem } from '@/lib/database'
import type { TopClientsPayload } from '@/lib/top-clients'

export interface FuddiversoFeedPage {
  reviews: GlobalProductReviewItem[]
  hasMore: boolean
  nextOffset: number
}

export interface FuddiversoInitialPageData {
  topClients: TopClientsPayload | null
  feed: FuddiversoFeedPage
}

function serializeForRSC<T>(value: T): T {
  if (value === null || value === undefined) return value
  if (typeof value !== 'object') return value
  if (value instanceof Date) return value.toISOString() as unknown as T
  const unknownVal = value as unknown as {
    toDate?: () => Date
    _seconds?: number
    _nanoseconds?: number
    seconds?: number
    nanoseconds?: number
  }
  if (typeof unknownVal.toDate === 'function') {
    try {
      return unknownVal.toDate().toISOString() as unknown as T
    } catch {
      return null as unknown as T
    }
  }
  const anyVal = unknownVal
  if (
    (typeof anyVal._seconds === 'number' && typeof anyVal._nanoseconds === 'number') ||
    (typeof anyVal.seconds === 'number' && typeof anyVal.nanoseconds === 'number')
  ) {
    const secs = typeof anyVal._seconds === 'number' ? anyVal._seconds : anyVal.seconds!
    return new Date(secs * 1000).toISOString() as unknown as T
  }
  if (Array.isArray(value)) {
    return value.map((item) => serializeForRSC(item)) as unknown as T
  }
  const out: Record<string, unknown> = {}
  const entries = Object.entries(value as Record<string, unknown>)
  for (let i = 0; i < entries.length; i++) {
    const [key, val] = entries[i]
    if (val === undefined) continue
    out[key] = serializeForRSC(val)
  }
  return out as T
}

function getReviewTimestampMs(createdAt: unknown): number {
  if (!createdAt) return 0
  if (typeof createdAt === 'string' || typeof createdAt === 'number') {
    const t = new Date(createdAt).getTime()
    return Number.isNaN(t) ? 0 : t
  }
  if (createdAt instanceof Date) return createdAt.getTime()
  if (typeof (createdAt as { toMillis?: () => number }).toMillis === 'function') {
    return (createdAt as { toMillis: () => number }).toMillis()
  }
  if (typeof (createdAt as { toDate?: () => Date }).toDate === 'function') {
    return (createdAt as { toDate: () => Date }).toDate().getTime()
  }
  if (typeof (createdAt as { seconds?: number }).seconds === 'number') {
    return (createdAt as { seconds: number }).seconds * 1000
  }
  return 0
}

function parseServerReviewDoc(
  id: string,
  data: Record<string, any>,
  businessId: string
): GlobalProductReviewItem[] {
  const items: GlobalProductReviewItem[] = []
  const bizName = data.businessName || 'Tienda'
  const bizUsername = data.businessUsername || businessId
  const bizLogo = data.businessLogo || ''
  const clientName = data.clientName || 'Cliente'
  const clientPhone = data.clientPhone || ''
  const clientPhotoURL =
    data.clientPhotoURL ||
    data.clientPhotoUrl ||
    data.photoURL ||
    data.foto ||
    data.photo ||
    ''
  const replies = Array.isArray(data.replies) ? serializeForRSC(data.replies) : []
  const likes = Array.isArray(data.likes) ? data.likes : []
  const createdAt = serializeForRSC(data.createdAt)

  if (Array.isArray(data.productRatings) && data.productRatings.length > 0) {
    for (let index = 0; index < data.productRatings.length; index++) {
      const pr = data.productRatings[index]
      if (!pr) continue
      const comment = typeof pr.comment === 'string' ? pr.comment : ''
      const image = pr.image || (index === 0 ? data.image : '') || ''
      if (!comment.trim() && !image) continue

      items.push({
        id: `${businessId}_${id}_${pr.productId || index}`,
        ratingDocId: id,
        businessId,
        businessName: bizName,
        businessUsername: bizUsername,
        businessLogo: bizLogo,
        orderId: data.orderId || '',
        productId: pr.productId,
        productName: pr.productName || '',
        productImage: pr.productImage || pr.image || '',
        productSlug: pr.productId,
        clientName,
        clientPhone,
        clientPhotoURL,
        rating: pr.rating || data.rating || 5,
        comment,
        image,
        createdAt,
        replies,
        likes,
      })
    }
  } else {
    const comment = typeof data.comment === 'string' ? data.comment : ''
    const image = data.image || ''
    if (comment.trim() || image) {
      items.push({
        id: `${businessId}_${id}`,
        ratingDocId: id,
        businessId,
        businessName: bizName,
        businessUsername: bizUsername,
        businessLogo: bizLogo,
        orderId: data.orderId || '',
        clientName,
        clientPhone,
        clientPhotoURL,
        rating: typeof data.rating === 'number' ? data.rating : data.rating === null ? undefined : 5,
        comment,
        image,
        createdAt,
        replies,
        likes,
      })
    }
  }

  return items
}

export const getFuddiversoAllReviewsServer = unstable_cache(
  async (): Promise<GlobalProductReviewItem[]> => {
    const adminDb = ensureAdminDb()
    if (!adminDb) return []

    try {
      let docs: FirebaseFirestore.QueryDocumentSnapshot[] = []
      try {
        const indexedSnap = await adminDb
          .collectionGroup('ratings')
          .orderBy('createdAt', 'desc')
          .limit(150)
          .get()
        docs = indexedSnap.docs
      } catch {
        // Fallback único en servidor si aún no se despliega el índice COLLECTION_GROUP de createdAt
        const unindexedSnap = await adminDb.collectionGroup('ratings').get()
        docs = unindexedSnap.docs
      }

      const rawItems: GlobalProductReviewItem[] = []
      for (let i = 0; i < docs.length; i++) {
        const docSnap = docs[i]
        const data = docSnap.data() || {}
        const businessId = data.businessId || docSnap.ref.parent.parent?.id || ''
        if (!businessId) continue
        const parsed = parseServerReviewDoc(docSnap.id, data, businessId)
        for (let j = 0; j < parsed.length; j++) {
          rawItems.push(parsed[j])
        }
      }

      rawItems.sort((a, b) => getReviewTimestampMs(b.createdAt) - getReviewTimestampMs(a.createdAt))

      const seen = new Set<string>()
      const unique: GlobalProductReviewItem[] = []
      for (let i = 0; i < rawItems.length; i++) {
        const item = rawItems[i]
        if (seen.has(item.id)) continue
        seen.add(item.id)
        unique.push(item)
        if (unique.length >= 150) break
      }

      return unique
    } catch (error) {
      console.error('[fuddiverso-server] Error cargando feed:', error)
      return []
    }
  },
  ['fuddiverso-feed-v1'],
  {
    revalidate: 60,
    tags: ['fuddiverso-feed'],
  }
)

export async function getFuddiversoFeedPageServer(
  offset: number = 0,
  limitCount: number = 10
): Promise<FuddiversoFeedPage> {
  const safeOffset = Math.max(0, Number.isFinite(offset) ? Math.floor(offset) : 0)
  const safeLimit = Math.min(30, Math.max(1, Number.isFinite(limitCount) ? Math.floor(limitCount) : 10))
  const all = await getFuddiversoAllReviewsServer()
  const reviews = all.slice(safeOffset, safeOffset + safeLimit)
  const nextOffset = safeOffset + reviews.length
  return {
    reviews,
    hasMore: nextOffset < all.length,
    nextOffset,
  }
}

export const getFuddiversoInitialPageServer = cache(
  async (initialLimit: number = 10): Promise<FuddiversoInitialPageData> => {
    const [topClients, feed] = await Promise.all([
      getTopClientsSnapshotServer(),
      getFuddiversoFeedPageServer(0, initialLimit),
    ])
    return { topClients, feed }
  }
)

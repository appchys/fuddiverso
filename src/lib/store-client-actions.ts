import {
  collection,
  doc,
  getDocs,
  increment as firestoreIncrement,
  limit,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore'
import { db } from '@/lib/firebase-firestore'
import type { Business, Product } from '@/types'

/**
 * Incrementa el contador de visitas global y diario de un negocio
 * sin arrastrar @/lib/database ni firebase/auth o firebase/storage.
 */
export async function incrementStoreVisitClient(
  businessId: string,
  count: number = 1,
  source?: string
): Promise<boolean> {
  if (!businessId) throw new Error('businessId is required')
  if (count <= 0) return false

  const visitRef = doc(db, 'visits', businessId)
  const now = new Date()
  const dateStr = now.toLocaleDateString('en-CA')

  const batch = writeBatch(db)
  batch.set(
    visitRef,
    {
      count: firestoreIncrement(count),
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  )

  const dailyRef = doc(db, 'visits', businessId, 'daily', dateStr)
  const sanitizedSource = source && /^[a-z0-9_]+$/i.test(source) ? source.toLowerCase() : null
  const dailyPayload: Record<string, any> = {
    count: firestoreIncrement(count),
    date: dateStr,
    updatedAt: serverTimestamp(),
  }
  if (sanitizedSource) {
    dailyPayload.sources = {
      [sanitizedSource]: firestoreIncrement(count),
    }
  }
  batch.set(dailyRef, dailyPayload, { merge: true })

  await batch.commit()
  return true
}

/**
 * Guarda una visita pendiente en localStorage para reintentar cuando vuelva la conexión.
 */
export function enqueuePendingStoreVisit(businessId: string, source: string): void {
  if (typeof window === 'undefined' || !businessId) return
  try {
    const pendingRaw = localStorage.getItem('pendingVisits')
    const pending = pendingRaw ? JSON.parse(pendingRaw) : {}
    const prev = pending[businessId]
    if (typeof prev === 'number') {
      pending[businessId] = { count: prev + 1, sources: { [source]: 1 } }
    } else {
      const prevObj = prev && typeof prev === 'object' ? prev : { count: 0, sources: {} }
      const sources = { ...(prevObj.sources || {}) }
      sources[source] = (sources[source] || 0) + 1
      pending[businessId] = { count: (prevObj.count || 0) + 1, sources }
    }
    localStorage.setItem('pendingVisits', JSON.stringify(pending))
  } catch (e) {
    console.error('Error queueing pending visit:', e)
  }
}

/**
 * Procesa y limpia las visitas pendientes almacenadas offline en localStorage.
 */
export async function flushPendingStoreVisitsClient(): Promise<void> {
  if (typeof window === 'undefined') return
  try {
    const pendingRaw = localStorage.getItem('pendingVisits')
    if (!pendingRaw) return
    const pending = JSON.parse(pendingRaw)
    const entries = Object.entries(pending)
    if (!entries.length) return

    for (const [bId, entry] of entries) {
      try {
        if (typeof entry === 'number') {
          await incrementStoreVisitClient(bId, Number(entry))
        } else if (entry && typeof entry === 'object') {
          const obj = entry as { count?: number; sources?: Record<string, number> }
          const sourceEntries = Object.entries(obj.sources || {}).filter(([, c]) => Number(c) > 0)
          if (sourceEntries.length > 0) {
            for (const [src, cnt] of sourceEntries) {
              await incrementStoreVisitClient(bId, Number(cnt), src)
            }
            const accounted = sourceEntries.reduce((s, [, c]) => s + Number(c), 0)
            const remainder = Number(obj.count || 0) - accounted
            if (remainder > 0) {
              await incrementStoreVisitClient(bId, remainder)
            }
          } else if (Number(obj.count || 0) > 0) {
            await incrementStoreVisitClient(bId, Number(obj.count))
          }
        }
        delete pending[bId]
      } catch (e) {
        console.warn('Error flushing pending visit for', bId, e)
      }
    }

    localStorage.setItem('pendingVisits', JSON.stringify(pending))
  } catch (e) {
    console.error('Error flushing pending visits:', e)
  }
}

/**
 * Registra un click en un link de referido usando solo Firestore ligero.
 */
export async function trackReferralClickClient(referralCode: string): Promise<void> {
  try {
    const q = query(
      collection(db, 'referralLinks'),
      where('code', '==', referralCode),
      limit(1)
    )
    const snapshot = await getDocs(q)
    if (!snapshot.empty) {
      const docRef = snapshot.docs[0].ref
      await updateDoc(docRef, {
        clicks: firestoreIncrement(1),
        lastUsedAt: serverTimestamp(),
      })
    }
  } catch (error) {
    console.error('Error tracking referral click:', error)
  }
}

/**
 * Precalienta la caché de sessionStorage para que otros componentes
 * (como Checkout o modales) lean negocio y productos a 0 ms.
 */
export function persistStoreSessionCache(business: Business, products: Product[]): void {
  if (typeof window === 'undefined' || !business) return
  const timestamp = Date.now()
  try {
    if (business.username) {
      sessionStorage.setItem(
        `fuddi_biz_${business.username.toLowerCase()}`,
        JSON.stringify({ business, timestamp })
      )
    }
    if (business.id) {
      sessionStorage.setItem(
        `fuddi_prods_${business.id}`,
        JSON.stringify({ products, timestamp })
      )
    }
  } catch {
    // Ignorar errores de cuota o modo privado
  }
}

// Wrappers diferidos bajo demanda para evitar incluir @/lib/database en el bundle inicial de /[username]

export async function generateReferralLinkLazy(
  ...args: Parameters<typeof import('@/lib/database').generateReferralLink>
) {
  const { generateReferralLink } = await import('@/lib/database')
  return generateReferralLink(...args)
}

export async function getUserReferredProductIdsLazy(userId: string) {
  const { getUserReferredProductIds } = await import('@/lib/database')
  return getUserReferredProductIds(userId)
}

export async function getProductsReferralCountsLazy(productIds: string[]) {
  const { getProductsReferralCounts } = await import('@/lib/database')
  return getProductsReferralCounts(productIds)
}

export async function getBusinessRatingsLazy(businessId: string, maxResults = 35) {
  const { getBusinessRatings } = await import('@/lib/database')
  return getBusinessRatings(businessId, maxResults)
}

export async function syncLegacyInitialStockLazy(
  targetBiz: Business,
  currentProducts: Product[]
): Promise<Product[] | null> {
  const [
    { getIngredientStockSummary, syncProductsStockAvailability },
    { prepareStoreProducts },
  ] = await Promise.all([
    import('@/lib/database'),
    import('@/lib/store-products'),
  ])
  const summary = await getIngredientStockSummary(targetBiz.id)
  if (!summary.length) return null

  const stockMap = new Map<string, any>()
  summary.forEach((item) => {
    if (item.ingredientName) {
      stockMap.set(item.ingredientName.toLowerCase().trim(), item)
    }
  })

  void syncProductsStockAvailability(targetBiz.id, summary, currentProducts)
  return prepareStoreProducts(targetBiz, currentProducts, [], [], stockMap)
}

export async function refreshStoreDataLazy(
  username: string,
  businessId: string
): Promise<{ business: Business | null; products: Product[] | null }> {
  const [
    { getBusinessByUsername, getProductsByBusiness, getBusinessesByIds },
    { hasSharedProductsConfig, getResolvedSharedProductsForBusiness },
    { prepareStoreProducts },
  ] = await Promise.all([
    import('@/lib/database'),
    import('@/lib/shared-products'),
    import('@/lib/store-products'),
  ])

  const [freshBiz, ownProducts] = await Promise.all([
    getBusinessByUsername(username).catch(() => null),
    getProductsByBusiness(businessId, true).catch(() => null),
  ])

  if (!freshBiz || !ownProducts) {
    return { business: freshBiz, products: null }
  }

  let sharedProducts: Product[] = []
  let ownerBizs: Business[] = []
  if (hasSharedProductsConfig(freshBiz)) {
    try {
      sharedProducts = await getResolvedSharedProductsForBusiness(freshBiz)
      const ownerIds = Array.from(new Set(sharedProducts.map((p) => p.businessId).filter(Boolean)))
      if (ownerIds.length > 0) {
        ownerBizs = await getBusinessesByIds(ownerIds)
      }
    } catch (e) {
      console.error('Error refreshing shared products:', e)
    }
  }

  return {
    business: freshBiz,
    products: prepareStoreProducts(freshBiz, ownProducts, sharedProducts, ownerBizs),
  }
}

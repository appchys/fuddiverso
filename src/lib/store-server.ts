import { cache } from 'react'
import { unstable_cache } from 'next/cache'
import { FieldPath, type Firestore } from 'firebase-admin/firestore'
import { ensureAdminDb } from '@/lib/firebase-admin'
import {
  getPreProfileBySlugServer,
  getSuggestedFuddiProductsServer,
} from '@/lib/pre-profiles-server'
import { prepareStoreProducts, type SuggestedStoreItem } from '@/lib/store-products'
import type { Business, Product } from '@/types'

export interface StorePageData {
  business: Business | null
  products: Product[]
  branches: Business[]
  otherBusinesses: SuggestedStoreItem[]
}

export interface ProductMetadataResult {
  product: Product | null
  business: Business | null
}

/**
 * Serializa de forma recursiva objetos de Firestore Admin (Timestamp, Date, undefined)
 * a JSON puro apto para pasar como props RSC a Client Components.
 */
function serializeForRSC<T>(value: T): T {
  if (value === null || value === undefined) return value
  if (typeof value !== 'object') return value
  if (value instanceof Date) return value.toISOString() as unknown as T
  if (typeof (value as any).toDate === 'function') {
    try {
      return (value as any).toDate().toISOString() as unknown as T
    } catch {
      return null as unknown as T
    }
  }
  const anyVal = value as any
  if (
    (typeof anyVal._seconds === 'number' && typeof anyVal._nanoseconds === 'number') ||
    (typeof anyVal.seconds === 'number' && typeof anyVal.nanoseconds === 'number')
  ) {
    const secs = typeof anyVal._seconds === 'number' ? anyVal._seconds : anyVal.seconds
    return new Date(secs * 1000).toISOString() as unknown as T
  }
  if (Array.isArray(value)) {
    return value.map((item) => serializeForRSC(item)) as unknown as T
  }
  const out: Record<string, any> = {}
  for (const [key, val] of Object.entries(value as Record<string, any>)) {
    if (val === undefined) continue
    out[key] = serializeForRSC(val)
  }
  return out as T
}

const PRIVATE_BUSINESS_FIELDS = [
  'telegramChatIds',
  'telegramChatId',
  'telegramAccounts',
  'notificationSettings',
  'adminEmails',
  'favoriteIngredients',
  'lastLoginAt',
  'lastRegistrationAt',
  'loginSource',
] as const

/**
 * Limpia campos privados/pesados de un documento de negocio antes de enviarlo al HTML público.
 * Conserva `administrators` reducido a `{ uid, role }` para que el modo propietario siga funcionando.
 */
function sanitizeBusinessForPublicStore(id: string, raw: Record<string, any>): Business {
  const clone: Record<string, any> = { id, ...raw }
  for (const field of PRIVATE_BUSINESS_FIELDS) {
    delete clone[field]
  }
  if (Array.isArray(raw.administrators)) {
    clone.administrators = raw.administrators.map((a: any) => ({
      uid: a?.uid || '',
      role: a?.role || 'admin',
    }))
  }
  return serializeForRSC(clone) as unknown as Business
}

function sanitizeBranchForSelector(id: string, raw: Record<string, any>): Business {
  return serializeForRSC({
    id,
    name: raw.name || '',
    branchName: raw.branchName || '',
    username: raw.username || '',
    image: raw.image || '',
    isBranch: Boolean(raw.isBranch),
    parentBusinessId: raw.parentBusinessId || '',
    pickupSettings: raw.pickupSettings
      ? {
          enabled: Boolean(raw.pickupSettings.enabled),
          references: raw.pickupSettings.references || '',
          latlong: raw.pickupSettings.latlong || '',
          storePhotoUrl: raw.pickupSettings.storePhotoUrl || '',
        }
      : undefined,
  }) as unknown as Business
}

function sortProductsDescending(products: Product[]): Product[] {
  return products.sort((a, b) => {
    const dateA = a.createdAt ? new Date(a.createdAt as any).getTime() : 0
    const dateB = b.createdAt ? new Date(b.createdAt as any).getTime() : 0
    return dateB - dateA
  })
}

function hashUsername(input: string): number {
  let hash = 0
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0
  }
  return hash
}

function pickDeterministicOtherStores(
  pool: SuggestedStoreItem[],
  excludeUsername: string,
  count = 4
): SuggestedStoreItem[] {
  const lower = excludeUsername.toLowerCase()
  const filtered = pool.filter((s) => s.username.toLowerCase() !== lower)
  if (filtered.length <= count) return filtered
  const start = hashUsername(lower) % filtered.length
  const picked: SuggestedStoreItem[] = []
  for (let i = 0; i < count; i++) {
    picked.push(filtered[(start + i) % filtered.length])
  }
  return picked
}

const getSuggestedStoresPoolServer = unstable_cache(
  async (): Promise<SuggestedStoreItem[]> => {
    const adminDb = ensureAdminDb()
    if (!adminDb) return []
    try {
      const snap = await adminDb
        .collection('businesses')
        .where('isActive', '==', true)
        .limit(30)
        .get()

      const items: SuggestedStoreItem[] = []
      for (const docSnap of snap.docs) {
        if (docSnap.id === 'fuddi_admin') continue
        const data = docSnap.data() || {}
        if (data.isHidden === true || data.businessType === 'distributor') continue
        const username = typeof data.username === 'string' ? data.username.trim() : ''
        if (!username) continue
        items.push({
          id: docSnap.id,
          name: String(data.name || ''),
          username,
          ...(data.image ? { image: String(data.image) } : {}),
          ...(data.description ? { description: String(data.description) } : {}),
        })
      }
      return items
    } catch (error) {
      console.error('[store-server] Error cargando pool de tiendas sugeridas:', error)
      return []
    }
  },
  ['suggested-stores-pool-v1'],
  { revalidate: 300, tags: ['stores'] }
)

async function fetchAdminProductsByIds(
  adminDb: Firestore,
  productIds: string[]
): Promise<Product[]> {
  if (productIds.length === 0) return []
  const chunks: string[][] = []
  for (let i = 0; i < productIds.length; i += 30) {
    chunks.push(productIds.slice(i, i + 30))
  }
  const snaps = await Promise.all(
    chunks.map((chunk) =>
      adminDb
        .collection('products')
        .where(FieldPath.documentId(), 'in', chunk)
        .get()
        .catch(() => null)
    )
  )
  const products: Product[] = []
  for (const snap of snaps) {
    if (!snap) continue
    for (const d of snap.docs) {
      products.push(serializeForRSC({ id: d.id, ...(d.data() || {}) }) as unknown as Product)
    }
  }
  return products
}

async function fetchAdminBusinessesByIds(
  adminDb: Firestore,
  businessIds: string[]
): Promise<Business[]> {
  const uniqueIds = Array.from(new Set(businessIds.filter(Boolean)))
  if (uniqueIds.length === 0) return []
  const chunks: string[][] = []
  for (let i = 0; i < uniqueIds.length; i += 30) {
    chunks.push(uniqueIds.slice(i, i + 30))
  }
  const snaps = await Promise.all(
    chunks.map((chunk) =>
      adminDb
        .collection('businesses')
        .where(FieldPath.documentId(), 'in', chunk)
        .get()
        .catch(() => null)
    )
  )
  const businesses: Business[] = []
  for (const snap of snaps) {
    if (!snap) continue
    for (const d of snap.docs) {
      businesses.push(sanitizeBusinessForPublicStore(d.id, d.data() || {}))
    }
  }
  return businesses
}

async function fetchStorePageDataFallback(username: string): Promise<StorePageData> {
  try {
    const dbMod = await import('@/lib/database')
    const rawBiz = await dbMod.getBusinessByUsername(username)
    if (!rawBiz) {
      return { business: null, products: [], branches: [], otherBusinesses: [] }
    }
    const business = sanitizeBusinessForPublicStore(rawBiz.id, rawBiz as Record<string, any>)
    const ownProducts = sortProductsDescending(
      (await dbMod.getProductsByBusiness(business.id)).map(
        (p) => serializeForRSC(p) as unknown as Product
      )
    )
    const products = prepareStoreProducts(business, ownProducts)
    return {
      business,
      products,
      branches: [],
      otherBusinesses: [],
    }
  } catch (error) {
    console.error('[store-server] Fallback error loading store:', error)
    return { business: null, products: [], branches: [], otherBusinesses: [] }
  }
}

async function fetchStorePageDataUncached(username: string): Promise<StorePageData> {
  const cleanUsername = (username || '').trim()
  if (!cleanUsername) {
    return { business: null, products: [], branches: [], otherBusinesses: [] }
  }

  const adminDb = ensureAdminDb()
  if (!adminDb) {
    return fetchStorePageDataFallback(cleanUsername)
  }

  try {
    let bizSnap = await adminDb
      .collection('businesses')
      .where('username', '==', cleanUsername)
      .limit(1)
      .get()

    const lowerUsername = cleanUsername.toLowerCase()
    if (bizSnap.empty && cleanUsername !== lowerUsername) {
      bizSnap = await adminDb
        .collection('businesses')
        .where('username', '==', lowerUsername)
        .limit(1)
        .get()
    }

    if (bizSnap.empty) {
      return { business: null, products: [], branches: [], otherBusinesses: [] }
    }

    const docSnap = bizSnap.docs[0]
    const business = sanitizeBusinessForPublicStore(docSnap.id, docSnap.data() || {})

    const partnerIds = Array.from(
      new Set((business.sharedPartnerBusinessIds || []).filter((id) => id && id !== business.id))
    )
    const legacySharedIds = Array.from(new Set((business.sharedProductIds || []).filter(Boolean)))
    const hasShared = partnerIds.length > 0 || legacySharedIds.length > 0
    const hasBranchNetwork = Boolean(
      business.parentBusinessId ||
        business.isBranch ||
        (Array.isArray((business as any).branches) && (business as any).branches.length > 0)
    )

    const [ownProducts, sharedBundle, branches, suggestedPool] = await Promise.all([
      adminDb
        .collection('products')
        .where('businessId', '==', business.id)
        .get()
        .then((snap) =>
          sortProductsDescending(
            snap.docs.map(
              (d) => serializeForRSC({ id: d.id, ...(d.data() || {}) }) as unknown as Product
            )
          )
        ),

      hasShared
        ? (async (): Promise<{ sharedProducts: Product[]; ownerBizs: Business[] }> => {
            const excludedSet = new Set(business.excludedSharedProductIds || [])
            const [partnerLists, legacyList] = await Promise.all([
              partnerIds.length > 0
                ? Promise.all(
                    partnerIds.map((pid) =>
                      adminDb
                        .collection('products')
                        .where('businessId', '==', pid)
                        .get()
                        .then((snap) =>
                          snap.docs.map(
                            (d) =>
                              serializeForRSC({
                                id: d.id,
                                ...(d.data() || {}),
                              }) as unknown as Product
                          )
                        )
                        .catch(() => [] as Product[])
                    )
                  )
                : Promise.resolve([] as Product[][]),
              legacySharedIds.length > 0
                ? fetchAdminProductsByIds(adminDb, legacySharedIds)
                : Promise.resolve([] as Product[]),
            ])

            const seen = new Set<string>()
            const resolved: Product[] = []
            const addIfAllowed = (prod: Product) => {
              if (!prod?.id) return
              if (prod.businessId === business.id) return
              if (excludedSet.has(prod.id)) return
              if (seen.has(prod.id)) return
              seen.add(prod.id)
              resolved.push(prod)
            }
            for (const list of partnerLists) {
              for (const prod of list) addIfAllowed(prod)
            }
            for (const prod of legacyList) addIfAllowed(prod)

            const ownerIds = Array.from(new Set(resolved.map((p) => p.businessId).filter(Boolean)))
            const ownerBizs = await fetchAdminBusinessesByIds(adminDb, ownerIds)
            return { sharedProducts: resolved, ownerBizs }
          })()
        : Promise.resolve({ sharedProducts: [] as Product[], ownerBizs: [] as Business[] }),

      hasBranchNetwork
        ? (async (): Promise<Business[]> => {
            try {
              const rootId = business.parentBusinessId || business.id
              const [rootDoc, branchSnap] = await Promise.all([
                rootId !== business.id
                  ? adminDb.collection('businesses').doc(rootId).get()
                  : Promise.resolve(null),
                adminDb.collection('businesses').where('parentBusinessId', '==', rootId).get(),
              ])

              const list: Business[] = []
              if (rootId === business.id) {
                list.push(sanitizeBranchForSelector(business.id, business as Record<string, any>))
              } else if (rootDoc && rootDoc.exists) {
                list.push(sanitizeBranchForSelector(rootDoc.id, rootDoc.data() || {}))
              }

              for (const bDoc of branchSnap.docs) {
                if (bDoc.id !== rootId) {
                  list.push(sanitizeBranchForSelector(bDoc.id, bDoc.data() || {}))
                }
              }
              return list
            } catch (error) {
              console.error('[store-server] Error cargando sucursales:', error)
              return []
            }
          })()
        : Promise.resolve([] as Business[]),

      getSuggestedStoresPoolServer(),
    ])

    const products = prepareStoreProducts(
      business,
      ownProducts,
      sharedBundle.sharedProducts,
      sharedBundle.ownerBizs
    )
    const otherBusinesses = pickDeterministicOtherStores(suggestedPool, business.username, 4)

    return {
      business,
      products,
      branches,
      otherBusinesses,
    }
  } catch (error) {
    console.error('[store-server] Error cargando tienda:', error)
    return fetchStorePageDataFallback(cleanUsername)
  }
}

export const getStorePageDataServer = cache((username: string): Promise<StorePageData> => {
  const key = (username || '').trim().toLowerCase()
  return unstable_cache(
    () => fetchStorePageDataUncached(username),
    ['store-page-data-v1', key],
    {
      revalidate: 30,
      tags: ['stores', `store:${key}`],
    }
  )()
})

export const getProductMetadataServer = cache(
  (username: string, productSlug: string): Promise<ProductMetadataResult> => {
    const userKey = (username || '').trim().toLowerCase()
    const slugKey = (productSlug || '').trim()
    return unstable_cache(
      async (): Promise<ProductMetadataResult> => {
        const storeData = await fetchStorePageDataUncached(username)
        const foundInStore = storeData.products.find(
          (p) => p.slug === slugKey || p.id === slugKey
        )
        if (foundInStore) {
          return { product: foundInStore, business: storeData.business }
        }

        const adminDb = ensureAdminDb()
        if (!adminDb) {
          try {
            const dbMod = await import('@/lib/database')
            const prod =
              (await dbMod.getProductBySlug(slugKey)) || (await dbMod.getProduct(slugKey))
            if (!prod) return { product: null, business: storeData.business }
            const biz =
              (prod.businessId ? await dbMod.getBusiness(prod.businessId) : null) ||
              storeData.business
            return {
              product: serializeForRSC(prod) as unknown as Product,
              business: biz
                ? sanitizeBusinessForPublicStore(biz.id, biz as Record<string, any>)
                : null,
            }
          } catch {
            return { product: null, business: storeData.business }
          }
        }

        try {
          const bySlugSnap = await adminDb
            .collection('products')
            .where('slug', '==', slugKey)
            .limit(1)
            .get()

          let rawProduct: Record<string, any> | null = null
          let prodId = ''
          if (!bySlugSnap.empty) {
            prodId = bySlugSnap.docs[0].id
            rawProduct = bySlugSnap.docs[0].data() || {}
          } else {
            const byIdSnap = await adminDb.collection('products').doc(slugKey).get()
            if (byIdSnap.exists) {
              prodId = byIdSnap.id
              rawProduct = byIdSnap.data() || {}
            }
          }

          if (!rawProduct) {
            return { product: null, business: storeData.business }
          }

          const product = serializeForRSC({ id: prodId, ...rawProduct }) as unknown as Product
          let ownerBusiness = storeData.business
          if (
            rawProduct.businessId &&
            (!ownerBusiness || ownerBusiness.id !== rawProduct.businessId)
          ) {
            const ownerDoc = await adminDb
              .collection('businesses')
              .doc(String(rawProduct.businessId))
              .get()
            if (ownerDoc.exists) {
              ownerBusiness = sanitizeBusinessForPublicStore(ownerDoc.id, ownerDoc.data() || {})
            }
          }

          return { product, business: ownerBusiness }
        } catch (error) {
          console.error('[store-server] Error cargando metadata de producto:', error)
          return { product: null, business: storeData.business }
        }
      },
      ['store-product-meta-v1', userKey, slugKey],
      {
        revalidate: 30,
        tags: ['stores', `store:${userKey}`],
      }
    )()
  }
)

export const getPreProfilePageDataServer = cache((username: string) => {
  const key = (username || '').trim().toLowerCase()
  return unstable_cache(
    async () => {
      const profile = await getPreProfileBySlugServer(username)
      if (!profile) return null
      const suggestedProducts = await getSuggestedFuddiProductsServer(8)
      return { profile, suggestedProducts }
    },
    ['pre-profile-page-v1', key],
    {
      revalidate: 60,
      tags: ['pre-profiles'],
    }
  )()
})

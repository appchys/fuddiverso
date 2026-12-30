import type { Business, Product } from '@/types'

// Wrappers diferidos bajo demanda para sacar @/lib/database y firebase/auth del bundle inicial de /fuddiverso

export function revalidateFuddiversoFeed(): void {
  fetch('/api/revalidate/fuddiverso', { method: 'POST' }).catch(() => {})
}

export async function toggleRatingLikeLazy(
  ...args: Parameters<typeof import('@/lib/database').toggleRatingLike>
) {
  const { toggleRatingLike } = await import('@/lib/database')
  return toggleRatingLike(...args)
}

export async function addStoreRatingReplyLazy(
  ...args: Parameters<typeof import('@/lib/database').addStoreRatingReply>
) {
  const { addStoreRatingReply } = await import('@/lib/database')
  return addStoreRatingReply(...args)
}

export async function searchClientByPhoneLazy(
  ...args: Parameters<typeof import('@/lib/database').searchClientByPhone>
) {
  const { searchClientByPhone } = await import('@/lib/database')
  return searchClientByPhone(...args)
}

export async function createClientLazy(
  ...args: Parameters<typeof import('@/lib/database').createClient>
) {
  const { createClient } = await import('@/lib/database')
  return createClient(...args)
}

export async function createCommunityPostLazy(
  ...args: Parameters<typeof import('@/lib/database').createCommunityPost>
) {
  const { createCommunityPost } = await import('@/lib/database')
  return createCommunityPost(...args)
}

export async function updateCommunityPostLazy(
  ...args: Parameters<typeof import('@/lib/database').updateCommunityPost>
) {
  const { updateCommunityPost } = await import('@/lib/database')
  return updateCommunityPost(...args)
}

export async function deleteCommunityPostLazy(
  ...args: Parameters<typeof import('@/lib/database').deleteCommunityPost>
) {
  const { deleteCommunityPost } = await import('@/lib/database')
  return deleteCommunityPost(...args)
}

export async function uploadImageLazy(
  ...args: Parameters<typeof import('@/lib/database').uploadImage>
) {
  const { uploadImage } = await import('@/lib/database')
  return uploadImage(...args)
}

export async function loadProductAndBusinessLazy(
  businessId: string,
  productId?: string
): Promise<{ business: Business | null; product: Product | null }> {
  const { getBusiness, getProduct } = await import('@/lib/database')
  const [business, product] = await Promise.all([
    businessId ? getBusiness(businessId).catch(() => null) : Promise.resolve(null),
    productId ? getProduct(productId).catch(() => null) : Promise.resolve(null),
  ])
  return { business, product }
}

export function detectUserStoreLazy(
  params: {
    userId?: string
    userEmail?: string
    googleEmail?: string
    googleUid?: string
  },
  onStoreDetected: (store: Business | null) => void
): () => void {
  let isCancelled = false
  let unsubscribeAuth: (() => void) | null = null

  const run = async () => {
    try {
      const savedBusinessId =
        typeof window !== 'undefined'
          ? localStorage.getItem('businessId') || localStorage.getItem('currentBusinessId')
          : null

      const [{ auth }, { onAuthStateChanged }, { getBusiness, getUserBusinessAccess }] =
        await Promise.all([
          import('@/lib/firebase'),
          import('firebase/auth'),
          import('@/lib/database'),
        ])

      if (isCancelled) return

      const resolveStore = async () => {
        try {
          const firebaseUser = auth?.currentUser
          const emailToSearch =
            firebaseUser?.email || params.googleEmail || params.userEmail || ''
          const uidToSearch =
            firebaseUser?.uid || params.googleUid || params.userId || ''

          let foundBusiness: Business | null = null

          if (emailToSearch || uidToSearch) {
            try {
              const access = await getUserBusinessAccess(emailToSearch, uidToSearch)
              const businesses = [
                ...(access.ownedBusinesses || []),
                ...(access.adminBusinesses || []),
              ].filter((b: Business) => !b.isHidden)

              if (businesses.length > 0) {
                const matched = savedBusinessId
                  ? businesses.find((b: Business) => b.id === savedBusinessId)
                  : null
                foundBusiness = matched || businesses[0]
              }
            } catch (accessErr) {
              console.warn('No se pudo obtener acceso a negocios via email/uid:', accessErr)
            }
          }

          if (!foundBusiness && savedBusinessId) {
            try {
              foundBusiness = await getBusiness(savedBusinessId)
            } catch (bizErr) {
              console.warn('Error al cargar negocio por savedBusinessId:', bizErr)
            }
          }

          if (!isCancelled) {
            onStoreDetected(foundBusiness)
          }
        } catch (err) {
          console.error('Error al detectar tienda en fuddiverso:', err)
        }
      }

      await resolveStore()
      if (!isCancelled) {
        unsubscribeAuth = onAuthStateChanged(auth, () => {
          void resolveStore()
        })
      }
    } catch (err) {
      console.warn('Error inicializando detección diferida de tienda:', err)
    }
  }

  void run()

  return () => {
    isCancelled = true
    if (unsubscribeAuth) unsubscribeAuth()
  }
}

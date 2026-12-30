'use client'

import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { getPackagingFee } from '@/lib/price-utils'
import {
  addItemToBusinessCart,
  buildAutoPrizeItem,
  buildCartItem,
  clearBusinessCart,
  getCartItemsCount,
  getCartTotal,
  readBusinessCart,
  removeBusinessCartItem,
  unredeemRemovedQrPrize,
  updateBusinessCartItemQuantity,
  writeBusinessCart,
} from '@/lib/cart-store'
import {
  groupStoreProductsByCategory,
  type SuggestedStoreItem,
} from '@/lib/store-products'
import {
  enqueuePendingStoreVisit,
  flushPendingStoreVisitsClient,
  generateReferralLinkLazy,
  getBusinessRatingsLazy,
  getProductsReferralCountsLazy,
  getUserReferredProductIdsLazy,
  incrementStoreVisitClient,
  persistStoreSessionCache,
  refreshStoreDataLazy,
  syncLegacyInitialStockLazy,
  trackReferralClickClient,
} from '@/lib/store-client-actions'
import { detectVisitSource } from '@/lib/visit-source'
import { isStoreOpen, getNextOpeningMessage } from '@/lib/store-utils'
import { useAuth } from '@/contexts/AuthContext'
import type { Business, Product } from '@/types'
import type { BusinessRating, FirestoreClient } from '@/lib/database'
import type { StoreWrappedGeneralStats } from '@/lib/store-wrapped'
import StoreHero from './_components/StoreHero'
import StoreProductCard from './_components/StoreProductCard'
import StoreOtherBusinessesCarousel from './_components/StoreOtherBusinessesCarousel'
import StoreNotFoundView from './_components/StoreNotFoundView'
import StoreWrappedBanner from './_components/StoreWrappedBanner'

const CartSidebar = dynamic(() => import('@/components/CartSidebar'), { ssr: false })
const UserSidebar = dynamic(() => import('@/components/UserSidebar'), { ssr: false })
const ClientLoginModal = dynamic(() => import('@/components/ClientLoginModal'), { ssr: false })
const StoreRatingModal = dynamic(() => import('@/components/StoreRatingModal'), { ssr: false })
const StoreRatingsView = dynamic(() => import('@/components/StoreRatingsView'), { ssr: false })
const ReferralModal = dynamic(() => import('@/components/ReferralModal'), { ssr: false })
const ProductDetailSidebar = dynamic(() => import('@/components/ProductDetailSidebar'), { ssr: false })
const StoreProfileTab = dynamic(() => import('./_components/StoreProfileTab'), { ssr: false })
const StoreBranchModal = dynamic(() => import('./_components/StoreBranchModal'), { ssr: false })
const StoreWrappedModal = dynamic(() => import('./_components/StoreWrappedModal'), { ssr: false })

export interface StorePageClientProps {
  initialBusiness: Business | null
  initialProducts?: Product[]
  initialBranches?: Business[]
  initialOtherBusinesses?: SuggestedStoreItem[]
  initialOpenSlug?: string
}

const EMPTY_PRODUCTS: Product[] = []
const EMPTY_BRANCHES: Business[] = []
const EMPTY_OTHER_STORES: SuggestedStoreItem[] = []
const STALE_TAB_REFRESH_MS = 60_000

export default function StorePageClient({
  initialBusiness,
  initialProducts = EMPTY_PRODUCTS,
  initialBranches = EMPTY_BRANCHES,
  initialOtherBusinesses = EMPTY_OTHER_STORES,
  initialOpenSlug,
}: StorePageClientProps) {
  const { user, user: clientUser } = useAuth()

  const [hasMounted, setHasMounted] = useState(false)
  const [business, setBusiness] = useState<Business | null>(initialBusiness)
  const [products, setProducts] = useState<Product[]>(initialProducts)
  const [branches] = useState<Business[]>(initialBranches)
  const [otherBusinesses] = useState<SuggestedStoreItem[]>(initialOtherBusinesses)

  const [cart, setCart] = useState<any[]>([])
  const [isCartOpen, setIsCartOpen] = useState(false)
  const [hasOpenedCart, setHasOpenedCart] = useState(false)
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null)
  const [isVariantModalOpen, setIsVariantModalOpen] = useState(false)
  const [hasOpenedDetail, setHasOpenedDetail] = useState(false)
  const [clientPhone, setClientPhone] = useState<string | null>(null)
  const [notification, setNotification] = useState<{
    show: boolean
    message: string
    type: 'success' | 'error'
  }>({ show: false, message: '', type: 'success' })
  const [activeTab, setActiveTab] = useState<'catalogo' | 'perfil' | 'calificaciones'>('catalogo')
  const [isUserSidebarOpen, setIsUserSidebarOpen] = useState(false)
  const [showLoginModal, setShowLoginModal] = useState(false)
  const [referralModalOpen, setReferralModalOpen] = useState(false)
  const [selectedProductForReferral, setSelectedProductForReferral] = useState<Product | null>(null)
  const [generatedReferralLink, setGeneratedReferralLink] = useState<string>('')
  const [generatedReferralProducts, setGeneratedReferralProducts] = useState<Set<string>>(
    () => new Set()
  )
  const [referralCounts, setReferralCounts] = useState<Record<string, number>>({})
  const [isRatingModalOpen, setIsRatingModalOpen] = useState(false)
  const [isOwner, setIsOwner] = useState(false)
  const [isFavorite, setIsFavorite] = useState(false)
  const [showBranchModal, setShowBranchModal] = useState(false)
  const [prefetchedRatings, setPrefetchedRatings] = useState<BusinessRating[] | null>(null)
  const [isWrappedOpen, setIsWrappedOpen] = useState(false)
  const [wrappedStoreData, setWrappedStoreData] = useState<StoreWrappedGeneralStats | null>(null)
  const [autoOpenWrapped, setAutoOpenWrapped] = useState(false)
  const [wrappedEntrySource, setWrappedEntrySource] = useState<'banner' | 'direct_link'>('banner')

  const businessRef = useRef<Business | null>(business)
  businessRef.current = business
  const productsRef = useRef<Product[]>(products)
  productsRef.current = products
  const clientUserIdRef = useRef<string | undefined>(clientUser?.id)
  clientUserIdRef.current = clientUser?.id
  const clientPhoneRef = useRef<string | null>(clientPhone)
  clientPhoneRef.current = clientPhone

  const ratingsPrefetchedRef = useRef(false)
  const notificationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const initialTrackingDoneRef = useRef<string | null>(null)
  const initialOpenHandledRef = useRef(false)
  const legacyStockSyncedRef = useRef<string | null>(null)
  const lastFreshTimestampRef = useRef<number>(Date.now())

  useEffect(() => {
    setHasMounted(true)
    return () => {
      if (notificationTimerRef.current) clearTimeout(notificationTimerRef.current)
    }
  }, [])

  // Sincronizar si Next navega a otra tienda reutilizando el componente
  useEffect(() => {
    if (initialBusiness?.id !== businessRef.current?.id) {
      setBusiness(initialBusiness)
      setProducts(initialProducts)
      lastFreshTimestampRef.current = Date.now()
      initialOpenHandledRef.current = false
    }
  }, [initialBusiness, initialProducts])

  // Precalentar sessionStorage para Checkout / sidebars
  useEffect(() => {
    if (business) {
      persistStoreSessionCache(business, products)
    }
  }, [business, products])

  // Estado de apertura calculado solo en cliente tras hidratar (evita mismatch SSR/CSR)
  const storeIsOpen = useMemo(
    () => (hasMounted && business ? isStoreOpen(business) : false),
    [hasMounted, business]
  )
  const nextOpeningMsg = useMemo(
    () => (hasMounted && business ? getNextOpeningMessage(business) : null),
    [hasMounted, business]
  )

  const showNotification = useCallback(
    (message: string, type: 'success' | 'error' = 'success') => {
      setNotification({ show: true, message, type })
      if (notificationTimerRef.current) clearTimeout(notificationTimerRef.current)
      notificationTimerRef.current = setTimeout(() => {
        setNotification({ show: false, message: '', type: 'success' })
      }, 3000)
    },
    []
  )

  // Prefetch de opiniones bajo intención del usuario (hover/touch en la pestaña Opiniones)
  const prefetchRatings = useCallback(() => {
    const bizId = businessRef.current?.id
    if (ratingsPrefetchedRef.current || !bizId) return
    ratingsPrefetchedRef.current = true
    void getBusinessRatingsLazy(bizId, 35)
      .then((data) => setPrefetchedRatings(data))
      .catch(() => {
        ratingsPrefetchedRef.current = false
      })
  }, [])

  // Leer teléfono guardado en localStorage
  useEffect(() => {
    try {
      setClientPhone(localStorage.getItem('loginPhone'))
    } catch {
      setClientPhone(null)
    }
  }, [])

  // Ocultar scrollbar en páginas de tienda (reglas CSS en globals.css)
  useEffect(() => {
    document.documentElement.classList.add('store-page-no-scrollbar')
    document.body.classList.add('store-page-no-scrollbar')
    return () => {
      document.documentElement.classList.remove('store-page-no-scrollbar')
      document.body.classList.remove('store-page-no-scrollbar')
    }
  }, [])

  // Cargar favorito local
  useEffect(() => {
    if (!business?.id) return
    const userKey = user?.id || localStorage.getItem('loginPhone') || 'guest'
    const saved =
      localStorage.getItem(`followedBusinesses_${userKey}`) ||
      (user?.id ? localStorage.getItem(`followedBusinesses_${user.id}`) : null) ||
      localStorage.getItem('followedBusinesses_guest')
    if (saved) {
      try {
        const favIds = JSON.parse(saved)
        setIsFavorite(Array.isArray(favIds) && favIds.includes(business.id))
      } catch {
        setIsFavorite(false)
      }
    } else {
      setIsFavorite(false)
    }
  }, [business?.id, user?.id])

  // Check ligero de propietario desde localStorage
  useEffect(() => {
    if (!business) return
    try {
      const savedOwnerId = localStorage.getItem('ownerId')
      if (savedOwnerId) {
        setIsOwner(
          business.ownerId === savedOwnerId ||
            business.administrators?.some((a) => a.uid === savedOwnerId) ||
            false
        )
      }
    } catch {
      // ignorar
    }
  }, [business])

  // 1) Captura síncrona de origen de visita, ?ref= y ?open= / initialOpenSlug
  // 2) Registro de visita + flush de cola offline en idle sin competir con el LCP
  useEffect(() => {
    if (!business?.id) return
    if (initialTrackingDoneRef.current === business.id) return
    initialTrackingDoneRef.current = business.id

    const visitSource = detectVisitSource()
    const urlParams = new URLSearchParams(window.location.search)
    const refParam = urlParams.get('ref')
    const openParam = urlParams.get('open')
    const wrappedParam = urlParams.get('wrapped')
    const slugToOpen = initialOpenSlug || openParam

    if (wrappedParam === '1') {
      setAutoOpenWrapped(true)
    }

    if (refParam) {
      try {
        localStorage.setItem('pendingReferral', refParam)
      } catch {
        // ignorar
      }
    }

    if (slugToOpen && !initialOpenHandledRef.current && productsRef.current.length > 0) {
      const prod = productsRef.current.find(
        (p) => p.slug === slugToOpen || p.id === slugToOpen
      )
      if (prod) {
        initialOpenHandledRef.current = true
        setSelectedProduct(prod)
        setHasOpenedDetail(true)
        setIsVariantModalOpen(true)
      }
      if (openParam && business.username) {
        window.history.replaceState({}, '', `/${business.username}`)
      } else if (initialOpenSlug && business.username && !refParam) {
        window.history.replaceState({}, '', `/${business.username}`)
      }
    }

    const scheduleIdle = (fn: () => void) => {
      if ('requestIdleCallback' in window) {
        const id = (window as any).requestIdleCallback(fn, { timeout: 1500 })
        return () => (window as any).cancelIdleCallback?.(id)
      }
      const timer = setTimeout(fn, 400)
      return () => clearTimeout(timer)
    }

    const cancelIdle = scheduleIdle(() => {
      if (refParam) {
        void trackReferralClickClient(refParam)
      }
      try {
        const sessionKey = `visited:${business.id}`
        if (!sessionStorage.getItem(sessionKey)) {
          sessionStorage.setItem(sessionKey, '1')
          void incrementStoreVisitClient(business.id, 1, visitSource).catch(() => {
            enqueuePendingStoreVisit(business.id, visitSource)
          })
        }
      } catch (e) {
        console.error('Error handling visit increment:', e)
      }
      void flushPendingStoreVisitsClient()
    })

    const onOnline = () => void flushPendingStoreVisitsClient()
    window.addEventListener('online', onOnline)

    return () => {
      cancelIdle()
      window.removeEventListener('online', onOnline)
    }
  }, [business?.id, business?.username, initialOpenSlug])

  // Si un producto antiguo con autoHideByStock aún no tiene isStockAvailable persistido,
  // sincronizar en background sin bloquear la vista inicial.
  useEffect(() => {
    if (!business?.id || products.length === 0) return
    if (legacyStockSyncedRef.current === business.id) return

    const needsInitialStockSync = products.some(
      (p) =>
        (p.autoHideByStock || (p.variants && p.variants.some((v) => v.autoHideByStock))) &&
        p.isStockAvailable === undefined
    )
    if (!needsInitialStockSync) return

    legacyStockSyncedRef.current = business.id
    void syncLegacyInitialStockLazy(business, products)
      .then((updated) => {
        if (updated) {
          setProducts(updated)
          setSelectedProduct((prev) =>
            prev ? updated.find((ep) => ep.id === prev.id) || prev : prev
          )
        }
      })
      .catch((err) => console.error('Error sincronizando stock inicial:', err))
  }, [business, products])

  // Refresco ligero al regresar a una pestaña abierta hace más de 60s
  useEffect(() => {
    if (!business?.id || !business.username) return

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - lastFreshTimestampRef.current < STALE_TAB_REFRESH_MS) return
      lastFreshTimestampRef.current = Date.now()
      void refreshStoreDataLazy(business.username, business.id)
        .then(({ business: freshBiz, products: freshProds }) => {
          if (freshBiz) setBusiness(freshBiz)
          if (freshProds) {
            setProducts(freshProds)
            setSelectedProduct((prev) =>
              prev ? freshProds.find((p) => p.id === prev.id) || prev : prev
            )
          }
        })
        .catch(() => {})
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [business?.id, business?.username])

  // Sincronizar carrito con cart-store (TTL 2h) y premio automático
  const isSyncingCartRef = useRef(false)
  const businessCartMetaRef = useRef<{
    id?: string
    name?: string
    image?: string
    rewardSettings?: Business['rewardSettings']
  }>({})
  businessCartMetaRef.current = {
    id: business?.id,
    name: business?.name,
    image: business?.image,
    rewardSettings: business?.rewardSettings,
  }

  const rewardSettingsKey = useMemo(() => {
    const rs = business?.rewardSettings
    if (!rs) return ''
    return JSON.stringify({
      enabled: Boolean(rs.enabled),
      name: rs.name || '',
      description: rs.description || '',
      ingredients: rs.ingredients || [],
    })
  }, [
    business?.rewardSettings?.enabled,
    business?.rewardSettings?.name,
    business?.rewardSettings?.description,
    business?.rewardSettings?.ingredients,
  ])

  useEffect(() => {
    const currentBusinessId = business?.id
    if (!currentBusinessId) return

    const syncCartFromStorage = () => {
      if (isSyncingCartRef.current) return
      isSyncingCartRef.current = true
      try {
        let businessCart: any[] = [...readBusinessCart(currentBusinessId)]
        const meta = businessCartMetaRef.current
        const rewardSettings = meta.rewardSettings
        let storageChanged = false

        const tieneProductosReales = businessCart.some((item: any) => !item.esPremio)
        const premioIndex = businessCart.findIndex(
          (item: any) => item.id === 'premio-especial-auto'
        )
        const tienePremio = premioIndex !== -1

        if (rewardSettings?.enabled && tieneProductosReales) {
          const currentRewardName = `🎁 ${rewardSettings.name}`
          const currentRewardDesc =
            rewardSettings.description || '¡Felicidades! Has reclamado tu premio especial gratis'
          const currentIngredients = rewardSettings.ingredients || []

          if (!tienePremio) {
            const premioEspecial = buildAutoPrizeItem(
              { id: currentBusinessId, name: meta.name, image: meta.image },
              {
                name: currentRewardName,
                description: currentRewardDesc,
                ingredients: currentIngredients,
              }
            )
            businessCart = [...businessCart, premioEspecial]
            storageChanged = true
          } else {
            const existingPremio = businessCart[premioIndex]
            const changed =
              existingPremio.name !== currentRewardName ||
              existingPremio.description !== currentRewardDesc ||
              JSON.stringify(existingPremio.ingredients || []) !==
                JSON.stringify(currentIngredients)

            if (changed) {
              businessCart[premioIndex] = {
                ...existingPremio,
                name: currentRewardName,
                productName: currentRewardName,
                description: currentRewardDesc,
                ingredients: currentIngredients,
              }
              storageChanged = true
            }
          }
        } else if (tienePremio) {
          businessCart = businessCart.filter((item: any) => item.id !== 'premio-especial-auto')
          storageChanged = true
        }

        if (storageChanged) {
          writeBusinessCart(currentBusinessId, businessCart, { silent: true })
        }
        setCart(businessCart)
      } catch (e) {
        console.error('Error syncing cart from storage:', e)
      } finally {
        isSyncingCartRef.current = false
      }
    }

    syncCartFromStorage()

    const handleCartUpdated = (event: Event) => {
      const detail = (event as CustomEvent)?.detail
      if (detail?.businessId && detail.businessId !== currentBusinessId) return
      syncCartFromStorage()
    }
    const handleStorage = (event: StorageEvent) => {
      if (event.key && event.key !== 'carts' && event.key !== 'carts_meta') return
      syncCartFromStorage()
    }

    window.addEventListener('storage', handleStorage)
    window.addEventListener('cart-updated', handleCartUpdated)
    return () => {
      window.removeEventListener('storage', handleStorage)
      window.removeEventListener('cart-updated', handleCartUpdated)
    }
  }, [business?.id, rewardSettingsKey])

  // Bloquear scroll del body cuando hay modales o sidebars abiertos
  useEffect(() => {
    const isAnyModalOpen =
      isCartOpen ||
      isUserSidebarOpen ||
      showLoginModal ||
      isVariantModalOpen ||
      referralModalOpen ||
      showBranchModal
    document.body.style.overflow = isAnyModalOpen ? 'hidden' : ''
    return () => {
      document.body.style.overflow = ''
    }
  }, [
    isCartOpen,
    isUserSidebarOpen,
    showLoginModal,
    isVariantModalOpen,
    referralModalOpen,
    showBranchModal,
  ])

  // Cargar datos de referidos diferido solo para usuarios logueados
  useEffect(() => {
    if (!clientUser?.id || products.length === 0) return

    const run = () => {
      const productIds = products.map((p) => p.id)
      void Promise.all([
        getUserReferredProductIdsLazy(clientUser.id),
        getProductsReferralCountsLazy(productIds),
      ])
        .then(([recommendedSet, counts]) => {
          setGeneratedReferralProducts(recommendedSet)
          setReferralCounts(counts)
        })
        .catch((err) => {
          console.error('Error cargando datos de referidos:', err)
        })
    }

    const timer = setTimeout(() => {
      if ('requestIdleCallback' in window) {
        ;(window as any).requestIdleCallback(run, { timeout: 3000 })
      } else {
        run()
      }
    }, 1500)

    return () => clearTimeout(timer)
  }, [clientUser?.id, products.length])

  // Callbacks estables apoyados en refs para preservar memo() en StoreProductCard
  const handleShowDetails = useCallback((product: Product) => {
    setSelectedProduct(product)
    setHasOpenedDetail(true)
    setIsVariantModalOpen(true)
  }, [])

  const addToCart = useCallback(
    (productInput: Product) => {
      const currentBiz = businessRef.current
      if (!currentBiz?.id) return

      const hasVariants = Boolean(productInput.variants && productInput.variants.length > 0)
      const hasRequiredOptions = Boolean(
        productInput.optionGroups?.some((g: any) => (g.minSelect || 0) > 0)
      )
      if (hasVariants || productInput.isCombo === true || hasRequiredOptions) {
        setSelectedProduct(productInput)
        setHasOpenedDetail(true)
        setIsVariantModalOpen(true)
        return
      }

      const cartItem = buildCartItem(productInput, { business: currentBiz, quantity: 1 })
      const prevCart = readBusinessCart(currentBiz.id)
      const existed = prevCart.some(
        (item) => item.id === cartItem.id && !item.variantName
      )

      const nextCart = addItemToBusinessCart(currentBiz.id, cartItem)
      setCart(nextCart)
      showNotification(
        existed
          ? `Se agregó otra ${productInput.name} al carrito`
          : `${productInput.name} agregado al carrito`
      )
      setHasOpenedCart(true)
      setIsCartOpen(true)
    },
    [showNotification]
  )

  const removeFromCart = useCallback((productId: string, variantName?: string | null) => {
    const currentBizId = businessRef.current?.id
    if (!currentBizId) return

    const { items, removedItem, removedQrCodeId } = removeBusinessCartItem(
      currentBizId,
      productId,
      variantName
    )
    setCart(items)

    if (removedItem?.esPremio && removedQrCodeId) {
      unredeemRemovedQrPrize(removedQrCodeId, currentBizId, clientPhoneRef.current)
    }
  }, [])

  const updateQuantity = useCallback(
    (productId: string, quantity: number, variantName?: string | null) => {
      const currentBizId = businessRef.current?.id
      if (!currentBizId) return

      if (!Number.isFinite(quantity) || quantity <= 0) {
        removeFromCart(productId, variantName)
        return
      }

      const nextCart = updateBusinessCartItemQuantity(
        currentBizId,
        productId,
        quantity,
        variantName
      )
      setCart(nextCart)
    },
    [removeFromCart]
  )

  const handleCardUpdateQuantity = useCallback(
    (productId: string, nextQuantity: number) => {
      updateQuantity(productId, nextQuantity, null)
    },
    [updateQuantity]
  )

  const clearCart = useCallback(() => {
    setCart([])
    const currentBizId = businessRef.current?.id
    if (currentBizId) {
      clearBusinessCart(currentBizId)
    }
  }, [])

  const handleGenerateReferral = useCallback(async (product: Product) => {
    const currentBiz = businessRef.current
    if (!currentBiz?.id) return

    setSelectedProductForReferral(product)
    setGeneratedReferralLink('')
    setReferralModalOpen(true)

    const effectiveUserId = clientUserIdRef.current || clientPhoneRef.current
    if (effectiveUserId) {
      try {
        const { code, isNew } = await generateReferralLinkLazy(
          product.id,
          currentBiz.id,
          effectiveUserId,
          product.name,
          product.image,
          currentBiz.name,
          currentBiz.username,
          product.slug
        )

        const referralUrl = `${window.location.origin}/${currentBiz.username}/${product.slug}?ref=${code}`
        setGeneratedReferralLink(referralUrl)
        setGeneratedReferralProducts((prev) => new Set(prev).add(product.id))
        if (isNew) {
          setReferralCounts((prev) => ({
            ...prev,
            [product.id]: (prev[product.id] || 0) + 1,
          }))
        }
      } catch (error) {
        console.error('Error generating referral:', error)
      }
    }
  }, [])

  const copyStoreLink = useCallback(async () => {
    const currentBiz = businessRef.current
    if (!currentBiz?.username) return
    const url = `${window.location.origin}/${currentBiz.username}`
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(url)
      } else {
        const textArea = document.createElement('textarea')
        textArea.value = url
        textArea.style.position = 'fixed'
        textArea.style.opacity = '0'
        document.body.appendChild(textArea)
        textArea.focus()
        textArea.select()
        document.execCommand('copy')
        document.body.removeChild(textArea)
      }
      showNotification('Enlace copiado al portapapeles', 'success')
    } catch (err) {
      console.error('Error al copiar enlace:', err)
      showNotification('Error al copiar enlace', 'error')
    }
  }, [showNotification])

  const handleToggleFavorite = useCallback(() => {
    const currentBizId = businessRef.current?.id
    if (!currentBizId) return
    const userKey = user?.id || localStorage.getItem('loginPhone') || 'guest'
    const saved =
      localStorage.getItem(`followedBusinesses_${userKey}`) ||
      (user?.id ? localStorage.getItem(`followedBusinesses_${user.id}`) : null) ||
      localStorage.getItem('followedBusinesses_guest')
    let favIds: string[] = []
    if (saved) {
      try {
        const parsed = JSON.parse(saved)
        if (Array.isArray(parsed)) favIds = parsed
      } catch {
        favIds = []
      }
    }

    const currentlyFav = favIds.includes(currentBizId)
    const nextFavIds = currentlyFav
      ? favIds.filter((id) => id !== currentBizId)
      : [...favIds, currentBizId]

    localStorage.setItem(`followedBusinesses_${userKey}`, JSON.stringify(nextFavIds))
    if (user?.id && userKey !== user.id) {
      localStorage.setItem(`followedBusinesses_${user.id}`, JSON.stringify(nextFavIds))
    }
    const loginPhone = localStorage.getItem('loginPhone')
    if (loginPhone && userKey !== loginPhone) {
      localStorage.setItem(`followedBusinesses_${loginPhone}`, JSON.stringify(nextFavIds))
    }

    setIsFavorite(!currentlyFav)
    showNotification(!currentlyFav ? 'Añadido a tus favoritos ❤️' : 'Eliminado de tus favoritos')
  }, [user?.id, showNotification])

  // Cantidades por producto simple indexadas para no re-renderizar tarjetas no afectadas
  const simpleCartQuantities = useMemo(() => {
    const map: Record<string, number> = {}
    for (const item of cart) {
      if (!item.variantName && item.id) {
        map[item.id] = (map[item.id] || 0) + (Number(item.quantity) || 0)
      }
    }
    return map
  }, [cart])

  const storePackagingFee = useMemo(() => getPackagingFee(business), [business])
  const cartTotal = useMemo(() => getCartTotal(cart), [cart])
  const cartItemsCount = useMemo(() => getCartItemsCount(cart, true), [cart])

  const productsByCategory = useMemo(
    () => groupStoreProductsByCategory(products, business?.categories),
    [products, business?.categories]
  )
  const categoryEntries = useMemo(
    () => Object.entries(productsByCategory),
    [productsByCategory]
  )

  const whatsappUrl = useMemo(() => {
    if (!business?.phone || !business?.name) return ''
    const cleanNum = (
      business.phone.startsWith('0') ? '593' + business.phone.substring(1) : business.phone
    ).replace(/\D/g, '')
    const msg = encodeURIComponent(
      `Hola ${business.name}, encontré tu tienda en https://fuddi.shop , me gustaría conocer tu menú`
    )
    return `https://wa.me/${cleanNum}?text=${msg}`
  }, [business?.phone, business?.name])

  const effectiveWrappedUser = useMemo<FirestoreClient | null>(() => {
    if (user && (user.id || user.celular)) return user
    if (!hasMounted) return null
    try {
      const legacyRaw = localStorage.getItem('clientData')
      if (legacyRaw) {
        const parsed = JSON.parse(legacyRaw) as Partial<FirestoreClient>
        if (parsed && (parsed.id || parsed.celular)) {
          return {
            id: typeof parsed.id === 'string' ? parsed.id : '',
            nombres: typeof parsed.nombres === 'string' ? parsed.nombres : '',
            celular: typeof parsed.celular === 'string' ? parsed.celular : clientPhone || '',
            additionalPhones: Array.isArray(parsed.additionalPhones)
              ? parsed.additionalPhones
              : undefined,
          } as FirestoreClient
        }
      }
    } catch {
      // Ignorar errores de storage
    }
    if (clientPhone && clientPhone.trim()) {
      return {
        id: '',
        nombres: '',
        celular: clientPhone.trim(),
      } as FirestoreClient
    }
    return null
  }, [user, hasMounted, clientPhone])

  if (!business) {
    return <StoreNotFoundView />
  }

  return (
    <div className="min-h-screen bg-gray-50 overflow-x-clip">
      <StoreHero
        business={business}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onPrefetchRatings={prefetchRatings}
        isFavorite={isFavorite}
        onToggleFavorite={handleToggleFavorite}
        onShare={copyStoreLink}
        isOwner={isOwner}
        branchesCount={branches.length}
        onOpenBranchModal={() => setShowBranchModal(true)}
        hasMounted={hasMounted}
        storeIsOpen={storeIsOpen}
        nextOpeningMsg={nextOpeningMsg}
      />

      {isRatingModalOpen && (
        <StoreRatingModal
          isOpen={true}
          onClose={() => setIsRatingModalOpen(false)}
          business={business}
          clientPhone={clientPhone}
          clientUser={clientUser}
          businessUser={isOwner ? { uid: localStorage.getItem('ownerId') } : null}
          businessOwnerId={business.ownerId || null}
          onSuccess={(msg) => showNotification(msg)}
        />
      )}

      {activeTab === 'perfil' ? (
        <StoreProfileTab business={business} storeIsOpen={storeIsOpen} />
      ) : activeTab === 'calificaciones' ? (
        <div className="max-w-2xl md:max-w-3xl lg:max-w-4xl mx-auto px-4 py-8 sm:py-10 md:py-12">
          <StoreRatingsView
            business={business}
            clientPhone={clientPhone}
            clientUser={clientUser}
            businessUser={isOwner ? { uid: localStorage.getItem('ownerId') } : null}
            businessOwnerId={business.ownerId || null}
            onSuccess={(msg) => showNotification(msg)}
            initialRatings={prefetchedRatings}
          />
        </div>
      ) : (
        <div className="max-w-7xl mx-auto px-4 pt-4 sm:pt-6 pb-12 sm:pb-16">
          <StoreWrappedBanner
            business={business}
            userName={effectiveWrappedUser?.nombres || null}
            autoOpenOnReady={autoOpenWrapped}
            onOpenWrapped={(prefetched, fromAutoOpen) => {
              setWrappedEntrySource(fromAutoOpen ? 'direct_link' : 'banner')
              setWrappedStoreData(prefetched)
              setIsWrappedOpen(true)
              setAutoOpenWrapped(false)
            }}
          />

          {categoryEntries.length === 0 ? (
            <div className="text-center py-20 px-6 bg-white rounded-[2.5rem] border border-gray-100 shadow-sm flex flex-col items-center">
              <div className="w-20 h-20 bg-gray-50 rounded-full flex items-center justify-center mb-6">
                <i className="bi bi-bag-x text-3xl text-gray-300"></i>
              </div>
              <h3 className="text-xl font-black text-gray-900 mb-2">¡Próximamente!</h3>
              <p className="text-gray-500 font-medium max-w-xs mx-auto mb-8">
                Esta tienda aún no ha publicado sus productos en el catálogo digital.
              </p>

              {isOwner ? (
                <Link
                  href="/business/dashboard?tab=profile&subtab=products"
                  className="inline-flex items-center gap-3 px-8 py-4 bg-gray-900 text-white font-black rounded-2xl shadow-[0_10px_20px_rgba(0,0,0,0.1)] hover:shadow-[0_15px_30px_rgba(0,0,0,0.2)] hover:-translate-y-1 transition-all active:scale-95 group"
                >
                  <i className="bi bi-plus-circle text-2xl text-red-500"></i>
                  AGREGAR PRODUCTOS
                  <i className="bi bi-arrow-right opacity-50 group-hover:opacity-100 group-hover:translate-x-1 transition-all"></i>
                </Link>
              ) : (
                business.phone && (
                  <a
                    href={whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-3 px-8 py-4 bg-[#25D366] text-white font-black rounded-2xl shadow-[0_10px_20px_rgba(37,211,102,0.2)] hover:shadow-[0_15px_30px_rgba(37,211,102,0.4)] hover:-translate-y-1 transition-all active:scale-95 group"
                  >
                    <i className="bi bi-whatsapp text-2xl"></i>
                    PEDIR MENÚ POR WHATSAPP
                    <i className="bi bi-arrow-right opacity-50 group-hover:opacity-100 group-hover:translate-x-1 transition-all"></i>
                  </a>
                )
              )}
            </div>
          ) : (
            categoryEntries.map(([category, categoryProducts], catIdx) => (
              <div
                key={category}
                className="mb-12"
                style={
                  catIdx >= 2
                    ? { contentVisibility: 'auto', containIntrinsicSize: '1px 360px' }
                    : undefined
                }
              >
                {category.toLowerCase() !== 'sin categoría' &&
                  category.toLowerCase() !== 'sin categoria' && (
                    <div className="flex items-center gap-3 mb-3.5 sm:mb-4 md:mb-5">
                      <h3 className="text-lg sm:text-xl md:text-2xl font-black text-gray-900 tracking-tight uppercase">
                        {category}
                      </h3>
                    </div>
                  )}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
                  {categoryProducts.map((product, prodIdx) => (
                    <StoreProductCard
                      key={product.id}
                      product={product}
                      quantity={simpleCartQuantities[product.id] || 0}
                      storePackagingFee={storePackagingFee}
                      businessImage={business.image}
                      hasRecommended={generatedReferralProducts.has(product.id)}
                      referralCount={referralCounts[product.id]}
                      priority={catIdx === 0 && prodIdx < 4}
                      onAddToCart={addToCart}
                      onShowDetails={handleShowDetails}
                      onUpdateQuantity={handleCardUpdateQuantity}
                      onGenerateReferral={handleGenerateReferral}
                    />
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {cartItemsCount > 0 && (
        <div className="fixed bottom-cart-position right-6 z-[50]">
          <button
            type="button"
            onClick={() => {
              setHasOpenedCart(true)
              setIsCartOpen(true)
            }}
            className="relative bg-gray-900 text-white rounded-2xl shadow-[0_20px_50px_rgba(0,0,0,0.3)] hover:bg-black transition-all duration-300 transform hover:scale-105 active:scale-95 group overflow-hidden"
          >
            <div className="absolute inset-0 bg-gradient-to-tr from-white/10 to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>

            <div className="flex items-center px-6 py-4 space-x-3">
              <div className="relative">
                <i className="bi bi-cart3 text-2xl"></i>
                <span className="absolute -top-3 -right-3 bg-red-500 text-white rounded-full w-6 h-6 text-[10px] font-black flex items-center justify-center border-2 border-gray-900 shadow-lg animate-bounce">
                  {cartItemsCount}
                </span>
              </div>
              <div className="text-left">
                <div className="text-xs text-gray-400 font-bold uppercase tracking-widest leading-none mb-1">
                  Continuar
                </div>
                <div className="text-lg font-black leading-none">${cartTotal.toFixed(2)}</div>
              </div>
              <div className="pl-2 border-l border-white/10 group-hover:translate-x-1 transition-transform">
                <i className="bi bi-chevron-right text-gray-400"></i>
              </div>
            </div>
          </button>
        </div>
      )}

      {(hasOpenedCart || isCartOpen) && (
        <CartSidebar
          isOpen={isCartOpen}
          onClose={() => setIsCartOpen(false)}
          cart={cart}
          business={business}
          removeFromCart={removeFromCart}
          updateQuantity={updateQuantity}
          clearCart={clearCart}
          addItemToCart={(item: any) => {
            if (!business.id) return
            const nextCart = addItemToBusinessCart(business.id, item)
            setCart(nextCart)
          }}
          onOpenUserSidebar={() => setIsUserSidebarOpen(true)}
          onShowProductDetails={(p) => {
            setSelectedProduct(p)
            setHasOpenedDetail(true)
            setIsVariantModalOpen(true)
          }}
          products={products}
        />
      )}

      {(hasOpenedDetail || isVariantModalOpen) && selectedProduct && (
        <ProductDetailSidebar
          product={selectedProduct}
          isOpen={isVariantModalOpen}
          onClose={() => {
            setIsVariantModalOpen(false)
            setSelectedProduct(null)
          }}
          business={business}
          onProductSelect={(product) => setSelectedProduct(product)}
          onOpenCart={() => {
            setHasOpenedCart(true)
            setIsCartOpen(true)
          }}
          onGenerateReferral={() => handleGenerateReferral(selectedProduct)}
          hasRecommended={generatedReferralProducts.has(selectedProduct.id)}
          referralCount={referralCounts[selectedProduct.id]}
          onOpenRatingModal={() => setIsRatingModalOpen(true)}
          storeProducts={products}
        />
      )}

      {notification.show && (
        <div className="fixed top-8 left-1/2 -translate-x-1/2 z-[300] w-[calc(100%-2rem)] max-w-xs pointer-events-none animate-[slideDown_0.3s_ease-out]">
          <div className="bg-gray-900/95 backdrop-blur-xl border border-white/10 rounded-[2rem] px-6 py-4 shadow-[0_20px_50px_rgba(0,0,0,0.5)] flex items-center gap-4">
            <div className="w-10 h-10 rounded-full bg-emerald-500/20 flex items-center justify-center flex-shrink-0">
              <i className="bi bi-bag-check-fill text-emerald-400 text-lg"></i>
            </div>
            <div className="flex-1">
              <p className="text-white font-black text-[10px] uppercase tracking-[0.2em] leading-tight">
                {notification.message}
              </p>
            </div>
          </div>
          <style jsx>{`
            @keyframes slideDown {
              from {
                transform: translate(-50%, -20px);
                opacity: 0;
              }
              to {
                transform: translate(-50%, 0);
                opacity: 1;
              }
            }
          `}</style>
        </div>
      )}

      <StoreOtherBusinessesCarousel stores={otherBusinesses} />

      {isWrappedOpen && wrappedStoreData && (
        <StoreWrappedModal
          isOpen={isWrappedOpen}
          onClose={() => setIsWrappedOpen(false)}
          business={business}
          storeStats={wrappedStoreData}
          user={effectiveWrappedUser}
          onRequestLogin={() => setIsUserSidebarOpen(true)}
          onInlineLoginSuccess={(loggedClient) => {
            const rawPhone = (loggedClient.celular || '').trim()
            if (rawPhone) {
              setClientPhone(rawPhone)
            } else {
              try {
                setClientPhone(localStorage.getItem('loginPhone'))
              } catch {
                // ignorar
              }
            }
          }}
          isLoginSidebarOpen={isUserSidebarOpen}
          entrySource={wrappedEntrySource}
        />
      )}

      {isUserSidebarOpen && (
        <UserSidebar
          isOpen={true}
          onClose={() => setIsUserSidebarOpen(false)}
          onLogin={() => {
            try {
              setClientPhone(localStorage.getItem('loginPhone'))
            } catch {
              // ignorar
            }
            setIsUserSidebarOpen(false)
          }}
        />
      )}

      {referralModalOpen && (
        <ReferralModal
          isOpen={true}
          onClose={() => setReferralModalOpen(false)}
          product={selectedProductForReferral}
          referralLink={generatedReferralLink}
          businessName={business.name}
          businessId={business.id}
          businessUsername={business.username}
          productSlug={selectedProductForReferral?.slug}
        />
      )}

      {showLoginModal && (
        <ClientLoginModal
          isOpen={true}
          onClose={() => setShowLoginModal(false)}
          onLoginSuccess={(phone) => {
            setClientPhone(phone)
            setShowLoginModal(false)
          }}
        />
      )}

      {showBranchModal && (
        <StoreBranchModal
          currentBusiness={business}
          branches={branches}
          onClose={() => setShowBranchModal(false)}
        />
      )}
    </div>
  )
}

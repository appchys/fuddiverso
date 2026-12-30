'use client'

import { useState, useEffect, useMemo, useCallback, useRef, memo } from 'react'
import { Business, Product, ProductVariant, ProductOptionGroup } from '@/types'
import { GoogleMap } from './GoogleMap'
import { searchClientByPhone, createClient, getDeliveriesByStatus, createOrder, createProduct, getClientLocations, createClientLocation, updateLocation, deleteLocation, updateOrder, updateClient, registerOrderConsumption, getCoverageZones, isPointInPolygon, getDeliveryDetailsForLocation, getCoverageZoneForLocation, getOrdersByClient, getUserCreditsFlexible, useUserCreditsFlexible, getBranchesForBusiness, type ClientPhoneHistoryEntry, type LinkPhoneToClientResult } from '@/lib/database'
import { getOfflineQueue } from '@/lib/offline-queue'
import { searchClients } from '@/lib/client-search'
import { LinkExistingClientPanel } from './LinkExistingClientPanel'
import { getProductPublicPrice, getPriceMetadata, getManualOrderStorePrice } from '@/lib/price-utils'
import { formatComboVariantSelection } from '@/lib/combo-utils'
import { GOOGLE_MAPS_API_KEY } from './GoogleMap'
import { storage } from '@/lib/firebase'
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage'
import { optimizeImage } from '@/lib/image-utils'
import { Timestamp } from 'firebase/firestore'
import { logDebug } from '@/lib/debug-log'
import { resolveItemIngredients } from '@/lib/stock-utils'
import { getBankSelectOptions, normalizeBankName } from '@/lib/bank-utils'
import { getImmediateEstimatedMinutes } from '@/lib/delivery-time-utils'
import { buildCanonicalOrderTimingDates } from '@/lib/order-timing'
import { ClientLocationsList } from './ClientLocationsModal'
import type { WhatsAppPreorderDraft } from './LiveCheckoutsPanel'
import { Motorbike } from 'lucide-react'

// Componente optimizado para cargar imágenes de productos de manera diferida
// Prioriza la visualización y clic inmediato de los nombres y precios de los productos
const DeferredProductImage = memo(function DeferredProductImage({ src, alt }: { src?: string; alt: string }) {
  const [shouldLoad, setShouldLoad] = useState(false)
  const [isLoaded, setIsLoaded] = useState(false)
  const [hasError, setHasError] = useState(false)

  useEffect(() => {
    if (!src) return

    // Diferir la carga de imágenes hasta que la UI y los textos ya estén renderizados
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      const handle = (window as any).requestIdleCallback(() => {
        setShouldLoad(true)
      }, { timeout: 100 })
      return () => {
        if ('cancelIdleCallback' in window) {
          (window as any).cancelIdleCallback(handle)
        }
      }
    } else {
      const timer = setTimeout(() => {
        setShouldLoad(true)
      }, 40)
      return () => clearTimeout(timer)
    }
  }, [src])

  if (!src || hasError) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-gray-100">
        <i className="bi bi-image text-gray-300 text-xs"></i>
      </div>
    )
  }

  return (
    <div className="relative w-full h-full bg-gray-100 overflow-hidden">
      {!isLoaded && (
        <div className="absolute inset-0 flex items-center justify-center bg-gray-100">
          <i className="bi bi-image text-gray-300 text-xs"></i>
        </div>
      )}
      {shouldLoad && (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          fetchPriority="low"
          onLoad={() => setIsLoaded(true)}
          onError={() => setHasError(true)}
          className={`w-full h-full object-cover transition-opacity duration-300 ${
            isLoaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </div>
  )
})


interface Client {
  id: string
  celular: string
  nombres: string
  additionalPhones?: string[]
  phoneHistory?: ClientPhoneHistoryEntry[]
  fecha_de_registro?: string
  notas?: string
  [key: string]: any
}

interface ClientLocation {
  id: string
  id_cliente: string
  latlong: string
  referencia: string
  sector: string
  tarifa: string
  label?: string
  photo?: string
  isFavorite?: boolean
}

interface OrderItem {
  name: string
  price: number
  productId: string
  quantity: number
  variant?: string
  variantName?: string
  productName?: string
  image?: string
  originalBusinessId?: string
  originalBusinessName?: string
  originalBusinessImage?: string | null
  // Metadatos de precios para liquidaciones
  basePrice?: number
  commission?: number
  commissionType?: string
  storeReceives?: number
  ingredients?: any[]
  isCombo?: boolean
  comboSelection?: Record<string, number>
}

interface ManualOrderData {
  customerId: string
  customerPhone: string
  customerName: string
  customerTelegramChatId?: string
  customerNotes?: string
  selectedProducts: OrderItem[]
  deliveryType: '' | 'delivery' | 'pickup'
  selectedLocation: ClientLocation | null
  customerLocations: ClientLocation[]
  timingType: 'immediate' | 'scheduled'
  scheduledDate: string
  scheduledTime: string
  paymentMethod: '' | 'cash' | 'transfer' | 'mixed'
  selectedBank: string
  paymentStatus: 'pending' | 'validating' | 'pre_validated' | 'paid' | 'rejected'
  aiValidation?: import('@/types').PaymentAiValidation
  cashAmount: number
  transferAmount: number
  total: number
  selectedDelivery: any
  orderStatus: 'pending' | 'confirmed' | 'preparing' | 'ready' | 'on_way' | 'delivered' | 'cancelled' | 'borrador'
  notas: string
  notaImageUrl?: string
  receiptImageUrl?: string
  customDeliveryCost?: number | null
  recipientType?: '' | 'receiver' | 'gift'
  recipientName?: string
  recipientPhone?: string
}

interface ManualOrderSidebarProps {
  isOpen: boolean
  onClose: () => void
  business: Business | null
  products: Product[]
  onOrderCreated: (optimisticOrder?: any) => void
  businesses?: Business[]
  onBusinessChange?: (businessId: string) => void | Promise<void>
  loadingBusinessProducts?: boolean
  // Edit mode support
  mode?: 'create' | 'edit'
  editOrder?: any
  onOrderUpdated?: (updatedOrder?: any) => void
  // Navegación - para que funcione como el DashboardSidebar
  setActiveTab?: (tab: 'orders' | 'profile' | 'admins' | 'reports' | 'qrcodes' | 'stats' | 'wallet' | 'checklist' | 'expenses') => void
  setProfileSubTab?: (tab: 'general' | 'products' | 'fidelizacion' | 'notifications' | 'admins') => void
  initialCustomerPhone?: string | null
  initialCustomerName?: string | null
  initialLocationInput?: string | null
  initialPreorderDraft?: WhatsAppPreorderDraft | null
}

export default function ManualOrderSidebar({
  isOpen,
  onClose,
  business,
  products,
  onOrderCreated,
  businesses,
  onBusinessChange,
  loadingBusinessProducts = false,
  mode = 'create',
  editOrder,
  onOrderUpdated,
  setActiveTab,
  setProfileSubTab,
  initialCustomerPhone,
  initialCustomerName,
  initialLocationInput,
  initialPreorderDraft
}: ManualOrderSidebarProps) {
  const [manualOrderData, setManualOrderData] = useState<ManualOrderData>({
    customerId: '',
    customerPhone: '',
    customerName: '',
    customerTelegramChatId: '',
    customerNotes: '',
    selectedProducts: [],
    deliveryType: '',
    selectedLocation: null,
    customerLocations: [],
    timingType: 'immediate',
    scheduledDate: '',
    scheduledTime: '',
    paymentMethod: '',
    selectedBank: '',
    paymentStatus: 'validating',
    cashAmount: 0,
    transferAmount: 0,
    total: 0,
    selectedDelivery: null,
    orderStatus: 'borrador',
    notas: '',
    notaImageUrl: '',
    receiptImageUrl: '',
    customDeliveryCost: null,
    recipientType: '',
    recipientName: '',
    recipientPhone: ''
  })

  const [searchingClient, setSearchingClient] = useState(false)
  const [clientFound, setClientFound] = useState(false)
  const [selectedCategory, setSelectedCategory] = useState<string>('all')
  const [loadingClientLocations, setLoadingClientLocations] = useState(false)
  const [searchTimeout, setSearchTimeout] = useState<NodeJS.Timeout | null>(null)
  const [availableDeliveries, setAvailableDeliveries] = useState<any[]>([])
  const [showCreateClient, setShowCreateClient] = useState(false)
  const [linkClientPanelMode, setLinkClientPanelMode] = useState<'link_new' | 'merge_duplicate' | null>(null)
  const [selectedClientPhones, setSelectedClientPhones] = useState<string[]>([])
  const [showEditClient, setShowEditClient] = useState(false)
  const [editingClient, setEditingClient] = useState<Client | null>(null)
  const [creatingClient, setCreatingClient] = useState(false)
  const [updatingClient, setUpdatingClient] = useState(false)
  const [creatingOrder, setCreatingOrder] = useState(false)
  const [showNotasField, setShowNotasField] = useState(false)
  const [notaImageFile, setNotaImageFile] = useState<File | null>(null)
  const [notaImagePreview, setNotaImagePreview] = useState<string>('')

  // Estados para uso de saldo / créditos del cliente
  const [userCredits, setUserCredits] = useState<{ available: number; referral: number; manual: number }>({ available: 0, referral: 0, manual: 0 })
  const [useCredits, setUseCredits] = useState<boolean>(false)
  const [creditsAmount, setCreditsAmount] = useState<number>(0)
  const [creditInputStr, setCreditInputStr] = useState<string>('')

  // Estados para vista detalle de cliente
  const [showClientDetailSidebar, setShowClientDetailSidebar] = useState(false)
  const [clientOrders, setClientOrders] = useState<any[]>([])
  const [loadingOrders, setLoadingOrders] = useState(false)
  const [clientRegisterDate, setClientRegisterDate] = useState<string | null>(null)
  const [clientEmail, setClientEmail] = useState<string | null>(null)
  const [clientNotes, setClientNotes] = useState<string | null>(null)

  // Estados para edición de cliente dentro del detalle
  const [isEditingClientInDetail, setIsEditingClientInDetail] = useState(false)
  const [detailClientName, setDetailClientName] = useState('')
  const [detailClientPhone, setDetailClientPhone] = useState('')
  const [detailClientEmail, setDetailClientEmail] = useState('')
  const [detailClientNotes, setDetailClientNotes] = useState('')

  // Estados para búsqueda mejorada
  const [searchResults, setSearchResults] = useState<Client[]>([])
  const [showSearchResults, setShowSearchResults] = useState(false)
  const [showNameSearchModal, setShowNameSearchModal] = useState(false)
  const [nameSearchTerm, setNameSearchTerm] = useState('')
  const [tableNumber, setTableNumber] = useState<number>(0)

  // Refs para optimización de búsqueda por teléfono (debounce + cancelación de peticiones desactualizadas)
  const phoneSearchTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const phoneSearchRequestIdRef = useRef<number>(0)
  const clientLocationsRequestRef = useRef<Record<string, Promise<ClientLocation[]>>>({})

  const handleCycleTable = () => {
    const currentNum = manualOrderData.customerName.trim().startsWith('Mesa ')
      ? parseInt(manualOrderData.customerName.replace('Mesa ', '').trim(), 10)
      : tableNumber
    const nextTable = currentNum === 1 ? 2 : currentNum === 2 ? 3 : 1
    setTableNumber(nextTable)
    setClientFound(true)
    setShowCreateClient(false)
    setShowNameSearchModal(false)
    setShowSearchResults(false)
    setManualOrderData(prev => ({
      ...prev,
      customerId: '',
      customerPhone: '',
      customerName: `Mesa ${nextTable}`,
      customerNotes: '',
      customerLocations: [],
      selectedLocation: null,
      deliveryType: 'pickup'
    }))
  }

  // Estados para modal de variantes
  const [selectedProductForVariants, setSelectedProductForVariants] = useState<Product | null>(null)
  const [isVariantModalOpen, setIsVariantModalOpen] = useState(false)

  // Estados adicionales para personalización de combos y modificadores
  const [selectedVariant, setSelectedVariant] = useState<ProductVariant | null>(null)
  const [comboSelection, setComboSelection] = useState<Record<string, number>>({})
  const [selectedOptions, setSelectedOptions] = useState<Record<string, { name: string, price: number }[]>>({})
  const [customizingQuantity, setCustomizingQuantity] = useState(1)

  // Estados para selección múltiple de variantes (activable por long-press)
  const [isMultiVariantMode, setIsMultiVariantMode] = useState(false)
  const [selectedVariantsMap, setSelectedVariantsMap] = useState<Record<string, { variant: ProductVariant; quantity: number }>>({})
  const longPressTimerRef = useRef<NodeJS.Timeout | null>(null)
  const isLongPressActiveRef = useRef(false)

  const currentCustomizedTotalPrice = useMemo(() => {
    if (!selectedProductForVariants) return 0;
    if (selectedProductForVariants.isCombo) {
      return Object.entries(comboSelection).reduce((total, [variantName, qty]) => {
        const variant = selectedProductForVariants.variants?.find(v => v.name === variantName);
        if (variant && qty > 0) {
          return total + (getManualOrderStorePrice(variant) * qty);
        }
        return total;
      }, 0);
    } else if (isMultiVariantMode) {
      const optionsPrice = selectedProductForVariants.optionGroups
        ? Object.values(selectedOptions).reduce((sum, groupSelections) => {
            return sum + groupSelections.reduce((gSum, opt) => gSum + (opt.price || 0), 0);
          }, 0)
        : 0;
      return Object.values(selectedVariantsMap).reduce((total, { variant, quantity }) => {
        return total + ((getManualOrderStorePrice(variant) + optionsPrice) * quantity);
      }, 0);
    } else {
      const hasVariants = selectedProductForVariants.variants && selectedProductForVariants.variants.length > 0;
      const basePrice = selectedVariant
        ? getManualOrderStorePrice(selectedVariant)
        : (hasVariants ? 0 : getManualOrderStorePrice(selectedProductForVariants));
      const optionsPrice = selectedProductForVariants.optionGroups
        ? Object.values(selectedOptions).reduce((sum, groupSelections) => {
            return sum + groupSelections.reduce((gSum, opt) => gSum + (opt.price || 0), 0);
          }, 0)
        : 0;
      return (basePrice + optionsPrice) * customizingQuantity;
    }
  }, [selectedProductForVariants, selectedVariant, isMultiVariantMode, selectedVariantsMap, comboSelection, selectedOptions, customizingQuantity]);

  // Estados para modal de ubicaciones
  const [showLocationModal, setShowLocationModal] = useState(false)
  const [showNewLocationForm, setShowNewLocationForm] = useState(false)
  const [newLocationData, setNewLocationData] = useState<{
    referencia: string
    tarifa: string
    latlong: string
    photo: string
    sector: string
    label: string
    isInactiveZone?: boolean
  }>({
    referencia: '',
    tarifa: '1.25',
    latlong: '',
    photo: '',
    sector: '',
    label: '',
    isInactiveZone: false
  })
  const [showMapSelection, setShowMapSelection] = useState(false)
  const [isRequestingLocation, setIsRequestingLocation] = useState(false)
  const [creatingLocation, setCreatingLocation] = useState(false)
  const [editingLocationId, setEditingLocationId] = useState<string | null>(null)
  const [locationImageFile, setLocationImageFile] = useState<File | null>(null)
  const [locationImagePreview, setLocationImagePreview] = useState<string>('')
  
  // Estados para cálculo automático de tarifas
  const [calculatingTariff, setCalculatingTariff] = useState(false)
  const [calculatedDistance, setCalculatedDistance] = useState<number | null>(null)
  // Estados para modal de deliveries
  const [showDeliveryModal, setShowDeliveryModal] = useState(false)

  // Estados para edición manual del costo de envío
  const [isEditingDeliveryCost, setIsEditingDeliveryCost] = useState(false)
  const [tempDeliveryCost, setTempDeliveryCost] = useState('')
  


  // Estados para modal de producto personalizado
  const [showCustomProductModal, setShowCustomProductModal] = useState(false)
  const [isSavingCustomProduct, setIsSavingCustomProduct] = useState(false)
  const [customProductData, setCustomProductData] = useState({
    name: '',
    price: '',
    saveToCatalog: false
  })

  // Estados para búsqueda de productos
  const [productSearchQuery, setProductSearchQuery] = useState('')

  const handleOpenCustomProduct = useCallback((initialName?: string) => {
    const name = (typeof initialName === 'string' ? initialName : productSearchQuery).trim()
    setCustomProductData({
      name,
      price: '',
      saveToCatalog: false
    })
    setShowCustomProductModal(true)
  }, [productSearchQuery])

  // Estados para Toast
  const [toastMessage, setToastMessage] = useState('')
  const [showToast, setShowToast] = useState(false)
  const [toastTimeout, setToastTimeout] = useState<NodeJS.Timeout | null>(null)

  // Función para mostrar Toast
  const displayToast = (message: string) => {
    if (toastTimeout) clearTimeout(toastTimeout)
    setToastMessage(message)
    setShowToast(true)
    const timeout = setTimeout(() => {
      setShowToast(false)
    }, 1000)
    setToastTimeout(timeout)
  }

  // Determinar negocio y su ID de forma efectiva (soporta cuando business prop es null pero editOrder tiene businessId o businesses array está disponible)
  const effectiveBusinessId = useMemo(() => {
    if (business?.id) return business.id
    if (editOrder?.businessId) return editOrder.businessId
    if (editOrder?.items?.[0]?.originalBusinessId) return editOrder.items[0].originalBusinessId
    if (businesses && businesses.length === 1) return businesses[0].id
    return ''
  }, [business?.id, editOrder?.businessId, editOrder?.items, businesses])

  const effectiveBusiness = useMemo(() => {
    if (business?.id && business.id === effectiveBusinessId) return business
    if (businesses && effectiveBusinessId) {
      const found = businesses.find(b => b.id === effectiveBusinessId)
      if (found) return found
    }
    return business
  }, [business, businesses, effectiveBusinessId])

  // Cargar sucursales vinculadas
  const [availableBranches, setAvailableBranches] = useState<Business[]>([])

  useEffect(() => {
    const currentId = business?.id || effectiveBusinessId
    if (!currentId) {
      setAvailableBranches([])
      return
    }

    let isMounted = true
    getBranchesForBusiness(currentId)
      .then(list => {
        if (isMounted) {
          setAvailableBranches(list && list.length > 0 ? list : [])
        }
      })
      .catch(err => {
        console.error('Error loading branches in ManualOrderSidebar:', err)
        if (isMounted) setAvailableBranches([])
      })

    return () => {
      isMounted = false
    }
  }, [business?.id, effectiveBusinessId])

  // Todas las tiendas accesibles por el usuario (incluye todas donde es owner, admin o atención al cliente, más sus sucursales)
  const allAccessibleStores = useMemo(() => {
    const list = [...(businesses || []), ...(availableBranches || [])]
    const unique = list.filter((b, i, self) => 
      b && b.id && i === self.findIndex(x => x?.id === b.id) && !b.isHidden
    )
    return unique.length > 0 ? unique : (business ? [business] : [])
  }, [businesses, availableBranches, business])

  const showBusinessSelector = mode === 'create' && allAccessibleStores.length > 1 && !!onBusinessChange

  const handleCycleStore = () => {
    if (!allAccessibleStores || allAccessibleStores.length <= 1) return
    const currentId = business?.id || effectiveBusinessId
    const currentIndex = allAccessibleStores.findIndex(s => s.id === currentId)
    const nextIndex = (currentIndex + 1) % allAccessibleStores.length
    const nextStore = allAccessibleStores[nextIndex]
    if (nextStore?.id) {
      setSelectedCategory('all')
      onBusinessChange?.(nextStore.id)
    }
  }

  const isMasterAdmin = effectiveBusiness?.email === 'munchys.ec@gmail.com';
  const canChangeDelivery = true;

  const selectableDeliveries = useMemo(() => {
    return availableDeliveries.filter(delivery => {
      if (delivery.estado !== 'activo') return false;
      if (isMasterAdmin) return true;
      const isDirectMatch = delivery.businessId === effectiveBusinessId;
      const isArrayMatch = Array.isArray(delivery.businessIds) && delivery.businessIds.includes(effectiveBusinessId);
      return isDirectMatch || isArrayMatch;
    });
  }, [availableDeliveries, isMasterAdmin, effectiveBusinessId]);

  const sidebarRef = useRef<HTMLDivElement>(null)
  const clientCreationPromiseRef = useRef<Promise<any> | null>(null)

  // Ref global para almacenar la Promise de guardado en segundo plano.
  // Esto evita que el garbage collector libere la closure al desmontar el componente.
  const backgroundSavePromiseRef = useRef<Promise<any> | null>(null)

  // Bloquear zoom de pellizco (multi-touch) en el sidebar
  useEffect(() => {
    if (!isOpen) return

    const sidebar = sidebarRef.current
    if (!sidebar) return

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length > 1) {
        e.preventDefault()
      }
    }

    // Agregar listener no pasivo para poder llamar a preventDefault()
    sidebar.addEventListener('touchmove', handleTouchMove, { passive: false })

    return () => {
      sidebar.removeEventListener('touchmove', handleTouchMove)
    }
  }, [isOpen])

  // Cleanup del timeout al desmontar
  useEffect(() => {
    return () => {
      if (searchTimeout) {
        clearTimeout(searchTimeout)
      }
    }
  }, [searchTimeout])

  // Helper para calcular tarifa usando la función compartida en lib/database con soporte de caché
  const calculateDeliveryFee = async ({ lat, lng }: { lat: number; lng: number }) => {
    try {
      if (!effectiveBusinessId) return { fee: 0, zoneName: 'Sin cobertura', isOutOfCoverage: true, isInactiveZone: false }
      const details = await getDeliveryDetailsForLocation({ lat, lng }, effectiveBusinessId, effectiveBusiness);
      const { fee, distance, zoneName, isOutOfCoverage, isInactiveZone } = details;
      
      if (distance !== undefined) {
        setCalculatedDistance(distance);
      } else {
        setCalculatedDistance(null);
      }
      return {
        fee: typeof fee === 'number' ? fee : 0,
        zoneName: zoneName || (isOutOfCoverage ? 'Fuera de cobertura' : 'Zona de cobertura'),
        isOutOfCoverage: !!isOutOfCoverage,
        isInactiveZone: !!isInactiveZone,
        distance
      }
    } catch (error) {
      console.error('Error calculating delivery fee:', error)
      return { fee: 5, zoneName: 'Error', isOutOfCoverage: true, isInactiveZone: false }
    }
  }

  const isPlaceholderSector = (sector?: string) => {
    const normalized = (sector || '').trim().toLowerCase()
    return !normalized || normalized === 'sin especificar'
  }

  // Enriquecer ubicaciones guardadas al vuelo usando los polígonos cacheados en memoria (0 ms / 0 lecturas extra)
  const enrichLocationsWithDeliveryDetails = useCallback(async (locations: ClientLocation[]): Promise<ClientLocation[]> => {
    if (locations.length === 0) return locations
    const normalizedBase = locations.map(loc => {
      const hasNoCoords = !loc.latlong || loc.latlong.startsWith('pluscode:')
      const isLegacyOne = !loc.tarifa || loc.tarifa === '1' || loc.tarifa === '1.0' || loc.tarifa === '1.00'
      return {
        ...loc,
        tarifa: (hasNoCoords || isLegacyOne) ? '1.25' : loc.tarifa,
        sector: isPlaceholderSector(loc.sector) ? '' : loc.sector
      }
    })
    if (!effectiveBusinessId) return normalizedBase

    return Promise.all(
      normalizedBase.map(async (loc) => {
        if (!loc.latlong || loc.latlong.startsWith('pluscode:')) {
          return { ...loc, tarifa: '1.25' }
        }
        const [lat, lng] = loc.latlong.split(',').map(coord => parseFloat(coord.trim()))
        if (isNaN(lat) || isNaN(lng)) {
          return { ...loc, tarifa: '1.25' }
        }
        try {
          const details = await getDeliveryDetailsForLocation({ lat, lng }, effectiveBusinessId, effectiveBusiness)
          const feeStr = (typeof details.fee === 'number' ? details.fee : parseFloat(loc.tarifa || '1.25')).toString()
          return {
            ...loc,
            tarifa: feeStr,
            sector: details.zoneName || loc.sector
          }
        } catch {
          return loc
        }
      })
    )
  }, [effectiveBusinessId, effectiveBusiness])

  // Al abrir el modal de ubicaciones guardadas (o cambiar de tienda), asegurar sector y tarifa vigentes en memoria
  useEffect(() => {
    if (!showLocationModal || !effectiveBusinessId) return
    const currentLocations = manualOrderData.customerLocations
    if (!currentLocations || currentLocations.length === 0) return

    let cancelled = false
    void enrichLocationsWithDeliveryDetails(currentLocations).then(enriched => {
      if (cancelled) return
      setManualOrderData(prev => {
        const enrichedById = new Map(enriched.map(l => [l.id, l]))
        let changed = false
        const nextLocations = prev.customerLocations.map(loc => {
          const updated = enrichedById.get(loc.id)
          if (updated && (updated.sector !== loc.sector || updated.tarifa !== loc.tarifa)) {
            changed = true
            return updated
          }
          return loc
        })
        if (!changed) return prev
        return { ...prev, customerLocations: nextLocations }
      })
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showLocationModal, effectiveBusinessId, enrichLocationsWithDeliveryDetails])

  // En modo edición de una orden ya creada, el saldo que la orden ya tenía aplicado
  // ya fue descontado de la billetera al crearse, por lo que sigue formando parte del saldo disponible para esta orden.
  const existingOrderCredit = (mode === 'edit' && editOrder && !editOrder._isFromCheckout && !editOrder.id?.startsWith('checkout-'))
    ? Number((editOrder as any).creditUsed || (editOrder.payment as any)?.creditsAmount || 0)
    : 0
  const effectiveAvailableCredits = Math.round((userCredits.available + existingOrderCredit) * 100) / 100

  // Cargar saldo de créditos del cliente seleccionado
  useEffect(() => {
    const loadUserCredits = async () => {
      const identifiers = [
        manualOrderData.customerId,
        manualOrderData.customerPhone,
        editingClient?.id,
        editingClient?.celular
      ].filter(Boolean) as string[]

      if (identifiers.length === 0) {
        setUserCredits({ available: 0, referral: 0, manual: 0 })
        if (!existingOrderCredit) {
          setUseCredits(false)
          setCreditsAmount(0)
          setCreditInputStr('')
        }
        return
      }

      try {
        const credits = await getUserCreditsFlexible(identifiers)
        setUserCredits({
          available: credits.available,
          referral: credits.referral,
          manual: credits.manual
        })
      } catch (error) {
        console.error('Error loading user credits in manual order:', error)
      }
    }

    void loadUserCredits()
  }, [manualOrderData.customerId, manualOrderData.customerPhone, editingClient?.id, editingClient?.celular, existingOrderCredit])

  // Recalcular total cuando cambie la ubicación seleccionada, el tipo de entrega o los créditos
  useEffect(() => {
    setManualOrderData(prev => {
      const subtotal = prev.selectedProducts.reduce((sum, item) => sum + (item.price * item.quantity), 0)
      const customCost = prev.customDeliveryCost
      const deliveryCost = prev.deliveryType === 'delivery'
        ? (customCost !== null && customCost !== undefined
            ? customCost
            : (prev.selectedLocation?.latlong ? parseFloat(prev.selectedLocation?.tarifa || '0') : 1.25))
        : 0
      const totalBeforeCredits = subtotal + deliveryCost
      const creditToApply = useCredits ? Math.min(creditsAmount || 0, effectiveAvailableCredits, totalBeforeCredits) : 0
      const total = Math.max(0, totalBeforeCredits - creditToApply)
      return {
        ...prev,
        total: total,
        ...(prev.paymentMethod === 'mixed' && (prev.cashAmount === 0 && prev.transferAmount === 0) && {
          cashAmount: total / 2,
          transferAmount: total / 2
        })
      }
    })
  }, [manualOrderData.selectedLocation, manualOrderData.deliveryType, manualOrderData.customDeliveryCost, useCredits, creditsAmount, effectiveAvailableCredits])

  // Eliminar el useEffect que calculaba tarifa automáticamente al cambiar deliveryType
  // Ahora el cálculo se hace explícitamente al seleccionar o crear una ubicación

  // Cargar deliveries activos
  useEffect(() => {
    const loadDeliveries = async () => {
      try {
        const deliveries = await getDeliveriesByStatus('activo')
        setAvailableDeliveries(deliveries)
      } catch (error) {
        console.error('Error loading deliveries:', error)
      }
    }

    if (isOpen && effectiveBusinessId) {
      loadDeliveries()
      // Pre-cargar zonas de cobertura en memoria para cálculos instantáneos (0 ms)
      void getCoverageZones(effectiveBusinessId)
      void getCoverageZones()
    }
  }, [isOpen, effectiveBusinessId])

  // Prefill data when editing
  useEffect(() => {
    if (!isOpen || mode !== 'edit' || !editOrder) return
    try {
      const eo = editOrder
      const selectedDeliveryFromId = (deliveriesList: any[], id?: string) =>
        deliveriesList?.find(d => d.id === id) || null

      const deliveryType = eo.delivery?.type || ''
      const rawSavedLoc = eo.delivery?.selectedLocation as any
      const savedLoc = rawSavedLoc && typeof rawSavedLoc === 'object' ? rawSavedLoc : null
      const savedLocId = typeof rawSavedLoc === 'string' && rawSavedLoc.trim()
        ? rawSavedLoc.trim()
        : (savedLoc?.id || 'from-order')
      const selectedLocation = deliveryType === 'delivery' ? {
        id: savedLocId,
        id_cliente: savedLoc?.id_cliente || '',
        latlong: (() => {
          const ll = savedLoc?.latlong || (eo.delivery as any)?.latlong as string | undefined
          if (ll && typeof ll === 'string' && ll.trim()) {
            return ll.replace(/\s*,\s*/, ',')
          }
          const ml = savedLoc?.mapLocation || (eo.delivery as any)?.mapLocation as { lat: number; lng: number } | undefined
          if (ml && typeof ml.lat === 'number' && typeof ml.lng === 'number') {
            return `${ml.lat},${ml.lng}`
          }
          return ''
        })(),
        referencia: savedLoc?.referencia || ((eo._isFromCheckout && eo.delivery?.address) ? eo.delivery.address : (eo.delivery?.references || (eo.delivery as any)?.reference || eo.delivery?.address || '')),
        sector: savedLoc?.sector || (eo.delivery as any)?.sector || (eo.delivery as any)?.zoneName || 'Sin especificar',
        tarifa: String(savedLoc?.tarifa || eo.delivery?.tarifa || eo.delivery?.deliveryCost || 0),
        photo: savedLoc?.photo || eo.delivery?.photo || ''
      } as any : null

      const timingType = eo.timing?.type || 'immediate'
      let scheduledDate = ''
      let scheduledTime = eo.timing?.scheduledTime || ''
      const isFromCheckout = Boolean(eo._isFromCheckout || eo.id?.startsWith('checkout-'))

      if (timingType === 'scheduled') {
        const sd = eo.timing?.scheduledDate
        if (sd) {
          if (typeof sd === 'string') {
            const dateMatch = sd.match(/^(\d{4})-(\d{2})-(\d{2})/)
            if (dateMatch) {
              scheduledDate = `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`
            } else {
              const d = new Date(sd)
              if (!isNaN(d.getTime())) {
                const yyyy = d.getFullYear()
                const mm = String(d.getMonth() + 1).padStart(2, '0')
                const dd = String(d.getDate()).padStart(2, '0')
                scheduledDate = `${yyyy}-${mm}-${dd}`
              }
            }
          } else if (sd instanceof Date) {
            const yyyy = sd.getFullYear()
            const mm = String(sd.getMonth() + 1).padStart(2, '0')
            const dd = String(sd.getDate()).padStart(2, '0')
            scheduledDate = `${yyyy}-${mm}-${dd}`
          } else if (typeof sd === 'object') {
            const d = typeof sd.toDate === 'function'
              ? sd.toDate()
              : ('seconds' in sd ? new Date(sd.seconds * 1000) : null)
            if (d && !isNaN(d.getTime())) {
              const yyyy = d.getFullYear()
              const mm = String(d.getMonth() + 1).padStart(2, '0')
              const dd = String(d.getDate()).padStart(2, '0')
              scheduledDate = `${yyyy}-${mm}-${dd}`
            }
          }
        }

        // Si no hay fecha programada válida o es anterior a hoy, asignar hoy
        const nowObj = new Date()
        const todayStr = `${nowObj.getFullYear()}-${String(nowObj.getMonth() + 1).padStart(2, '0')}-${String(nowObj.getDate()).padStart(2, '0')}`
        if (!scheduledDate || scheduledDate < todayStr) {
          scheduledDate = todayStr
        }

        if (!scheduledTime) {
          const nowPlus1Hour = new Date(nowObj.getTime() + 60 * 60 * 1000)
          const hh = String(nowPlus1Hour.getHours()).padStart(2, '0')
          const mi = String(nowPlus1Hour.getMinutes()).padStart(2, '0')
          scheduledTime = `${hh}:${mi}`
        }
      }

      if (isFromCheckout) {
        logDebug('manual_order', 'Prefill de orden desde Checkout', {
          checkoutSessionId: eo.checkoutSessionId,
          customerName: eo.customer?.name,
          customerPhone: eo.customer?.phone,
          incomingTiming: eo.timing,
          parsedTimingType: timingType,
          parsedScheduledDate: scheduledDate,
          parsedScheduledTime: scheduledTime
        }, {
          businessId: effectiveBusinessId,
          customerName: eo.customer?.name,
          customerPhone: eo.customer?.phone,
          level: 'info'
        })
      }

      const selectedProducts = (eo.items || []).map((it: any) => ({
        name: it.name || it.product?.name || it.variant || 'Producto',
        price: it.price || it.product?.price || 0,
        productId: it.productId || it.product?.id || it.id || '',
        quantity: it.quantity || 1,
        variant: it.variant || it.variantName || '',
        variantName: it.variantName || it.variant || '',
        // Incluir metadatos de comisión guardados en la base de datos
        basePrice: it.basePrice,
        commission: it.commission,
        commissionType: it.commissionType,
        storeReceives: it.storeReceives,
        ingredients: Array.isArray(it.ingredients) ? it.ingredients : [],
        isCombo: Boolean(it.isCombo),
        comboSelection: it.comboSelection || undefined,
        image: it.image || ''
      }))

      const prefillCredit = Number((eo as any).creditUsed || (eo.payment as any)?.creditsAmount || 0)
      setUseCredits(prefillCredit > 0)
      setCreditsAmount(prefillCredit)
      setCreditInputStr(prefillCredit > 0 ? String(prefillCredit) : '')

      setManualOrderData(prev => ({
        ...prev,
        customerId: eo.customer?.id || '',
        customerPhone: eo.customer?.phone || '',
        customerName: eo.customer?.name || '',
        customerTelegramChatId: eo.customer?.telegramChatId || (eo as any).telegramChatId || '',
        selectedProducts,
        deliveryType: deliveryType,
        selectedLocation: selectedLocation,
        customerLocations: selectedLocation ? [selectedLocation] : [],
        timingType,
        scheduledDate,
        scheduledTime,
        paymentMethod: eo.payment?.method || '',
        selectedBank: normalizeBankName(eo.payment?.bankAccount?.bankName || eo.payment?.selectedBank || ''),
        paymentStatus: (eo.payment?.paymentStatus === 'pending' ? 'validating' : eo.payment?.paymentStatus) || 'validating',
        aiValidation: eo.payment?.aiValidation,
        cashAmount: (eo.payment as any)?.cashAmount || 0,
        transferAmount: (eo.payment as any)?.transferAmount || 0,
        total: eo.total || 0,
        selectedDelivery: selectedDeliveryFromId(availableDeliveries, eo.delivery?.assignedDelivery),
        orderStatus: eo.status || 'pending',
        notas: eo.notas || '',
        recipientType: (eo as any).recipient?.type === 'gift' || (eo as any).recipient?.type === 'receiver' ? (eo as any).recipient.type : '',
        recipientName: (eo as any).recipient?.name || '',
        recipientPhone: (eo as any).recipient?.phone || '',
        notaImageUrl: eo.notaImageUrl || '',
        receiptImageUrl: eo.payment?.receiptImageUrl || '',
        customDeliveryCost: deliveryType === 'delivery'
          ? (eo.delivery?.deliveryCost !== undefined ? eo.delivery.deliveryCost : (parseFloat(eo.delivery?.tarifa || eo.delivery?.selectedLocation?.tarifa || '0') || null))
          : null
      }))
      setNotaImageFile(null)
      setNotaImagePreview(eo.notaImageUrl || '')

      // Mostrar inmediatamente tarjeta de cliente encontrado y cargar ubicaciones
      setClientFound(true)
      setShowCreateClient(false)
      const customerIdToLoad = eo.customer?.id || ''
      const phoneToLoad = eo.customer?.phone || ''
      if (customerIdToLoad || phoneToLoad) {
        setLoadingClientLocations(true)
          ; (async () => {
            try {
              let resolvedClientId = customerIdToLoad
              let resolvedTelegramChatId = eo.customer?.telegramChatId || ''
              if (!resolvedClientId && phoneToLoad) {
                const client = await searchClientByPhone(phoneToLoad)
                if (client) {
                  resolvedClientId = client.id
                  resolvedTelegramChatId = client.telegramChatId || ''
                }
              }
              if (resolvedClientId) {
                const locations = await getClientLocations(resolvedClientId)
                const cleanedLocations = locations.map(l => ({
                  ...l,
                  sector: isPlaceholderSector(l.sector) ? '' : l.sector
                }))
                setManualOrderData(prev => ({
                  ...prev,
                  customerId: resolvedClientId,
                  customerTelegramChatId: resolvedTelegramChatId || prev.customerTelegramChatId || '',
                  // Preservar la ubicación fija de la orden al frente de la lista
                  customerLocations: prev.selectedLocation
                    ? [prev.selectedLocation, ...cleanedLocations.filter(l => l.id !== prev.selectedLocation?.id)]
                    : cleanedLocations
                }))
                if (effectiveBusinessId && cleanedLocations.length > 0) {
                  void enrichLocationsWithDeliveryDetails(cleanedLocations).then(enriched => {
                    setManualOrderData(prev => ({
                      ...prev,
                      customerLocations: prev.selectedLocation
                        ? [prev.selectedLocation, ...enriched.filter(l => l.id !== prev.selectedLocation?.id)]
                        : enriched
                    }))
                  })
                }
              }
            } catch (e) {
              console.error('Error loading client locations for edit:', e)
            } finally {
              setLoadingClientLocations(false)
            }
          })()
      }
    } catch (e) {
      console.error('Error pre-filling edit order:', e)
    }
  }, [isOpen, mode, editOrder])

  // Sincronizar repartidor asignado cuando terminen de cargar los deliveries sin sobreescribir cambios del formulario
  useEffect(() => {
    if (!isOpen || mode !== 'edit' || !editOrder?.delivery?.assignedDelivery || availableDeliveries.length === 0) return
    const matchedDelivery = availableDeliveries.find(d => d.id === editOrder.delivery.assignedDelivery)
    if (!matchedDelivery) return
    setManualOrderData(prev => (prev.selectedDelivery ? prev : { ...prev, selectedDelivery: matchedDelivery }))
  }, [isOpen, mode, editOrder?.delivery?.assignedDelivery, availableDeliveries])

  useEffect(() => {
    if (!isOpen || mode !== 'create') return
    const phone = (initialCustomerPhone || '').trim()
    const name = (initialCustomerName || '').trim()
    const loc = (initialLocationInput || '').trim()
    const draft = initialPreorderDraft
    if (!phone && !name && !loc && !draft) return

    const draftSelectedLocation = draft?.selectedLocation
      ? (() => {
          const rawLoc = draft.selectedLocation
          const rawFee = rawLoc.tarifa && !isNaN(parseFloat(rawLoc.tarifa)) ? rawLoc.tarifa : '1.25'
          const hasNoCoords = !rawLoc.latlong || rawLoc.latlong.startsWith('pluscode:')
          const isLegacyOne = !rawLoc.tarifa || rawFee === '1' || rawFee === '1.0' || rawFee === '1.00'
          return {
            id: rawLoc.id,
            id_cliente: rawLoc.id_cliente,
            latlong: rawLoc.latlong || '',
            referencia: rawLoc.referencia || '',
            sector: rawLoc.sector || '',
            tarifa: (hasNoCoords || isLegacyOne) ? '1.25' : rawFee,
            photo: rawLoc.photo || '',
            isFavorite: rawLoc.isFavorite
          } as ClientLocation
        })()
      : null

    const draftProducts: OrderItem[] | null =
      draft?.items && draft.items.length > 0
        ? draft.items.map(item => {
            const variantLabel = (item.variantName || item.variant || '').trim()
            let cleanBaseName = (item.productName || item.name || 'Producto').trim()
            if (variantLabel) {
              const dashSuffix = ` - ${variantLabel}`
              const parenSuffix = ` (${variantLabel})`
              if (cleanBaseName.toLowerCase().endsWith(dashSuffix.toLowerCase())) {
                cleanBaseName = cleanBaseName.slice(0, -dashSuffix.length).trim()
              } else if (cleanBaseName.toLowerCase().endsWith(parenSuffix.toLowerCase())) {
                cleanBaseName = cleanBaseName.slice(0, -parenSuffix.length).trim()
              }
            }
            return {
              productId: item.productId,
              name: cleanBaseName,
              productName: cleanBaseName,
              variant: variantLabel,
              variantName: variantLabel,
              price: item.price,
              quantity: item.quantity,
              image: item.image,
              basePrice: item.basePrice,
              commission: item.commission,
              commissionType: item.commissionType,
              storeReceives: item.storeReceives,
              ingredients: item.ingredients,
              originalBusinessId: (item as any).originalBusinessId || effectiveBusinessId || undefined,
              originalBusinessName: (item as any).originalBusinessName || effectiveBusiness?.name || undefined,
              originalBusinessImage: (item as any).originalBusinessImage ?? effectiveBusiness?.image ?? null
            }
          })
        : null

    setManualOrderData(prev => ({
      ...prev,
      customerPhone: phone || prev.customerPhone,
      customerName: name || prev.customerName,
      selectedProducts: draftProducts || prev.selectedProducts,
      timingType: draft?.timingType || prev.timingType,
      scheduledDate: draft?.timingType === 'scheduled' ? (draft.scheduledDate || prev.scheduledDate) : prev.scheduledDate,
      scheduledTime: draft?.timingType === 'scheduled' ? (draft.scheduledTime || prev.scheduledTime) : prev.scheduledTime,
      deliveryType: draft?.deliveryType || prev.deliveryType,
      selectedLocation:
        draft?.deliveryType === 'pickup'
          ? null
          : (draftSelectedLocation || prev.selectedLocation),
      paymentMethod: draft?.paymentMethod || prev.paymentMethod,
      selectedBank: draft?.selectedBank ? normalizeBankName(draft.selectedBank) : prev.selectedBank,
      paymentStatus: draft?.receiptImageUrl
        ? (draft.paymentStatus || 'validating')
        : (draft?.paymentMethod ? 'pending' : prev.paymentStatus),
      receiptImageUrl: draft?.receiptImageUrl || prev.receiptImageUrl,
      aiValidation: draft?.aiValidation || prev.aiValidation,
      cashAmount: draft?.paymentMethod === 'mixed' && typeof draft.cashAmount === 'number'
        ? draft.cashAmount
        : prev.cashAmount,
      transferAmount: draft?.paymentMethod === 'mixed' && typeof draft.transferAmount === 'number'
        ? draft.transferAmount
        : prev.transferAmount,
      recipientType: draft?.recipient?.type || prev.recipientType,
      recipientName: draft?.recipient?.name || prev.recipientName,
      recipientPhone: draft?.recipient?.phone || prev.recipientPhone,
      notas: draft?.notas || prev.notas
    }))

    if (draft?.notas && draft.notas.trim()) {
      setShowNotasField(true)
    }

    if (draftProducts) {
      calculateTotal(draftProducts)
    }

    if (phone.replace(/\D/g, '').length >= 9) {
      void executePhoneSearch(phone)
    }
    if (loc && !draftSelectedLocation && draft?.deliveryType !== 'pickup') {
      handleLocationInputChange(loc)
      if (draft?.customLocationReference?.trim()) {
        setNewLocationData(prev => ({
          ...prev,
          referencia: draft.customLocationReference!.trim()
        }))
      }
    }
  }, [isOpen, mode, initialCustomerPhone, initialCustomerName, initialLocationInput, initialPreorderDraft])

  // Obtener categorías en el orden definido en el negocio
  const getBusinessCategories = (): string[] => {
    const uniqueCategories = (categories: Array<string | null | undefined>) => {
      const seen = new Set<string>()
      return categories.reduce<string[]>((result, category) => {
        const normalizedCategory = category?.trim()
        if (!normalizedCategory || seen.has(normalizedCategory)) return result
        seen.add(normalizedCategory)
        result.push(normalizedCategory)
        return result
      }, [])
    }
    // Usar las categorías del negocio si existen y tienen elementos
    if (effectiveBusiness && Array.isArray(effectiveBusiness.categories) && effectiveBusiness.categories.length > 0) {
      const list = [...effectiveBusiness.categories]
      const hasSharedProducts = products.some(p => p.isShared)
      if (hasSharedProducts && !list.includes('Compartidos')) {
        list.push('Compartidos')
      }
      return uniqueCategories(list);
    }
    // Si no hay categorías definidas en el negocio, obtenerlas de los productos
    return uniqueCategories(products.map(product => product.category));
  }

  // Filtrar productos por categoría y término de búsqueda (memoizado para renderizado ultra rápido)
  const filteredProductsList = useMemo(() => {
    let baseList = products
    if (selectedCategory === 'hidden') {
      baseList = products.filter(p => !p.isAvailable)
    } else {
      const categoriesOrder = getBusinessCategories()
      const getCategoryIndex = (category?: string | null) => {
        if (!category) return Number.MAX_SAFE_INTEGER
        const idx = categoriesOrder.findIndex(c => c?.trim().toLowerCase() === category?.trim().toLowerCase())
        return idx === -1 ? Number.MAX_SAFE_INTEGER : idx
      }

      const categoryFiltered = selectedCategory === 'all'
        ? products
        : products.filter(product => product.category?.trim().toLowerCase() === selectedCategory?.trim().toLowerCase())

      baseList = [...categoryFiltered]
        .filter(p => p.isAvailable)
        .sort((a, b) => {
          const aIdx = getCategoryIndex(a.category as string | null)
          const bIdx = getCategoryIndex(b.category as string | null)
          return aIdx - bIdx
        })
    }

    if (!productSearchQuery.trim()) {
      return baseList
    }

    const clean = (str: string) =>
      (str || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim()

    const q = clean(productSearchQuery)

    return baseList.filter(p => {
      const matchName = clean(p.name).includes(q)
      const matchDesc = clean(p.description).includes(q)
      const matchVariant = p.variants?.some(v => clean(v.name).includes(q))
      return matchName || matchDesc || matchVariant
    })
  }, [products, selectedCategory, effectiveBusiness, productSearchQuery])

  // Manejar selección de delivery
  const handleDeliverySelect = () => {
    setManualOrderData(prev => ({
      ...prev,
      deliveryType: 'delivery',
      ...(prev.deliveryType !== 'delivery' ? { customDeliveryCost: null } : {})
    }))
    setShowLocationModal(true)
    if (manualOrderData.customerId && manualOrderData.customerLocations.length === 0) {
      void reloadClientLocations()
    }
  }


  // Obtener fecha y hora inicial para programación
  const getInitialScheduledDateTime = () => {
    const now = new Date()
    const oneHourLater = new Date(now.getTime() + 60 * 60 * 1000) // +1 hora

    const yyyy = now.getFullYear()
    const mm = String(now.getMonth() + 1).padStart(2, '0')
    const dd = String(now.getDate()).padStart(2, '0')
    const date = `${yyyy}-${mm}-${dd}` // Formato YYYY-MM-DD local

    const hh = String(oneHourLater.getHours()).padStart(2, '0')
    const mi = String(oneHourLater.getMinutes()).padStart(2, '0')
    const time = `${hh}:${mi}`

    return { date, time }
  }

  // Normalizar número de teléfono ecuatoriano
  const normalizePhone = (phone: string): string => {
    // 1. Obtener solo los dígitos
    let digits = phone.replace(/\D/g, '')

    // 2. Si empieza con 00593, remover 00593
    if (digits.startsWith('00593')) {
      digits = digits.substring(5)
    }
    // 3. Si empieza con 593, remover 593
    else if (digits.startsWith('593')) {
      digits = digits.substring(3)
    }

    // 4. Si el resultado no empieza con '0' y tiene contenido, agregarle '0'
    if (digits.length > 0 && !digits.startsWith('0')) {
      digits = '0' + digits
    }

    // Validar que el resultado sea un número ecuatoriano típico (9 o 10 dígitos iniciando con 0)
    if (digits.length > 0 && !/^0\d{8,9}$/.test(digits)) {
      console.warn('[ManualOrder] Teléfono no válido después de normalización:', {
        original: phone,
        normalized: digits
      })
    }

    return digits
  }

  const normalizePastedPhoneInput = (phone: string): string => {
    const digitsOnly = phone.replace(/\D/g, '')
    const trimmedPhone = phone.trim()
    const hasSpecialChars = /[\s\-\(\)\+\–\—\−]/.test(phone)

    if (
      hasSpecialChars ||
      trimmedPhone.startsWith('+593') ||
      (digitsOnly.startsWith('593') && digitsOnly.length > 10) ||
      (digitsOnly.startsWith('9') && digitsOnly.length === 9) ||
      (digitsOnly.length >= 10)
    ) {
      return normalizePhone(phone)
    }

    return digitsOnly
  }

  // Pegar desde el portapapeles
  const handlePasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText()
      const normalizedPhone = normalizePhone(text)
      handlePhoneSearch(normalizedPhone)
    } catch (error) {
      console.error('Error al pegar desde el portapapeles:', error)
    }
  }

  // Pegar desde el portapapeles para Ubicación
  const handlePasteLocationFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText()
      handleLocationInputChange(text)
    } catch (error) {
      console.error('Error al pegar desde el portapapeles:', error)
    }
  }

  // Ejecución real de búsqueda por teléfono (con control de concurrencia)
  const executePhoneSearch = async (phone: string) => {
    const requestId = ++phoneSearchRequestIdRef.current
    setShowSearchResults(false)
    setSearchingClient(true)

    try {
      const normalizedPhone = normalizePhone(phone)
      const client = await searchClientByPhone(normalizedPhone)

      // Si llegó otra búsqueda posterior, descartar esta respuesta obsoleta
      if (requestId !== phoneSearchRequestIdRef.current) return

      if (client) {
        handleSelectClient(client, normalizedPhone)
        setShowCreateClient(false)
        setLinkClientPanelMode(null)
      } else {
        setClientFound(false)
        setShowCreateClient(true)
        setSelectedClientPhones([])
      }
    } catch (error) {
      if (requestId !== phoneSearchRequestIdRef.current) return
      console.error('Error searching client by phone:', error)
      setClientFound(false)
    } finally {
      if (requestId === phoneSearchRequestIdRef.current) {
        setSearchingClient(false)
      }
    }
  }

  // Búsqueda inteligente por teléfono: debounce al escribir, inmediato al pegar o con 10 dígitos
  const handlePhoneSearchInstant = (phone: string, isPaste = false) => {
    setShowSearchResults(false)

    if (phoneSearchTimeoutRef.current) {
      clearTimeout(phoneSearchTimeoutRef.current)
      phoneSearchTimeoutRef.current = null
    }

    const trimmed = phone.trim()
    if (!trimmed || trimmed.length < 9) {
      setClientFound(false)
      setShowCreateClient(false)
      setSearchingClient(false)
      setManualOrderData(prev => ({
        ...prev,
        customerId: '',
        customerName: '',
        customerLocations: [],
        selectedLocation: null
      }))
      return
    }

    const normalized = normalizePhone(trimmed)
    // En Ecuador los celulares tienen 10 dígitos (09XXXXXXXX). Si ya los tiene o es un pegado, buscar al instante
    const shouldSearchImmediate = isPaste || normalized.length === 10

    if (shouldSearchImmediate) {
      void executePhoneSearch(normalized)
    } else {
      // Debounce de 250ms para no saturar con números aún incompletos
      phoneSearchTimeoutRef.current = setTimeout(() => {
        void executePhoneSearch(normalized)
      }, 250)
    }
  }

  // Búsqueda por nombre (con debounce)
  const handleNameSearchDebounced = (name: string) => {
    setNameSearchTerm(name)
    setShowSearchResults(false)
    setSearchResults([])

    if (!name || name.trim().length < 2) {
      return
    }

    if (searchTimeout) {
      clearTimeout(searchTimeout)
    }

    const timeout = setTimeout(async () => {
      setSearchingClient(true)
      try {
        const results = await searchClients(name, 'name')
        if (results.length > 0) {
          setSearchResults(results as Client[])
          setShowSearchResults(true)
        } else {
          setSearchResults([])
          setShowSearchResults(true) // Mostrar estado vacío
        }
      } catch (error) {
        console.error('Error searching by name:', error)
      } finally {
        setSearchingClient(false)
      }
    }, 500)

    setSearchTimeout(timeout)
  }

  const loadClientLocationsInternal = async (clientId: string, bypassCache = false) => {
    if (!clientId) return []

    setLoadingClientLocations(true)
    try {
      const rawLocations = await getClientLocations(clientId, undefined, bypassCache)
      // Normalizar ubicaciones: Si no tienen coordenadas o tienen tarifa '1', el valor por defecto es siempre 1.25
      const locations = rawLocations.map(loc => {
        const hasNoCoords = !loc.latlong || loc.latlong.startsWith('pluscode:')
        const isLegacyOne = !loc.tarifa || loc.tarifa === '1' || loc.tarifa === '1.0' || loc.tarifa === '1.00'
        return {
          ...loc,
          tarifa: (hasNoCoords || isLegacyOne) ? '1.25' : loc.tarifa,
          sector: isPlaceholderSector(loc.sector) ? '' : loc.sector
        }
      })

      // Mostrar de inmediato las ubicaciones básicas para que la lista esté disponible en 0 ms
      setManualOrderData(prev => ({ ...prev, customerLocations: locations }))

      // Enriquecer en segundo plano las ubicaciones con su sector y tarifa REAL calculados para esta tienda
      if (effectiveBusinessId && locations.length > 0) {
        enrichLocationsWithDeliveryDetails(locations).then(enriched => {
          setManualOrderData(prev => {
            const updated = { ...prev, customerLocations: enriched }
            // Si la ubicación seleccionada es una de estas, actualizarla con sector y tarifa reales SOLO si no estamos en modo edit
            if (prev.selectedLocation && mode !== 'edit') {
              const matched = enriched.find(e => e.id === prev.selectedLocation?.id)
              if (matched && (matched.tarifa !== prev.selectedLocation.tarifa || matched.sector !== prev.selectedLocation.sector)) {
                updated.selectedLocation = matched
              }
            }
            return updated
          })
        }).catch(err => {
          console.error('Error precalculating real delivery fees:', err)
        })
      }

      return locations
    } catch (error) {
      console.error('Error loading client locations:', error)
      return []
    } finally {
      setLoadingClientLocations(false)
    }
  }

  const loadClientLocations = async (clientId: string, bypassCache = false) => {
    if (!clientId) return []

    if (!bypassCache) {
      const pendingRequest = clientLocationsRequestRef.current[clientId]
      if (pendingRequest) return pendingRequest
    }

    const request = loadClientLocationsInternal(clientId, bypassCache)
    if (bypassCache) return request

    clientLocationsRequestRef.current[clientId] = request
    try {
      return await request
    } finally {
      if (clientLocationsRequestRef.current[clientId] === request) {
        delete clientLocationsRequestRef.current[clientId]
      }
    }
  }

  // Manejar selección de cliente: respuesta visual instantánea (0 ms) + ubicaciones en segundo plano
  const handleSelectClient = (selectedClient: Client, preferredPhone?: string) => {
    setClientFound(true)
    setShowSearchResults(false)
    setLinkClientPanelMode(null)
    
    // Preservar el teléfono buscado (ej. número adicional) cuando se encontró por teléfono
    const normalizedPhone = normalizePhone(preferredPhone || selectedClient.celular)
    const uniquePhones = Array.from(
      new Set(
        [
          normalizePhone(selectedClient.celular),
          ...(Array.isArray(selectedClient.additionalPhones)
            ? selectedClient.additionalPhones.map((p) => normalizePhone(p))
            : []),
        ].filter(Boolean)
      )
    )
    setSelectedClientPhones(uniquePhones)
    
    // 1. Asignar de inmediato los datos del cliente en la UI
    setManualOrderData(prev => ({
      ...prev,
      customerId: selectedClient.id,
      customerPhone: normalizedPhone,
      customerName: selectedClient.nombres,
      customerTelegramChatId: selectedClient.telegramChatId || '',
      customerNotes: selectedClient.notas || ''
    }))

    // 2. Cargar ubicaciones en segundo plano sin congelar la interacción del cliente
    void loadClientLocations(selectedClient.id)
  }

  const handleManualOrderPhoneLinked = (result: LinkPhoneToClientResult) => {
    const linkedNorm = normalizePhone(result.linkedPhone)
    const uniquePhones = Array.from(
      new Set(
        [
          normalizePhone(result.client.celular),
          ...(Array.isArray(result.client.additionalPhones)
            ? result.client.additionalPhones.map((p) => normalizePhone(p))
            : []),
          linkedNorm,
        ].filter(Boolean)
      )
    )
    setLinkClientPanelMode(null)
    setClientFound(true)
    setShowCreateClient(false)
    setSelectedClientPhones(uniquePhones)
    setManualOrderData(prev => ({
      ...prev,
      customerId: result.client.id,
      customerPhone: linkedNorm,
      customerName: result.client.nombres,
      customerTelegramChatId: result.client.telegramChatId || '',
      customerNotes: result.client.notas || '',
    }))
    void loadClientLocations(result.client.id, true)
    displayToast(`Número vinculado a ${result.client.nombres} y ubicaciones cargadas`)
  }

  // Función para recargar ubicaciones del cliente
  const reloadClientLocations = async (bypassCache = false) => {
    const clientId = manualOrderData.customerId
    if (!clientId) return

    return await loadClientLocations(clientId, bypassCache)
  }

  // Búsqueda de cliente por teléfono (mantener para compatibilidad)
  const handlePhoneSearch = (phone: string) => {
    setManualOrderData(prev => ({ ...prev, customerPhone: phone }))
    handlePhoneSearchInstant(phone, true)
  }

  // Abrir modal para editar cliente
  const handleEditClient = async () => {
    try {
      const phoneToSearch = normalizePhone(manualOrderData.customerPhone)
      const client = await searchClientByPhone(phoneToSearch)
      if (client) {
        setEditingClient(client)
        setShowEditClient(true)
      } else {
        alert('No se pudo encontrar el registro del cliente para editar')
      }
    } catch (error) {
      console.error('Error al cargar datos del cliente:', error)
      alert('Error al cargar los datos del cliente')
    }
  }

  // Actualizar datos del cliente
  const handleUpdateClient = async () => {
    if (!editingClient || !editingClient.nombres?.trim() || !editingClient.celular?.trim()) {
      alert('Por favor complete todos los campos obligatorios')
      return
    }

    const celular = normalizePhone(editingClient.celular.trim())
    if (celular.length < 9) {
      alert('El número de teléfono no parece válido')
      return
    }

    const nombres = editingClient.nombres.trim()
    const email = (editingClient.email || '').trim()
    const notas = (editingClient.notas || '').trim()
    const originalPhone = normalizePhone(manualOrderData.customerPhone)
    const clientId = editingClient.id

    // ENFOQUE OPTIMISTA: Actualizar los datos en el estado local de inmediato y cerrar el modal
    setManualOrderData(prev => ({
      ...prev,
      customerName: nombres,
      customerPhone: celular,
      customerNotes: notas
    }))
    setClientEmail(email || null)
    setClientNotes(notas || null)

    setEditingClient(null)
    setShowEditClient(false)
    displayToast('Guardando cambios en segundo plano...');

    // El guardado real se ejecuta en segundo plano
    (async () => {
      try {
        // Verificar si el teléfono ya existe para otro cliente
        if (celular !== originalPhone) {
          const existingClient = await searchClientByPhone(celular)
          if (existingClient && existingClient.id !== clientId) {
            alert(`El número de teléfono ${celular} ya está registrado con otro cliente. No se pudo actualizar el teléfono.`)
            // Revertir teléfono en estado local si falló
            setManualOrderData(prev => ({
              ...prev,
              customerPhone: originalPhone
            }))
            return
          }
        }

        // Actualizar el cliente en la base de datos
        await updateClient(clientId, {
          nombres,
          celular,
          email,
          notas
        })
        console.log('[ManualOrder] Datos del cliente actualizados con éxito en segundo plano')
        displayToast('Información del cliente actualizada con éxito')
      } catch (error) {
        console.error('Error actualizando cliente en segundo plano:', error)
        alert('Error al actualizar el cliente en segundo plano: ' + (error instanceof Error ? error.message : 'Error desconocido'))
      }
    })()
  }

  // Guardar datos editados del cliente desde el detalle
  const handleSaveClientDetail = async () => {
    if (!detailClientName.trim() || !detailClientPhone.trim()) {
      alert('Por favor complete todos los campos obligatorios')
      return
    }

    const celular = normalizePhone(detailClientPhone.trim())
    if (celular.length < 9) {
      alert('El número de teléfono no parece válido')
      return
    }

    const nombres = detailClientName.trim()
    const email = detailClientEmail.trim()
    const notas = detailClientNotes.trim()
    const originalPhone = normalizePhone(manualOrderData.customerPhone)

    // ENFOQUE OPTIMISTA: Actualizar los datos en el estado local de inmediato y salir del modo edición
    setManualOrderData(prev => ({
      ...prev,
      customerName: nombres,
      customerPhone: celular,
      customerNotes: notas
    }))
    setClientEmail(email || null)
    setClientNotes(notas || null)
    setIsEditingClientInDetail(false)
    displayToast('Guardando cambios en segundo plano...');

    // El guardado real y la verificación se ejecutan en segundo plano
    (async () => {
      try {
        // Buscar cliente actual para obtener su ID
        const client = await searchClientByPhone(originalPhone)
        if (!client) {
          console.error('[ManualOrder] No se encontró el registro del cliente para guardar')
          return
        }

        // Verificar si el teléfono ya existe para otro cliente
        if (celular !== originalPhone) {
          const existingClient = await searchClientByPhone(celular)
          if (existingClient && existingClient.id !== client.id) {
            alert(`El número de teléfono ${celular} ya está registrado con otro cliente. No se pudo actualizar el teléfono.`)
            // Revertir teléfono en estado local si falló
            setManualOrderData(prev => ({
              ...prev,
              customerPhone: originalPhone
            }))
            return
          }
        }

        // Actualizar el cliente en la base de datos
        await updateClient(client.id, {
          nombres,
          celular,
          email,
          notas
        })
        console.log('[ManualOrder] Datos del cliente guardados con éxito en segundo plano')
        displayToast('Información del cliente actualizada con éxito')
      } catch (error) {
        console.error('Error actualizando cliente en segundo plano:', error)
        alert('Error al actualizar el cliente en segundo plano: ' + (error instanceof Error ? error.message : 'Error desconocido'))
      }
    })()
  }

  // Formatear fecha de orden
  const formatOrderDate = (dateVal: any) => {
    if (!dateVal) return ''
    let date: Date
    if (dateVal.seconds) {
      date = new Date(dateVal.seconds * 1000)
    } else if (dateVal instanceof Date) {
      date = dateVal
    } else {
      date = new Date(dateVal)
    }
    if (isNaN(date.getTime())) return ''
    return date.toLocaleString('es-EC', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
  }

  // Cargar información general y órdenes del cliente
  const handleViewClientInfo = async () => {
    if (!manualOrderData.customerPhone) return
    setLoadingOrders(true)
    setIsEditingClientInDetail(false)
    setShowClientDetailSidebar(true)
    try {
      const phoneToSearch = normalizePhone(manualOrderData.customerPhone)
      // Buscar información detallada del cliente en Firestore
      const client = await searchClientByPhone(phoneToSearch)
      if (client) {
        setClientRegisterDate(client.fecha_de_registro || null)
        setClientEmail(client.email || null)
        setClientNotes(client.notas || null)
      } else {
        setClientRegisterDate(null)
        setClientEmail(null)
        setClientNotes(null)
      }

      // Obtener órdenes del cliente
      const orders = await getOrdersByClient(phoneToSearch)
      setClientOrders(orders || [])
    } catch (error) {
      console.error('Error fetching client details and orders:', error)
    } finally {
      setLoadingOrders(false)
    }
  }

  // Crear nuevo cliente
  const handleCreateClient = async () => {
    if (!manualOrderData.customerName?.trim() || !manualOrderData.customerPhone?.trim()) {
      alert('Por favor complete todos los campos obligatorios')
      return
    }

    // Normalizar el número de teléfono
    const celular = normalizePhone(manualOrderData.customerPhone.trim())
    if (celular.length < 9) {
      alert('El número de teléfono no parece válido')
      return
    }

    const customerName = manualOrderData.customerName.trim()
    const tempClientId = `temp_client_${Date.now()}`

    // Actualizar de forma optimista la UI de inmediato
    setClientFound(true)
    setShowCreateClient(false)
    setManualOrderData(prev => ({ 
      ...prev, 
      customerId: tempClientId,
      customerName: customerName,
      customerPhone: celular,
      customerLocations: []
    }))
    
    displayToast('Guardando cliente...')

    // Guardar promesa en la referencia para poder esperarla si se crea una ubicación antes de que termine
    const clientPromise = (async () => {
      try {
        // Verificar si el cliente ya existe
        const existingClient = await searchClientByPhone(celular)
        if (existingClient) {
          // Si el cliente ya existe, seleccionarlo automáticamente y cargar sus ubicaciones enriquecidas
          const rawLocations = await getClientLocations(existingClient.id)
          const locations = await enrichLocationsWithDeliveryDetails(rawLocations)
          setManualOrderData(prev => {
            if (prev.customerId === tempClientId) {
              return {
                ...prev,
                customerId: existingClient.id,
                customerName: existingClient.nombres,
                customerPhone: normalizePhone(existingClient.celular),
                customerLocations: locations
              }
            }
            return prev;
          });
          displayToast('Cliente ya registrado. Seleccionado automáticamente.')
          return existingClient
        }

        const clientData = {
          celular: celular,
          nombres: customerName,
          fecha_de_registro: new Date().toISOString()
        }

        const createdClient = await createClient(clientData)
        
        // Recargar el cliente/actualizar estado con el ID real
        setManualOrderData(prev => {
          if (prev.customerId === tempClientId) {
            return { 
              ...prev, 
              customerId: createdClient.id,
              customerPhone: celular
            }
          }
          return prev;
        })
        displayToast('Cliente guardado')
        return createdClient
      } catch (error) {
        console.error('Error creating client in background:', error)
        displayToast('Error al guardar el cliente')
        throw error
      }
    })()

    clientCreationPromiseRef.current = clientPromise
  }

  // Función para extraer coordenadas de Google Maps
  const extractCoordinatesFromGoogleMaps = (link: string): string => {
    try {
      // Patrón para enlaces como https://maps.google.com/?q=-1.861343,-79.974945
      const qParamMatch = link.match(/[?&]q=(-?\d+\.?\d*),(-?\d+\.?\d*)/);
      if (qParamMatch) {
        return `${qParamMatch[1]},${qParamMatch[2]}`;
      }

      // Patrón para enlaces como https://www.google.com/maps/place/-1.861343,-79.974945
      const placeMatch = link.match(/\/place\/(-?\d+\.?\d*),(-?\d+\.?\d*)/);
      if (placeMatch) {
        return `${placeMatch[1]},${placeMatch[2]}`;
      }

      // Patrón para enlaces con @ como https://www.google.com/maps/@-1.861343,-79.974945,15z
      const atMatch = link.match(/@(-?\d+\.?\d*),(-?\d+\.?\d*)/);
      if (atMatch) {
        return `${atMatch[1]},${atMatch[2]}`;
      }

      return '';
    } catch (error) {
      console.error('Error extrayendo coordenadas:', error);
      return '';
    }
  };

  // Función para normalizar coordenadas (eliminar espacios, convertir comas decimales a puntos)
  const normalizeLatLong = (coords: string): string => {

    // Primero, trim, eliminar paréntesis o corchetes del inicio/fin y espacios
    let normalized = coords.trim().replace(/^[\(\[\s]+|[\)\]\s]+$/g, '');

    // El problema: -1,8732619, -79,9795561 tiene 3 comas:
    // - Una como separador decimal de lat
    // - Una para separar lat y lng
    // - Una como separador decimal de lng
    // Necesitamos identificar cuál es la coma separadora (generalmente después del número completo)

    // Estrategia: buscar la coma que tiene un espacio después o que está entre dos números
    // y tiene números antes y después
    const commaPositions = [];
    for (let i = 0; i < normalized.length; i++) {
      if (normalized[i] === ',') {
        commaPositions.push(i);
      }
    }

    // Si hay exactamente 3 comas (decimal lat, separador, decimal lng)
    if (commaPositions.length === 3) {
      // La coma separadora es la del medio
      const separatorIndex = commaPositions[1];
      const lat = normalized.substring(0, separatorIndex).replace(/,/g, '.');
      const lng = normalized.substring(separatorIndex + 1).replace(/,/g, '.');
      normalized = `${lat.trim()},${lng.trim()}`;

    }
    // Si hay exactamente 1 coma (solo separador, sin decimales)
    else if (commaPositions.length === 1) {
      // Ya está bien, solo eliminar espacios alrededor de la coma
      normalized = normalized.replace(/\s*,\s*/, ',');

    }
    // Si hay 2 comas - podría ser ambiguo, intentamos lo mejor
    else if (commaPositions.length === 2) {
      // Asumir que la primera es la coma del lat, la segunda es el separador
      // Pero esto es ambiguo, así que intentaremos detectar
      normalized = normalized.replace(/\s+/g, ''); // Remover todos los espacios

    }

    return normalized;
  }

  // Función para validar coordenadas tradicionales (lat,lng)
  // Soporta formatos como: 1.123456,79.654321 o 1,123456,79,654321
  const validateCoordinates = (coords: string): boolean => {

    if (!coords) return false;
    const normalized = normalizeLatLong(coords);

    // Patrón que acepta puntos O comas como separadores decimales
    // Antes de normalizar: -1,8732619, -79,9795561
    // Después de normalizar: -1.8732619,-79.9795561
    const coordPattern = /^-?\d{1,3}\.?\d*,-?\d{1,3}\.?\d*$/;
    const patternMatch = coordPattern.test(normalized);

    if (!patternMatch) {

      return false;
    }

    // Validar rangos de latitud (-90 a 90) y longitud (-180 a 180)
    const [lat, lng] = normalized.split(',').map(Number);

    const isValid = lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

    return isValid;
  };

  // Función para verificar si un texto es un Plus Code
  const isPlusCode = (text: string): boolean => {
    // Patrón flexible que acepta:
    // - Códigos que comienzan con números (5245+MQG)
    // - Códigos alfanuméricos (8FVC9G8F+5W)
    // - Con o sin texto descriptivo después
    return /^[0-9A-Z]{4,}\+[0-9A-Z]+.*$/i.test(text.trim());
  };

  // Función para validar un Plus Code
  const validatePlusCode = (code: string): boolean => {
    // Un Plus Code válido debe tener al menos 6 caracteres (ej: 5245+MQ o 8FVC9G+5W)
    const cleanCode = code.replace(/^pluscode:/i, '');
    return /^[0-9A-Z]{3,}\+[0-9A-Z]{2,}$/i.test(cleanCode);
  };

  // Función para extraer el código Plus limpio
  const extractPlusCode = (text: string): string => {
    // Extrae el código Plus Code (mínimo 3 caracteres + + + 2 caracteres)
    const match = text.match(/^([0-9A-Z]{3,}\+[0-9A-Z]{2,})/i);
    return match ? match[1].toUpperCase() : '';
  };

  // Función para validar cualquier tipo de ubicación
  const isValidLocation = (location: string): boolean => {
    if (!location) return false;
    if (location.startsWith('pluscode:')) {
      return validatePlusCode(location);
    }
    return validateCoordinates(location);
  };

  // Función para súper pegar desde WhatsApp
  // Función para súper pegar desde WhatsApp directamente
  const handleSuperPaste = async (isSilent: boolean = false) => {
    try {
      const text = await navigator.clipboard.readText()
      if (!text.trim()) {
        if (!isSilent) displayToast('El portapapeles está vacío')
        return
      }

      // Helper para limpiar referencias de caracteres invisibles y prefijos comunes
      const cleanReferenceString = (textStr: string): string => {
        // Remover caracteres invisibles bidi (comunes al copiar de WhatsApp)
        let cleaned = textStr.replace(/[\u200e\u200f\u202a-\u202e\ufeff\u200b]/g, '')
        // Limpiar prefijos de ubicación/referencia comunes
        cleaned = cleaned.replace(/^(Ubicación|Ubicacion|Referencia|Referencias|Indicaciones|Dirección|Direccion|📍|🏠|🚗|📦):\s*/i, '')
        // Limpiar conectores y espacios del inicio y fin
        cleaned = cleaned.replace(/^[\s,;\-\|]+|[\s,;\-\|]+$/g, '')
        return cleaned.trim()
      }

      const lines = text.split(/\r?\n|\r/)
      let extractedLocation = ''
      let extractedReferences: string[] = []

      for (const line of lines) {
        // Remover caracteres invisibles bidi antes de limpiar y procesar
        const cleanLine = line.replace(/[\u200e\u200f\u202a-\u202e\ufeff\u200b]/g, '').trim()
        if (!cleanLine) continue

        // Intentar extraer el mensaje limpio de WhatsApp
        let content = cleanLine
        const waMatch = cleanLine.match(/^\[?\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4},?\s*[^\]\-]*?[\]\-]\s*[^:]+:\s*(.*)$/i)
        if (waMatch) {
          content = waMatch[1].trim()
        }

        const hasGoogleMaps = /google\.(com|es)\/maps|maps\.app\.goo\.gl|maps\.google/i.test(content)
        const urlMatch = content.match(/https?:\/\/[^\s]+/)

        if (hasGoogleMaps && urlMatch) {
          extractedLocation = urlMatch[0]
          // Si la línea tiene más texto aparte del URL, usar el resto como referencia
          const textWithoutUrl = content.replace(urlMatch[0], '').trim()
          const cleanText = cleanReferenceString(textWithoutUrl)
          if (cleanText) {
            extractedReferences.push(cleanText)
          }
        } else if (isPlusCode(content)) {
          extractedLocation = content
        } else if (validateCoordinates(content)) {
          extractedLocation = content
        } else {
          // Si no es ubicación, limpiamos prefijos comunes si los hay
          const cleanContent = cleanReferenceString(content)
          if (cleanContent) {
            extractedReferences.push(cleanContent)
          }
        }
      }

      if (extractedLocation || extractedReferences.length > 0) {
        let resolvedLatLong = ''
        let sector = ''
        let tarifa = '1.25'

        if (extractedLocation) {
          if (isPlusCode(extractedLocation)) {
            const plusCode = extractPlusCode(extractedLocation)
            if (plusCode) {
              resolvedLatLong = `pluscode:${plusCode}`
              sector = 'Plus Code (Revisar en Maps)'
            }
          } else {
            const coordinates = extractCoordinatesFromGoogleMaps(extractedLocation)
            if (coordinates) {
              resolvedLatLong = normalizeLatLong(coordinates)
            } else if (validateCoordinates(extractedLocation)) {
              resolvedLatLong = normalizeLatLong(extractedLocation)
            }
          }

          if (resolvedLatLong) {
            if (effectiveBusinessId) {
              const [lat, lng] = resolvedLatLong.startsWith('pluscode:') 
                ? [NaN, NaN] 
                : resolvedLatLong.split(',').map(p => parseFloat(p.trim()))
              
              if (!isNaN(lat) && !isNaN(lng)) {
                const { fee, zoneName, isInactiveZone } = await calculateDeliveryFee({ lat, lng })
                tarifa = (typeof fee === 'number' ? fee : 0).toString()
                sector = zoneName
                setNewLocationData(prev => ({ ...prev, isInactiveZone: !!isInactiveZone }))
              }
            }
          }
        }

        setNewLocationData(prev => ({
          ...prev,
          ...(resolvedLatLong ? { latlong: resolvedLatLong } : (extractedLocation ? { latlong: extractedLocation } : {})),
          ...(sector ? { sector } : {}),
          ...(tarifa ? { tarifa } : {}),
          referencia: extractedReferences.join(' | ') || prev.referencia
        }))

        displayToast('¡Información pegada!')
      } else {
        if (!isSilent) displayToast('Formato no reconocido')
      }
    } catch (err) {
      console.error('Error en handleSuperPaste:', err)
      if (!isSilent) displayToast('Error al leer del portapapeles')
    }
  }

  // Función para manejar cambio en el campo de ubicación (Enlace, Coordenadas o Plus Code)
  const handleLocationInputChange = async (value: string) => {
    // Actualizar el valor actual (latlong sirve como campo único)
    setNewLocationData(prev => ({ ...prev, latlong: value }));

    if (value.trim()) {
      let resolvedLatLong = '';
      let updatedReferencia = '';

      // 1. Verificar si es un Plus Code
      if (isPlusCode(value)) {
        const plusCode = extractPlusCode(value);
        if (plusCode) {
          resolvedLatLong = `pluscode:${plusCode}`;
          updatedReferencia = value.replace(plusCode, '').trim();
        }
      } else {
        // 2. Intentar extraer coordenadas de un enlace de Google Maps
        const coordinates = extractCoordinatesFromGoogleMaps(value);
        if (coordinates) {
          resolvedLatLong = normalizeLatLong(coordinates);
        } else if (validateCoordinates(value)) {
          // 3. Verificar si es una coordenada directa para normalizarla
          resolvedLatLong = normalizeLatLong(value);
        }
      }

      if (resolvedLatLong) {
        setNewLocationData(prev => ({
          ...prev,
          latlong: resolvedLatLong,
          ...(updatedReferencia && { referencia: updatedReferencia || prev.referencia })
        }));

        // Calcular tarifa y sector automáticamente
        if (effectiveBusinessId) {
          const [lat, lng] = resolvedLatLong.startsWith('pluscode:') ? [NaN, NaN] : resolvedLatLong.split(',').map(p => parseFloat(p.trim()));
          
          if (!isNaN(lat) && !isNaN(lng)) {
            const { fee, zoneName, isInactiveZone } = await calculateDeliveryFee({ lat, lng });
            setNewLocationData(prev => ({
              ...prev,
              tarifa: (typeof fee === 'number' ? fee : 0).toString(),
              sector: zoneName,
              isInactiveZone: !!isInactiveZone
            }));
          } else if (resolvedLatLong.startsWith('pluscode:')) {
             setNewLocationData(prev => ({ ...prev, sector: 'Plus Code (Revisar en Maps)', isInactiveZone: false }));
          }
        }
      }
    }
  };

  // Función para manejar el cambio de ubicación desde el mapa (fixed center)
  const handleMapLocationChange = useCallback(async (lat: number, lng: number) => {
    const latlongValue = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    
    // Si tenemos un negocio, calcular la tarifa automáticamente
    if (effectiveBusinessId) {
      const { fee, zoneName, isInactiveZone } = await calculateDeliveryFee({ lat, lng });
      setNewLocationData(prev => ({
        ...prev,
        latlong: latlongValue,
        tarifa: (typeof fee === 'number' ? fee : 0).toString(),
        sector: zoneName,
        isInactiveZone: !!isInactiveZone
      }));
    } else {
      setNewLocationData(prev => ({ 
        ...prev, 
        latlong: latlongValue 
      }));
    }
  }, [effectiveBusinessId]);

  // Función para obtener la ubicación actual por GPS
  const getCurrentGpsLocation = () => {
    if (!navigator.geolocation) {
      alert('Geolocalización no soportada por tu navegador');
      return;
    }

    setIsRequestingLocation(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude } = position.coords;
        handleMapLocationChange(latitude, longitude);
        setIsRequestingLocation(false);
      },
      (error) => {
        console.error('Error getting GPS location:', error);
        setIsRequestingLocation(false);
        alert('No se pudo obtener tu ubicación. Verifica los permisos de tu navegador.');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  // Función para crear nueva ubicación
  const handleCreateLocation = async () => {
    if (!newLocationData.referencia.trim()) {
      alert('Por favor ingresa una referencia para la ubicación');
      return;
    }

    // LatLong ahora es opcional. Si se proporciona, debe ser válido.
    const latlongValue = newLocationData.latlong.trim();
    if (latlongValue) {
      if (!isValidLocation(latlongValue)) {
        alert('Por favor ingresa coordenadas válidas (formato: lat,lng o un Plus Code como 42W9+246)');
        return;
      }
    }

    // Buscar el cliente para obtener su ID
    const clientId = manualOrderData.customerId;
    if (!clientId) {
      alert('Por favor identifica al cliente primero (buscando por teléfono)');
      return;
    }

    const tempLocId = `temp_loc_${Date.now()}`;
    const referral = newLocationData.referencia.trim();
    const tariff = newLocationData.tarifa;
    const sector = newLocationData.sector || '';
    const locationLabel = newLocationData.label.trim();
    const tempPhoto = locationImagePreview || '';
    
    // Capturar el archivo de imagen localmente para el guardado en segundo plano
    const imageFileToUpload = locationImageFile;

    const optimisticLocation: ClientLocation = {
      id: tempLocId,
      id_cliente: clientId,
      latlong: latlongValue,
      referencia: referral,
      tarifa: tariff,
      sector: sector,
      ...(locationLabel ? { label: locationLabel } : {}),
      photo: tempPhoto
    };

    // Actualizar la interfaz inmediatamente con la ubicación optimista
    setManualOrderData(prev => ({
      ...prev,
      customerLocations: [...prev.customerLocations, optimisticLocation],
      selectedLocation: optimisticLocation,
      customDeliveryCost: null,
    recipientType: '',
    recipientName: '',
    recipientPhone: ''
    }));

    // Calcular tarifa de forma optimista si hay coordenadas
    if (latlongValue) {
      const [lat, lng] = latlongValue.split(',').map(coord => parseFloat(coord.trim()));
      if (!isNaN(lat) && !isNaN(lng)) {
        calculateDeliveryFee({ lat, lng }).then(({ fee, zoneName }) => {
          const feeStr = (typeof fee === 'number' ? fee : 0).toString();
          setManualOrderData(prev => {
            const updatedLocs = prev.customerLocations.map(loc => 
              loc.id === tempLocId ? { ...loc, tarifa: feeStr, sector: zoneName } : loc
            );
            const isSelected = prev.selectedLocation?.id === tempLocId;
            return {
              ...prev,
              customerLocations: updatedLocs,
              ...(isSelected && {
                selectedLocation: {
                  ...prev.selectedLocation!,
                  tarifa: feeStr,
                  sector: zoneName
                }
              })
            };
          });
        }).catch(err => console.error('Error calculating delivery fee in background:', err));
      }
    }

    // Limpiar formulario y cerrar modal de inmediato
    setNewLocationData({
      referencia: '',
      tarifa: '1.25',
      latlong: '',
      photo: '',
      sector: '',
      label: ''
    });
    setLocationImageFile(null);
    setLocationImagePreview('');
    setShowNewLocationForm(false);
    setShowLocationModal(false);
    setShowMapSelection(false);

    displayToast('Guardando ubicación...');

    // Ejecutar el guardado en segundo plano
    (async () => {
      try {
        let realClientId = clientId;
        // Si el cliente se estaba creando en segundo plano, esperar a que termine
        if (clientId.startsWith('temp_client_') && clientCreationPromiseRef.current) {
          const createdClient = await clientCreationPromiseRef.current;
          realClientId = createdClient.id;
        }

        // Subir imagen en segundo plano si existe
        let photoUrl = '';
        if (imageFileToUpload) {
          const timestamp = Date.now();
          const optimizedBlob = await optimizeImage(imageFileToUpload, 1000, 0.8, 'image/jpeg');
          const optimizedFile = new File(
            [optimizedBlob],
            `${timestamp}_${imageFileToUpload.name.split('.')[0]}.jpg`,
            { type: optimizedBlob.type || 'image/jpeg' }
          );

          const fileName = `locations/${realClientId}_${optimizedFile.name}`;
          const storageRef = ref(storage, fileName);
          await uploadBytes(storageRef, optimizedFile);
          photoUrl = await getDownloadURL(storageRef);
        }

        const newLocationId = await createClientLocation({
          id_cliente: realClientId,
          latlong: latlongValue,
          referencia: referral,
          tarifa: tariff,
          sector: sector,
          ...(locationLabel ? { label: locationLabel } : {}),
          createdBy: 'admin',
          ...(photoUrl && { photo: photoUrl })
        });

        // Actualizar el ID temporal de la ubicación por el ID real
        setManualOrderData(prev => {
          const updatedLocs = prev.customerLocations.map(loc => {
            if (loc.id === tempLocId) {
              return { 
                ...loc, 
                id: newLocationId, 
                id_cliente: realClientId, 
                ...(photoUrl && { photo: photoUrl }) 
              };
            }
            // En caso de que se haya resuelto el ID del cliente, actualizarlo en las demás ubicaciones del cliente
            if (loc.id_cliente === clientId) {
              return { ...loc, id_cliente: realClientId };
            }
            return loc;
          });

          const isSelected = prev.selectedLocation?.id === tempLocId;
          return {
            ...prev,
            customerLocations: updatedLocs,
            ...(isSelected && {
              selectedLocation: {
                ...prev.selectedLocation!,
                id: newLocationId,
                id_cliente: realClientId,
                ...(photoUrl && { photo: photoUrl })
              }
            })
          };
        });

        displayToast('Ubicación guardada');
      } catch (error) {
        console.error('Error creando ubicación en segundo plano:', error);
        displayToast('Error al guardar ubicación');
      }
    })();
  };

  // Editar ubicación - abrir formulario con datos
  const handleEditLocation = async (location: ClientLocation) => {
    setEditingLocationId(location.id)
    const hasNoCoords = !location.latlong || location.latlong.startsWith('pluscode:')
    const isLegacyOne = !location.tarifa || location.tarifa === '1' || location.tarifa === '1.0' || location.tarifa === '1.00'
    const defaultTariff = (hasNoCoords || isLegacyOne) ? '1.25' : location.tarifa

    setNewLocationData({
      referencia: location.referencia || '',
      tarifa: defaultTariff,
      latlong: location.latlong || '',
      photo: location.photo || '',
      sector: location.sector || '',
      label: location.label || '',
      isInactiveZone: false
    })
    // Si hay una foto existente, mostrarla en el preview
    if (location.photo) {
      setLocationImagePreview(location.photo)
    }
    setShowNewLocationForm(true)

    if (location.latlong && effectiveBusinessId && !location.latlong.startsWith('pluscode:')) {
      const [lat, lng] = location.latlong.split(',').map(p => parseFloat(p.trim()))
      if (!isNaN(lat) && !isNaN(lng)) {
        try {
          const { isInactiveZone, zoneName } = await calculateDeliveryFee({ lat, lng })
          setNewLocationData(prev => ({
            ...prev,
            sector: zoneName || prev.sector,
            isInactiveZone: !!isInactiveZone
          }))
        } catch (e) {}
      }
    }
  }

  // Guardar cambios de edición
  const handleSaveEditedLocation = async () => {
    if (!editingLocationId) return
    
    if (!newLocationData.referencia.trim()) {
      alert('Por favor ingresa una referencia para la ubicación');
      return;
    }

    if (newLocationData.latlong.trim()) {
      if (!isValidLocation(newLocationData.latlong)) {
        alert('Por favor ingresa coordenadas válidas (formato: lat,lng o un Plus Code como 42W9+246)');
        return;
      }
    }

    // Buscar el cliente para obtener su ID
    const clientId = manualOrderData.customerId;
    if (!clientId) {
      alert('No se pudo identificar al cliente asociado');
      return;
    }

    const locIdToUpdate = editingLocationId;
    const referral = newLocationData.referencia.trim();
    const tariff = newLocationData.tarifa;
    const sector = newLocationData.sector || '';
    const locationLabel = newLocationData.label.trim();
    const latlongValue = newLocationData.latlong.trim();
    const tempPhoto = locationImagePreview || '';

    // Capturar el archivo de imagen localmente para el guardado en segundo plano
    const imageFileToUpload = locationImageFile;

    const optimisticLocation: ClientLocation = {
      id: locIdToUpdate,
      id_cliente: clientId,
      latlong: latlongValue ? normalizeLatLong(latlongValue) : '',
      referencia: referral,
      tarifa: tariff,
      sector: sector,
      ...(locationLabel ? { label: locationLabel } : {}),
      photo: tempPhoto
    };

    // Actualizar la interfaz inmediatamente con los datos optimistas
    setManualOrderData(prev => {
      const updatedLocs = prev.customerLocations.map(loc => 
        loc.id === locIdToUpdate ? optimisticLocation : loc
      );
      const isSelected = prev.selectedLocation?.id === locIdToUpdate;
      return {
        ...prev,
        customerLocations: updatedLocs,
        ...(isSelected && { selectedLocation: optimisticLocation, customDeliveryCost: null })
      };
    });

    // Limpiar formulario y cerrar de inmediato
    setEditingLocationId(null)
    setShowNewLocationForm(false)
    setNewLocationData({ referencia: '', tarifa: '1.25', latlong: '', photo: '', sector: '', label: '' })
    setLocationImageFile(null)
    setLocationImagePreview('')
    setShowMapSelection(false)

    displayToast('Actualizando ubicación...');

    // Ejecutar la actualización en segundo plano
    (async () => {
      try {
        let realClientId = clientId;
        if (clientId.startsWith('temp_client_') && clientCreationPromiseRef.current) {
          const createdClient = await clientCreationPromiseRef.current;
          realClientId = createdClient.id;
        }

        // Subir imagen si existe un nuevo archivo
        let photoUrl = newLocationData.photo; // Mantener la URL existente por defecto
        if (imageFileToUpload) {
          const timestamp = Date.now();
          const optimizedBlob = await optimizeImage(imageFileToUpload, 1000, 0.8, 'image/jpeg');
          const optimizedFile = new File(
            [optimizedBlob],
            `${timestamp}_${imageFileToUpload.name.split('.')[0]}.jpg`,
            { type: optimizedBlob.type || 'image/jpeg' }
          );

          const fileName = `locations/${realClientId}_${optimizedFile.name}`;
          const storageRef = ref(storage, fileName);
          await uploadBytes(storageRef, optimizedFile);
          photoUrl = await getDownloadURL(storageRef);
        }

        const updatePayload: any = {
          referencia: referral,
          tarifa: tariff,
          label: locationLabel,
          updatedAt: new Date()
        }

        if (latlongValue) {
          updatePayload.latlong = normalizeLatLong(latlongValue)
        } else {
          updatePayload.latlong = ''
        }

        if (photoUrl) {
          updatePayload.photo = photoUrl;
        }

        await updateLocation(locIdToUpdate, updatePayload)

        // Recargar ubicaciones reales desde la base de datos y enriquecerlas al vuelo
        const rawLocations = await getClientLocations(realClientId)
        const locations = await enrichLocationsWithDeliveryDetails(rawLocations)
        setManualOrderData(prev => {
          const updatedLocs = locations.map(loc => {
            if (loc.id === locIdToUpdate) {
              return { ...loc, id_cliente: realClientId };
            }
            return loc;
          });
          const isSelected = prev.selectedLocation?.id === locIdToUpdate;
          const updatedSelected = isSelected
            ? updatedLocs.find(loc => loc.id === locIdToUpdate) || prev.selectedLocation
            : prev.selectedLocation;
          
          return {
            ...prev,
            customerLocations: updatedLocs,
            ...(isSelected && { selectedLocation: updatedSelected })
          };
        });

        // Recalcular tarifas para la ubicación actualizada
        const updatedLocation = locations.find(loc => loc.id === locIdToUpdate)
        if (updatedLocation && manualOrderData.selectedLocation?.id === locIdToUpdate) {
          if (updatedLocation.latlong) {
            const [lat, lng] = updatedLocation.latlong.split(',').map(coord => parseFloat(coord.trim()))
            if (!isNaN(lat) && !isNaN(lng)) {
              const { fee, zoneName } = await calculateDeliveryFee({ lat, lng })
              const feeStr = (typeof fee === 'number' ? fee : 0).toString()
              const locationWithFee = { ...updatedLocation, tarifa: feeStr, sector: zoneName || updatedLocation.sector }
              setManualOrderData(prev => {
                if (prev.selectedLocation?.id === locIdToUpdate) {
                  return { ...prev, selectedLocation: locationWithFee };
                }
                return prev;
              });
            }
          }
        }

        displayToast('Ubicación actualizada');
      } catch (error) {
        console.error('Error actualizando ubicación en segundo plano:', error);
        displayToast('Error al actualizar ubicación');
      }
    })();
  }

  // Eliminar ubicación
  const handleDeleteLocation = async (locationId: string) => {
    if (!window.confirm('¿Eliminar esta ubicación? Esta acción no se puede deshacer.')) return
    try {
      await deleteLocation(locationId)

      // Si la ubicación eliminada estaba seleccionada, quitar selección
      if (manualOrderData.selectedLocation?.id === locationId) {
        setManualOrderData(prev => ({ ...prev, selectedLocation: null }))
      }

      if (manualOrderData.customerId) {
        const rawLocations = await getClientLocations(manualOrderData.customerId)
        const locations = await enrichLocationsWithDeliveryDetails(rawLocations)
        setManualOrderData(prev => ({ ...prev, customerLocations: locations }))
      }
    } catch (error) {
      console.error('Error eliminando ubicación:', error)
    }
  }

  // Repetir un pedido anterior
  const handleRepeatOrder = (ord: any) => {
    if (!ord.items || ord.items.length === 0) {
      alert('Este pedido no tiene productos registrados');
      return;
    }

    if (manualOrderData.selectedProducts.length > 0) {
      if (!window.confirm('¿Desea reemplazar los productos de la orden actual con los de este pedido anterior?')) {
        return;
      }
    }

    const copiedProducts = ord.items.map((it: any) => {
      const storeItemPrice = (typeof it.basePrice === 'number' && !isNaN(it.basePrice))
        ? it.basePrice
        : (typeof it.price === 'number' ? it.price : 0)
      return {
        name: it.name || '',
        price: storeItemPrice,
        productId: it.productId || '',
        quantity: it.quantity || 1,
        variant: it.variant || '',
        variantName: it.variantName || it.variant || '',
        basePrice: storeItemPrice,
        commission: 0,
        commissionType: 'no_commission',
        storeReceives: storeItemPrice
      }
    });

    setManualOrderData(prev => ({
      ...prev,
      selectedProducts: copiedProducts
    }));

    calculateTotal(copiedProducts);
    setShowClientDetailSidebar(false);
    displayToast('Productos cargados al pedido actual');
  }

  // Controlar la selección del producto (abrir modal si requiere personalización)
  const handleSelectProduct = (product: Product) => {
    const hasVariants = product.variants && product.variants.length > 0
    const isCombo = product.isCombo === true
    const hasOptions = product.optionGroups && product.optionGroups.length > 0

    if (hasVariants || isCombo || hasOptions) {
      setSelectedProductForVariants(product)
      setSelectedVariant(null)
      setComboSelection({})
      setSelectedOptions({})
      setCustomizingQuantity(1)
      setIsVariantModalOpen(true)
    } else {
      addProductToOrder(product)
    }
  }

  // Agregar producto personalizado/configurado a la orden
  const addCustomizedProductToOrder = () => {
    if (!selectedProductForVariants) return;
    const product = selectedProductForVariants;

    // 0. Validar selección obligatoria de variante (si no es combo y tiene variantes)
    if (product.variants && product.variants.length > 0 && !product.isCombo && !selectedVariant) {
      alert('Por favor selecciona una opción del producto');
      return;
    }

    // 1. Validar opciones/modificadores obligatorios
    if (product.optionGroups && product.optionGroups.length > 0) {
      const isOptionsSelectionComplete = product.optionGroups.every(group => {
        const count = (selectedOptions[group.id] || []).length;
        return count >= group.minSelect;
      });
      if (!isOptionsSelectionComplete) {
        alert('Por favor selecciona las opciones obligatorias');
        return;
      }
    }

    // 2. Validar combo completo
    const totalComboSelected = product.isCombo ? Object.values(comboSelection).reduce((a, b) => a + b, 0) : 0;
    const isComboComplete = !product.isCombo || totalComboSelected >= (product.minComboItems || 1);
    if (!isComboComplete) {
      alert(`Por favor completa tu combo (${totalComboSelected}/${product.minComboItems} seleccionados)`);
      return;
    }

    // 3. Calcular precio y metadatos de precios (para órdenes manuales sin comisión)
    let baseProductPrice = 0;
    let variantNameStr = '';

    if (product.isCombo) {
      // Para combos, el precio base es la suma de los precios de tienda de las variantes seleccionadas
      baseProductPrice = Object.entries(comboSelection).reduce((acc, [variantName, qty]) => {
        const variant = product.variants?.find(v => v.name === variantName);
        if (variant && qty > 0) {
          return acc + (getManualOrderStorePrice(variant) * qty);
        }
        return acc;
      }, 0);

      const selectedVariantsStr = formatComboVariantSelection(
        comboSelection,
        product.variants,
        product.countComboUnits
      );
      variantNameStr = `Combo: ${selectedVariantsStr}`;

    } else {
      // Para productos normales (con o sin variantes)
      baseProductPrice = selectedVariant
        ? getManualOrderStorePrice(selectedVariant)
        : getManualOrderStorePrice(product);

      if (selectedVariant) {
        variantNameStr = selectedVariant.name;
      }
    }

    // 4. Formatear opciones seleccionadas
    const optionsPrice = product.optionGroups
      ? Object.values(selectedOptions).reduce((sum, groupSelections) => {
          return sum + groupSelections.reduce((gSum, opt) => gSum + (opt.price || 0), 0);
        }, 0)
      : 0;

    const optionsList: string[] = [];
    if (product.optionGroups) {
      Object.entries(selectedOptions).forEach(([groupId, selections]) => {
        const group = product.optionGroups?.find(g => g.id === groupId);
        if (selections.length > 0) {
          const groupSelections = selections.map(s => {
            const priceStr = s.price > 0 ? ` (+$${s.price.toFixed(2)})` : '';
            return `${s.name}${priceStr}`;
          }).join(', ');
          optionsList.push(`${group?.name || 'Opción'}: ${groupSelections}`);
        }
      });
    }
    const optionsStr = optionsList.join(' | ');

    let finalVariantName = '';
    if (product.isCombo) {
      finalVariantName = variantNameStr;
    } else if (selectedVariant) {
      finalVariantName = optionsStr ? `${selectedVariant.name} (${optionsStr})` : selectedVariant.name;
    } else {
      finalVariantName = optionsStr;
    }

    // 5. Crear Item de la orden (precio de tienda, 0 comisión)
    const unitPrice = baseProductPrice + optionsPrice;
    const currentStore = allAccessibleStores.find(s => s.id === (product.businessId || effectiveBusinessId)) || effectiveBusiness;

    const resolvedIngredients = resolveItemIngredients({
      ...product,
      ingredients: undefined,
      variant: finalVariantName,
      isCombo: product.isCombo,
      comboSelection: product.isCombo ? comboSelection : undefined
    }, product);

    const newItem: OrderItem = {
      name: product.name,
      variant: finalVariantName,
      variantName: finalVariantName,
      productName: product.name,
      price: unitPrice,
      productId: product.id,
      quantity: product.isCombo ? 1 : customizingQuantity,
      image: product.image || '',
      originalBusinessId: product.originalBusinessId || product.businessId || currentStore?.id || effectiveBusinessId,
      originalBusinessName: product.originalBusinessName || currentStore?.name || effectiveBusiness?.name || '',
      originalBusinessImage: product.originalBusinessImage || currentStore?.image || null,
      basePrice: unitPrice,
      commission: 0,
      commissionType: 'no_commission',
      storeReceives: unitPrice,
      ingredients: resolvedIngredients || [],
      isCombo: Boolean(product.isCombo),
      comboSelection: product.isCombo ? comboSelection : undefined
    };

    setManualOrderData(prev => ({
      ...prev,
      selectedProducts: [...prev.selectedProducts, newItem]
    }));

    calculateTotal([...manualOrderData.selectedProducts, newItem]);
    
    displayToast(`✅ ${product.name} agregado`);

    // Resetear y cerrar modal
    setIsVariantModalOpen(false);
    setSelectedProductForVariants(null);
    setSelectedVariant(null);
    setComboSelection({});
    setSelectedOptions({});
    setCustomizingQuantity(1);
  };

  // Agregar variante directamente (cuando no tiene modificadores ni es combo)
  const addVariantToOrderDirectly = (product: Product, variant: ProductVariant) => {
    const storeProductPrice = getManualOrderStorePrice(variant);
    const finalVariantName = variant.name;
    const currentStore = allAccessibleStores.find(s => s.id === (product.businessId || effectiveBusinessId)) || effectiveBusiness;

    const newItem: OrderItem = {
      name: product.name,
      variant: finalVariantName,
      variantName: finalVariantName,
      productName: product.name,
      price: storeProductPrice,
      productId: product.id,
      quantity: customizingQuantity,
      image: product.image || '',
      originalBusinessId: product.originalBusinessId || product.businessId || currentStore?.id || effectiveBusinessId,
      originalBusinessName: product.originalBusinessName || currentStore?.name || effectiveBusiness?.name || '',
      originalBusinessImage: product.originalBusinessImage || currentStore?.image || null,
      basePrice: storeProductPrice,
      commission: 0,
      commissionType: 'no_commission',
      storeReceives: storeProductPrice,
      ingredients: variant.ingredients || product.ingredients || []
    };

    setManualOrderData(prev => ({
      ...prev,
      selectedProducts: [...prev.selectedProducts, newItem]
    }));

    calculateTotal([...manualOrderData.selectedProducts, newItem]);
    
    const addedProductLabel = variant.name && variant.name !== product.name
      ? `${product.name} - ${variant.name}`
      : product.name;
    displayToast(`✅ ${addedProductLabel} agregado`);

    // Resetear y cerrar modal
    setIsVariantModalOpen(false);
    setSelectedProductForVariants(null);
    setSelectedVariant(null);
    setIsMultiVariantMode(false);
    setSelectedVariantsMap({});
    setComboSelection({});
    setSelectedOptions({});
    setCustomizingQuantity(1);
  };

  // Iniciar temporizador de long-press para activar selección múltiple de variantes
  const handleVariantTouchStart = (variant: ProductVariant) => {
    isLongPressActiveRef.current = false;
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = setTimeout(() => {
      isLongPressActiveRef.current = true;
      setIsMultiVariantMode(true);
      setSelectedVariantsMap(prev => {
        const key = variant.id || variant.name;
        if (prev[key]) return prev;
        return {
          ...prev,
          [key]: { variant, quantity: 1 }
        };
      });
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(50);
      }
    }, 450);
  };

  const handleVariantTouchEnd = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  // Togglear selección de una variante en modo múltiple
  const toggleVariantMulti = (variant: ProductVariant) => {
    const key = variant.id || variant.name;
    setSelectedVariantsMap(prev => {
      const updated = { ...prev };
      if (updated[key]) {
        delete updated[key];
      } else {
        updated[key] = { variant, quantity: 1 };
      }
      return updated;
    });
  };

  // Actualizar cantidad de una variante seleccionada en modo múltiple
  const updateVariantMultiQuantity = (variantKey: string, newQty: number) => {
    if (newQty <= 0) {
      setSelectedVariantsMap(prev => {
        const updated = { ...prev };
        delete updated[variantKey];
        return updated;
      });
    } else {
      setSelectedVariantsMap(prev => {
        if (!prev[variantKey]) return prev;
        return {
          ...prev,
          [variantKey]: { ...prev[variantKey], quantity: newQty }
        };
      });
    }
  };

  // Agregar múltiples variantes a la orden a la vez
  const addMultipleVariantsToOrder = () => {
    if (!selectedProductForVariants) return;
    const product = selectedProductForVariants;
    const itemsToAdd = Object.values(selectedVariantsMap).filter(item => item.quantity > 0);

    if (itemsToAdd.length === 0) {
      alert('Por favor selecciona al menos una opción');
      return;
    }

    const currentStore = allAccessibleStores.find(s => s.id === (product.businessId || effectiveBusinessId)) || effectiveBusiness;

    // Opciones seleccionadas (si aplican)
    const optionsPrice = product.optionGroups
      ? Object.values(selectedOptions).reduce((sum, groupSelections) => {
          return sum + groupSelections.reduce((gSum, opt) => gSum + (opt.price || 0), 0);
        }, 0)
      : 0;

    const optionsList: string[] = [];
    if (product.optionGroups) {
      Object.entries(selectedOptions).forEach(([groupId, selections]) => {
        const group = product.optionGroups?.find(g => g.id === groupId);
        if (group && selections.length > 0) {
          optionsList.push(`${group.name}: ${selections.map(s => s.name).join(', ')}`);
        }
      });
    }
    const optionsStr = optionsList.join(' | ');

    const newItems: OrderItem[] = itemsToAdd.map(({ variant, quantity }) => {
      const basePrice = getManualOrderStorePrice(variant);
      const finalPrice = basePrice + optionsPrice;
      const finalVariantName = optionsStr ? `${variant.name} (${optionsStr})` : variant.name;

      return {
        name: product.name,
        variant: finalVariantName,
        variantName: finalVariantName,
        productName: product.name,
        price: finalPrice,
        productId: product.id,
        quantity: quantity,
        image: product.image || '',
        originalBusinessId: product.originalBusinessId || product.businessId || currentStore?.id || effectiveBusinessId,
        originalBusinessName: product.originalBusinessName || currentStore?.name || effectiveBusiness?.name || '',
        originalBusinessImage: product.originalBusinessImage || currentStore?.image || null,
        basePrice: finalPrice,
        commission: 0,
        commissionType: 'no_commission',
        storeReceives: finalPrice,
        ingredients: variant.ingredients || product.ingredients || []
      };
    });

    setManualOrderData(prev => ({
      ...prev,
      selectedProducts: [...prev.selectedProducts, ...newItems]
    }));

    calculateTotal([...manualOrderData.selectedProducts, ...newItems]);

    const totalQty = newItems.reduce((sum, item) => sum + item.quantity, 0);
    displayToast(`✅ ${totalQty} productos agregados al pedido`);

    // Resetear y cerrar modal
    setIsVariantModalOpen(false);
    setSelectedProductForVariants(null);
    setSelectedVariant(null);
    setIsMultiVariantMode(false);
    setSelectedVariantsMap({});
    setComboSelection({});
    setSelectedOptions({});
    setCustomizingQuantity(1);
  };

  // Agregar producto a la orden
  const addProductToOrder = (product: Product, variant?: ProductVariant) => {
    const item = variant || product
    const storeProductPrice = getManualOrderStorePrice(item)
    const currentStore = allAccessibleStores.find(s => s.id === (product.businessId || effectiveBusinessId)) || effectiveBusiness

    const newItem: OrderItem = {
      name: product.name,                    // Nombre base del producto
      variant: variant?.name || '',          // Nombre de la variante
      variantName: variant?.name || '',      // Nombre de la variante
      productName: product.name,             // Nombre base
      price: storeProductPrice,
      productId: product.id,
      quantity: 1,
      image: product.image || '',
      originalBusinessId: product.originalBusinessId || product.businessId || currentStore?.id || effectiveBusinessId,
      originalBusinessName: product.originalBusinessName || currentStore?.name || effectiveBusiness?.name || '',
      originalBusinessImage: product.originalBusinessImage || currentStore?.image || null,
      basePrice: storeProductPrice,
      commission: 0,
      commissionType: 'no_commission',
      storeReceives: storeProductPrice,
      ingredients: variant?.ingredients || product.ingredients || []
    }

    setManualOrderData(prev => ({
      ...prev,
      selectedProducts: [...prev.selectedProducts, newItem]
    }))

    calculateTotal([...manualOrderData.selectedProducts, newItem])
    const addedProductLabel = variant?.name && variant.name !== product.name
      ? `${product.name} - ${variant.name}`
      : product.name
    displayToast(`✅ ${addedProductLabel} agregado`)
  }

  // Agregar producto personalizado a la orden
  const addCustomProductToOrder = async () => {
    if (!customProductData.name.trim() || !customProductData.price.trim()) {
      alert('Por favor completa todos los campos del producto personalizado')
      return
    }

    const storePrice = parseFloat(customProductData.price)
    if (isNaN(storePrice) || storePrice <= 0) {
      alert('Por favor ingresa un precio válido')
      return
    }

    setIsSavingCustomProduct(true)
    let createdCatalogProductId: string | undefined = undefined

    try {
      if (customProductData.saveToCatalog) {
        const targetBusinessId = effectiveBusinessId || business?.id
        const targetUsername = effectiveBusiness?.username || business?.username
        if (targetBusinessId) {
          const productData = {
            name: customProductData.name.trim(),
            description: '',
            price: storePrice,
            basePrice: storePrice,
            commission: 0,
            commissionType: 'no_commission',
            category: '',
            isAvailable: true,
            businessId: targetBusinessId,
            businessName: effectiveBusiness?.name || business?.name || '',
            updatedAt: new Date()
          }
          createdCatalogProductId = await createProduct(productData as any, targetUsername)
        }
      }

      const customItem: OrderItem = {
        name: customProductData.name.trim(),
        price: storePrice,
        productId: createdCatalogProductId || `custom_${Date.now()}`,
        quantity: 1,
        variant: '',
        variantName: '',
        productName: customProductData.name.trim(),
        basePrice: storePrice,
        commission: 0,
        commissionType: 'no_commission',
        storeReceives: storePrice,
        originalBusinessId: effectiveBusinessId || business?.id,
        originalBusinessName: effectiveBusiness?.name || business?.name || ''
      }

      setManualOrderData(prev => ({
        ...prev,
        selectedProducts: [...prev.selectedProducts, customItem]
      }))

      calculateTotal([...manualOrderData.selectedProducts, customItem])

      const savedName = customProductData.name.trim()
      const wasSavedToCatalog = customProductData.saveToCatalog

      // Limpiar y cerrar el modal
      setCustomProductData({ name: '', price: '', saveToCatalog: false })
      setProductSearchQuery('')
      setShowCustomProductModal(false)
      displayToast(`✅ ${savedName} agregado${wasSavedToCatalog ? ' y guardado en catálogo' : ''}`)
    } catch (err) {
      console.error('Error al agregar/guardar producto personalizado:', err)
      alert('Ocurrió un error al procesar el producto personalizado')
    } finally {
      setIsSavingCustomProduct(false)
    }
  }

  // Actualizar cantidad de producto
  const updateProductQuantity = (index: number, quantity: number) => {
    if (quantity <= 0) {
      removeProduct(index)
      return
    }

    const updatedProducts = [...manualOrderData.selectedProducts]
    updatedProducts[index].quantity = quantity

    setManualOrderData(prev => ({
      ...prev,
      selectedProducts: updatedProducts
    }))

    calculateTotal(updatedProducts)
  }

  // Remover producto
  const removeProduct = (index: number) => {
    const updatedProducts = manualOrderData.selectedProducts.filter((_, i) => i !== index)
    setManualOrderData(prev => ({
      ...prev,
      selectedProducts: updatedProducts
    }))

    calculateTotal(updatedProducts)
  }

  // Guardar costo de envío editado manualmente
  const handleSaveDeliveryCost = () => {
    const normalized = tempDeliveryCost.replace(/,/g, '.')
    const val = parseFloat(normalized)
    if (isNaN(val) || val < 0) {
      alert('Por favor ingrese un valor de envío válido (mayor o igual a 0)')
      return
    }
    setManualOrderData(prev => ({
      ...prev,
      customDeliveryCost: val
    }))
    calculateTotal(manualOrderData.selectedProducts, val)
    setIsEditingDeliveryCost(false)
  }

  // Handlers para el uso de saldo de cliente
  const handleToggleCredits = (checked: boolean) => {
    const subtotal = manualOrderData.selectedProducts.reduce((sum, item) => sum + (item.price * item.quantity), 0)
    const customCost = manualOrderData.customDeliveryCost
    const deliveryCost = manualOrderData.deliveryType === 'delivery'
      ? (customCost !== null && customCost !== undefined
          ? customCost
          : (manualOrderData.selectedLocation?.latlong ? parseFloat(manualOrderData.selectedLocation?.tarifa || '0') : 1.25))
      : 0
    const totalBeforeCredits = subtotal + deliveryCost
    const maxPossible = Math.min(effectiveAvailableCredits, totalBeforeCredits)
    const roundedMax = Math.round(maxPossible * 100) / 100

    setUseCredits(checked)
    setCreditsAmount(checked ? roundedMax : 0)
    setCreditInputStr(checked ? roundedMax.toString() : '')
    calculateTotal(manualOrderData.selectedProducts, undefined, checked, checked ? roundedMax : 0)
  }

  const handleUseAllCredits = () => {
    const subtotal = manualOrderData.selectedProducts.reduce((sum, item) => sum + (item.price * item.quantity), 0)
    const customCost = manualOrderData.customDeliveryCost
    const deliveryCost = manualOrderData.deliveryType === 'delivery'
      ? (customCost !== null && customCost !== undefined
          ? customCost
          : (manualOrderData.selectedLocation?.latlong ? parseFloat(manualOrderData.selectedLocation?.tarifa || '0') : 1.25))
      : 0
    const totalBeforeCredits = subtotal + deliveryCost
    const maxPossible = Math.min(effectiveAvailableCredits, totalBeforeCredits)
    const roundedMax = Math.round(maxPossible * 100) / 100

    setUseCredits(true)
    setCreditsAmount(roundedMax)
    setCreditInputStr(roundedMax.toString())
    calculateTotal(manualOrderData.selectedProducts, undefined, true, roundedMax)
  }

  const handleCreditsInputChange = (raw: string) => {
    const normalized = raw.replace(/,/g, '.')
    if (normalized === '' || /^\d*\.?\d{0,2}$/.test(normalized)) {
      setCreditInputStr(normalized)
      const parsed = parseFloat(normalized)
      const subtotal = manualOrderData.selectedProducts.reduce((sum, item) => sum + (item.price * item.quantity), 0)
      const customCost = manualOrderData.customDeliveryCost
      const deliveryCost = manualOrderData.deliveryType === 'delivery'
        ? (customCost !== null && customCost !== undefined
            ? customCost
            : (manualOrderData.selectedLocation?.latlong ? parseFloat(manualOrderData.selectedLocation?.tarifa || '0') : 1.25))
        : 0
      const totalBeforeCredits = subtotal + deliveryCost
      const maxAllowed = Math.min(effectiveAvailableCredits, totalBeforeCredits)

      if (!isNaN(parsed) && parsed > 0) {
        const amount = Math.min(parsed, maxAllowed)
        setUseCredits(true)
        setCreditsAmount(amount)
        calculateTotal(manualOrderData.selectedProducts, undefined, true, amount)
      } else {
        setUseCredits(true)
        setCreditsAmount(0)
        calculateTotal(manualOrderData.selectedProducts, undefined, true, 0)
      }
    }
  }

  // Calcular total
  const calculateTotal = (
    products: OrderItem[],
    overrideCustomDeliveryCost?: number | null,
    overrideUseCredits?: boolean,
    overrideCreditsAmount?: number
  ) => {
    const subtotal = products.reduce((sum, item) => sum + (item.price * item.quantity), 0)
    const customCost = overrideCustomDeliveryCost !== undefined
      ? overrideCustomDeliveryCost
      : manualOrderData.customDeliveryCost

    const deliveryCost = manualOrderData.deliveryType === 'delivery'
      ? (customCost !== null && customCost !== undefined
          ? customCost
          : (manualOrderData.selectedLocation?.latlong ? parseFloat(manualOrderData.selectedLocation?.tarifa || '0') : 1.25))
      : 0

    const totalBeforeCredits = subtotal + deliveryCost
    const activeUseCredits = overrideUseCredits !== undefined ? overrideUseCredits : useCredits
    const activeCreditsAmount = overrideCreditsAmount !== undefined ? overrideCreditsAmount : creditsAmount

    const creditToApply = activeUseCredits ? Math.min(activeCreditsAmount || 0, effectiveAvailableCredits, totalBeforeCredits) : 0
    const total = Math.max(0, totalBeforeCredits - creditToApply)

    setManualOrderData(prev => ({
      ...prev,
      total: total,
      // Si es pago mixto y algún valor está en 0, distribuir automáticamente
      ...(prev.paymentMethod === 'mixed' && (prev.cashAmount === 0 && prev.transferAmount === 0) && {
        cashAmount: total / 2,
        transferAmount: total / 2
      })
    }))
  }

  // Crear o actualizar orden
  const handleSubmitOrder = async () => {
    if (!effectiveBusinessId) {
      alert('No hay negocio seleccionado')
      return
    }

    // Nota: permitimos crear la orden aún si faltan datos (cliente, productos, tipo de entrega, programación).
    // Solo validamos el pago mixto si el usuario lo ha seleccionado para evitar inconsistencias.
    if (manualOrderData.paymentMethod === 'mixed') {
      const totalMixed = (manualOrderData.cashAmount || 0) + (manualOrderData.transferAmount || 0);
      if (Math.abs(totalMixed - manualOrderData.total) >= 0.01) {
        alert('La suma de efectivo y transferencia debe ser igual al total del pedido')
        return
      }
    }

    setCreatingOrder(true)
    try {
      const finalStatus = computedStatus;
      let notaImageUrl = manualOrderData.notaImageUrl || ''

      if (notaImageFile) {
        const timestamp = Date.now()
        const optimizedBlob = await optimizeImage(notaImageFile, 576, 0.75, 'image/jpeg')
        const safeName = (notaImageFile.name || 'nota').split('.')[0].replace(/[^a-zA-Z0-9_-]/g, '_')
        const optimizedFile = new File(
          [optimizedBlob],
          `${timestamp}_${safeName}.jpg`,
          { type: optimizedBlob.type || 'image/jpeg' }
        )

        const storageRef = ref(storage, `order-notes/${effectiveBusinessId}/${optimizedFile.name}`)
        await uploadBytes(storageRef, optimizedFile)
        notaImageUrl = await getDownloadURL(storageRef)
      }

      const now = new Date();
      const firestoreTimestamp = {
        seconds: Math.floor(now.getTime() / 1000),
        nanoseconds: 0
      };

      const businessSnapshotData = effectiveBusiness ? {
        id: effectiveBusiness.id,
        name: effectiveBusiness.name,
        phone: effectiveBusiness.phone,
        logo: effectiveBusiness.image || '',
        username: effectiveBusiness.username || '',
        latlong: effectiveBusiness.pickupSettings?.latlong || (effectiveBusiness.mapLocation ? `${effectiveBusiness.mapLocation.lat},${effectiveBusiness.mapLocation.lng}` : ''),
        references: effectiveBusiness.pickupSettings?.references || '',
        storePhotoUrl: effectiveBusiness.pickupSettings?.storePhotoUrl || effectiveBusiness.locationImage || '',
        ...(effectiveBusiness.pickupSettings ? {
          pickupSettings: {
            enabled: !!effectiveBusiness.pickupSettings.enabled,
            latlong: effectiveBusiness.pickupSettings.latlong || '',
            references: effectiveBusiness.pickupSettings.references || '',
            restrictToPrevious: !!effectiveBusiness.pickupSettings.restrictToPrevious,
            storePhotoUrl: effectiveBusiness.pickupSettings.storePhotoUrl || ''
          }
        } : {})
      } : null;

      let orderData: any = {
        businessId: effectiveBusinessId,
        businessSnapshot: businessSnapshotData,
        items: manualOrderData.selectedProducts.map(item => {
          const storePrice = (typeof item.basePrice === 'number' && !isNaN(item.basePrice))
            ? item.basePrice
            : (typeof item.price === 'number' ? item.price : 0);
          return {
            productId: item.productId,
            name: item.name,
            productName: item.productName || item.name,
            price: storePrice,
            quantity: item.quantity,
            variant: item.variant,
            variantName: item.variantName || item.variant || '',
            image: item.image || '',
            originalBusinessId: item.originalBusinessId || null,
            originalBusinessName: item.originalBusinessName || null,
            originalBusinessImage: item.originalBusinessImage || null,
            basePrice: storePrice,
            commission: 0,
            commissionType: 'no_commission',
            storeReceives: storePrice,
            ingredients: (Array.isArray(item.ingredients) && item.ingredients.length > 0) ? item.ingredients : [],
            isCombo: Boolean(item.isCombo),
            ...(item.comboSelection ? { comboSelection: item.comboSelection } : {})
          };
        }),
        customer: {
          name: manualOrderData.customerName,
          phone: manualOrderData.customerPhone,
          ...(manualOrderData.customerId ? { id: manualOrderData.customerId } : {}),
          ...(manualOrderData.customerTelegramChatId ? { telegramChatId: manualOrderData.customerTelegramChatId } : {})
        },
        delivery: {
          ...editOrder?.delivery,
          type: manualOrderData.deliveryType,
          ...(manualOrderData.deliveryType === 'delivery' ? {
            latlong: manualOrderData.selectedLocation?.latlong || '',
            references: manualOrderData.selectedLocation?.referencia || '',
            sector: manualOrderData.selectedLocation?.sector || '',
            tarifa: String(manualOrderData.customDeliveryCost !== null && manualOrderData.customDeliveryCost !== undefined
              ? manualOrderData.customDeliveryCost
              : (manualOrderData.selectedLocation?.tarifa || '0')),
            photo: manualOrderData.selectedLocation?.photo || '', // AÑADIDO: Guardar la foto de ubicación
            deliveryCost: manualOrderData.customDeliveryCost !== null && manualOrderData.customDeliveryCost !== undefined
              ? manualOrderData.customDeliveryCost
              : parseFloat(manualOrderData.selectedLocation?.tarifa || '0'),
            selectedLocation: manualOrderData.selectedLocation ? {
              id: manualOrderData.selectedLocation.id || '',
              id_cliente: manualOrderData.selectedLocation.id_cliente || '',
              latlong: manualOrderData.selectedLocation.latlong || '',
              referencia: manualOrderData.selectedLocation.referencia || '',
              sector: manualOrderData.selectedLocation.sector || '',
              tarifa: String(manualOrderData.customDeliveryCost !== null && manualOrderData.customDeliveryCost !== undefined
                ? manualOrderData.customDeliveryCost
                : (manualOrderData.selectedLocation.tarifa || '0')),
              photo: manualOrderData.selectedLocation.photo || ''
            } : null,
            assignedDelivery: manualOrderData.selectedDelivery?.id || null,
            assignedDeliveryData: manualOrderData.selectedDelivery ? {
              id: manualOrderData.selectedDelivery.id,
              nombres: manualOrderData.selectedDelivery.nombres,
              celular: manualOrderData.selectedDelivery.celular || '',
              fotoUrl: manualOrderData.selectedDelivery.fotoUrl || '',
              email: manualOrderData.selectedDelivery.email || ''
            } : null
          } : {
            latlong: '',
            references: '',
            sector: '',
            tarifa: '0',
            photo: '',
            deliveryCost: 0,
            selectedLocation: null,
            assignedDelivery: null,
            assignedDeliveryData: null,
            acceptanceStatus: null
          })
        },
        timing: (() => {
          // Si estamos editando una orden existente normal (no de checkout) y es inmediata, preservar timing original normalizado
          if (
            mode === 'edit' &&
            !editOrder?._isFromCheckout &&
            !editOrder?.id?.startsWith('checkout-') &&
            editOrder?.timing?.type === 'immediate' &&
            manualOrderData.timingType === 'immediate' &&
            editOrder.timing.scheduledDate &&
            editOrder.timing.scheduledTime
          ) {
            const preserved = buildCanonicalOrderTimingDates({
              type: 'immediate',
              scheduledDate: editOrder.timing.scheduledDate,
              scheduledTime: editOrder.timing.scheduledTime,
              now,
            })
            return {
              type: preserved.type,
              scheduledDate: Timestamp.fromDate(preserved.scheduledDate),
              scheduledTime: preserved.scheduledTime,
            }
          }

          // Para pedidos programados (contrato canónico Ecuador UTC-5, Timestamp nativo, HH:mm 24h)
          if (manualOrderData.timingType === 'scheduled') {
            const canonical = buildCanonicalOrderTimingDates({
              type: 'scheduled',
              scheduledDate: manualOrderData.scheduledDate,
              scheduledTime: manualOrderData.scheduledTime,
              now,
            })
            return {
              type: canonical.type,
              scheduledDate: Timestamp.fromDate(canonical.scheduledDate),
              scheduledTime: canonical.scheduledTime,
            }
          }

          // Para NUEVOS pedidos inmediatos o desde checkout:
          // - Delivery: Tiempo de preparación + tiempo de envío (15 min)
          // - Retiro en local: Solo tiempo de preparación
          const estimatedMinutes = getImmediateEstimatedMinutes(effectiveBusiness, manualOrderData.deliveryType)
          const canonical = buildCanonicalOrderTimingDates({
            type: 'immediate',
            estimatedMinutes,
            now,
          })

          return {
            type: canonical.type,
            scheduledDate: Timestamp.fromDate(canonical.scheduledDate),
            scheduledTime: canonical.scheduledTime,
          }
        })(),
        payment: (() => {
          const existingPayment = mode === 'edit' && editOrder?.payment ? editOrder.payment : {}
          const resolvedReceiptImageUrl = manualOrderData.receiptImageUrl || existingPayment?.receiptImageUrl || ''
          const isTransferOrMixed = manualOrderData.paymentMethod === 'transfer' || manualOrderData.paymentMethod === 'mixed'
          const normalizedSelectedBank = normalizeBankName(manualOrderData.selectedBank)

          let resolvedBankAccount: any = undefined
          if (isTransferOrMixed && normalizedSelectedBank && effectiveBusiness?.bankAccounts) {
            const matchedBank = effectiveBusiness.bankAccounts.find(
              b => normalizeBankName(b.bankName) === normalizedSelectedBank || b.accountNumber === manualOrderData.selectedBank
            )
            if (matchedBank) resolvedBankAccount = matchedBank
          }
          if (
            !resolvedBankAccount &&
            manualOrderData.paymentMethod === 'transfer' &&
            effectiveBusiness?.bankAccount &&
            (!normalizedSelectedBank || normalizeBankName(effectiveBusiness.bankAccount.bankName) === normalizedSelectedBank)
          ) {
            resolvedBankAccount = effectiveBusiness.bankAccount
          }
          if (
            !resolvedBankAccount &&
            isTransferOrMixed &&
            existingPayment?.bankAccount &&
            (!normalizedSelectedBank || normalizeBankName(existingPayment.bankAccount.bankName) === normalizedSelectedBank)
          ) {
            resolvedBankAccount = existingPayment.bankAccount
          }

          return {
            ...existingPayment,
            method: manualOrderData.paymentMethod,
            paymentStatus: manualOrderData.paymentStatus,
            selectedBank: isTransferOrMixed ? normalizedSelectedBank : '',
            ...(resolvedReceiptImageUrl ? { receiptImageUrl: resolvedReceiptImageUrl } : {}),
            ...(manualOrderData.aiValidation ? { aiValidation: manualOrderData.aiValidation } : existingPayment?.aiValidation ? { aiValidation: existingPayment.aiValidation } : {}),
            ...(resolvedBankAccount ? { bankAccount: resolvedBankAccount } : {}),
            ...(manualOrderData.paymentMethod === 'mixed' && {
              cashAmount: manualOrderData.cashAmount || 0,
              transferAmount: manualOrderData.transferAmount || 0
            })
          }
        })(),
        subtotal: manualOrderData.selectedProducts.reduce((sum, item) => sum + (item.price * item.quantity), 0),
        total: manualOrderData.total,
        creditUsed: (() => {
          const sub = manualOrderData.selectedProducts.reduce((sum, item) => sum + (item.price * item.quantity), 0)
          const customCost = manualOrderData.customDeliveryCost
          const del = manualOrderData.deliveryType === 'delivery'
            ? (customCost !== null && customCost !== undefined
                ? customCost
                : (manualOrderData.selectedLocation?.latlong ? parseFloat(manualOrderData.selectedLocation?.tarifa || '0') : 1.25))
            : 0
          return useCredits ? Math.min(creditsAmount || 0, effectiveAvailableCredits, sub + del) : 0
        })(),
        status: finalStatus as any,
        createdByAdmin: true,
        paymentCollector: 'store',
        createdAt: new Date(),
        updatedAt: new Date(),
        notas: manualOrderData.notas,
        notaImageUrl,
        recipient: manualOrderData.recipientType && (manualOrderData.recipientName?.trim() || manualOrderData.recipientPhone?.trim())
          ? {
              type: manualOrderData.recipientType,
              name: manualOrderData.recipientName?.trim() || 'Destinatario',
              ...(manualOrderData.recipientPhone?.trim() ? { phone: manualOrderData.recipientPhone.trim() } : {})
            }
          : null
      }

      // Soportar órdenes multi-tienda
      const distinctBusinessIds = Array.from(
        new Set(orderData.items.map((i: any) => i.originalBusinessId || effectiveBusinessId).filter(Boolean))
      ) as string[]
      orderData.businessIds = distinctBusinessIds
      if (distinctBusinessIds.length > 1) {
        orderData.isMultiStore = true
      }

      // Log para debugging
      console.log('[ManualOrder] Order data being created:', {
        hasDelivery: !!orderData.delivery,
        deliveryType: orderData.delivery?.type,
        deliveryPhoto: orderData.delivery?.photo,
        selectedLocationPhoto: manualOrderData.selectedLocation?.photo,
        fullDeliveryObject: orderData.delivery,
        isMultiStore: orderData.isMultiStore,
        businessIds: orderData.businessIds
      });

      // Detectar si es un checkout (por la bandera _isFromCheckout o el ID que empieza con 'checkout-')
      const isFromCheckout = editOrder?._isFromCheckout || editOrder?.id?.startsWith('checkout-');

      logDebug('manual_order', isFromCheckout ? 'Procesando guardado de orden desde Checkout' : 'Creando orden manual', {
        mode,
        isFromCheckout,
        checkoutSessionId: editOrder?.checkoutSessionId,
        customer: orderData.customer,
        customerName: orderData.customer?.name,
        customerPhone: orderData.customer?.phone,
        timingType: orderData.timing?.type,
        scheduledDate: orderData.timing?.scheduledDate,
        scheduledTime: orderData.timing?.scheduledTime,
        inputTimingType: manualOrderData.timingType,
        inputScheduledDate: manualOrderData.scheduledDate,
        inputScheduledTime: manualOrderData.scheduledTime,
        total: orderData.total
      }, {
        businessId: effectiveBusinessId,
        businessName: effectiveBusiness?.name,
        customerName: orderData.customer?.name,
        customerPhone: orderData.customer?.phone,
        level: 'info'
      })

      // Capturar TODAS las variables del closure en consts locales ANTES del cierre.
      // Esto evita que handleReset() o el desmontaje del componente invalide los datos.
      const capturedCustomerId = manualOrderData.customerId
      const capturedCustomerPhone = manualOrderData.customerPhone
      const capturedEditingClientId = editingClient?.id
      const capturedEditingClientCelular = editingClient?.celular
      const capturedEditOrderId = editOrder?.id
      const capturedEditOrderCheckoutSessionId = editOrder?.checkoutSessionId
      const capturedMode = mode
      const capturedEditOrder = editOrder ? { ...editOrder } : null

      // Generar un ID temporal para la orden optimista
      const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

      // Construir la orden optimista para visualización inmediata en el dashboard
      if (capturedMode !== 'edit' || isFromCheckout) {
        const optimisticOrder = {
          ...orderData,
          id: tempId,
          createdAt: now,
          _isOptimistic: true // Marcador para que el dashboard pueda identificarla
        }
        onOrderCreated(optimisticOrder)
      }

      // ENFOQUE OPTIMISTA: Cerramos y reseteamos de inmediato
      onClose();
      handleReset();

      // El guardado se ejecuta en segundo plano, almacenado en ref global
      // para que NO se pierda al desmontar el componente.
      backgroundSavePromiseRef.current = (async () => {
        try {
          if (capturedMode === 'edit' && capturedEditOrderId && !isFromCheckout) {
            const localUpdatePayload: any = {
              businessId: effectiveBusinessId,
              businessIds: orderData.businessIds,
              ...(orderData.businessSnapshot ? { businessSnapshot: orderData.businessSnapshot } : {}),
              ...(orderData.isMultiStore ? { isMultiStore: true } : {}),
              items: orderData.items,
              customer: orderData.customer,
              delivery: orderData.delivery,
              timing: orderData.timing,
              payment: orderData.payment,
              subtotal: orderData.subtotal,
              creditUsed: orderData.creditUsed,
              total: orderData.total,
              status: finalStatus,
              updatedAt: new Date(),
              notas: orderData.notas,
              notaImageUrl: orderData.notaImageUrl,
              recipient: orderData.recipient ?? null
            }
            // Actualizar subcampos de payment con notación de puntos en Firestore para nunca
            // sobrescribir ni borrar payment.receiptImageUrl u otros campos adjuntados por el cliente
            const { payment: paymentObj, ...restPayload } = localUpdatePayload
            const firestoreUpdatePayload: any = {
              ...restPayload,
              'payment.method': paymentObj.method,
              'payment.paymentStatus': paymentObj.paymentStatus,
              'payment.selectedBank': paymentObj.selectedBank || '',
              ...(paymentObj.bankAccount ? { 'payment.bankAccount': paymentObj.bankAccount } : {}),
              ...(paymentObj.receiptImageUrl ? { 'payment.receiptImageUrl': paymentObj.receiptImageUrl } : {}),
              ...(paymentObj.method === 'mixed' ? {
                'payment.cashAmount': paymentObj.cashAmount || 0,
                'payment.transferAmount': paymentObj.transferAmount || 0
              } : {})
            }
            await updateOrder(capturedEditOrderId, firestoreUpdatePayload)
            onOrderUpdated && onOrderUpdated({
              ...capturedEditOrder,
              ...localUpdatePayload,
              id: capturedEditOrderId
            })
            logDebug('manual_order', 'Orden actualizada con éxito', {
              orderId: capturedEditOrderId,
              customerName: orderData.customer?.name,
              customerPhone: orderData.customer?.phone,
              timing: localUpdatePayload.timing
            }, { businessId: effectiveBusinessId, customerName: orderData.customer?.name, customerPhone: orderData.customer?.phone, level: 'info' })
          } else {
            const orderId = await createOrder(orderData as any)
            logDebug('manual_order', 'Orden creada exitosamente', {
              orderId,
              isFromCheckout,
              checkoutSessionId: capturedEditOrderCheckoutSessionId,
              customerName: orderData.customer?.name,
              customerPhone: orderData.customer?.phone,
              timing: orderData.timing
            }, { businessId: effectiveBusinessId, orderId, customerName: orderData.customer?.name, customerPhone: orderData.customer?.phone, level: 'info' })

            // Descontar saldo/créditos de billetera si se usaron (persistente en cola)
            const creditToDeduct = (orderData as any).creditUsed || 0
            if (creditToDeduct > 0) {
              const identifiers = [
                capturedCustomerId,
                capturedCustomerPhone,
                capturedEditingClientId,
                capturedEditingClientCelular
              ].filter(Boolean) as string[]
              if (identifiers.length > 0) {
                getOfflineQueue().enqueueTask('deductCredits', {
                  identifiers,
                  businessId: effectiveBusinessId || '',
                  creditToDeduct,
                  orderId
                }, `credit_${orderId}`)
              }
            }

            // Si viene de un checkout, marcarlo como completado (persistente en cola)
            if (isFromCheckout && capturedEditOrderCheckoutSessionId) {
              getOfflineQueue().enqueueTask('completeCheckout', {
                checkoutSessionId: capturedEditOrderCheckoutSessionId,
                orderId
              }, `checkout_${capturedEditOrderCheckoutSessionId}`)
            }

            console.log('[ManualOrder] Orden creada con éxito en segundo plano, id:', orderId);

            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('optimistic-order-saved', {
                detail: { tempId, realOrderId: orderId }
              }))
            }
          }
        } catch (error) {
          console.error('Error guardando la orden en segundo plano:', error)
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('optimistic-order-failed', {
              detail: { tempId, error }
            }))
          }
        } finally {
          backgroundSavePromiseRef.current = null
        }
      })();
      setCreatingOrder(false)
    } catch (error) {
      console.error('Error al preparar los datos de la orden:', error)
      alert('Error al procesar la orden. Por favor revisa los datos.')
      setCreatingOrder(false)
    }
  }

  // Reset del formulario
  const handleReset = () => {
    setManualOrderData({
      customerId: '',
      customerPhone: '',
      customerName: '',
      selectedProducts: [],
      deliveryType: '',
      selectedLocation: null,
      customerLocations: [],
      timingType: 'immediate',
      scheduledDate: '',
      scheduledTime: '',
      paymentMethod: '',
      selectedBank: '',
      paymentStatus: 'pending',
      cashAmount: 0,
      transferAmount: 0,
      total: 0,
      selectedDelivery: null,
      orderStatus: 'borrador',
      notas: '',
      notaImageUrl: '',
      receiptImageUrl: '',
      customDeliveryCost: null,
    recipientType: '',
    recipientName: '',
    recipientPhone: ''
    })
    setNotaImageFile(null)
    setNotaImagePreview('')
    setClientFound(false)
    setShowCreateClient(false)
    setTableNumber(0)
    setIsEditingDeliveryCost(false)
    setTempDeliveryCost('')
    setUseCredits(false)
    setCreditsAmount(0)
    setCreditInputStr('')
    setUserCredits({ available: 0, referral: 0, manual: 0 })
  }

  const handleCancel = () => {
    handleReset()
    onClose()
  }

  // Determinar si la información requerida está completa
  const isInfoComplete = useMemo(() => {
    const isTable = manualOrderData.customerName.trim().startsWith('Mesa ')
    const hasCustomer = isTable
      ? manualOrderData.customerName.trim() !== ''
      : (manualOrderData.customerName.trim() !== '' && manualOrderData.customerPhone.trim() !== '')

    const hasProducts = manualOrderData.selectedProducts.length > 0

    const hasDelivery = manualOrderData.deliveryType !== '' && (
      manualOrderData.deliveryType === 'pickup' ||
      (manualOrderData.deliveryType === 'delivery' && Boolean(manualOrderData.selectedLocation))
    )

    const hasTiming = manualOrderData.timingType === 'immediate' || (
      manualOrderData.scheduledDate.trim() !== '' && manualOrderData.scheduledTime.trim() !== ''
    )

    const hasPayment = manualOrderData.paymentMethod !== '' && (
      manualOrderData.paymentMethod !== 'mixed' ||
      Math.abs(((manualOrderData.cashAmount || 0) + (manualOrderData.transferAmount || 0)) - manualOrderData.total) < 0.01
    )

    return (
      hasCustomer &&
      hasProducts &&
      hasDelivery &&
      hasTiming &&
      hasPayment
    );
  }, [
    manualOrderData.customerName,
    manualOrderData.customerPhone,
    manualOrderData.selectedProducts,
    manualOrderData.deliveryType,
    manualOrderData.selectedLocation,
    manualOrderData.paymentMethod,
    manualOrderData.cashAmount,
    manualOrderData.transferAmount,
    manualOrderData.total,
    manualOrderData.timingType,
    manualOrderData.scheduledDate,
    manualOrderData.scheduledTime
  ]);

  // Estado calculado para mostrar en la UI y guardar
  const computedStatus = useMemo(() => {
    if (!isInfoComplete) return 'borrador';
    if (manualOrderData.orderStatus === 'borrador') return 'confirmed';
    return manualOrderData.orderStatus;
  }, [isInfoComplete, manualOrderData.orderStatus]);

  const isTomorrowSelected = useMemo(() => {
    if (!manualOrderData.scheduledDate) return false
    const tomorrow = new Date()
    tomorrow.setDate(tomorrow.getDate() + 1)
    const yyyy = tomorrow.getFullYear()
    const mm = String(tomorrow.getMonth() + 1).padStart(2, '0')
    const dd = String(tomorrow.getDate()).padStart(2, '0')
    const tomorrowStr = `${yyyy}-${mm}-${dd}`
    return manualOrderData.scheduledDate === tomorrowStr
  }, [manualOrderData.scheduledDate])

  if (!isOpen) return null

  return (
    <div 
      className="fixed inset-0 z-50 overflow-hidden"
      style={{ overscrollBehavior: 'contain', touchAction: 'pan-x pan-y' }}
    >
      <div className="absolute inset-0 bg-black bg-opacity-50" onClick={handleCancel}></div>

      <div 
        ref={sidebarRef}
        className="absolute right-0 top-0 h-full w-full max-w-lg bg-white shadow-xl flex flex-col"
        style={{ overscrollBehavior: 'contain', touchAction: 'pan-x pan-y' }}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b bg-white">
          <div className="flex items-center gap-3 min-w-0">
            <h2 className="text-base font-semibold text-gray-900 shrink-0">{mode === 'edit' ? 'Editar pedido' : 'Nuevo pedido'}</h2>
            {/* Selector de tienda/sucursal alternable (rotativo al clic) */}
            {showBusinessSelector && (
              <button
                type="button"
                onClick={handleCycleStore}
                title="Clic para cambiar a la siguiente tienda"
                className="group flex items-center gap-1.5 px-2.5 py-1 bg-gray-50 hover:bg-blue-50 active:bg-blue-100 border border-gray-200 hover:border-blue-200 rounded-full text-xs font-medium text-gray-700 hover:text-blue-700 transition-all max-w-[210px] shadow-sm"
              >
                <i className="bi bi-shop text-gray-500 group-hover:text-blue-600 shrink-0 transition-colors" style={{ fontSize: '11px' }}></i>
                <span className="truncate">
                  {(() => {
                    const active = allAccessibleStores.find(b => b.id === (business?.id || effectiveBusinessId))
                    if (!active) return 'Tienda'
                    return active.branchName ? `${active.name} (${active.branchName})` : active.name
                  })()}
                </span>
                {loadingBusinessProducts ? (
                  <span className="inline-block h-2.5 w-2.5 rounded-full border border-gray-300 border-t-gray-500 animate-spin shrink-0"></span>
                ) : (
                  <i className="bi bi-arrow-repeat text-gray-400 group-hover:text-blue-500 group-hover:rotate-180 transition-transform duration-300 shrink-0 text-xs"></i>
                )}
              </button>
            )}
          </div>
          <button
            onClick={handleCancel}
            className="p-1.5 hover:bg-gray-100 rounded-full transition-colors shrink-0"
          >
            <i className="bi bi-x-lg text-sm"></i>
          </button>
        </div>

        {/* Content */}
        <div 
          className="flex-1 overflow-y-auto p-4 pb-24"
          style={{ overscrollBehavior: 'contain' }}
        >

          {/* Búsqueda de cliente / Mesa */}
          <div className="mb-6">
            {(() => {
              const isTableSelected = manualOrderData.customerName.trim().startsWith('Mesa ')

              if (!clientFound || isTableSelected) {
                return (
                  <>
                    <div className="flex justify-between items-center mb-2">
                      <label className="block text-sm font-medium text-black">
                        Teléfono del cliente
                      </label>
                      {!showNameSearchModal && !isTableSelected && (
                        <button
                          type="button"
                          onClick={() => setShowNameSearchModal(true)}
                          className="text-xs text-blue-600 hover:text-blue-700 flex items-center bg-blue-50 px-2 py-1 rounded transition-colors"
                        >
                          <i className="bi bi-search me-1"></i>
                          Buscar por nombre
                        </button>
                      )}
                    </div>

                    {/* Expansión de búsqueda por nombre */}
                    {showNameSearchModal && !isTableSelected && (
                      <div className="mb-3 p-3 border border-blue-200 bg-blue-50 rounded-md relative z-20">
                        <div className="flex justify-between items-center mb-2">
                          <label className="text-sm font-medium text-blue-800">
                            Búsqueda por nombre
                          </label>
                          <button
                            onClick={() => {
                              setShowNameSearchModal(false)
                              setNameSearchTerm('')
                              setShowSearchResults(false)
                            }}
                            className="text-blue-500 hover:text-blue-700 p-1"
                            type="button"
                          >
                            <i className="bi bi-x-lg"></i>
                          </button>
                        </div>
                        <div className="relative">
                          <input
                            type="text"
                            value={nameSearchTerm}
                            onChange={(e) => handleNameSearchDebounced(e.target.value)}
                            placeholder="Escriba el nombre a buscar..."
                            className="w-full px-3 py-2 border border-blue-300 rounded-md focus:ring-blue-500 focus:border-blue-500 text-sm"
                            autoFocus
                          />
                          {searchingClient && nameSearchTerm && (
                            <div className="absolute right-3 top-2.5">
                              <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600"></div>
                            </div>
                          )}
                          {/* Dropdown de resultados de búsqueda por nombre */}
                          {showSearchResults && nameSearchTerm.length >= 2 && (
                            <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-gray-200 rounded-md shadow-lg max-h-64 overflow-y-auto">
                              {searchResults.length > 0 ? (
                                searchResults.map((client) => (
                                  <button
                                    key={client.id}
                                    onClick={() => {
                                      handleSelectClient(client)
                                      setShowNameSearchModal(false)
                                      setNameSearchTerm('')
                                    }}
                                    className="w-full text-left px-3 py-2 hover:bg-blue-50 border-b last:border-b-0 transition-colors flex flex-col"
                                    type="button"
                                  >
                                    <p className="font-medium text-gray-900 flex items-center gap-1.5">
                                      {client.nombres}
                                      {client.telegramChatId && (
                                        <i className="bi bi-patch-check-fill text-[#229ED9] text-xs shrink-0" title="Cliente con Telegram vinculado"></i>
                                      )}
                                      {client.notas && (
                                        <i className="bi bi-exclamation-circle-fill text-amber-500 animate-pulse" title={`Nota: ${client.notas}`}></i>
                                      )}
                                    </p>
                                    <p className="text-xs text-gray-500">{client.celular}</p>
                                  </button>
                                ))
                              ) : (
                                !searchingClient && (
                                  <div className="p-3 text-center text-sm text-gray-500">
                                    No se encontraron clientes
                                  </div>
                                )
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="flex items-center gap-2">
                      {/* Botón Mesa: a la izquierda del campo de celular */}
                      <button
                        type="button"
                        onClick={handleCycleTable}
                        title={isTableSelected ? `Cambiar a siguiente mesa (${manualOrderData.customerName})` : 'Asignar mesa'}
                        className={`h-10 px-3 rounded-md transition-all flex items-center justify-center border flex-shrink-0 ${
                          isTableSelected
                            ? 'bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white border-blue-600 shadow-sm'
                            : 'bg-gray-100 hover:bg-gray-200 active:bg-gray-300 text-gray-700 border-gray-200'
                        }`}
                      >
                        <svg className={`w-5 h-5 ${isTableSelected ? 'text-white' : 'text-gray-700'}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="4" y="8" width="16" height="3" rx="1" />
                          <path d="M6 11v7" />
                          <path d="M18 11v7" />
                          <path d="M9 8V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" />
                        </svg>
                      </button>

                      {isTableSelected ? (
                        /* Tarjeta de Mesa en la misma posición y tamaño exacto del campo de número */
                        <div className="flex-1 h-10 px-3 bg-blue-50 border border-blue-200 rounded-md flex items-center justify-between transition-all">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-bold text-blue-900">
                              {manualOrderData.customerName}
                            </span>
                            <span className="text-[11px] text-blue-600 font-medium hidden sm:inline">
                              Consumo en local
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setClientFound(false)
                              setTableNumber(0)
                              setManualOrderData(prev => ({
                                ...prev,
                                customerId: '',
                                customerPhone: '',
                                customerName: '',
                                customerNotes: '',
                                deliveryType: ''
                              }))
                            }}
                            className="p-1 text-blue-400 hover:text-blue-700 hover:bg-blue-100 rounded transition-colors flex items-center justify-center"
                            title="Quitar mesa"
                          >
                            <i className="bi bi-x-lg text-xs"></i>
                          </button>
                        </div>
                      ) : (
                        /* Campo de número de teléfono */
                        <div className="relative flex-1">
                          <input
                            type="tel"
                            value={manualOrderData.customerPhone}
                            onChange={(e) => {
                              const val = normalizePastedPhoneInput(e.target.value)
                              setManualOrderData(prev => ({ ...prev, customerPhone: val }))
                              handlePhoneSearchInstant(val)
                            }}
                            placeholder="Ej: 0912345678"
                            className="w-full h-10 px-3 py-2 pr-12 border border-gray-300 rounded-md focus:ring-blue-500 focus:border-blue-500 font-mono tracking-wide text-sm"
                            onPaste={(e) => {
                              e.preventDefault()
                              const text = e.clipboardData.getData('text') || ''
                              const normalizedPhone = normalizePastedPhoneInput(text)
                              
                              if (normalizedPhone) {
                                setManualOrderData(prev => ({ ...prev, customerPhone: normalizedPhone }))
                                handlePhoneSearchInstant(normalizedPhone, true)
                              }
                            }}
                          />
                          <div className="absolute right-0 top-0 h-full flex items-center pr-2 space-x-1">
                            <button
                              onClick={handlePasteFromClipboard}
                              className="p-1.5 text-sm text-gray-500 hover:text-gray-700 transition-colors flex-shrink-0"
                              type="button"
                              title="Pegar desde portapapeles"
                            >
                              <i className="bi bi-clipboard"></i>
                            </button>
                            {searchingClient && !showNameSearchModal && (
                              <div className="flex items-center justify-center w-6 h-6">
                                <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600"></div>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Campo de nombre del cliente - solo visible cuando no se encuentra */}
                    {!isTableSelected && showCreateClient && manualOrderData.customerPhone.length >= 9 && (
                      <div className="mt-3">
                        <input
                          type="text"
                          value={manualOrderData.customerName}
                          onChange={(e) => setManualOrderData(prev => ({ ...prev, customerName: e.target.value }))}
                          placeholder="Nombre del cliente"
                          className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-blue-500 focus:border-blue-500"
                        />
                      </div>
                    )}

                    {!isTableSelected && showCreateClient && manualOrderData.customerPhone.length >= 9 && (
                      <div className="mt-2 space-y-2">
                        {linkClientPanelMode === 'link_new' ? (
                          <LinkExistingClientPanel
                            newPhone={manualOrderData.customerPhone}
                            businessId={effectiveBusinessId}
                            activeOrderId={mode === 'edit' ? editOrder?.id : undefined}
                            mode="link_new"
                            onLinked={handleManualOrderPhoneLinked}
                            onCancel={() => setLinkClientPanelMode(null)}
                          />
                        ) : (
                          <div className="p-3 bg-yellow-50 border border-yellow-200 rounded-md space-y-2">
                            <p className="text-sm text-yellow-800">Cliente no encontrado. Llene el nombre para crearlo.</p>
                            <button
                              onClick={handleCreateClient}
                              disabled={creatingClient || !manualOrderData.customerName}
                              className="w-full bg-blue-600 text-white px-3 py-2 rounded-md text-sm hover:bg-blue-700 disabled:opacity-50"
                              type="button"
                            >
                              {creatingClient ? 'Creando...' : 'Crear Cliente'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setLinkClientPanelMode('link_new')}
                              className="w-full px-3 py-2 rounded-full border border-[#E8E1D3] bg-white hover:bg-[#F9F5E9] text-[#465945] text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                            >
                              <i className="bi bi-link-45deg text-sm"></i>
                              <span>¿Ya es cliente? Vincular este número</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )
              }

              /* Tarjeta de cliente normal registrado */
              return (
                <div className="mt-2 p-3 bg-gray-50 border border-gray-200 rounded-md transition-colors">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm text-gray-800 flex items-center gap-1.5">
                        <span className="font-medium">{manualOrderData.customerName}</span>
                        {Boolean(manualOrderData.customerTelegramChatId) && (
                          <i className="bi bi-patch-check-fill text-[#229ED9] text-xs shrink-0" title="Cliente con Telegram vinculado"></i>
                        )}
                        {manualOrderData.customerNotes && (
                          <i className="bi bi-exclamation-circle-fill text-amber-500 animate-pulse cursor-help" title={`Nota: ${manualOrderData.customerNotes}`}></i>
                        )}
                      </p>
                      <div className="flex items-center gap-2 flex-wrap mt-0.5">
                        {manualOrderData.customerPhone && (
                          <p className="text-xs text-gray-500 opacity-85 font-mono tracking-wide">
                            {manualOrderData.customerPhone}
                          </p>
                        )}
                        {userCredits.available > 0 && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            <i className="bi bi-wallet2"></i> Saldo: ${userCredits.available.toFixed(2)}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center space-x-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          handleViewClientInfo()
                        }}
                        className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors flex items-center justify-center"
                        title="Ver historial y datos"
                      >
                        <i className="bi bi-eye text-base"></i>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          setLinkClientPanelMode((prev) => (prev === 'merge_duplicate' ? null : 'merge_duplicate'))
                        }}
                        className="p-1.5 text-gray-400 hover:text-[#465945] hover:bg-[#F9F5E9] rounded-lg transition-colors flex items-center justify-center"
                        title="Vincular / fusionar con otro registro"
                      >
                        <i className="bi bi-link-45deg text-base"></i>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          handleEditClient()
                        }}
                        className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors flex items-center justify-center"
                        title="Editar cliente"
                      >
                        <i className="bi bi-pencil text-base"></i>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          setClientFound(false)
                          setShowCreateClient(false)
                          setLinkClientPanelMode(null)
                          setSelectedClientPhones([])
                          setTableNumber(0)
                          setManualOrderData(prev => ({
                            ...prev,
                            customerId: '',
                            customerPhone: '',
                            customerName: '',
                            customerNotes: '',
                            customerLocations: [],
                            selectedLocation: null
                          }))
                        }}
                        className="p-1.5 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors flex items-center justify-center"
                        title="Cambiar cliente"
                      >
                        <i className="bi bi-x-lg text-base"></i>
                      </button>
                    </div>
                  </div>
                  {selectedClientPhones.length > 1 && (
                    <div className="flex flex-wrap gap-1.5 mt-2 pt-2 border-t border-gray-200">
                      {selectedClientPhones.map((num) => {
                        const isActivePhone = normalizePhone(manualOrderData.customerPhone) === normalizePhone(num)
                        return (
                          <button
                            key={num}
                            type="button"
                            onClick={() => setManualOrderData(prev => ({ ...prev, customerPhone: normalizePhone(num) }))}
                            className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold tabular-nums transition-colors cursor-pointer ${
                              isActivePhone
                                ? 'bg-[#465945] text-white border border-[#465945]'
                                : 'bg-white text-[#1F1A17] border border-[#E8E1D3] hover:bg-[#F9F5E9]'
                            }`}
                          >
                            {num}
                          </button>
                        )
                      })}
                    </div>
                  )}
                  {linkClientPanelMode === 'merge_duplicate' && manualOrderData.customerPhone && (
                    <div className="mt-2.5">
                      <LinkExistingClientPanel
                        newPhone={manualOrderData.customerPhone}
                        businessId={effectiveBusinessId}
                        activeOrderId={mode === 'edit' ? editOrder?.id : undefined}
                        excludeClientId={manualOrderData.customerId || undefined}
                        mode="merge_duplicate"
                        onLinked={handleManualOrderPhoneLinked}
                        onCancel={() => setLinkClientPanelMode(null)}
                      />
                    </div>
                  )}
                </div>
              )
            })()}
          </div>

          {/* Productos - selección */}
          <div className="mb-6">
            <div className="flex items-center justify-between gap-1.5 mb-3 flex-wrap sm:flex-nowrap">
              <div className="flex items-center gap-1.5 flex-1 min-w-0">
                <h3 className="text-sm font-semibold text-gray-900 shrink-0">Productos</h3>
                <div className="relative flex-1 min-w-[110px] max-w-[210px] sm:max-w-xs">
                  <i className="bi bi-search absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs pointer-events-none"></i>
                  <input
                    type="text"
                    value={productSearchQuery}
                    onChange={(e) => setProductSearchQuery(e.target.value)}
                    placeholder="Buscar producto..."
                    className="w-full pl-7 pr-6 py-1 text-xs border border-gray-300 rounded-full bg-gray-50 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 transition-colors placeholder:text-gray-400"
                  />
                  {productSearchQuery && (
                    <button
                      type="button"
                      onClick={() => setProductSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-xs"
                      title="Limpiar búsqueda"
                    >
                      <i className="bi bi-x-circle-fill"></i>
                    </button>
                  )}
                </div>
              </div>
              {setActiveTab && setProfileSubTab && (
                <button
                  onClick={() => {
                    // Navegar como el DashboardSidebar
                    setActiveTab?.('profile')
                    setProfileSubTab?.('products')
                    onClose() // Cerrar el sidebar manual
                  }}
                  className="text-xs text-blue-600 hover:text-blue-700 flex items-center space-x-1 transition-colors shrink-0"
                  title="Editar productos"
                >
                  <i className="bi bi-pencil-square"></i>
                  <span className="hidden sm:inline">Editar productos</span>
                </button>
              )}
            </div>

            {/* Filtro de categorías */}
            <div className="mb-3">
              <div className="flex gap-2 text-xs overflow-x-auto scrollbar-hide whitespace-nowrap pb-2">
                <button
                  onClick={() => setSelectedCategory('all')}
                  className={`px-2 py-1 rounded transition-colors flex-shrink-0 ${selectedCategory === 'all'
                    ? 'text-blue-600 font-medium'
                    : 'text-gray-600 hover:text-gray-800'
                    }`}
                >
                  Todos
                </button>
                {getBusinessCategories().map(category => (
                  <button
                    key={category}
                    onClick={() => setSelectedCategory(category)}
                    className={`px-2 py-1 rounded transition-colors flex-shrink-0 ${selectedCategory === category
                      ? 'text-blue-600 font-medium'
                      : 'text-gray-600 hover:text-gray-800'
                      }`}
                  >
                    {category}
                  </button>
                ))}
                <button
                  onClick={() => setSelectedCategory('hidden')}
                  className={`px-2 py-1 rounded transition-colors flex-shrink-0 ${selectedCategory === 'hidden'
                    ? 'text-blue-600 font-medium'
                    : 'text-gray-600 hover:text-gray-800'
                    }`}
                >
                  Ocultos
                </button>
              </div>
            </div>

            {!business?.id && showBusinessSelector ? (
              <div className="border border-dashed border-gray-300 rounded-lg p-4 text-center text-sm text-gray-500">
                Selecciona una tienda para ver sus productos.
              </div>
            ) : loadingBusinessProducts && products.length === 0 ? (
              <div className="border border-gray-200 rounded-lg p-4 text-center text-sm text-gray-500">
                Cargando productos...
              </div>
            ) : (
            <div className="space-y-2">

              {filteredProductsList.length === 0 && productSearchQuery.trim() ? (
                <div className="p-4 border-2 border-dashed border-blue-200 bg-blue-50/70 rounded-xl text-center">
                  <div className="w-10 h-10 mx-auto mb-2 bg-blue-100 rounded-full flex items-center justify-center text-blue-600">
                    <i className="bi bi-search text-base"></i>
                  </div>
                  <p className="text-xs text-gray-700 mb-1">
                    No existe ningún producto llamado &quot;<span className="font-bold text-gray-900">{productSearchQuery.trim()}</span>&quot;
                  </p>
                  <p className="text-[11px] text-gray-500 mb-3">
                    Puedes crearlo como producto personalizado para esta orden con este nombre.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleOpenCustomProduct(productSearchQuery)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg shadow-sm transition-all"
                  >
                    <i className="bi bi-plus-circle"></i>
                    Crear &quot;{productSearchQuery.trim()}&quot;
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-4 gap-1 max-h-50 overflow-y-auto">
                  {filteredProductsList.map((product) => (
                    <div
                      key={product.id}
                      className={`p-1.5 border rounded-md hover:bg-gray-50 cursor-pointer transition-colors flex flex-col justify-between ${
                        !product.isAvailable ? 'opacity-50 grayscale' : ''
                      }`}
                      onClick={() => handleSelectProduct(product)}
                    >
                      {/* Imagen del producto cargada de forma diferida */}
                      <div className="w-full h-14 mb-1 bg-gray-100 rounded-md overflow-hidden flex-shrink-0">
                        <DeferredProductImage src={product.image} alt={product.name} />
                      </div>

                      {/* Nombre del producto prioritario y precio */}
                      <div className="flex-1 flex flex-col justify-center text-center">
                        <p className="text-xs font-bold text-gray-900 tracking-tight leading-tight mb-1 line-clamp-2">{product.name}</p>
                        {product.variants && product.variants.length > 0 ? (
                          <i className="bi bi-chevron-down text-xs text-blue-600"></i>
                        ) : (
                          <p className="text-xs font-semibold text-gray-600">${getManualOrderStorePrice(product)}</p>
                        )}
                      </div>
                    </div>
                  ))}

                  {/* Tarjeta de producto personalizado */}
                  <div
                    key="custom-product"
                    className="p-1.5 border-2 border-dashed border-blue-300 rounded-md hover:bg-blue-50 hover:border-blue-400 cursor-pointer transition-colors flex flex-col items-center justify-between"
                    onClick={() => handleOpenCustomProduct(productSearchQuery)}
                  >
                    {/* Ícono en lugar de imagen */}
                    <div className="w-full h-14 mb-1 bg-blue-50 rounded-md overflow-hidden flex-shrink-0 flex items-center justify-center">
                      <i className="bi bi-plus-circle text-blue-500 text-base"></i>
                    </div>

                    <div className="flex-1 flex flex-col justify-center text-center">
                      <p className="text-xs font-bold leading-tight text-blue-600">Personalizar</p>
                      <p className="text-xs text-blue-400">
                        {productSearchQuery.trim() ? 'Crear' : 'Producto'}
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
            )}
          </div>

          {/* Productos seleccionados - siempre visible */}
          {manualOrderData.selectedProducts.length > 0 && (
            <div className="mb-6">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-medium text-black">Productos seleccionados</h3>
                {new Set(manualOrderData.selectedProducts.map(p => p.originalBusinessId || effectiveBusinessId).filter(Boolean)).size > 1 && (
                  <span className="text-[11px] font-semibold text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full border border-blue-100">
                    Orden Multi-tienda ({new Set(manualOrderData.selectedProducts.map(p => p.originalBusinessId || effectiveBusinessId).filter(Boolean)).size} tiendas)
                  </span>
                )}
              </div>
              <div className="space-y-2">
                {manualOrderData.selectedProducts.map((item, index) => {
                  const itemStoreId = item.originalBusinessId || effectiveBusinessId
                  const isMultiStoreOrder = new Set(manualOrderData.selectedProducts.map(p => p.originalBusinessId || effectiveBusinessId).filter(Boolean)).size > 1

                  return (
                    <div key={index} className="flex items-center justify-between p-2.5 bg-gray-50 border border-gray-100 rounded-md">
                      <div className="flex-1 min-w-0 pr-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="text-sm font-medium text-gray-900 leading-tight">
                            {item.name}
                            {item.variant && <span className="text-xs text-blue-600 ml-1.5 font-normal">({item.variant})</span>}
                          </p>
                          {isMultiStoreOrder && item.originalBusinessName && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-50 text-blue-700 border border-blue-100">
                              {item.originalBusinessName}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-gray-500 mt-0.5">${item.price} c/u</p>
                      </div>
                      <div className="flex items-center space-x-2 shrink-0">
                        <button
                          onClick={() => updateProductQuantity(index, item.quantity - 1)}
                          className="w-6 h-6 bg-gray-200 hover:bg-gray-300 rounded-full flex items-center justify-center transition-colors"
                          type="button"
                        >
                          <i className="bi bi-dash text-xs"></i>
                        </button>
                        <span className="text-sm font-medium w-6 text-center">{item.quantity}</span>
                        <button
                          onClick={() => updateProductQuantity(index, item.quantity + 1)}
                          className="w-6 h-6 bg-gray-200 hover:bg-gray-300 rounded-full flex items-center justify-center transition-colors"
                          type="button"
                        >
                          <i className="bi bi-plus text-xs"></i>
                        </button>
                        <button
                          onClick={() => removeProduct(index)}
                          className="w-6 h-6 bg-red-100 hover:bg-red-200 text-red-600 rounded-full flex items-center justify-center ml-1 transition-colors"
                          type="button"
                          title="Eliminar producto"
                        >
                          <i className="bi bi-trash text-xs"></i>
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Tipo de entrega - oculto si es mesa, autoasignado a pickup */}
          {!manualOrderData.customerName.trim().startsWith('Mesa ') && (
            <div className="mb-6">
              <h3 className="text-sm font-medium text-black mb-3">Tipo de entrega</h3>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setManualOrderData(prev => ({ ...prev, deliveryType: 'pickup', customDeliveryCost: null }))
                    setIsEditingDeliveryCost(false)
                  }}
                  className={`p-3 rounded-lg border-2 transition-all flex flex-col items-center space-y-1 ${manualOrderData.deliveryType === 'pickup'
                    ? 'border-blue-500 bg-blue-50 text-blue-700'
                    : 'border-gray-300 hover:border-gray-400'
                    }`}
                >
                  <i className="bi bi-shop text-lg"></i>
                  <span className="text-xs font-medium">Recoger en tienda</span>
                </button>

                <button
                  type="button"
                  onClick={handleDeliverySelect}
                  className={`p-3 rounded-lg border-2 transition-all flex flex-col items-center space-y-1 ${manualOrderData.deliveryType === 'delivery'
                    ? 'border-blue-500 bg-blue-50 text-blue-700'
                    : 'border-gray-300 hover:border-gray-400'
                    }`}
                >
                  <Motorbike className="w-5 h-5" strokeWidth={2} />
                  <span className="text-xs font-medium">Delivery</span>
                </button>
              </div>
            </div>
          )}

          {/* Ubicaciones del cliente */}
          {manualOrderData.deliveryType === 'delivery' && (
            <div className="mb-6">
              <h3 className="text-sm font-medium text-black mb-3">Ubicación</h3>

              {(!manualOrderData.customerPhone || manualOrderData.customerPhone.length < 10) ? (
                <p className="text-sm text-gray-500">Ingresa un número de teléfono válido para gestionar ubicaciones</p>
              ) : manualOrderData.selectedLocation ? (
                <div
                  className="p-3 bg-green-50 border border-green-200 rounded-md mb-3 relative cursor-pointer hover:bg-green-100 transition-colors"
                  onClick={() => {
                    setShowLocationModal(true)
                    if (manualOrderData.customerLocations.length === 0) {
                      void reloadClientLocations()
                    }
                  }}
                >
                  {/* Información de la ubicación */}
                  <div className="flex justify-between items-center mb-2">
                    <div>
                      <p className="text-sm font-medium text-green-800">{manualOrderData.selectedLocation.referencia}</p>
                      <p className="text-xs text-green-600">
                        Tarifa: ${(!manualOrderData.selectedLocation.latlong || manualOrderData.selectedLocation.tarifa === '1' || manualOrderData.selectedLocation.tarifa === '1.0' || manualOrderData.selectedLocation.tarifa === '1.00' || !manualOrderData.selectedLocation.tarifa)
                          ? '1.25'
                          : parseFloat(manualOrderData.selectedLocation.tarifa).toFixed(2)}
                      </p>
                    </div>
                    <div className="text-green-600">
                      <i className="bi bi-chevron-down"></i>
                    </div>
                  </div>

                  {/* Mapa estático de la ubicación seleccionada */}
                  {manualOrderData.selectedLocation.latlong && (
                    <div className="w-full h-[76px] bg-gray-200 rounded-md overflow-hidden relative">
                      <img
                        src={`https://maps.googleapis.com/maps/api/staticmap?center=${manualOrderData.selectedLocation.latlong}&zoom=14&size=512x152&scale=2&maptype=roadmap&markers=color:red%7C${manualOrderData.selectedLocation.latlong}&key=${GOOGLE_MAPS_API_KEY}`}
                        alt="Ubicación en mapa"
                        className="w-full h-full object-cover"
                        loading="lazy"
                        decoding="async"
                        onError={(e) => {
                          const target = e.target as HTMLImageElement;
                          target.style.display = 'none';
                          const parent = target.parentElement;
                          if (parent) {
                            const fallback = parent.querySelector('.map-fallback') as HTMLElement;
                            if (fallback) {
                              fallback.style.display = 'flex';
                            }
                          }
                        }}
                      />
                      <div className="map-fallback absolute inset-0 hidden w-full h-full items-center justify-center bg-gray-200">
                        <i className="bi bi-geo-alt text-gray-400 text-lg"></i>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-sm text-gray-500 mb-3">No hay ubicación seleccionada</p>
              )}

              {!manualOrderData.selectedLocation && (
                <button
                  onClick={() => {
                    setShowLocationModal(true)
                    if (manualOrderData.customerLocations.length === 0) {
                      void reloadClientLocations()
                    }
                  }}
                  className="w-full p-3 rounded-lg border-2 border-gray-300 hover:border-gray-400 transition-all flex items-center justify-center space-x-2 text-gray-700"
                  disabled={!manualOrderData.customerPhone || manualOrderData.customerPhone.length < 10}
                >
                  <i className="bi bi-geo-alt"></i>
                  <span className="text-sm font-medium">Seleccionar ubicación</span>
                </button>
              )}
            </div>
          )}

          {/* Asignación de delivery - solo visible si es delivery */}
          {manualOrderData.deliveryType === 'delivery' && (
            <div className="mb-6">
              <h3 className="text-sm font-medium text-black mb-3">Asignar delivery</h3>

              {manualOrderData.selectedDelivery ? (
                <div
                  className={`p-3 bg-blue-50 border border-blue-200 rounded-md mb-3 relative transition-colors ${canChangeDelivery ? 'cursor-pointer hover:bg-blue-100' : ''}`}
                  onClick={() => canChangeDelivery && setShowDeliveryModal(true)}
                >
                  <div className="flex items-center space-x-3">
                    {/* Foto del delivery */}
                    {manualOrderData.selectedDelivery.fotoUrl && (
                      <div className="w-12 h-12 flex-shrink-0 rounded-full overflow-hidden bg-gray-200 relative">
                        <img
                          src={manualOrderData.selectedDelivery.fotoUrl}
                          alt={manualOrderData.selectedDelivery.nombres}
                          className="w-full h-full object-cover"
                          onError={(e) => {
                            const target = e.target as HTMLImageElement;
                            target.style.display = 'none';
                            const parent = target.parentElement;
                            if (parent) {
                              const fallback = parent.querySelector('.avatar-fallback') as HTMLElement;
                              if (fallback) {
                                fallback.style.display = 'flex';
                              }
                            }
                          }}
                        />
                        <div className="avatar-fallback absolute inset-0 hidden w-full h-full items-center justify-center bg-gray-200">
                          <i className="bi bi-person text-gray-400 text-lg"></i>
                        </div>
                      </div>
                    )}

                    <div className="flex-1">
                      <p className="text-sm font-medium text-blue-800">{manualOrderData.selectedDelivery.nombres}</p>
                      <p className="text-xs text-blue-600">{manualOrderData.selectedDelivery.celular}</p>
                    </div>

                    {canChangeDelivery && (
                      <div className="text-blue-600 flex-shrink-0">
                        <i className="bi bi-chevron-down"></i>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => canChangeDelivery && setShowDeliveryModal(true)}
                  className={`w-full p-3 rounded-lg border-2 transition-all flex items-center justify-center space-x-2 ${canChangeDelivery ? 'border-gray-300 hover:border-gray-400 text-gray-700' : 'border-gray-200 text-gray-400 cursor-not-allowed'}`}
                  disabled={!canChangeDelivery}
                >
                  <i className="bi bi-person-plus"></i>
                  <span className="text-sm font-medium">Asignar delivery</span>
                </button>
              )}
            </div>
          )}

          {/* Timing - siempre visible */}
          <div className="mb-6">
            <h3 className="text-sm font-medium text-black mb-3">Programación</h3>
            <div className="grid grid-cols-2 gap-2 mb-3">
              <button
                type="button"
                onClick={() => setManualOrderData(prev => ({ ...prev, timingType: 'immediate' }))}
                className={`p-3 rounded-lg border-2 transition-all flex flex-col items-center space-y-1 ${manualOrderData.timingType === 'immediate'
                  ? 'border-orange-500 bg-orange-50 text-orange-700'
                  : 'border-gray-300 hover:border-gray-400'
                  }`}
              >
                <i className="bi bi-lightning-fill text-lg"></i>
                <span className="text-xs font-medium">Inmediato</span>
                <span className="text-[10px] opacity-70">
                  Aprox {getImmediateEstimatedMinutes(effectiveBusiness || business, manualOrderData.deliveryType)} min
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const { date, time } = getInitialScheduledDateTime()
                  setManualOrderData(prev => ({
                    ...prev,
                    timingType: 'scheduled',
                    scheduledDate: date,
                    scheduledTime: time
                  }))
                }}
                className={`p-3 rounded-lg border-2 transition-all flex flex-col items-center space-y-1 ${manualOrderData.timingType === 'scheduled'
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                  : 'border-gray-300 hover:border-gray-400'
                  }`}
              >
                <i className="bi bi-calendar-event text-lg"></i>
                <span className="text-xs font-medium">Programado</span>
              </button>
            </div>

            {manualOrderData.timingType === 'scheduled' && (
              <div className="space-y-2">
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">
                    Fecha
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="date"
                      value={manualOrderData.scheduledDate}
                      onChange={(e) => setManualOrderData(prev => ({ ...prev, scheduledDate: e.target.value }))}
                      className="flex-1 px-2 py-1 text-sm border border-gray-300 rounded focus:ring-1 focus:ring-blue-500 focus:border-blue-500 bg-white"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const tomorrow = new Date()
                        tomorrow.setDate(tomorrow.getDate() + 1)
                        const yyyy = tomorrow.getFullYear()
                        const mm = String(tomorrow.getMonth() + 1).padStart(2, '0')
                        const dd = String(tomorrow.getDate()).padStart(2, '0')
                        setManualOrderData(prev => ({ ...prev, scheduledDate: `${yyyy}-${mm}-${dd}` }))
                      }}
                      className={`px-3 py-1 text-xs font-semibold rounded border transition-all duration-200 cursor-pointer ${
                        isTomorrowSelected
                          ? 'bg-blue-600 border-blue-600 text-white hover:bg-blue-700'
                          : 'bg-gray-100 border-gray-300 text-gray-700 hover:bg-gray-200 hover:text-gray-900'
                      }`}
                    >
                      Mañana
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">
                    Hora
                  </label>
                  <input
                    type="time"
                    value={manualOrderData.scheduledTime}
                    onChange={(e) => setManualOrderData(prev => ({ ...prev, scheduledTime: e.target.value }))}
                    className="w-full px-2 py-1 text-sm border border-gray-300 rounded focus:ring-1 focus:ring-blue-500 focus:border-blue-500 bg-white"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Método de pago - siempre visible */}
          <div className="mb-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-medium text-black">Método de pago</h3>
              {manualOrderData.paymentMethod && (
                <button
                  type="button"
                  onClick={() => setManualOrderData(prev => ({ ...prev, paymentMethod: '', selectedBank: '', cashAmount: 0, transferAmount: 0 }))}
                  className="text-xs text-red-500 hover:text-red-700 transition-colors font-medium"
                >
                  Quitar selección
                </button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div
                role="button"
                onClick={() => {
                  if (manualOrderData.paymentMethod === 'cash') {
                    const statuses: ('paid' | 'pre_validated' | 'validating' | 'rejected')[] = ['paid', 'pre_validated', 'validating', 'rejected'];
                    const normalizedCurrent = manualOrderData.paymentStatus === 'pending' ? 'validating' : manualOrderData.paymentStatus;
                    const currentIndex = statuses.indexOf(normalizedCurrent);
                    const nextStatus = statuses[(currentIndex + 1) % statuses.length];
                    setManualOrderData(prev => ({ ...prev, paymentStatus: nextStatus }));
                  } else {
                    setManualOrderData(prev => ({
                      ...prev,
                      paymentMethod: 'cash',
                      paymentStatus: 'paid',
                      selectedBank: '',
                      cashAmount: 0,
                      transferAmount: 0
                    }));
                  }
                }}
                className={`p-3 rounded-lg border-2 transition-all flex flex-col items-center space-y-1 cursor-pointer ${manualOrderData.paymentMethod === 'cash'
                  ? 'border-green-500 bg-green-50 text-green-700'
                  : 'border-gray-300 hover:border-gray-400'
                  }`}
              >
                <i className="bi bi-cash text-lg"></i>
                <span className="text-xs font-medium">Efectivo</span>
                {manualOrderData.paymentMethod === 'cash' && (
                  <span className="text-[10px] font-bold uppercase mt-1">
                    {manualOrderData.paymentStatus === 'paid' ? 'Pagado' :
                     manualOrderData.paymentStatus === 'pre_validated' ? 'Pre validado' :
                     manualOrderData.paymentStatus === 'rejected' ? 'Rechazado' :
                     'Validando'}
                  </span>
                )}
              </div>

              <div
                role="button"
                onClick={() => {
                  if (manualOrderData.paymentMethod === 'transfer') {
                    const statuses: ('paid' | 'pre_validated' | 'validating' | 'rejected')[] = ['paid', 'pre_validated', 'validating', 'rejected'];
                    const normalizedCurrent = manualOrderData.paymentStatus === 'pending' ? 'validating' : manualOrderData.paymentStatus;
                    const currentIndex = statuses.indexOf(normalizedCurrent);
                    const nextStatus = statuses[(currentIndex + 1) % statuses.length];
                    setManualOrderData(prev => ({ ...prev, paymentStatus: nextStatus }));
                  } else {
                    setManualOrderData(prev => ({
                      ...prev,
                      paymentMethod: 'transfer',
                      paymentStatus: prev.aiValidation?.status || 'validating',
                      cashAmount: 0,
                      transferAmount: 0
                    }));
                  }
                }}
                className={`p-3 rounded-lg border-2 transition-all flex flex-col items-center space-y-1 cursor-pointer ${manualOrderData.paymentMethod === 'transfer'
                  ? 'border-blue-500 bg-blue-50 text-blue-700'
                  : 'border-gray-300 hover:border-gray-400'
                  }`}
              >
                <i className="bi bi-bank text-lg"></i>
                <span className="text-xs font-medium">Transferencia</span>
                {manualOrderData.paymentMethod === 'transfer' && (
                  <div className="flex flex-col items-center mt-1">
                    <span className="text-[10px] font-bold uppercase">
                      {manualOrderData.paymentStatus === 'paid' ? 'Pagado' :
                       manualOrderData.paymentStatus === 'pre_validated' ? 'Pre validado' :
                       manualOrderData.paymentStatus === 'rejected' ? 'Rechazado' :
                       'Validando'}
                    </span>
                    {manualOrderData.receiptImageUrl && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          window.open(manualOrderData.receiptImageUrl, '_blank');
                        }}
                        className="mt-1 text-[10px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded hover:bg-blue-200 transition-colors flex items-center gap-1"
                        title="Ver comprobante"
                      >
                        <i className="bi bi-image"></i>
                        Ver Recibo
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div
                role="button"
                onClick={() => setManualOrderData(prev => ({
                  ...prev,
                  paymentMethod: 'mixed',
                  cashAmount: prev.total / 2,
                  transferAmount: prev.total / 2
                }))}
                className={`p-3 rounded-lg border-2 transition-all flex flex-col items-center space-y-1 cursor-pointer ${manualOrderData.paymentMethod === 'mixed'
                  ? 'border-purple-500 bg-purple-50 text-purple-700'
                  : 'border-gray-300 hover:border-gray-400'
                  }`}
              >
                <i className="bi bi-cash-coin text-lg"></i>
                <span className="text-xs font-medium">Mixto</span>
                {manualOrderData.paymentMethod === 'mixed' && manualOrderData.receiptImageUrl && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      window.open(manualOrderData.receiptImageUrl, '_blank');
                    }}
                    className="mt-1 text-[10px] bg-purple-100 text-purple-700 px-1.5 py-0.5 rounded hover:bg-purple-200 transition-colors flex items-center gap-1"
                    title="Ver comprobante"
                  >
                    <i className="bi bi-image"></i>
                    Ver Recibo
                  </button>
                )}
              </div>
            </div>

            {/* Selector minimalista de banco (opcional) */}
            {(manualOrderData.paymentMethod === 'transfer' || manualOrderData.paymentMethod === 'mixed') && (
              <div className="mt-2.5 flex items-center gap-2">
                <i className="bi bi-bank text-xs text-gray-400"></i>
                <select
                  value={manualOrderData.selectedBank}
                  onChange={(e) => setManualOrderData(prev => ({ ...prev, selectedBank: e.target.value }))}
                  className="flex-1 px-2.5 py-1.5 text-xs text-gray-700 bg-gray-50 hover:bg-gray-100/80 border border-gray-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 transition-colors"
                >
                  <option value="">Banco destino (opcional)</option>
                  {getBankSelectOptions(effectiveBusiness, manualOrderData.selectedBank).map((bank) => (
                    <option key={bank} value={bank}>
                      {bank}
                    </option>
                  ))}
                </select>
                {manualOrderData.selectedBank && (
                  <button
                    type="button"
                    onClick={() => setManualOrderData(prev => ({ ...prev, selectedBank: '' }))}
                    className="text-gray-400 hover:text-gray-600 p-1 transition-colors"
                    title="Quitar banco"
                  >
                    <i className="bi bi-x text-xs"></i>
                  </button>
                )}
              </div>
            )}

            {/* Configuración de Pago Mixto */}
            {manualOrderData.paymentMethod === 'mixed' && (
              <div className="mt-3 p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
                <h5 className="text-sm font-medium text-yellow-800 mb-3">
                  <i className="bi bi-calculator me-1"></i>
                  Distribución del Pago
                </h5>
                <div className="space-y-2">
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">
                      Monto en Efectivo
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={manualOrderData.cashAmount || ''}
                      onChange={(e) => {
                        const cash = parseFloat(e.target.value) || 0;
                        const total = manualOrderData.total;
                        const transfer = Math.max(0, total - cash);
                        setManualOrderData(prev => ({
                          ...prev,
                          cashAmount: cash,
                          transferAmount: transfer
                        }));
                      }}
                      className="w-full px-2 py-1 text-sm border border-gray-300 rounded focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">
                      Monto por Transferencia
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={manualOrderData.transferAmount || ''}
                      onChange={(e) => {
                        const transfer = parseFloat(e.target.value) || 0;
                        const total = manualOrderData.total;
                        const cash = Math.max(0, total - transfer);
                        setManualOrderData(prev => ({
                          ...prev,
                          cashAmount: cash,
                          transferAmount: transfer
                        }));
                      }}
                      className="w-full px-2 py-1 text-sm border border-gray-300 rounded focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
                    />
                  </div>
                </div>
                <div className="mt-3 text-xs text-gray-600 bg-white p-2 rounded border">
                  <div className="flex justify-between">
                    <span>Total del pedido:</span>
                    <span className="font-medium">${manualOrderData.total.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-green-600">
                    <span>Efectivo:</span>
                    <span>${(manualOrderData.cashAmount || 0).toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-blue-600">
                    <span>Transferencia:</span>
                    <span>${(manualOrderData.transferAmount || 0).toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between font-medium border-t pt-1 mt-1">
                    <span>Suma:</span>
                    <span className={
                      Math.abs((manualOrderData.cashAmount || 0) + (manualOrderData.transferAmount || 0) - manualOrderData.total) < 0.01
                        ? 'text-green-600'
                        : 'text-red-600'
                    }>
                      ${((manualOrderData.cashAmount || 0) + (manualOrderData.transferAmount || 0)).toFixed(2)}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Resumen - siempre visible */}
          <div className="mb-6 p-3 bg-gray-50 rounded-md">
            <h3 className="text-sm font-medium text-black mb-2">Resumen</h3>
            <div className="space-y-1 text-sm">
              <div className="flex justify-between">
                <span>Subtotal:</span>
                <span>${manualOrderData.selectedProducts.reduce((sum, item) => sum + (item.price * item.quantity), 0).toFixed(2)}</span>
              </div>
              {manualOrderData.deliveryType === 'delivery' && (
                <div className="flex justify-between items-center py-0.5">
                  <span>Envío:</span>
                  {isEditingDeliveryCost ? (
                    <div className="flex items-center gap-1.5">
                      <span className="text-gray-500 text-xs font-semibold">$</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={tempDeliveryCost}
                        onFocus={(e) => e.target.select()}
                        onChange={(e) => {
                          const val = e.target.value.replace(/,/g, '.')
                          if (val === '' || /^[0-9]*\.?[0-9]*$/.test(val)) {
                            setTempDeliveryCost(val)
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            handleSaveDeliveryCost()
                          } else if (e.key === 'Escape') {
                            setIsEditingDeliveryCost(false)
                          }
                        }}
                        className="w-16 px-1.5 py-0.5 text-xs text-right border border-blue-400 rounded focus:ring-1 focus:ring-blue-500 focus:border-blue-500 bg-white font-medium text-gray-800"
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={handleSaveDeliveryCost}
                        className="text-green-600 hover:text-green-800 transition-colors p-0.5 flex items-center justify-center"
                        title="Guardar"
                      >
                        <i className="bi bi-check-lg text-sm font-bold"></i>
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsEditingDeliveryCost(false)}
                        className="text-red-500 hover:text-red-700 transition-colors p-0.5 flex items-center justify-center"
                        title="Cancelar"
                      >
                        <i className="bi bi-x-lg text-sm font-bold"></i>
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1 group">
                      <span>
                        ${(manualOrderData.customDeliveryCost !== null && manualOrderData.customDeliveryCost !== undefined
                          ? manualOrderData.customDeliveryCost
                          : (manualOrderData.selectedLocation ? parseFloat(manualOrderData.selectedLocation.tarifa) : 1.25)
                        ).toFixed(2)}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const currentCost = manualOrderData.customDeliveryCost !== null && manualOrderData.customDeliveryCost !== undefined
                            ? manualOrderData.customDeliveryCost
                            : (manualOrderData.selectedLocation ? parseFloat(manualOrderData.selectedLocation.tarifa) : 1.25)
                          setTempDeliveryCost(currentCost.toString())
                          setIsEditingDeliveryCost(true)
                        }}
                        className="text-gray-400 hover:text-blue-600 transition-colors ml-1.5 p-0.5 rounded cursor-pointer flex items-center justify-center"
                        title="Editar costo de envío"
                      >
                        <i className="bi bi-pencil-fill text-[10px]"></i>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Total base antes de créditos (si se usan créditos) */}
              {useCredits && (
                <div className="flex justify-between text-xs text-gray-500 py-0.5 border-t border-dashed border-gray-200 pt-1">
                  <span>Total del pedido:</span>
                  <span className="line-through">${(manualOrderData.selectedProducts.reduce((sum, item) => sum + (item.price * item.quantity), 0) + (manualOrderData.deliveryType === 'delivery' ? (manualOrderData.customDeliveryCost !== null && manualOrderData.customDeliveryCost !== undefined ? manualOrderData.customDeliveryCost : (manualOrderData.selectedLocation ? parseFloat(manualOrderData.selectedLocation.tarifa) : 1.25)) : 0)).toFixed(2)}</span>
                </div>
              )}

              {/* Descuento por Saldo */}
              {useCredits && Math.min(creditsAmount || 0, effectiveAvailableCredits) > 0 && (
                <div className="flex justify-between text-xs font-semibold text-emerald-700 py-0.5">
                  <span className="flex items-center gap-1">
                    <i className="bi bi-gift-fill text-emerald-600"></i> Saldo aplicado:
                  </span>
                  <span>-${Math.min(creditsAmount || 0, effectiveAvailableCredits, (manualOrderData.selectedProducts.reduce((sum, item) => sum + (item.price * item.quantity), 0) + (manualOrderData.deliveryType === 'delivery' ? (manualOrderData.customDeliveryCost !== null && manualOrderData.customDeliveryCost !== undefined ? manualOrderData.customDeliveryCost : (manualOrderData.selectedLocation ? parseFloat(manualOrderData.selectedLocation.tarifa) : 1.25)) : 0))).toFixed(2)}</span>
                </div>
              )}

              <div className="flex justify-between font-bold border-t pt-1">
                <span>{useCredits && creditsAmount > 0 ? 'Saldo a Cobrar:' : 'Total:'}</span>
                <span className={useCredits && manualOrderData.total === 0 ? 'text-emerald-600 font-black' : ''}>
                  {useCredits && manualOrderData.total === 0 ? '¡Cubierto 100%! 🎉' : `$${manualOrderData.total.toFixed(2)}`}
                </span>
              </div>
            </div>

            {/* Opción de Pago con Créditos / Saldo disponible */}
            {effectiveAvailableCredits > 0 && (
              <div className="mt-3 pt-3 border-t border-dashed border-gray-200">
                <div className="bg-emerald-50/90 border border-emerald-200 rounded-xl p-3.5 transition-all shadow-xs">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-full bg-emerald-600 text-white flex items-center justify-center text-sm font-bold shadow-xs shrink-0">
                        <i className="bi bi-wallet2"></i>
                      </div>
                      <div>
                        <span className="text-xs font-bold text-gray-900 block leading-tight">Pagar con Saldo del Cliente</span>
                        <p className="text-[11px] font-medium text-emerald-800">
                          Disponible: <span className="font-bold">${effectiveAvailableCredits.toFixed(2)}</span>
                        </p>
                      </div>
                    </div>

                    <label className="relative inline-flex items-center cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        className="sr-only peer"
                        checked={useCredits}
                        onChange={(e) => handleToggleCredits(e.target.checked)}
                      />
                      <div className="w-10 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600"></div>
                    </label>
                  </div>

                  {useCredits && (
                    <div className="mt-3 pt-3 border-t border-emerald-200/60 animate-fadeIn space-y-2">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-xs font-medium text-gray-700">Monto a descontar:</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={handleUseAllCredits}
                            className="text-[10px] font-bold text-emerald-700 bg-white border border-emerald-300 hover:bg-emerald-100 rounded-lg px-2 py-1 transition-colors shadow-xs"
                          >
                            Usar todo (${Math.min(effectiveAvailableCredits, (manualOrderData.selectedProducts.reduce((sum, item) => sum + (item.price * item.quantity), 0) + (manualOrderData.deliveryType === 'delivery' ? (manualOrderData.customDeliveryCost !== null && manualOrderData.customDeliveryCost !== undefined ? manualOrderData.customDeliveryCost : (manualOrderData.selectedLocation ? parseFloat(manualOrderData.selectedLocation.tarifa) : 1.25)) : 0))).toFixed(2)})
                          </button>

                          <div className="flex items-center gap-1 bg-white border border-emerald-300 rounded-lg px-2.5 py-1 shadow-xs focus-within:ring-2 focus-within:ring-emerald-500 transition-all">
                            <span className="text-emerald-700 font-bold text-xs">$</span>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={creditInputStr}
                              placeholder="0.00"
                              onFocus={(e) => e.target.select()}
                              onChange={(e) => handleCreditsInputChange(e.target.value)}
                              onBlur={() => {
                                const parsed = parseFloat(creditInputStr)
                                if (!isNaN(parsed) && parsed > 0) {
                                  const subtotal = manualOrderData.selectedProducts.reduce((sum, item) => sum + (item.price * item.quantity), 0)
                                  const deliveryCost = manualOrderData.deliveryType === 'delivery'
                                    ? (manualOrderData.customDeliveryCost !== null && manualOrderData.customDeliveryCost !== undefined ? manualOrderData.customDeliveryCost : (manualOrderData.selectedLocation ? parseFloat(manualOrderData.selectedLocation.tarifa) : 1.25))
                                    : 0
                                  const totalBeforeCredits = subtotal + deliveryCost
                                  const maxAllowed = Math.min(effectiveAvailableCredits, totalBeforeCredits)
                                  const amount = Math.min(parsed, maxAllowed)
                                  setCreditInputStr(amount.toString())
                                }
                              }}
                              className="w-16 text-xs text-right font-bold text-emerald-800 bg-transparent focus:outline-none"
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Segundo contacto: Recibe otra persona / Regalo para */}
          <div className="mb-4">
            <button
              type="button"
              onClick={() => {
                if (manualOrderData.recipientType) {
                  setManualOrderData(prev => ({
                    ...prev,
                    recipientType: '',
                    recipientName: '',
                    recipientPhone: ''
                  }))
                } else {
                  setManualOrderData(prev => ({
                    ...prev,
                    recipientType: 'receiver'
                  }))
                }
              }}
              className={`w-full flex items-center justify-between p-3.5 rounded-lg border transition-all duration-200 shadow-sm ${
                manualOrderData.recipientType
                  ? 'bg-gradient-to-r from-violet-50 to-pink-50 border-violet-300'
                  : 'bg-white border-gray-200 hover:border-violet-300 hover:bg-violet-50/40'
              }`}
            >
              <span className="text-sm font-semibold text-gray-800 flex items-center gap-2">
                <i className={`bi ${manualOrderData.recipientType === 'gift' ? 'bi-gift-fill text-pink-600' : 'bi-person-plus-fill text-violet-600'}`}></i>
                {manualOrderData.recipientType
                  ? (manualOrderData.recipientType === 'gift' ? 'Regalo para otra persona' : 'Recibe otra persona')
                  : '¿Recibe otra persona o es regalo?'}
              </span>
              <span className="text-xs font-bold text-violet-600">
                {manualOrderData.recipientType ? 'Quitar' : '+ Agregar'}
              </span>
            </button>

            {manualOrderData.recipientType && (
              <div className="mt-2.5 p-3.5 bg-violet-50/50 border border-violet-200 rounded-lg space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setManualOrderData(prev => ({ ...prev, recipientType: 'receiver' }))}
                    className={`py-2 px-3 rounded-lg border text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                      manualOrderData.recipientType === 'receiver'
                        ? 'bg-violet-600 text-white border-violet-600 shadow-sm'
                        : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
                    }`}
                  >
                    <i className="bi bi-person-check-fill"></i>
                    <span>Recibe:</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setManualOrderData(prev => ({ ...prev, recipientType: 'gift' }))}
                    className={`py-2 px-3 rounded-lg border text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                      manualOrderData.recipientType === 'gift'
                        ? 'bg-pink-600 text-white border-pink-600 shadow-sm'
                        : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
                    }`}
                  >
                    <i className="bi bi-gift-fill"></i>
                    <span>Regalo para:</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-xs font-semibold text-gray-600 mb-1">
                      {manualOrderData.recipientType === 'gift' ? 'Nombre (Regalo para)' : 'Nombre (Quien recibe)'}
                    </label>
                    <input
                      type="text"
                      value={manualOrderData.recipientName || ''}
                      onChange={(e) => setManualOrderData(prev => ({ ...prev, recipientName: e.target.value }))}
                      placeholder="Nombre completo"
                      className="w-full px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-violet-500 focus:border-transparent"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-gray-600 mb-1">
                      Teléfono (opcional)
                    </label>
                    <input
                      type="tel"
                      value={manualOrderData.recipientPhone || ''}
                      onChange={(e) => setManualOrderData(prev => ({ ...prev, recipientPhone: e.target.value }))}
                      placeholder="0991234567"
                      className="w-full px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg focus:ring-2 focus:ring-violet-500 focus:border-transparent"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Notas - Collapsible */}
          <div className="mb-6">
            <button
              type="button"
              onClick={() => setShowNotasField(!showNotasField)}
              className="w-full flex items-center justify-between p-4 bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 rounded-lg hover:border-blue-300 hover:from-blue-100 hover:to-indigo-100 transition-all duration-200 shadow-sm"
            >
              <span className="text-sm font-semibold text-blue-900 flex items-center gap-2">
                <i className={`bi bi-${showNotasField ? 'chevron-up' : 'note-heart'} text-blue-600`}></i>
                {showNotasField ? 'Ocultar notas' : 'Agregar notas y adjuntos'}
              </span>
            </button>
            
            {showNotasField && (
              <div className="mt-4 space-y-4 p-4 bg-blue-50 border border-blue-200 rounded-lg">
                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-2 flex items-center gap-2">
                    <i className="bi bi-pencil-square text-blue-600"></i>
                    Notas del pedido
                  </label>
                  <textarea
                    value={manualOrderData.notas}
                    onChange={(e) => setManualOrderData(prev => ({ ...prev, notas: e.target.value }))}
                    placeholder="Agregua notas adicionales, instrucciones especiales, etc..."
                    rows={3}
                    className="w-full px-3 py-2 border border-blue-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-none bg-white text-gray-700 placeholder-gray-400"
                  />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-3 flex items-center gap-2">
                    <i className="bi bi-image text-blue-600"></i>
                    Imagen para ticket
                  </label>
                  {!(notaImagePreview || manualOrderData.notaImageUrl) && (
                    <div className="border-2 border-dashed border-blue-300 rounded-lg p-4 bg-white hover:bg-blue-50 transition-colors">
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          if (!file) return
                          if (!file.type.startsWith('image/')) {
                            alert('Selecciona un archivo de imagen')
                            return
                          }
                          setNotaImageFile(file)
                          setNotaImagePreview(URL.createObjectURL(file))
                          setManualOrderData(prev => ({ ...prev, notaImageUrl: '' }))
                        }}
                        className="block w-full text-sm text-gray-600 file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:bg-blue-600 file:text-white file:font-medium hover:file:bg-blue-700 cursor-pointer"
                      />
                      <p className="text-xs text-gray-500 mt-2 text-center">Arrastra aquí o haz clic para seleccionar</p>
                    </div>
                  )}

                  {(notaImagePreview || manualOrderData.notaImageUrl) && (
                    <div className="mt-4 p-3 bg-white rounded-lg border border-blue-200">
                      <div className="flex justify-end mb-3">
                        <button
                          type="button"
                          onClick={() => {
                            setNotaImageFile(null)
                            setNotaImagePreview('')
                            setManualOrderData(prev => ({ ...prev, notaImageUrl: '' }))
                          }}
                          className="text-xs font-medium text-red-600 hover:text-red-700 hover:bg-red-50 px-2 py-1 rounded transition-colors"
                        >
                          <i className="bi bi-trash mr-1"></i>Quitar
                        </button>
                      </div>
                      <img
                        src={notaImagePreview || manualOrderData.notaImageUrl}
                        alt="Imagen de nota"
                        className="w-full h-auto max-h-48 object-contain rounded-lg border border-gray-200 bg-gray-50"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Mensaje de validación para pago mixto */}
          {manualOrderData.paymentMethod === 'mixed' && Math.abs((manualOrderData.cashAmount || 0) + (manualOrderData.transferAmount || 0) - manualOrderData.total) >= 0.01 && (
            <div className="mb-6 bg-red-50 border border-red-200 rounded-lg p-3">
              <p className="text-sm text-red-600 flex items-center">
                <i className="bi bi-exclamation-triangle me-2"></i>
                La suma de efectivo y transferencia debe ser igual al total del pedido.
              </p>
            </div>
          )}
        </div>

        {/* Footer fijo */}
        <div className="absolute bottom-0 left-0 right-0 bg-white border-t p-4">
          <div className="flex space-x-3">
            <button
              onClick={handleCancel}
              className="flex-1 bg-gray-500 text-white py-2 px-4 rounded-md hover:bg-gray-600 transition-colors"
            >
              Cancelar
            </button>
            {/* single save button kept below */}
            <button
              onClick={handleSubmitOrder}
              disabled={
                creatingOrder ||
                (showBusinessSelector && !business?.id) ||
                (loadingBusinessProducts && products.length === 0) ||
                (manualOrderData.paymentMethod === 'mixed' && Math.abs((manualOrderData.cashAmount || 0) + (manualOrderData.transferAmount || 0) - manualOrderData.total) >= 0.01)
              }
              className={`flex-1 py-2 px-4 rounded-md text-white font-medium transition-colors ${
                computedStatus === 'borrador'
                  ? 'bg-amber-600 hover:bg-amber-700'
                  : 'bg-blue-600 hover:bg-blue-700'
              } disabled:opacity-50 disabled:cursor-not-allowed`}
            >
              {creatingOrder ? 'Guardando...' : (computedStatus === 'borrador' ? 'Guardar como Borrador' : 'Guardar Pedido')}
            </button>

          </div>
        </div>

        {/* Modal de variantes y personalización */}
        {isVariantModalOpen && selectedProductForVariants && (
          <div className="absolute inset-0 bg-black bg-opacity-50 flex items-center justify-center z-10">
            <div 
              className="bg-white rounded-lg p-6 max-w-md w-full mx-4 max-h-[90vh] overflow-y-auto shadow-xl"
              style={{ overscrollBehavior: 'contain' }}
            >
              <h3 className="text-lg font-bold mb-1 text-gray-900">Personalizar producto</h3>
              <p className="text-sm font-semibold text-gray-600 mb-4">{selectedProductForVariants.name}</p>

              {/* 1. SECCIÓN DE COMBO */}
              {selectedProductForVariants.isCombo ? (
                <div className="mb-6">
                  <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-3">Arma tu combo</h4>
                  <div className="space-y-3">
                    {selectedProductForVariants.variants?.filter(v => v.isAvailable !== false).map((variant) => {
                      const qty = comboSelection[variant.name] || 0;
                      return (
                        <div key={variant.id || variant.name} className="flex items-center justify-between p-3 border rounded-lg bg-gray-50 border-gray-200">
                          <div className="flex-1 min-w-0 pr-2">
                            <span className="font-semibold text-sm text-gray-800 block">{variant.name}</span>
                            {variant.description && <p className="text-xs text-gray-500 line-clamp-1 mt-0.5">{variant.description}</p>}
                            <span className="text-xs font-bold text-blue-600 mt-1 block">${getManualOrderStorePrice(variant).toFixed(2)}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setComboSelection(prev => ({ ...prev, [variant.name]: Math.max(0, qty - 1) }))}
                              className="w-8 h-8 flex items-center justify-center bg-white border border-gray-300 rounded text-gray-600 hover:bg-gray-100 font-bold"
                            >
                              <i className="bi bi-dash"></i>
                            </button>
                            <span className="text-sm font-bold w-4 text-center">{qty}</span>
                            <button
                              type="button"
                              onClick={() => setComboSelection(prev => ({ ...prev, [variant.name]: qty + 1 }))}
                              className="w-8 h-8 flex items-center justify-center bg-white border border-gray-300 rounded text-gray-600 hover:bg-gray-100 font-bold"
                            >
                              <i className="bi bi-plus"></i>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                /* 2. SECCIÓN DE VARIANTES (Solo si no es combo) */
                selectedProductForVariants.variants && selectedProductForVariants.variants.length > 0 && (
                  <div className="mb-6">
                    <div className="flex items-center justify-between mb-2">
                      <div>
                        <h4 className="text-xs font-bold text-gray-700 uppercase tracking-wider">
                          {isMultiVariantMode ? 'Selección múltiple de opciones' : 'Selecciona una opción'}
                        </h4>
                        <p className="text-[11px] text-gray-500 font-normal">
                          {isMultiVariantMode
                            ? 'Marca las opciones deseadas y ajusta sus cantidades'
                            : 'Mantén presionado para seleccionar varias opciones a la vez'}
                        </p>
                      </div>
                      {isMultiVariantMode ? (
                        <button
                          type="button"
                          onClick={() => {
                            setIsMultiVariantMode(false);
                            setSelectedVariantsMap({});
                          }}
                          className="text-xs font-semibold text-blue-600 hover:text-blue-800 bg-blue-50 px-2.5 py-1 rounded-md border border-blue-200 transition-colors"
                        >
                          Modo normal
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setIsMultiVariantMode(true)}
                          className="text-xs font-semibold text-gray-600 hover:text-blue-600 bg-gray-50 hover:bg-blue-50 px-2 py-0.5 rounded border border-gray-200 transition-colors"
                          title="Activar selección múltiple"
                        >
                          <i className="bi bi-check2-square mr-1 text-blue-600"></i>
                          Varios
                        </button>
                      )}
                    </div>

                    <div className="space-y-2">
                      {selectedProductForVariants.variants.filter(v => v.isAvailable !== false).map((variant) => {
                        const variantKey = variant.id || variant.name;
                        const multiItem = selectedVariantsMap[variantKey];
                        const isMultiSelected = !!multiItem;
                        const isSelected = isMultiVariantMode ? isMultiSelected : selectedVariant?.name === variant.name;
                        const hasOptions = selectedProductForVariants.optionGroups && selectedProductForVariants.optionGroups.length > 0;

                        return (
                          <div
                            key={variantKey}
                            onMouseDown={() => handleVariantTouchStart(variant)}
                            onMouseUp={handleVariantTouchEnd}
                            onMouseLeave={handleVariantTouchEnd}
                            onTouchStart={() => handleVariantTouchStart(variant)}
                            onTouchEnd={handleVariantTouchEnd}
                            onTouchMove={handleVariantTouchEnd}
                            onClick={(e) => {
                              if (isLongPressActiveRef.current) {
                                e.preventDefault();
                                e.stopPropagation();
                                isLongPressActiveRef.current = false;
                                return;
                              }
                              if (isMultiVariantMode) {
                                toggleVariantMulti(variant);
                              } else {
                                if (!hasOptions) {
                                  addVariantToOrderDirectly(selectedProductForVariants, variant);
                                } else {
                                  setSelectedVariant(variant);
                                }
                              }
                            }}
                            className={`flex items-center justify-between p-3 border rounded-lg cursor-pointer transition-all select-none ${
                              isSelected
                                ? 'border-blue-500 bg-blue-50/30 shadow-sm'
                                : 'border-gray-200 bg-white hover:bg-gray-50'
                            }`}
                          >
                            <div className="flex items-center gap-3">
                              <input
                                type={isMultiVariantMode ? 'checkbox' : 'radio'}
                                name={isMultiVariantMode ? `multi-variant-${variantKey}` : 'modal-variant-selection'}
                                checked={isSelected}
                                onChange={() => {}}
                                className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 pointer-events-none"
                              />
                              <span className="text-sm font-semibold text-gray-800">{variant.name}</span>
                            </div>

                            <div className="flex items-center gap-3" onClick={(e) => isMultiVariantMode && isMultiSelected && e.stopPropagation()}>
                              {isMultiVariantMode && isMultiSelected ? (
                                <div className="flex items-center gap-2 bg-white px-2 py-0.5 rounded-md border border-blue-200 shadow-sm">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      updateVariantMultiQuantity(variantKey, (multiItem?.quantity || 1) - 1);
                                    }}
                                    className="w-5 h-5 flex items-center justify-center text-gray-500 hover:text-blue-600 font-bold"
                                  >
                                    -
                                  </button>
                                  <span className="text-xs font-bold text-blue-900 w-4 text-center">
                                    {multiItem?.quantity || 1}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      updateVariantMultiQuantity(variantKey, (multiItem?.quantity || 1) + 1);
                                    }}
                                    className="w-5 h-5 flex items-center justify-center text-gray-500 hover:text-blue-600 font-bold"
                                  >
                                    +
                                  </button>
                                </div>
                              ) : null}
                              <span className="text-sm font-bold text-blue-600">
                                ${((getManualOrderStorePrice(variant)) * (isMultiVariantMode && multiItem ? multiItem.quantity : 1)).toFixed(2)}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )
              )}

              {/* 3. SECCIÓN DE MODIFICADORES / OPCIONES */}
              {selectedProductForVariants.optionGroups && selectedProductForVariants.optionGroups.length > 0 && (
                <div className="space-y-6 mb-6">
                  {selectedProductForVariants.optionGroups.map((group) => {
                    const selections = selectedOptions[group.id] || [];
                    const isGroupAtMax = selections.length >= group.maxSelect;
                    return (
                      <div key={group.id} className="border-t border-gray-100 pt-4">
                        <div className="flex justify-between items-center mb-3">
                          <div>
                            <h4 className="text-sm font-bold text-gray-800 leading-tight">{group.name}</h4>
                            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-wider mt-0.5">
                              {group.minSelect > 0
                                ? `Obligatorio · Elige ${group.minSelect === group.maxSelect ? group.minSelect : `de ${group.minSelect} a ${group.maxSelect}`}`
                                : `Opcional · Elige hasta ${group.maxSelect}`}
                            </p>
                          </div>
                          {selections.length > 0 && (
                            <span className="text-xs bg-blue-50 text-blue-600 px-2 py-0.5 rounded-full font-bold">
                              {selections.length}/{group.maxSelect}
                            </span>
                          )}
                        </div>
                        <div className="space-y-2">
                          {group.options.filter(opt => opt.isAvailable !== false).map((opt) => {
                            const isSelected = selections.some(s => s.name === opt.name);
                            const disabled = !isSelected && isGroupAtMax;
                            return (
                              <label
                                key={opt.name}
                                className={`flex items-center justify-between p-3 border rounded-lg cursor-pointer transition-all ${
                                  isSelected
                                    ? 'border-blue-500 bg-blue-50/20'
                                    : disabled
                                    ? 'border-gray-100 bg-gray-50/30 opacity-60 cursor-not-allowed'
                                    : 'border-gray-200 bg-white hover:bg-gray-50'
                                }`}
                              >
                                <div className="flex items-center gap-3">
                                  <input
                                    type={group.maxSelect === 1 ? 'radio' : 'checkbox'}
                                    name={`option-group-${group.id}`}
                                    checked={isSelected}
                                    disabled={disabled}
                                    onChange={() => {
                                      if (group.maxSelect === 1) {
                                        setSelectedOptions(prev => ({
                                          ...prev,
                                          [group.id]: [{ name: opt.name, price: opt.price }]
                                        }))
                                      } else {
                                        setSelectedOptions(prev => {
                                          const current = prev[group.id] || []
                                          const exists = current.some(s => s.name === opt.name)
                                          let updated
                                          if (exists) {
                                            updated = current.filter(s => s.name !== opt.name)
                                          } else {
                                            if (current.length >= group.maxSelect) return prev
                                            updated = [...current, { name: opt.name, price: opt.price }]
                                          }
                                          return { ...prev, [group.id]: updated }
                                        })
                                      }
                                    }}
                                    className="w-4 h-4 text-blue-600 border-gray-300 focus:ring-blue-500 rounded"
                                  />
                                  <span className="text-sm font-semibold text-gray-800">{opt.name}</span>
                                </div>
                                {opt.price > 0 && (
                                  <span className="text-xs font-bold text-gray-600">+${opt.price.toFixed(2)}</span>
                                )}
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* 4. SELECTOR DE CANTIDAD GENERAL (Solo si no es combo y no está en modo selección múltiple) */}
              {!selectedProductForVariants.isCombo && !isMultiVariantMode && (
                <div className="flex items-center justify-between border-t border-gray-100 pt-4 mb-6">
                  <span className="text-sm font-bold text-gray-700">Cantidad</span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setCustomizingQuantity(q => Math.max(1, q - 1))}
                      className="w-8 h-8 flex items-center justify-center bg-gray-100 hover:bg-gray-200 border border-gray-300 rounded text-gray-600 font-bold"
                    >
                      <i className="bi bi-dash"></i>
                    </button>
                    <span className="text-sm font-bold w-6 text-center">{customizingQuantity}</span>
                    <button
                      type="button"
                      onClick={() => setCustomizingQuantity(q => q + 1)}
                      className="w-8 h-8 flex items-center justify-center bg-gray-100 hover:bg-gray-200 border border-gray-300 rounded text-gray-600 font-bold"
                    >
                      <i className="bi bi-plus"></i>
                    </button>
                  </div>
                </div>
              )}

              {/* 5. RESUMEN DE TOTAL Y ACCIONES */}
              <div className="flex items-center gap-3 border-t border-gray-100 pt-4">
                <div className="flex-1">
                  <span className="text-[10px] text-gray-400 font-bold block uppercase tracking-wider mb-0.5">Total</span>
                  <span className="text-xl font-black text-red-600">${currentCustomizedTotalPrice.toFixed(2)}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIsVariantModalOpen(false);
                    setSelectedProductForVariants(null);
                    setSelectedVariant(null);
                    setIsMultiVariantMode(false);
                    setSelectedVariantsMap({});
                    setComboSelection({});
                    setSelectedOptions({});
                    setCustomizingQuantity(1);
                  }}
                  className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-800 rounded-md font-bold text-xs uppercase tracking-wider tracking-widest transition-colors border border-gray-300"
                >
                  Cancelar
                </button>
                {isMultiVariantMode ? (
                  (() => {
                    const totalQty = Object.values(selectedVariantsMap).reduce((sum, i) => sum + i.quantity, 0);
                    return (
                      <button
                        type="button"
                        onClick={addMultipleVariantsToOrder}
                        disabled={totalQty === 0}
                        className={`px-4 py-2 rounded-md font-bold text-xs uppercase tracking-wider tracking-widest transition-colors shadow-sm ${
                          totalQty === 0
                            ? 'bg-gray-200 text-gray-400 cursor-not-allowed border border-gray-200'
                            : 'bg-blue-600 hover:bg-blue-700 text-white'
                        }`}
                      >
                        Agregar {totalQty} {totalQty === 1 ? 'ítem' : 'ítems'}
                      </button>
                    );
                  })()
                ) : (
                  (() => {
                    const hasVariants = selectedProductForVariants.variants && selectedProductForVariants.variants.length > 0 && !selectedProductForVariants.isCombo;
                    const isVariantMissing = hasVariants && !selectedVariant;
                    return (
                      <button
                        type="button"
                        onClick={addCustomizedProductToOrder}
                        disabled={isVariantMissing}
                        className={`px-4 py-2 rounded-md font-bold text-xs uppercase tracking-wider tracking-widest transition-colors shadow-sm ${
                          isVariantMissing
                            ? 'bg-gray-200 text-gray-400 cursor-not-allowed border border-gray-200'
                            : 'bg-blue-600 hover:bg-blue-700 text-white'
                        }`}
                      >
                        Agregar
                      </button>
                    );
                  })()
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Modal de ubicaciones */}
      {showLocationModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div 
            className="bg-white rounded-lg p-6 w-full max-w-md max-h-[80vh] overflow-y-auto"
            style={{ overscrollBehavior: 'contain' }}
          >
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-semibold">
                {showNewLocationForm ? (editingLocationId ? 'Editar ubicación' : 'Nueva ubicación') : 'Seleccionar ubicación'}
              </h3>
              <div className="flex items-center gap-2">
                {showNewLocationForm && (
                  <button
                    type="button"
                    onClick={() => handleSuperPaste(false)}
                    className="h-8 w-8 flex items-center justify-center bg-blue-50 text-blue-600 hover:bg-blue-100 rounded-md border border-blue-100 transition-all cursor-pointer shadow-sm"
                    title="Pegar datos de WhatsApp"
                  >
                    <i className="bi bi-clipboard-plus text-sm"></i>
                  </button>
                )}
                <button
                  onClick={() => {
                    setShowLocationModal(false);
                    setShowNewLocationForm(false);
                    setEditingLocationId(null);
                    setNewLocationData({
                      referencia: '',
                      tarifa: '1.25',
                      latlong: '',
                      photo: '',
                      sector: '',
                      label: ''
                    });
                    setShowMapSelection(false);
                    setLocationImageFile(null);
                    setLocationImagePreview('');
                  }}
                  className="text-gray-500 hover:text-gray-700 p-1 rounded hover:bg-gray-100 transition-colors"
                >
                  <i className="bi bi-x-lg"></i>
                </button>
              </div>
            </div>

            {!showNewLocationForm ? (
              <ClientLocationsList
                locations={manualOrderData.customerLocations}
                selectedLocationId={manualOrderData.selectedLocation?.id}
                loading={loadingClientLocations}
                onSelectLocation={(location) => {
                  // 1. CIERRE INMEDIATO Y SELECCIÓN OPTIMISTA (0 ms de espera)
                  const rawFee = location.tarifa && !isNaN(parseFloat(location.tarifa)) ? location.tarifa : '1.25'
                  const hasNoCoords = !location.latlong || location.latlong.startsWith('pluscode:')
                  const isLegacyOne = !location.tarifa || rawFee === '1' || rawFee === '1.0' || rawFee === '1.00'
                  const currentFee = (hasNoCoords || isLegacyOne) ? '1.25' : rawFee
                  const initialSelected = { ...location, tarifa: currentFee } as ClientLocation

                  setManualOrderData(prev => ({ ...prev, selectedLocation: initialSelected, customDeliveryCost: null }))
                  setShowLocationModal(false)

                  // 2. Si no tiene coordenadas válidas o es pluscode, no calcular tarifa por mapa
                  if (!location.latlong || location.latlong.startsWith('pluscode:')) {
                    return
                  }

                  // 3. Si hay coordenadas, verificar tarifa en segundo plano (sin bloquear la UI)
                  const [lat, lng] = location.latlong.split(',').map(coord => parseFloat(coord.trim()))
                  if (isNaN(lat) || isNaN(lng)) {
                    return
                  }

                  setCalculatingTariff(true)
                  calculateDeliveryFee({ lat, lng })
                    .then(({ fee, zoneName }) => {
                      const feeStr = (typeof fee === 'number' ? fee : parseFloat(currentFee)).toString()
                      const updatedLocation = { ...location, tarifa: feeStr, sector: zoneName || location.sector } as ClientLocation

                      setManualOrderData(prev => {
                        if (prev.selectedLocation?.id === location.id) {
                          return { ...prev, selectedLocation: updatedLocation }
                        }
                        return prev
                      })
                    })
                    .catch(error => {
                      console.error('Error calculating delivery fee in background:', error)
                    })
                    .finally(() => {
                      setCalculatingTariff(false)
                    })
                }}
                onEditLocation={(location) => handleEditLocation(location as ClientLocation)}
                onDeleteLocation={(locationId) => handleDeleteLocation(locationId)}
                onAddNewLocation={() => setShowNewLocationForm(true)}
              />
            ) : (
              /* Formulario para nueva ubicación */
              <div>



                <div className="space-y-4">
                  {/* Etiqueta (opcional) */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1.5">
                      Etiqueta <span className="text-xs font-normal text-gray-400">(opcional)</span>
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        value={newLocationData.label}
                        onChange={(e) => setNewLocationData(prev => ({ ...prev, label: e.target.value }))}
                        placeholder="Ej: Casa, Trabajo, Oficina..."
                        maxLength={32}
                        className="w-full px-3 py-2 pr-8 border border-gray-300 rounded-md text-sm focus:ring-[#465945] focus:border-[#465945]"
                      />
                      {newLocationData.label && (
                        <button
                          type="button"
                          onClick={() => setNewLocationData(prev => ({ ...prev, label: '' }))}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 p-1"
                          title="Quitar etiqueta"
                        >
                          <i className="bi bi-x-lg text-xs"></i>
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {['Casa', 'Trabajo', 'Oficina', 'Local'].map((preset) => {
                        const isActive = newLocationData.label.trim().toLowerCase() === preset.toLowerCase()
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() =>
                              setNewLocationData(prev => ({
                                ...prev,
                                label: isActive ? '' : preset
                              }))
                            }
                            className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors border ${
                              isActive
                                ? 'bg-[#465945] text-white border-[#465945]'
                                : 'bg-white text-gray-600 border-gray-200 hover:border-[#465945]/50 hover:text-[#465945]'
                            }`}
                          >
                            {preset}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  {/* Referencia */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Referencia *
                    </label>
                    <textarea
                      value={newLocationData.referencia}
                      onChange={(e) => setNewLocationData(prev => ({ ...prev, referencia: e.target.value }))}
                      placeholder="Ej: Casa rosada esquinera, junto al parque central..."
                      rows={3}
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-blue-500 focus:border-blue-500 resize-vertical"
                    />
                  </div>

                  {/* Ubicación (Enlace, Coordenadas o Plus Code) */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Ubicación (Enlace, Coordenadas o Plus Code)
                    </label>
                    <div className="flex items-center w-full border border-gray-300 rounded-lg focus-within:ring-2 focus-within:ring-blue-500 focus-within:border-blue-500 bg-white overflow-hidden shadow-sm group">
                      <input
                        type="text"
                        value={newLocationData.latlong}
                        onChange={(e) => handleLocationInputChange(e.target.value)}
                        placeholder="Enlace de Maps, -1.8613, -79.9749 o 42W9+246"
                        className="flex-1 px-3 py-2.5 min-w-0 bg-transparent border-none focus:ring-0 text-sm outline-none"
                      />
                      <div className="flex gap-1 pr-1.5 pl-1 py-1 border-l border-gray-100 bg-gray-50/30 group-focus-within:bg-white transition-colors">
                        <button
                          onClick={() => setShowMapSelection(!showMapSelection)}
                          className={`h-8 w-8 flex items-center justify-center rounded-md transition-all duration-200 ${showMapSelection ? 'bg-gray-800 text-white shadow-inner' : 'bg-gray-100 text-gray-500 hover:bg-gray-200 hover:text-gray-900'}`}
                          type="button"
                          title="Seleccionar en mapa"
                        >
                          <i className={`bi ${showMapSelection ? 'bi-map-fill' : 'bi-map'} text-sm`}></i>
                        </button>
                        <button
                          onClick={handlePasteLocationFromClipboard}
                          className="h-8 w-8 flex items-center justify-center bg-gray-100 text-gray-500 rounded-md hover:bg-gray-200 hover:text-gray-900 transition-all duration-200"
                          type="button"
                          title="Pegar desde portapapeles"
                        >
                          <i className="bi bi-clipboard text-sm"></i>
                        </button>
                      </div>
                    </div>

                    {/* Selector de Mapa */}
                    {showMapSelection && (
                      <div className="mt-3 space-y-2 animate-fadeIn">
                        <div className="h-64 rounded-xl overflow-hidden border border-gray-300 relative bg-gray-50">
                          {(() => {
                            let lat = -1.861343;
                            let lng = -79.974945;
                            if (newLocationData.latlong && !newLocationData.latlong.startsWith('pluscode:')) {
                              const parts = newLocationData.latlong.split(',').map(p => parseFloat(p.trim()));
                              if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
                                lat = parts[0];
                                lng = parts[1];
                              }
                            }
                            return (
                              <GoogleMap
                                latitude={lat}
                                longitude={lng}
                                fixedCenterMarker={true}
                                onLocationChange={handleMapLocationChange}
                                height="100%"
                                zoom={17}
                              />
                            );
                          })()}
                          <button
                            type="button"
                            onClick={getCurrentGpsLocation}
                            disabled={isRequestingLocation}
                            className="absolute bottom-4 right-4 bg-white p-2 rounded-full shadow-lg text-gray-700 hover:bg-gray-100 transition-all z-20 disabled:bg-gray-100 disabled:text-gray-400"
                            title="Mi ubicación actual"
                          >
                            {isRequestingLocation ? (
                              <div className="w-5 h-5 border-2 border-gray-400 border-t-gray-800 rounded-full animate-spin"></div>
                            ) : (
                              <i className="bi bi-crosshair text-xl"></i>
                            )}
                          </button>
                        </div>
                      </div>
                    )}

                                      </div>
                  {/* Vista previa del mapa estático */}
                  {newLocationData.latlong && !showMapSelection && (
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">
                        Vista previa de ubicación
                      </label>
                      <div className="w-full h-48 bg-gray-200 rounded-md overflow-hidden">
                        {newLocationData.latlong.startsWith('pluscode:') ? (
                          <a
                            href={`https://www.google.com/maps/pluscodes/${newLocationData.latlong.replace('pluscode:', '')}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="w-full h-full flex flex-col items-center justify-center bg-blue-50 hover:bg-blue-100 transition-colors"
                          >
                            <i className="bi bi-geo-alt text-blue-500 text-3xl mb-2"></i>
                            <p className="text-blue-700 font-medium">Ver en Google Maps</p>
                            <p className="text-sm text-gray-600 mt-1">Código: {newLocationData.latlong.replace('pluscode:', '')}</p>
                            <p className="text-xs text-gray-500 mt-2">Haz clic para abrir en Google Maps</p>
                          </a>
                        ) : validateCoordinates(newLocationData.latlong) ? (
                          <img
                            src={`https://maps.googleapis.com/maps/api/staticmap?center=${newLocationData.latlong}&zoom=15&size=400x192&maptype=roadmap&markers=color:red%7C${newLocationData.latlong}&key=${GOOGLE_MAPS_API_KEY}`}
                            alt="Vista previa de ubicación"
                            className="w-full h-full object-cover"
                            onError={(e) => {
                              const target = e.target as HTMLImageElement;
                              target.style.display = 'none';
                              const parent = target.parentElement;
                              if (parent) {
                                parent.innerHTML = '<div class="w-full h-full flex items-center justify-center bg-gray-200"><i class="bi bi-geo-alt text-gray-400 text-2xl"></i></div>';
                              }
                            }}
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center bg-yellow-50">
                            <div className="text-center p-4">
                              <i className="bi bi-exclamation-triangle text-yellow-500 text-2xl mb-2"></i>
                              <p className="text-sm text-yellow-700">Formato de coordenadas no reconocido</p>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Mostrar el código Plus en un campo de solo lectura si está disponible */}
                      {newLocationData.latlong.startsWith('pluscode:') && (
                        <div className="mt-2">
                          <label className="block text-sm font-medium text-gray-700 mb-1">
                            Código Plus
                          </label>
                          <div className="bg-gray-100 p-2 rounded-md text-sm font-mono">
                            {newLocationData.latlong.replace('pluscode:', '')}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Tarifa - Mostrada dinámicamente */}
                  <div>
                    <div className="flex justify-between items-center bg-gray-50 p-3 rounded-lg border border-gray-200 shadow-sm">
                      <div className="flex flex-col">
                        <span className="text-[10px] text-gray-500 uppercase font-black tracking-widest mb-1">Zona</span>
                        <div className="flex items-center gap-2 flex-wrap">
                          <div className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${
                            newLocationData.isInactiveZone
                              ? 'bg-yellow-400 ring-2 ring-yellow-200'
                              : (newLocationData.sector && newLocationData.sector !== 'Fuera de cobertura' ? 'bg-green-500 animate-pulse' : 'bg-red-500')
                          }`}></div>
                          <span className="text-sm font-bold text-gray-900">{newLocationData.sector || 'Pendiente de ubicación'}</span>
                          {newLocationData.isInactiveZone && (
                            <span className="px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wider bg-amber-100 text-amber-800 rounded border border-amber-300 shadow-xs">
                              Inactiva
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="text-right border-l border-gray-200 pl-4">
                        <span className="text-[10px] text-gray-500 uppercase font-black tracking-widest mb-1">Costo Envío</span>
                        <div className="text-xl font-black text-blue-600">${newLocationData.tarifa}</div>
                      </div>
                    </div>
                  </div>

                  {/* Foto de referencia */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      Foto de referencia (opcional)
                    </label>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          setLocationImageFile(file);
                          const reader = new FileReader();
                          reader.onloadend = () => {
                            setLocationImagePreview(reader.result as string);
                          };
                          reader.readAsDataURL(file);
                        }
                      }}
                      className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-blue-500 focus:border-blue-500"
                    />
                    {locationImagePreview && (
                      <div className="mt-3">
                        <p className="text-sm text-gray-600 mb-2">Vista previa:</p>
                        <div className="relative w-full h-48 bg-gray-100 rounded-md overflow-hidden">
                          <img
                            src={locationImagePreview}
                            alt="Vista previa"
                            className="w-full h-full object-cover"
                          />
                          <button
                            onClick={() => {
                              setLocationImageFile(null);
                              setLocationImagePreview('');
                            }}
                            className="absolute top-2 right-2 bg-red-500 text-white p-2 rounded-full hover:bg-red-600 transition-colors"
                            type="button"
                          >
                            <i className="bi bi-x text-lg"></i>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Botones del formulario */}
                <div className="flex space-x-3 mt-6">
                  <button
                    onClick={() => {
                      setShowNewLocationForm(false);
                      setEditingLocationId(null);
                      setNewLocationData({
                        referencia: '',
                        tarifa: '1.25',
                        latlong: '',
                        photo: '',
                        sector: '',
                        label: ''
                      });
                      setLocationImageFile(null);
                      setLocationImagePreview('');
                    }}
                    className="flex-1 bg-gray-500 text-white py-2 px-4 rounded-md hover:bg-gray-600 transition-colors"
                    disabled={creatingLocation}
                  >
                    Volver
                  </button>

                  <button
                    onClick={() => editingLocationId ? handleSaveEditedLocation() : handleCreateLocation()}
                    disabled={creatingLocation}
                    className="flex-1 bg-green-600 text-white py-2 px-4 rounded-md hover:bg-green-700 transition-colors disabled:bg-gray-400 disabled:cursor-not-allowed"
                  >
                    {creatingLocation ? (
                      <>
                        <i className="bi bi-arrow-repeat animate-spin mr-2"></i>
                        Guardando...
                      </>
                    ) : (
                      <>
                        <i className="bi bi-save mr-2"></i>
                        {editingLocationId ? 'Actualizar ubicación' : 'Guardar ubicación'}
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal de selección de deliveries */}
      {showDeliveryModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-full max-w-md max-h-[80vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-semibold">Seleccionar delivery</h3>
              <button
                onClick={() => setShowDeliveryModal(false)}
                className="text-gray-500 hover:text-gray-700"
              >
                <i className="bi bi-x-lg"></i>
              </button>
            </div>

            <div className="space-y-3">
              {/* Opción "Sin asignar" */}
              <button
                onClick={() => {
                  setManualOrderData(prev => ({ ...prev, selectedDelivery: null }));
                  setShowDeliveryModal(false);
                }}
                className={`w-full p-3 rounded-lg border-2 transition-all flex items-center space-x-3 ${!manualOrderData.selectedDelivery
                  ? 'border-gray-500 bg-gray-50'
                  : 'border-gray-300 hover:border-gray-400 hover:bg-gray-50'
                  }`}
              >
                <div className="w-12 h-12 flex-shrink-0 rounded-full bg-gray-200 flex items-center justify-center">
                  <i className="bi bi-clock text-gray-400 text-lg"></i>
                </div>
                <div className="flex-1 text-left">
                  <p className="text-sm font-medium text-gray-700">Sin asignar</p>
                  <p className="text-xs text-gray-500">El pedido se asignará después</p>
                </div>
                {!manualOrderData.selectedDelivery && (
                  <i className="bi bi-check-circle text-gray-500"></i>
                )}
              </button>

              {/* Lista de deliveries activos */}
              {selectableDeliveries.length > 0 ? (
                selectableDeliveries.map((delivery) => (
                  <button
                    key={delivery.id}
                    onClick={() => {
                      setManualOrderData(prev => ({ ...prev, selectedDelivery: delivery }));
                      setShowDeliveryModal(false);
                    }}
                    className={`w-full p-3 rounded-lg border-2 transition-all flex items-center space-x-3 ${manualOrderData.selectedDelivery?.id === delivery.id
                      ? 'border-blue-500 bg-blue-50'
                      : 'border-gray-300 hover:border-gray-400 hover:bg-gray-50'
                      }`}
                  >
                    {/* Foto del delivery */}
                    <div className="w-12 h-12 flex-shrink-0 rounded-full overflow-hidden bg-gray-200 relative">
                      {delivery.fotoUrl ? (
                        <>
                          <img
                            src={delivery.fotoUrl}
                            alt={delivery.nombres}
                            className="w-full h-full object-cover"
                            onError={(e) => {
                              const target = e.target as HTMLImageElement;
                              target.style.display = 'none';
                              const parent = target.parentElement;
                              if (parent) {
                                const fallback = parent.querySelector('.avatar-fallback') as HTMLElement;
                                if (fallback) {
                                  fallback.style.display = 'flex';
                                }
                              }
                            }}
                          />
                          <div className="avatar-fallback absolute inset-0 hidden w-full h-full flex items-center justify-center bg-gray-200">
                            <i className="bi bi-person text-gray-400 text-lg"></i>
                          </div>
                        </>
                      ) : (
                        <div className="w-full h-full flex items-center justify-center bg-gray-200">
                          <i className="bi bi-person text-gray-400 text-lg"></i>
                        </div>
                      )}
                    </div>

                    <div className="flex-1 text-left">
                      <p className="text-sm font-medium text-gray-900">{delivery.nombres}</p>
                      <p className="text-xs text-gray-500">{delivery.celular}</p>
                    </div>

                    {manualOrderData.selectedDelivery?.id === delivery.id && (
                      <i className="bi bi-check-circle text-blue-500"></i>
                    )}
                  </button>
                ))
              ) : (
                <div className="p-4 text-center text-sm text-gray-500 bg-gray-50 rounded-lg">
                  No hay repartidores propios registrados para esta tienda.
                </div>
              )}

            </div>
          </div>
        </div>
      )}

      {/* Modal de edición de cliente */}
      {showEditClient && editingClient && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-full max-w-md">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-semibold">Editar cliente</h3>
              <button
                onClick={() => setShowEditClient(false)}
                className="text-gray-500 hover:text-gray-700"
              >
                <i className="bi bi-x-lg"></i>
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Teléfono <span className="text-red-500">*</span>
                </label>
                <input
                  type="tel"
                  value={editingClient.celular || ''}
                  onChange={(e) => setEditingClient(prev => prev ? { ...prev, celular: e.target.value } : null)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
                  placeholder="Ej: 0987654321"
                />
                <p className="mt-1 text-xs text-gray-500">Formato: 0987654321 o 027654321</p>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Nombre completo <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  value={editingClient.nombres || ''}
                  onChange={(e) => setEditingClient(prev => prev ? { ...prev, nombres: e.target.value } : null)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
                  placeholder="Nombre completo del cliente"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Correo (Opcional)
                </label>
                <input
                  type="email"
                  value={editingClient.email || ''}
                  onChange={(e) => setEditingClient(prev => prev ? { ...prev, email: e.target.value } : null)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
                  placeholder="ejemplo@correo.com"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Notas (Opcional)
                </label>
                <textarea
                  value={editingClient.notas || ''}
                  onChange={(e) => setEditingClient(prev => prev ? { ...prev, notas: e.target.value } : null)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
                  rows={3}
                  placeholder="Ej: Prefiere condimentos adicionales, entrega después de las 6 PM, etc."
                />
              </div>

              <div className="flex justify-end space-x-3 pt-4">
                <button
                  onClick={() => setShowEditClient(false)}
                  className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleUpdateClient}
                  disabled={!editingClient.nombres.trim() || updatingClient}
                  className="px-4 py-2 text-sm font-medium text-white bg-blue-600 border border-transparent rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {updatingClient ? (
                    <>
                      <i className="bi bi-arrow-repeat animate-spin mr-2"></i>
                      Guardando...
                    </>
                  ) : (
                    'Guardar cambios'
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de producto personalizado */}
      {showCustomProductModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-full max-w-md mx-4">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-semibold">Agregar producto personalizado</h3>
              <button
                onClick={() => {
                  setShowCustomProductModal(false)
                  setCustomProductData({ name: '', price: '', saveToCatalog: false })
                }}
                className="text-gray-500 hover:text-gray-700"
              >
                <i className="bi bi-x-lg"></i>
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Nombre del producto *
                </label>
                <input
                  type="text"
                  value={customProductData.name}
                  onChange={(e) => setCustomProductData(prev => ({ ...prev, name: e.target.value }))}
                  placeholder="Ej: Combo especial, Bebida personalizada, etc."
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-blue-500 focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Valor de tienda ($) *
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={customProductData.price}
                  onChange={(e) => setCustomProductData(prev => ({ ...prev, price: e.target.value }))}
                  placeholder="0.00"
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-blue-500 focus:border-blue-500"
                />
              </div>

              <div className={`border rounded-xl p-3.5 transition-colors ${
                customProductData.saveToCatalog
                  ? 'bg-emerald-50/80 border-emerald-200'
                  : 'bg-blue-50/80 border-blue-200'
              }`}>
                <label className="flex items-start gap-3 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={customProductData.saveToCatalog}
                    onChange={(e) => setCustomProductData(prev => ({ ...prev, saveToCatalog: e.target.checked }))}
                    className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                  />
                  <div className="space-y-1">
                    <span className={`text-sm font-semibold block ${
                      customProductData.saveToCatalog ? 'text-emerald-900' : 'text-gray-800'
                    }`}>
                      Guardar también en el catálogo
                    </span>
                    <p className={`text-xs leading-relaxed ${
                      customProductData.saveToCatalog ? 'text-emerald-700' : 'text-blue-800'
                    }`}>
                      <i className={`bi ${customProductData.saveToCatalog ? 'bi-check-circle-fill text-emerald-600' : 'bi-info-circle'} me-1.5`}></i>
                      {customProductData.saveToCatalog
                        ? 'Este producto se guardará en el catálogo de la tienda para futuras órdenes.'
                        : 'Este producto personalizado solo se agregará a esta orden específica y no se guardará en el catálogo.'}
                    </p>
                  </div>
                </label>
              </div>
            </div>

            <div className="flex space-x-3 mt-6">
              <button
                onClick={() => {
                  setShowCustomProductModal(false)
                  setCustomProductData({ name: '', price: '', saveToCatalog: false })
                }}
                disabled={isSavingCustomProduct}
                className="flex-1 bg-gray-500 text-white py-2 px-4 rounded-md hover:bg-gray-600 disabled:opacity-50 transition-colors"
              >
                Cancelar
              </button>
              <button
                onClick={addCustomProductToOrder}
                disabled={!customProductData.name.trim() || !customProductData.price.trim() || isSavingCustomProduct}
                className="flex-1 bg-blue-600 text-white py-2 px-4 rounded-md hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-2"
              >
                {isSavingCustomProduct ? (
                  <>
                    <span className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full inline-block"></span>
                    <span>Guardando...</span>
                  </>
                ) : (
                  <span>Agregar a la orden</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sidebar de Detalle de Cliente */}
      {showClientDetailSidebar && (
        <div className="fixed inset-0 z-[60] overflow-hidden" style={{ overscrollBehavior: 'contain', touchAction: 'pan-x pan-y' }}>
          {/* Backdrop */}
          <div 
            className="absolute inset-0 bg-black bg-opacity-50 transition-opacity" 
            onClick={() => setShowClientDetailSidebar(false)}
          ></div>

          {/* Slide-over panel */}
          <div 
            className="absolute inset-y-0 right-0 max-w-2xl w-full bg-white shadow-xl flex flex-col z-[61] transform transition-transform duration-300 ease-in-out"
            style={{ overscrollBehavior: 'contain', touchAction: 'pan-x pan-y' }}
          >
            {/* Header */}
            <div className="flex items-center justify-between p-4 border-b">
              <h3 className="text-lg font-semibold text-black flex items-center gap-2">
                <i className="bi bi-person-circle text-blue-600"></i>
                Información del Cliente
              </h3>
              <button
                onClick={() => setShowClientDetailSidebar(false)}
                className="p-2 hover:bg-gray-100 rounded-full text-gray-500 hover:text-gray-700"
              >
                <i className="bi bi-x-lg"></i>
              </button>
            </div>

            {/* Content */}
            <div 
              className="flex-1 overflow-y-auto p-4 space-y-6"
              style={{ overscrollBehavior: 'contain' }}
            >
              {/* Información General */}
              <div className="bg-gray-50 p-4 rounded-lg border border-gray-100 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
                    Datos Generales
                  </h4>
                  {!isEditingClientInDetail ? (
                    <button
                      type="button"
                      onClick={() => {
                        setDetailClientName(manualOrderData.customerName || '')
                        setDetailClientPhone(manualOrderData.customerPhone || '')
                        setDetailClientEmail(clientEmail || '')
                        setDetailClientNotes(clientNotes || '')
                        setIsEditingClientInDetail(true)
                      }}
                      className="text-xs text-blue-600 hover:text-blue-800 flex items-center gap-1 font-medium transition-colors"
                    >
                      <i className="bi bi-pencil-square"></i>
                      Editar
                    </button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleSaveClientDetail}
                        disabled={updatingClient}
                        className="text-xs bg-blue-600 text-white px-2 py-1 rounded hover:bg-blue-700 font-medium transition-colors flex items-center gap-1"
                      >
                        {updatingClient ? (
                          <>
                            <span className="animate-spin h-3 w-3 border-2 border-white border-t-transparent rounded-full inline-block"></span>
                            Guardando
                          </>
                        ) : (
                          'Guardar'
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsEditingClientInDetail(false)}
                        disabled={updatingClient}
                        className="text-xs bg-gray-200 text-gray-700 px-2 py-1 rounded hover:bg-gray-300 font-medium transition-colors"
                      >
                        Cancelar
                      </button>
                    </div>
                  )}
                </div>

                {isEditingClientInDetail ? (
                  <div className="space-y-3 text-sm text-black">
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">Nombre *</label>
                      <input
                        type="text"
                        value={detailClientName}
                        onChange={(e) => setDetailClientName(e.target.value)}
                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">Teléfono *</label>
                      <input
                        type="tel"
                        value={detailClientPhone}
                        onChange={(e) => setDetailClientPhone(e.target.value)}
                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 bg-white font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">Correo (Opcional)</label>
                      <input
                        type="email"
                        value={detailClientEmail}
                        onChange={(e) => setDetailClientEmail(e.target.value)}
                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 bg-white"
                        placeholder="ejemplo@correo.com"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-600 mb-1">Notas (Opcional)</label>
                      <textarea
                        value={detailClientNotes}
                        onChange={(e) => setDetailClientNotes(e.target.value)}
                        className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 bg-white"
                        rows={3}
                        placeholder="Ej: Prefiere condimentos adicionales, entrega después de las 6 PM, etc."
                      />
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-y-2 gap-x-4 text-sm">
                    <div className="text-gray-500">Nombre:</div>
                    <div className="font-medium text-gray-900 break-words flex items-center gap-1.5">
                      <span>{manualOrderData.customerName}</span>
                      {Boolean(manualOrderData.customerTelegramChatId) && (
                        <i className="bi bi-patch-check-fill text-[#229ED9] text-xs shrink-0" title="Cliente con Telegram vinculado"></i>
                      )}
                    </div>
                    
                    <div className="text-gray-500">Teléfono:</div>
                    <div className="font-medium text-gray-900 font-mono">{manualOrderData.customerPhone}</div>
                    
                    <div className="text-gray-500">Correo:</div>
                    <div className="font-medium text-gray-900 break-all">{clientEmail || <span className="text-gray-400 italic">No registrado</span>}</div>

                    {clientRegisterDate && (
                      <>
                        <div className="text-gray-500">Registrado el:</div>
                        <div className="font-medium text-gray-900">{clientRegisterDate}</div>
                      </>
                    )}

                    <div className="text-gray-500">Notas:</div>
                    <div className="font-medium text-gray-900 whitespace-pre-wrap break-words">{clientNotes || <span className="text-gray-400 italic">Sin notas</span>}</div>
                  </div>
                )}
              </div>

              {/* Últimos Pedidos */}
              <div className="space-y-3">
                <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider flex items-center justify-between">
                  <span>Últimos Pedidos</span>
                  <span className="bg-blue-100 text-blue-800 text-xs px-2 py-0.5 rounded-full font-medium">
                    {clientOrders.length}
                  </span>
                </h4>

                {loadingOrders ? (
                  <div className="flex flex-col items-center justify-center py-8 space-y-2">
                    <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-blue-600"></div>
                    <span className="text-xs text-gray-500 font-medium">Cargando historial...</span>
                  </div>
                ) : clientOrders.length === 0 ? (
                  <div className="text-center py-8 text-sm text-gray-400 bg-gray-50 rounded-lg border border-dashed border-gray-300">
                    No se encontraron pedidos anteriores
                  </div>
                ) : (
                  <div className="overflow-x-auto border border-gray-200 rounded-lg shadow-sm">
                    <table className="min-w-full divide-y divide-gray-200 text-sm text-black">
                      <thead className="bg-gray-50">
                        <tr>
                          <th scope="col" className="px-3 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">
                            Fecha
                          </th>
                          <th scope="col" className="px-3 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">
                            Lugar de entrega
                          </th>
                          <th scope="col" className="px-3 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">
                            Detalle
                          </th>
                          <th scope="col" className="px-3 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">
                            Pago
                          </th>
                          <th scope="col" className="px-3 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">
                            Estado
                          </th>
                          <th scope="col" className="px-3 py-2 text-right text-xs font-semibold text-gray-500 uppercase tracking-wider">
                            Total
                          </th>
                          <th scope="col" className="px-3 py-2 text-center text-xs font-semibold text-gray-500 uppercase tracking-wider">
                            Acción
                          </th>
                        </tr>
                      </thead>
                      <tbody className="bg-white divide-y divide-gray-200">
                        {clientOrders.map((ord: any) => (
                          <tr key={ord.id} className="hover:bg-gray-50 transition-colors">
                            <td className="px-3 py-2.5 whitespace-nowrap text-xs text-gray-900">
                              {formatOrderDate(ord.createdAt)}
                            </td>
                            <td className="px-3 py-2.5 text-xs text-gray-700 max-w-[200px] break-words">
                              <span className="font-semibold block text-gray-900">
                                {ord.delivery?.type === 'pickup' ? 'Retiro en Tienda' : 'Domicilio'}
                              </span>
                              {ord.delivery?.type === 'delivery' && (
                                <span className="text-[11px] text-gray-500 block leading-tight mt-0.5">
                                  {ord.delivery?.references || 'Sin referencia'}
                                  {ord.delivery?.sector && ` (${ord.delivery.sector})`}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-xs text-gray-700 max-w-[200px] break-words">
                              <div className="space-y-0.5">
                                {ord.items?.map((it: any, idx: number) => (
                                  <div key={idx} className="text-gray-900 leading-tight">
                                    <span className="font-semibold text-blue-600 mr-1">{it.quantity}x</span>
                                    <span>{it.name}</span>
                                    {it.variant && <span className="text-gray-500 text-[10px] ml-1">({it.variant})</span>}
                                  </div>
                                )) || <span className="text-gray-400 italic">Sin detalle</span>}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-xs text-gray-700">
                              <span className="capitalize font-medium text-gray-900 block">
                                {ord.payment?.method === 'cash' ? 'Efectivo' :
                                 ord.payment?.method === 'transfer' ? 'Transferencia' :
                                 ord.payment?.method === 'mixed' ? 'Mixto' :
                                 ord.payment?.method || 'N/A'}
                              </span>
                              {ord.payment?.method === 'transfer' && ord.payment?.selectedBank && (
                                <span className="text-[10px] text-gray-500 block leading-none mt-0.5">
                                  {ord.payment.selectedBank}
                                </span>
                              )}
                              {ord.payment?.method === 'mixed' && (
                                <span className="text-[10px] text-gray-500 block leading-none mt-0.5">
                                  Efect: ${ord.payment.cashAmount || 0} + Transf: ${ord.payment.transferAmount || 0}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${
                                ord.status === 'delivered' ? 'bg-green-100 text-green-800' :
                                ord.status === 'cancelled' ? 'bg-red-100 text-red-800' :
                                'bg-blue-100 text-blue-800'
                              }`}>
                                {ord.status === 'delivered' ? 'Entregado' :
                                 ord.status === 'cancelled' ? 'Cancelado' :
                                 ord.status || 'Pendiente'}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap text-right text-xs font-bold text-blue-600">
                              ${ord.total ? Number(ord.total).toFixed(2) : '0.00'}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap text-center text-xs">
                              <button
                                type="button"
                                onClick={() => handleRepeatOrder(ord)}
                                className="inline-flex items-center gap-1 bg-blue-50 text-blue-600 hover:bg-blue-100 px-2 py-1 rounded font-medium border border-blue-100 transition-colors"
                                title="Repetir este pedido"
                              >
                                <i className="bi bi-arrow-repeat text-sm"></i>
                                <span>Repetir</span>
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {showToast && (
        <div className="fixed top-4 right-4 z-[9999] animate-in fade-in slide-in-from-top-2 duration-300">
          <div className="bg-gray-800/90 text-white px-4 py-2 rounded-md shadow-sm flex items-center gap-2 backdrop-blur-sm">
            <div className="flex-1">
              <p className="text-xs font-medium">{toastMessage}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

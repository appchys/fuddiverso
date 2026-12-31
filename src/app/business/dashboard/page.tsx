'use client'

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import dynamic from 'next/dynamic'
import { Business, Order, Delivery, Product, BusinessAdministrator } from '@/types'
import { useBusinessAuth } from '@/contexts/BusinessAuthContext'
import { db } from '@/lib/firebase'
import { addDoc, collection, query, where, orderBy, limit, onSnapshot, doc, setDoc, updateDoc, deleteDoc, getDocs, runTransaction, serverTimestamp, Timestamp } from 'firebase/firestore'
import {
    getBusiness,
    getProductsByBusiness,
    getCachedProductsByBusiness,
    deleteOrder,
    getDelivery,
    getDeliveriesByStatus,
    updateOrderStatus,
    updateOrder,
    updateBusiness,
    getUserBusinessAccess,
    getCachedUserBusinessAccess,
    getTodayVisitsDocRef,
    getOrdersByBusinessPaginated,
    getOrdersByBusinessAndDate,
    uploadImage,
    addBusinessAdministrator,
    updateBusinessAdministrator,
    removeBusinessAdministrator,
    getBusinessesByIds,
    getProductsByIds,
    subscribeToBusiness,
    getCachedBusinessById,
    getProductsByBusinessFromLocalCache,
    normalizeWhatsAppConversationPhone
} from '@/lib/database'
import {
    sendWhatsAppToDelivery,
    getNextStatus
} from '@/components/WhatsAppUtils'
import { isStoreOpen, calculateManualStatusExpiry, getTodayDateString, pruneExpiredSpecialDays } from '@/lib/store-utils'
import { hasSharedProductsConfig, getSharedProductsConfigKey, getResolvedSharedProductsForBusiness } from '@/lib/shared-products'
import { useConnectionStatus } from '@/hooks/useConnectionStatus'
import { getOfflineQueue } from '@/lib/offline-queue'
import NotificationsBell from '@/components/NotificationsBell'
import DailyCheckInBanner from '@/components/DailyCheckInBanner'
import FavoriteIngredientsStockBar from '@/components/FavoriteIngredientsStockBar'
import { useOfflineQueue } from '@/hooks/useOfflineQueue'
import { auth } from '@/lib/firebase'
import { usePushNotifications } from '@/hooks/usePushNotifications'
import { useStockAlertMonitor } from '@/hooks/useStockAlertMonitor'
import DashboardSidebar from '@/components/DashboardSidebar'
import { optimizeImage } from '@/lib/image-utils'
import { logDebug } from '@/lib/debug-log'
import {
    connectBluetoothPrinter,
    disconnectBluetoothPrinter,
    getBluetoothPrinterStatus
} from '@/lib/bluetooth-print-utils'

// Dashboard-specific imports (extracted modules)
import {
    toSafeDate,
    toLocalDateInputValue,
    isActiveDashboardOrder,
    getConfiguredDeliveryTime,
    getStatusText,
    getStatusColor,
    autoAssignDeliveryForOrder,
    isPreviousActiveOrder,
    MUNCHYS_BUSINESS_ID,
} from './dashboard-utils'
import { OrderStatusColumn } from './OrderStatusColumn'
import { CollapsibleSection } from './CollapsibleSection'
import { OrderCard } from './OrderCard'
import { DeliveryStatusModal } from './DeliveryStatusModal'
import { CustomerContactModal } from './CustomerContactModal'
import { PrinterModal, PrintJob } from './PrinterModal'

// Lazy-loaded components
const ProductList = dynamic(() => import('@/components/ProductList'), { ssr: false })
const DayPreflightChecklist = dynamic(() => import('@/components/DayPreflightChecklist'), { ssr: false })
const OrderHistory = dynamic(() => import('@/components/OrderHistory'), {
    loading: () => (
        <div className="flex justify-center items-center py-12">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-red-600"></div>
        </div>
    ),
    ssr: false
})
const StatisticsView = dynamic(() => import('@/components/StatisticsView'), { ssr: false })
const WalletView = dynamic(() => import('@/components/WalletView'), { ssr: false })
const CostReports = dynamic(() => import('@/components/CostReports'), { ssr: false })
const BusinessProfileDashboard = dynamic(() => import('@/components/BusinessProfileDashboard'), { ssr: false })
const BusinessProfileEditor = dynamic(() => import('@/components/BusinessProfileEditor'), { ssr: false })
const AdministratorsManagementView = dynamic(() => import('@/components/AdministratorsManagementView'), { ssr: false })
const QRCodesContent = dynamic(() => import('@/app/business/qr-codes/qr-codes-content'), { ssr: false })
const ExpensesView = dynamic(() => import('@/components/ExpensesView'), { ssr: false })

import type { CheckoutSession, WhatsAppPreorderDraft } from '@/components/LiveCheckoutsPanel'
import { CheckoutSessionChatView } from '@/components/CheckoutSessionChatView'
import { WhatsAppChatPreorderView, type PreorderTabKey, type ResolvedWhatsAppClientProfile } from '@/components/WhatsAppChatPreorderView'
import { WhatsAppOrderNoticeCard } from '@/components/WhatsAppOrderNoticeCard'
const PaymentManagementModals = dynamic(() => import('@/components/PaymentManagementModals'), { ssr: false })
const ManualOrderSidebar = dynamic(() => import('@/components/ManualOrderSidebar'), { ssr: false })
const WhatsAppPendingModal = dynamic(() => import('@/components/WhatsAppPendingModal'), { ssr: false })
const StoreStatusAndScheduleModal = dynamic(() => import('@/components/StoreStatusAndScheduleModal'), { ssr: false })
import type { PendingWhatsAppConversation } from '@/components/WhatsAppPendingModal'
const LiveCheckoutsPanel = dynamic(
    () => import('@/components/LiveCheckoutsPanel').then(m => m.LiveCheckoutsPanel),
    {
        ssr: false,
        loading: () => (
            <div className="bg-white rounded-xl shadow-sm border border-blue-100/80 mb-6 lg:mb-0 flex flex-col flex-1 h-full min-h-0">
                <div className="shrink-0 w-full px-4 py-3 flex justify-between items-center bg-gradient-to-r from-blue-50/80 to-indigo-50/50 rounded-t-xl">
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <i className="bi bi-chat-dots-fill text-blue-600 text-base shrink-0"></i>
                        <h3 className="font-black text-gray-900 text-sm sm:text-base tracking-tight truncate">
                            Mensajes de hoy
                        </h3>
                    </div>
                </div>
                <div className="flex-1 min-h-0 flex flex-col bg-gray-50/40 border-t border-blue-100/60 rounded-b-xl">
                    <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 space-y-3" aria-label="Cargando mensajes">
                        {[0, 1, 2, 3].map((idx) => (
                            <div key={idx} className="bg-white rounded-xl border border-slate-200/70 p-3 shadow-2xs animate-pulse">
                                <div className="flex items-center gap-2.5">
                                    <div className="w-9 h-9 rounded-full bg-slate-200/80 shrink-0" />
                                    <div className="flex-1 min-w-0 space-y-2">
                                        <div className="flex items-center justify-between gap-2">
                                            <div className="h-3 bg-slate-200/80 rounded-md w-28" />
                                            <div className="h-2.5 bg-slate-100 rounded-md w-10" />
                                        </div>
                                        <div className="h-2.5 bg-slate-100 rounded-md w-4/5" />
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        )
    }
)

// Helper to get the display time for an order (24h HH:mm)
const getOrderDisplayTime = (order: Order) => {
    try {
        if (order.timing?.scheduledTime) {
            return order.timing.scheduledTime;
        }
        const date = toSafeDate(order.createdAt);
        return date.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit', hour12: false });
    } catch (e) {
        return '--:--';
    }
}

export default function TodayOrdersPage() {
    const router = useRouter()
    const { businessId, isAuthenticated, authLoading, logout, user, setBusinessId } = useBusinessAuth()

    // Monitoreo en tiempo real de stock para notificaciones cuando se oculta un producto o variante
    useStockAlertMonitor(businessId || null)

    // Dashboard Header State
    const [sidebarOpen, setSidebarOpen] = useState(false)
    const [businesses, setBusinesses] = useState<Business[]>([])
    const [loadingBusinesses, setLoadingBusinesses] = useState(false)
    const [businessesLoaded, setBusinessesLoaded] = useState(false)
    const [showBusinessDropdown, setShowBusinessDropdown] = useState(false)
    const [showMoreMenu, setShowMoreMenu] = useState(false)
    const [updatingStoreStatus, setUpdatingStoreStatus] = useState(false)
    const [savingStoreSchedule, setSavingStoreSchedule] = useState(false)
    const [updatingDeliveryTime, setUpdatingDeliveryTime] = useState(false)
    const [checkoutCount, setCheckoutCount] = useState(0)
    const [activeCheckoutCount, setActiveCheckoutCount] = useState(0)
    const [liveCheckoutsFullScreenOpen, setLiveCheckoutsFullScreenOpen] = useState(false)
    const [isDesktopLg, setIsDesktopLg] = useState(false)

    useEffect(() => {
        if (typeof window === 'undefined') return
        const mql = window.matchMedia('(min-width: 1024px)')
        const sync = () => setIsDesktopLg(mql.matches)
        sync()
        mql.addEventListener('change', sync)
        return () => mql.removeEventListener('change', sync)
    }, [])
    const [printMode, setPrintMode] = useState<'standard' | 'bluetooth'>('bluetooth')
    const [showPrinterPopover, setShowPrinterPopover] = useState(false)
    const [printerStatus, setPrinterStatus] = useState({ connected: false, deviceName: null as string | null })
    const [connectingPrinter, setConnectingPrinter] = useState(false)
    const [printerError, setPrinterError] = useState('')
    const [isSyncingOrders, setIsSyncingOrders] = useState(false)
    const [ordersRefreshTrigger, setOrdersRefreshTrigger] = useState(0)
    const [toast, setToast] = useState<{ show: boolean; message: string; icon?: string } | null>(null)
    const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const businessesRef = useRef<Business[]>(businesses)
    businessesRef.current = businesses

    const showToastMessage = (message: string, icon: string = 'bi-printer') => {
        if (toastTimeoutRef.current) {
            clearTimeout(toastTimeoutRef.current)
        }
        setToast({ show: true, message, icon })
        toastTimeoutRef.current = setTimeout(() => {
            setToast(null)
            toastTimeoutRef.current = null
        }, 2500)
    }
    const { queueStatus, retryFailed, clearFailed } = useOfflineQueue()
    const {
        online,
        pendingWrites,
        pendingTasks,
        syncing: connectivitySyncing,
        lastSyncedAt,
        checkNow
    } = useConnectionStatus()
    const [showSyncedNotice, setShowSyncedNotice] = useState(false)

    const queuePendingCount = (queueStatus?.pending || 0) + (queueStatus?.failed || 0)
    const totalPendingChanges = pendingWrites + Math.max(queuePendingCount, pendingTasks)
    const isCurrentlySyncing = isSyncingOrders || connectivitySyncing || ((queueStatus?.syncing || 0) > 0)

    useEffect(() => {
        if (online && lastSyncedAt && totalPendingChanges === 0 && !isCurrentlySyncing) {
            setShowSyncedNotice(true)
            const timer = setTimeout(() => setShowSyncedNotice(false), 3500)
            return () => clearTimeout(timer)
        }
    }, [online, lastSyncedAt, totalPendingChanges, isCurrentlySyncing])

    // Ref for business dropdown container
    const businessDropdownRef = useRef<HTMLDivElement>(null)
    const moreMenuRef = useRef<HTMLDivElement>(null)
    const printerContainerRef = useRef<HTMLDivElement>(null)
    const processingPrintJobsRef = useRef(new Set<string>())
    const printBridgeIdRef = useRef<string | null>(null)
    const ordersMapRef = useRef<Map<string, Order>>(new Map())
    const recentStatusUpdatesRef = useRef<Map<string, { status: Order['status'], timestamp: number }>>(new Map())
    const [printJobs, setPrintJobs] = useState<PrintJob[]>([])

    useEffect(() => {
        // Solo actualizar el estado si cambió: antes se creaba un objeto nuevo cada segundo
        // y se re-renderizaba todo el dashboard (3.500+ líneas) aunque nada hubiera cambiado.
        const refreshPrinterStatus = () => {
            const next = getBluetoothPrinterStatus()
            setPrinterStatus(prev =>
                prev.connected === next.connected && prev.deviceName === next.deviceName ? prev : next
            )
        }
        refreshPrinterStatus()
        const intervalId = window.setInterval(refreshPrinterStatus, 1000)
        return () => window.clearInterval(intervalId)
    }, [])

    const handleConnectPrinter = async () => {
        setConnectingPrinter(true)
        setPrinterError('')
        try {
            const connection = await connectBluetoothPrinter()
            setPrinterStatus({ connected: true, deviceName: connection.deviceName })
        } catch (error: any) {
            if (error?.name !== 'NotFoundError') {
                setPrinterError(error?.message || 'No se pudo conectar la impresora')
            }
        } finally {
            setConnectingPrinter(false)
        }
    }

    const handleDisconnectPrinter = () => {
        disconnectBluetoothPrinter()
        setPrinterStatus({ connected: false, deviceName: null })
    }

    // Notifications Hook
    const pushNotifications = usePushNotifications()
    const {
        permission = 'default',
        requestPermission = () => Promise.resolve('default'),
        showNotification = (options: { title: string; body: string; icon?: string }) =>
            console.log('Notificación simulada:', options),
        isSupported = false,
        isIOS = false,
        needsUserAction = false
    } = pushNotifications || {} as any

    // Sidebar State
    const [activeTab, setActiveTab] = useState<'orders' | 'profile' | 'admins' | 'reports' | 'qrcodes' | 'stats' | 'wallet' | 'checklist' | 'expenses'>('orders')
    const [profileSubTab, setProfileSubTab] = useState<'general' | 'products' | 'fidelizacion' | 'notifications' | 'admins' | 'configuracion' | 'sucursales'>('general')
    const [reportsSubTab, setReportsSubTab] = useState<'general' | 'costs'>('general')
    const [isTiendaMenuOpen, setIsTiendaMenuOpen] = useState(false)
    const [isReportsMenuOpen, setIsReportsMenuOpen] = useState(false)
    const [summaryExpanded, setSummaryExpanded] = useState(false)

    // Load today's expenses — DEFERRED: subscribe after 3s to reduce initial burst
    const [todayExpenses, setTodayExpenses] = useState<any[]>([])

    useEffect(() => {
        if (!businessId) return

        const timer = setTimeout(() => {
            const now = new Date()
            const todayStr = now.toISOString().split('T')[0]

            const q = query(
                collection(db, 'expenses'),
                where('businessId', '==', businessId),
                where('date', '==', todayStr)
            )

            const unsubscribe = onSnapshot(q, (snapshot) => {
                const data = snapshot.docs.map(doc => ({
                    id: doc.id,
                    ...doc.data()
                }))
                setTodayExpenses(data)
            }, (error) => {
                console.error("Error listening to expenses:", error)
            })

            // Store cleanup for when the effect is cleaned up
            cleanupRef.current = unsubscribe
        }, 3000)

        const cleanupRef = { current: () => {} }

        return () => {
            clearTimeout(timer)
            cleanupRef.current()
        }
    }, [businessId])


    // Read tab from URL on mount (deep-link support)
    useEffect(() => {
        const params = new URLSearchParams(window.location.search)
        const tab = params.get('tab')
        if (tab) {
            setActiveTab(tab as any)
            const pSub = params.get('profileSubTab')
            if (pSub) setProfileSubTab(pSub as any)
            const rSub = params.get('reportsSubTab')
            if (rSub) setReportsSubTab(rSub as any)
        }
        
        const savedPrintMode = localStorage.getItem('fuddi_print_mode')
        if (savedPrintMode === 'bluetooth' || savedPrintMode === 'standard') {
            setPrintMode(savedPrintMode)
        } else {
            setPrintMode('bluetooth')
        }
    }, [])

    const togglePrintMode = () => {
        const newMode = printMode === 'standard' ? 'bluetooth' : 'standard'
        setPrintMode(newMode)
        localStorage.setItem('fuddi_print_mode', newMode)
    }

    // Core state
    const [orders, setOrders] = useState<Order[]>([])
    const [loading, setLoading] = useState(true)
    const [availableDeliveries, setAvailableDeliveries] = useState<Delivery[]>([])
    const [business, setBusiness] = useState<Business | null>(null)
    const [copiedLink, setCopiedLink] = useState(false)
    const [origin, setOrigin] = useState('')
    const [products, setProducts] = useState<Product[]>([])

    // Separar órdenes de hoy vs órdenes de días anteriores sin entregar
    const previousActiveOrders = useMemo(() => {
        return orders.filter(isPreviousActiveOrder)
    }, [orders])

    const todayOrders = useMemo(() => {
        return orders.filter(o => !isPreviousActiveOrder(o))
    }, [orders])

    const totalTodayExpenses = useMemo(() => {
        return todayExpenses.reduce((sum, e) => sum + (e.amount || 0), 0)
    }, [todayExpenses])

    const totalTodaySales = useMemo(() => {
        return todayOrders.reduce((acc, order) => {
            if (order.status === 'cancelled') return acc
            
            // Si tiene items, calcular lo que recibe la tienda
            if (order.items && order.items.length > 0) {
                const calculatedStoreTotal = order.items.reduce((sum, item) => {
                    const price = item.storeReceives || (item.price && item.commission ? item.price - item.commission : (item.product?.basePrice || item.product?.price || item.price || 0))
                    return sum + (price * (item.quantity || 1))
                }, 0)
                return acc + calculatedStoreTotal
            }
            
            // Fallback para órdenes sin items detallados (ej: antiguas o manuales simples)
            if (typeof order.subtotal === 'number') return acc + order.subtotal
            return acc + (order.total || 0)
        }, 0)
    }, [todayOrders])

    const totalTodayPublicSales = useMemo(() => {
        return todayOrders.reduce((acc, order) => {
            if (order.status === 'cancelled') return acc
            return acc + (order.total || 0)
        }, 0)
    }, [todayOrders])

    // Sub-tab state for Orders
    const [ordersSubTab, setOrdersSubTab] = useState<'today' | 'history'>('today')
    const [historicalOrders, setHistoricalOrders] = useState<Order[]>([])
    const [allUpcomingOrders, setAllUpcomingOrders] = useState<Order[]>([])
    const [historyLoading, setHistoryLoading] = useState(false)
    const [historyLoaded, setHistoryLoaded] = useState(false)
    const [lastHistoryDoc, setLastHistoryDoc] = useState<any>(null)
    const [hasMoreHistory, setHasMoreHistory] = useState(true)
    const [selectedHistoryDate, setSelectedHistoryDate] = useState('')
    const [dateFilteredOrders, setDateFilteredOrders] = useState<Order[]>([])
    const [dateFilterLoading, setDateFilterLoading] = useState(false)
    const historyDateRequestIdRef = useRef(0)

    const mergedHistoryOrders = useMemo(() => {
        const seen = new Set<string>()
        const merged: Order[] = []
        
        // Preponderancia a pedidos próximos
        allUpcomingOrders.forEach(o => {
            if (!seen.has(o.id)) {
                seen.add(o.id)
                merged.push(o)
            }
        })
        
        historicalOrders.forEach(o => {
            if (!seen.has(o.id)) {
                seen.add(o.id)
                merged.push(o)
            }
        })
        
        return merged
    }, [allUpcomingOrders, historicalOrders])

    // ... existing modal states ...
    const [paymentModalOpen, setPaymentModalOpen] = useState(false)
    const [selectedOrderForPayment, setSelectedOrderForPayment] = useState<Order | null>(null)

    const [deliveryStatusModalOpen, setDeliveryStatusModalOpen] = useState(false)
    const [selectedOrderForStatusModal, setSelectedOrderForStatusModal] = useState<Order | null>(null)

    const [manualOrderSidebarOpen, setManualOrderSidebarOpen] = useState(false)
    const [storeStatusModalOpen, setStoreStatusModalOpen] = useState(false)
    const [whatsappModalOpen, setWhatsappModalOpen] = useState(false)
    const [activeWhatsAppChatView, setActiveWhatsAppChatView] = useState<{
        docId: string
        conversation: PendingWhatsAppConversation
        initialTab?: PreorderTabKey
        resolvedProfile?: ResolvedWhatsAppClientProfile
        activeOrder?: any
        openedFromEmbeddedHistory?: boolean
    } | null>(null)
    const [activeCheckoutChatSession, setActiveCheckoutChatSession] = useState<CheckoutSession | null>(null)

    useEffect(() => {
        setWhatsappModalOpen(false)
        setActiveWhatsAppChatView(null)
        setActiveCheckoutChatSession(null)
    }, [activeTab])
    const [whatsappPendingConversations, setWhatsappPendingConversations] = useState<PendingWhatsAppConversation[]>([])
    const [whatsappLoading, setWhatsappLoading] = useState(true)
    const revivedWhatsAppIdsRef = useRef<Set<string>>(new Set())
    const [selectedWhatsAppConversation, setSelectedWhatsAppConversation] = useState<PendingWhatsAppConversation | null>(null)
    const [selectedWhatsAppDraft, setSelectedWhatsAppDraft] = useState<WhatsAppPreorderDraft | null>(null)
    const [manualSidebarMode, setManualSidebarMode] = useState<'create' | 'edit'>('create')
    const [selectedOrderForEdit, setSelectedOrderForEdit] = useState<Order | null>(null)

    const updateOrderEverywhere = (updatedOrder: Order) => {
        recentStatusUpdatesRef.current.set(updatedOrder.id, { status: updatedOrder.status, timestamp: Date.now() })
        const replaceOrder = (order: Order) => order.id === updatedOrder.id ? updatedOrder : order
        setOrders(prev => prev.map(replaceOrder))
        setHistoricalOrders(prev => prev.map(replaceOrder))
        setAllUpcomingOrders(prev => prev.map(replaceOrder))
        setDateFilteredOrders(prev => prev.map(replaceOrder))
        setSelectedOrderForPayment(prev => prev?.id === updatedOrder.id ? updatedOrder : prev)
        setSelectedOrderForStatusModal(prev => prev?.id === updatedOrder.id ? updatedOrder : prev)
        setSelectedOrderForEdit(prev => prev?.id === updatedOrder.id ? updatedOrder : prev)
        ordersMapRef.current.set(updatedOrder.id, updatedOrder)
    }

    const patchOrderEverywhere = (orderId: string, patch: (order: Order) => Order) => {
        const patchMatchingOrder = (order: Order) => {
            if (order.id !== orderId) return order
            const patched = patch(order)
            recentStatusUpdatesRef.current.set(orderId, { status: patched.status, timestamp: Date.now() })
            return patched
        }
        setOrders(prev => prev.map(patchMatchingOrder))
        setHistoricalOrders(prev => prev.map(patchMatchingOrder))
        setAllUpcomingOrders(prev => prev.map(patchMatchingOrder))
        setDateFilteredOrders(prev => prev.map(patchMatchingOrder))
        setSelectedOrderForPayment(prev => prev?.id === orderId ? patch(prev) : prev)
        setSelectedOrderForStatusModal(prev => prev?.id === orderId ? patch(prev) : prev)
        setSelectedOrderForEdit(prev => prev?.id === orderId ? patch(prev) : prev)
        const cached = ordersMapRef.current.get(orderId) || orders.find(o => o.id === orderId)
        if (cached) {
            const patchedCached = patch(cached)
            recentStatusUpdatesRef.current.set(orderId, { status: patchedCached.status, timestamp: Date.now() })
            ordersMapRef.current.set(orderId, patchedCached)
        }
    }

    const removeOrderEverywhere = (orderId: string) => {
        const removeOrder = (order: Order) => order.id !== orderId
        setOrders(prev => prev.filter(removeOrder))
        setHistoricalOrders(prev => prev.filter(removeOrder))
        setAllUpcomingOrders(prev => prev.filter(removeOrder))
        setDateFilteredOrders(prev => prev.filter(removeOrder))
        setSelectedOrderForPayment(prev => prev?.id === orderId ? null : prev)
        setSelectedOrderForStatusModal(prev => prev?.id === orderId ? null : prev)
        setSelectedOrderForEdit(prev => prev?.id === orderId ? null : prev)
        ordersMapRef.current.delete(orderId)
    }

    const [customerContactModalOpen, setCustomerContactModalOpen] = useState(false)
    const [selectedOrderForCustomerContact, setSelectedOrderForCustomerContact] = useState<Order | null>(null)

    // Cache de notas de clientes — DEFERRED: load after 5s to reduce initial burst
    const [clientsWithNotes, setClientsWithNotes] = useState<Record<string, string>>({})

    useEffect(() => {
        const timer = setTimeout(() => {
            const fetchNotesForCustomers = async () => {
                const allOrdersList = [...orders, ...allUpcomingOrders]
                if (allOrdersList.length === 0) return
                const { searchClientByPhone } = await import('@/lib/database')
                
                const phones = Array.from(new Set(
                    allOrdersList
                        .map(o => o.customer?.phone)
                        .filter((phone): phone is string => !!phone && phone.trim().length >= 9)
                ))

                // Filtrar los teléfonos que aún no hemos consultado
                const newPhones = phones.filter(phone => clientsWithNotes[phone] === undefined)

                if (newPhones.length === 0) return

                // Marcar todos como consultados provisionalmente de golpe para evitar peticiones duplicadas
                const provisionalNotes: Record<string, string> = {}
                for (const phone of newPhones) {
                    provisionalNotes[phone] = ''
                }
                setClientsWithNotes(prev => ({ ...prev, ...provisionalNotes }))

                // Buscar notas en paralelo
                try {
                    const results = await Promise.all(
                        newPhones.map(async (phone) => {
                            try {
                                const client = await searchClientByPhone(phone)
                                return { phone, notas: client?.notas || '' }
                            } catch (error) {
                                console.error(`Error fetching client notes for phone ${phone}:`, error)
                                return { phone, notas: '' }
                            }
                        })
                    )

                    // Construir mapa final y actualizar de una sola vez
                    const finalNotes: Record<string, string> = {}
                    for (const r of results) {
                        if (r.notas) {
                            finalNotes[r.phone] = r.notas
                        }
                    }
                    
                    if (Object.keys(finalNotes).length > 0) {
                        setClientsWithNotes(prev => ({ ...prev, ...finalNotes }))
                    }
                } catch (error) {
                    console.error("Error fetching notes in parallel:", error)
                }
            }

            fetchNotesForCustomers()
        }, 5000)

        return () => clearTimeout(timer)
    }, [orders, allUpcomingOrders])

    // ProductList specific state
    const [categories, setCategories] = useState<string[]>([])
    const [productsLoaded, setProductsLoaded] = useState(false)
    const [productsLoading, setProductsLoading] = useState(false)
    
    // Marca para saber si ya llegaron los productos desde la red para el negocio actual
    // (evita que una lectura tardía de la caché local pise datos más frescos).
    const productsFetchedForRef = useRef<string | null>(null)

    // Resetear productos cuando cambie el negocio/sucursal e hidratar AL INSTANTE desde caché:
    // 1) caché en memoria / sessionStorage (0 ms)
    // 2) si no hay, caché persistente de Firestore en IndexedDB (sin red)
    useEffect(() => {
        setProductsLoaded(false)
        productsFetchedForRef.current = null
        if (!businessId) {
            setProducts([])
            return
        }
        const cached = getCachedProductsByBusiness(businessId)
        setProducts(cached || [])
        if (cached) return

        let cancelled = false
        getProductsByBusinessFromLocalCache(businessId).then(local => {
            if (cancelled || !local || local.length === 0) return
            if (productsFetchedForRef.current === businessId) return
            setProducts(local)
        })
        return () => { cancelled = true }
    }, [businessId])

    // OPTIMIZADO: cargar productos propios de inmediato (sin esperar a que terminen los pedidos
    // ni un retardo artificial). La petición se deduplica en database.ts con el monitor de stock.
    useEffect(() => {
        if (!businessId) return
        let cancelled = false

        const fetchProducts = async () => {
            setProductsLoading(true)
            try {
                const productsData = await getProductsByBusiness(businessId)
                if (cancelled) return
                productsFetchedForRef.current = businessId
                // Conservar productos compartidos ya cargados (se gestionan en el efecto de abajo)
                setProducts(prev => [...productsData, ...prev.filter(p => (p as any).isShared)])
                setProductsLoaded(true)
            } catch (error) {
                console.error("Error fetching products", error)
            } finally {
                if (!cancelled) setProductsLoading(false)
            }
        }
        fetchProducts()

        return () => { cancelled = true }
    }, [businessId])

    // Productos compartidos de otras tiendas: en segundo plano, sin bloquear los propios.
    // Depende solo de la configuración de compartidos (no del objeto business completo) para no
    // relanzar consultas cada vez que el documento del negocio cambia.
    const sharedConfigKey = business?.id === businessId ? getSharedProductsConfigKey(business) : ''
    useEffect(() => {
        if (!businessId || !productsLoaded || !business || business.id !== businessId) return
        if (!hasSharedProductsConfig(business)) {
            setProducts(prev => prev.some(p => (p as any).isShared) ? prev.filter(p => !(p as any).isShared) : prev)
            return
        }
        let cancelled = false

        const fetchShared = async () => {
            try {
                const sharedProds = await getResolvedSharedProductsForBusiness(business)
                const ownerBizIds = Array.from(new Set(sharedProds.map(p => p.businessId).filter(Boolean)))
                const ownerBizs = ownerBizIds.length > 0 ? await getBusinessesByIds(ownerBizIds) : []
                if (cancelled) return
                const avShared = sharedProds
                    .filter(p => {
                        if (!p.isAvailable) return false
                        const ownerBiz = ownerBizs.find(b => b.id === p.businessId)
                        if (!ownerBiz) return false
                        if (ownerBiz.isActive === false) return false
                        return isStoreOpen(ownerBiz)
                    })
                    .map(p => {
                        const ownerBiz = ownerBizs.find(b => b.id === p.businessId)
                        return {
                            ...p,
                            category: 'Compartidos',
                            isShared: true,
                            originalBusinessId: p.businessId,
                            originalBusinessName: ownerBiz?.name || 'Otra tienda',
                            originalBusinessImage: ownerBiz?.image || null
                        }
                    })
                setProducts(prev => [...prev.filter(p => !(p as any).isShared), ...avShared])
            } catch (e) {
                console.error("Error loading shared products in dashboard:", e)
            }
        }
        fetchShared()

        return () => { cancelled = true }
    }, [businessId, productsLoaded, sharedConfigKey])

    useEffect(() => {
        if (business?.categories) {
            setCategories(business.categories)
        }
    }, [business])

    const showCol1 = useMemo(
        () => todayOrders.some(o => ['borrador', 'pending'].includes(o.status)),
        [todayOrders]
    );
    const showCol2 = useMemo(() => todayOrders.some(o => o.status === 'confirmed'), [todayOrders]);
    const showCol3 = useMemo(() => todayOrders.some(o => ['preparing', 'ready', 'on_way', 'delivered', 'cancelled'].includes(o.status)), [todayOrders]);
    const configuredDeliveryTime = getConfiguredDeliveryTime(business)
    const currentDeliveryTime = business?.deliveryTime ?? configuredDeliveryTime
    const isDeliveryTimeExtended = currentDeliveryTime > configuredDeliveryTime

    const handleProductsChange = (newProducts: Product[]) => {
        setProducts(prev => {
            const shared = prev.filter(p => (p as any).isShared)
            const ownOnly = newProducts.filter(p => !(p as any).isShared)
            return [...ownOnly, ...shared]
        })
    }

    const handleCategoriesChange = (newCategories: string[]) => {
        setCategories(newCategories)
    }

    const handleDirectUpdate = async (field: keyof Business, value: any) => {
        if (!business?.id) return
        try {
            await updateBusiness(business.id, { [field]: value })
            setBusiness(prev => prev ? { ...prev, [field]: value } : null)
            setEditedBusiness(prev => prev ? { ...prev, [field]: value } : prev)
        } catch (error) {
            console.error("Error updating business", error)
            throw error
        }
    }

    // === Profile Editing State (for BusinessProfileDashboard) ===
    const [editedBusiness, setEditedBusiness] = useState<Business | null>(null)
    const [isEditingProfile, setIsEditingProfile] = useState(false)
    const [uploadingCover, setUploadingCover] = useState(false)
    const [uploadingProfile, setUploadingProfile] = useState(false)
    const [uploadingLocation, setUploadingLocation] = useState(false)
    const [userRole, setUserRole] = useState<'owner' | 'admin' | 'manager' | 'atencion_cliente' | null>(null)
    const [currentUserPermissions, setCurrentUserPermissions] = useState<BusinessAdministrator['permissions'] | null>(null)
    const [savingProfile, setSavingProfile] = useState(false)
    const [showAddAdminModal, setShowAddAdminModal] = useState(false)
    const [newAdminData, setNewAdminData] = useState({
        email: '',
        password: '',
        role: 'admin' as 'admin' | 'manager' | 'atencion_cliente',
        permissions: {
            manageProducts: true,
            manageOrders: true,
            deleteOrders: true,
            managePromotions: false,
            manageAdmins: false,
            viewReports: true,
            manageInventory: false,
            viewFinances: false,
            editBusiness: false
        }
    })
    const [addingAdmin, setAddingAdmin] = useState(false)
    const [passwordAdminEmail, setPasswordAdminEmail] = useState<string | null>(null)
    const [adminPassword, setAdminPassword] = useState('')
    const [savingAdminPassword, setSavingAdminPassword] = useState(false)

    // Determine user role and permissions
    useEffect(() => {
        if (!business || !user) return
        const isOwner = business.ownerId === user.uid
        if (isOwner) {
            setUserRole('owner')
            setCurrentUserPermissions({
                manageOrders: true,
                deleteOrders: true,
                manageProducts: true,
                managePromotions: true,
                viewReports: true,
                manageInventory: true,
                viewFinances: true,
                editBusiness: true,
                manageAdmins: true
            })
        } else {
            const adminEntry = business.administrators?.find(a => a.email?.toLowerCase() === user.email?.toLowerCase())
            const role = (adminEntry?.role as any) || 'admin'
            setUserRole(role)
            setCurrentUserPermissions(adminEntry?.permissions || null)
        }
    }, [business, user])

    // Redirigir a orders si atencion_cliente intenta acceder a rutas restringidas
    useEffect(() => {
        if (userRole === 'atencion_cliente') {
            const restrictedTabs = ['stats', 'wallet', 'expenses', 'reports', 'admins']
            const restrictedProfileSubTabs = ['general', 'configuracion', 'sucursales', 'admins', 'fidelizacion']
            if (restrictedTabs.includes(activeTab)) {
                setActiveTab('orders')
            } else if (activeTab === 'profile' && restrictedProfileSubTabs.includes(profileSubTab)) {
                setActiveTab('orders')
            }
        }
    }, [userRole, activeTab, profileSubTab])

    const canManageAdmins = userRole === 'owner' || !!business?.administrators?.some(admin =>
        admin.email?.toLowerCase() === user?.email?.toLowerCase() && admin.permissions?.manageAdmins
    )

    const handleEditProfile = () => {
        setIsEditingProfile(true)
        setEditedBusiness(business ? { ...business } : null)
    }

    const handleCancelEdit = () => {
        setIsEditingProfile(false)
        setEditedBusiness(null)
    }

    const handleSaveProfile = async () => {
        if (!editedBusiness) return
        try {
            await updateBusiness(editedBusiness.id, editedBusiness)
            setBusiness(editedBusiness)
            setBusinesses(prev => prev.map(b => b.id === editedBusiness.id ? editedBusiness : b))
            setIsEditingProfile(false)
            setEditedBusiness(null)
            alert('Información actualizada exitosamente')
        } catch (error) {
            alert('Error al guardar los cambios. Inténtalo de nuevo.')
        }
    }

    const handleBusinessFieldChange = (field: keyof Business, value: any) => {
        if (!editedBusiness) return
        setEditedBusiness(prev => prev ? { ...prev, [field]: value } : prev)
    }

    const handleScheduleFieldChange = (day: string, key: 'open' | 'close' | 'isOpen', value: any) => {
        if (!editedBusiness) return
        const schedule = editedBusiness.schedule ? { ...editedBusiness.schedule } : {} as any
        const dayObj = schedule[day] ? { ...schedule[day] } : { open: '09:00', close: '18:00', isOpen: true }
        dayObj[key] = value
        schedule[day] = dayObj
        setEditedBusiness({ ...editedBusiness, schedule })
    }

    const handleToggleDayOpen = (day: string) => {
        if (!editedBusiness) return
        const schedule = editedBusiness.schedule ? { ...editedBusiness.schedule } : {} as any
        const dayObj = schedule[day] ? { ...schedule[day] } : { open: '09:00', close: '18:00', isOpen: true }
        dayObj.isOpen = !dayObj.isOpen
        schedule[day] = dayObj
        setEditedBusiness({ ...editedBusiness, schedule })
    }

    const handleCoverImageUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0]
        if (!file || !business) return
        setUploadingCover(true)
        try {
            const timestamp = Date.now()
            const optimizedBlob = await optimizeImage(file, 1200, 0.7, 'image/jpeg')
            const optimizedFile = new File(
                [optimizedBlob],
                `${timestamp}_${file.name.split('.')[0]}.jpg`,
                { type: optimizedBlob.type || 'image/jpeg' }
            )
            const path = `businesses/covers/${business.id}_${timestamp}_${file.name.split('.')[0]}.jpg`
            const imageUrl = await uploadImage(optimizedFile, path)
            await updateBusiness(business.id, { coverImage: imageUrl })
            const updatedBusiness = { ...business, coverImage: imageUrl }
            setBusiness(updatedBusiness)
            if (editedBusiness?.id === business.id) setEditedBusiness({ ...editedBusiness, coverImage: imageUrl })
            setBusinesses(prev => prev.map(b => b.id === business.id ? updatedBusiness : b))
        } catch (error) {
            alert('Error al subir la imagen de portada.')
        } finally {
            setUploadingCover(false)
        }
    }

    const handleProfileImageUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0]
        if (!file || !business) return
        setUploadingProfile(true)
        try {
            const timestamp = Date.now()
            const optimizedBlob = await optimizeImage(file, 500, 0.8, 'image/jpeg')
            const optimizedFile = new File(
                [optimizedBlob],
                `${timestamp}_${file.name.split('.')[0]}.jpg`,
                { type: optimizedBlob.type || 'image/jpeg' }
            )
            const path = `businesses/profiles/${business.id}_${timestamp}_${file.name.split('.')[0]}.jpg`
            const imageUrl = await uploadImage(optimizedFile, path)
            await updateBusiness(business.id, { image: imageUrl })
            const updatedBusiness = { ...business, image: imageUrl }
            setBusiness(updatedBusiness)
            if (editedBusiness?.id === business.id) setEditedBusiness({ ...editedBusiness, image: imageUrl })
            setBusinesses(prev => prev.map(b => b.id === business.id ? updatedBusiness : b))
        } catch (error) {
            alert('Error al subir la imagen de perfil.')
        } finally {
            setUploadingProfile(false)
        }
    }

    const handleLocationImageUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0]
        if (!file || !business) return
        setUploadingLocation(true)
        try {
            const timestamp = Date.now()
            const optimizedBlob = await optimizeImage(file, 800, 0.7, 'image/jpeg')
            const optimizedFile = new File(
                [optimizedBlob],
                `${timestamp}_${file.name.split('.')[0]}.jpg`,
                { type: optimizedBlob.type || 'image/jpeg' }
            )
            const path = `businesses/locations/${business.id}_${timestamp}_${file.name.split('.')[0]}.jpg`
            const imageUrl = await uploadImage(optimizedFile, path)
            await updateBusiness(business.id, { locationImage: imageUrl })
            const updatedBusiness = { ...business, locationImage: imageUrl }
            setBusiness(updatedBusiness)
            if (editedBusiness?.id === business.id) setEditedBusiness({ ...editedBusiness, locationImage: imageUrl })
            setBusinesses(prev => prev.map(b => b.id === business.id ? updatedBusiness : b))
        } catch (error) {
            alert('Error al subir la foto del local.')
        } finally {
            setUploadingLocation(false)
        }
    }

    const handleAddAdminData = async (adminData: {
        email: string
        password?: string
        role: 'admin' | 'manager' | 'atencion_cliente'
        permissions: BusinessAdministrator['permissions']
    }) => {
        if (!business) return
        const currentUser = auth.currentUser
        if (!currentUser) throw new Error('Usuario no autenticado')

        if (adminData.password && adminData.password.trim()) {
            const token = await currentUser.getIdToken()
            const response = await fetch('/api/business/admin-password', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`
                },
                body: JSON.stringify({
                    businessId: business.id,
                    email: adminData.email.trim(),
                    password: adminData.password,
                    role: adminData.role,
                    permissions: adminData.permissions
                })
            })
            const result = await response.json()
            if (!response.ok) {
                throw new Error(result.error || 'Error al crear el acceso del administrador')
            }
        } else {
            await addBusinessAdministrator(
                business.id,
                adminData.email.trim(),
                adminData.role,
                adminData.permissions,
                currentUser.uid
            )
        }

        const updatedBusiness = await getBusiness(business.id)
        if (updatedBusiness) {
            setBusiness(updatedBusiness)
            setBusinesses(prev => prev.map(b => b.id === business.id ? updatedBusiness : b))
        }
    }

    const handleUpdateAdminData = async (adminData: {
        email: string
        role: 'admin' | 'manager' | 'atencion_cliente'
        permissions: BusinessAdministrator['permissions']
    }) => {
        if (!business) return
        await updateBusinessAdministrator(
            business.id,
            adminData.email.trim(),
            adminData.role,
            adminData.permissions
        )

        const updatedBusiness = await getBusiness(business.id)
        if (updatedBusiness) {
            setBusiness(updatedBusiness)
            setBusinesses(prev => prev.map(b => b.id === business.id ? updatedBusiness : b))
        }
    }

    const handleSaveAdminPasswordData = async (email: string, password: string) => {
        if (!business) return
        const currentUser = auth.currentUser
        if (!currentUser) throw new Error('Usuario no autenticado')

        const token = await currentUser.getIdToken()
        const response = await fetch('/api/business/admin-password', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`
            },
            body: JSON.stringify({
                businessId: business.id,
                email: email.trim(),
                password: password
            })
        })
        const result = await response.json()
        if (!response.ok) {
            throw new Error(result.error || 'Error al guardar la contraseña')
        }

        const updatedBusiness = await getBusiness(business.id)
        if (updatedBusiness) {
            setBusiness(updatedBusiness)
            setBusinesses(prev => prev.map(b => b.id === business.id ? updatedBusiness : b))
        }
    }

    const handleRemoveAdmin = async (adminEmail: string) => {
        if (!business || !confirm('¿Estás seguro de que quieres remover este administrador?')) return
        try {
            await removeBusinessAdministrator(business.id, adminEmail)
            const updatedBusiness = await getBusiness(business.id)
            if (updatedBusiness) {
                setBusiness(updatedBusiness)
                setBusinesses(prev => prev.map(b => b.id === business.id ? updatedBusiness : b))
            }
        } catch (error: any) {
            alert(error.message || 'Error al remover administrador')
        }
    }

    const handleTransferOwnership = async (admin: any) => {
        if (!business || !user) return
        if (!admin.uid) {
            alert('Este administrador aún no ha vinculado su cuenta. No se puede transferir la propiedad.')
            return
        }
        if (!confirm(`¿Estás SEGURO de que quieres transferir la propiedad de "${business.name}" a ${admin.email}?`)) return
        try {
            const { transferBusinessOwnership } = await import('@/lib/database')
            await transferBusinessOwnership(business.id, admin.email, admin.uid, user.uid, user.email || '')
            alert('¡Propiedad transferida exitosamente! El dashboard se recargará.')
            window.location.reload()
        } catch (error: any) {
            alert(error.message || 'Error al transferir propiedad')
        }
    }

    // Handler for BusinessProfileEditor (Generales tab)
    const handleSaveProfileGeneral = async (updatedData: Partial<Business>) => {
        if (!business) return
        setSavingProfile(true)
        try {
            await updateBusiness(business.id, { ...updatedData, updatedAt: new Date() })
            setBusiness(prev => prev ? { ...prev, ...updatedData } : null)
            alert('Información actualizada exitosamente')
        } catch (error) {
            alert('Error al guardar los cambios. Inténtalo de nuevo.')
        } finally {
            setSavingProfile(false)
        }
    }

    // Auth protection
    useEffect(() => {
        if (!authLoading && !isAuthenticated) {
            router.replace('/business/login')
        }
    }, [authLoading, isAuthenticated, router])

    // Suscripción en tiempo real al negocio con hidratación inmediata (0 ms):
    // 1. Si ya está en memoria o en la lista de negocios del usuario, mostrarlo de inmediato.
    // 2. Suscribir con Firestore onSnapshot: emite primero desde la caché local (IndexedDB)
    //    y luego se actualiza con el servidor. Se limpia correctamente al desmontar o cambiar businessId.
    useEffect(() => {
        if (!businessId) {
            setBusiness(null)
            return
        }

        const cachedFromAccess = user?.uid ? getCachedUserBusinessAccess(user.uid) : null
        const fromAccess = cachedFromAccess
            ? ([...cachedFromAccess.ownedBusinesses, ...cachedFromAccess.adminBusinesses].find(b => b.id === businessId))
            : null
        const cached = getCachedBusinessById(businessId) || businessesRef.current.find(b => b.id === businessId) || fromAccess
        if (cached) {
            setBusiness(cached)
        }

        const unsubscribe = subscribeToBusiness(
            businessId,
            (businessData) => {
                if (businessData) {
                    setBusiness(businessData)
                }
            },
            (err) => {
                console.error("Error subscribing to business:", err)
            }
        )

        return () => {
            unsubscribe()
        }
    }, [businessId, user?.uid])

    // Auto-repair & cleanup effect for manual store status
    useEffect(() => {
        if (!business?.id || !business.manualStoreStatus) return

        const repairOrCleanup = async () => {
            // Case 1: Manual status exists but has no expiry → calculate and set one
            if (!business.manualStatusExpiry) {
                console.log('🔧 [Auto-repair] Manual status detected without expiry for:', business.name)
                const expiry = calculateManualStatusExpiry(business)
                if (expiry) {
                    try {
                        await updateBusiness(business.id, { manualStatusExpiry: expiry })
                        console.log('✅ [Auto-repair] Expiry set to:', expiry.toLocaleString('es-EC'))
                        setBusiness(prev => prev?.id === business.id ? { ...prev, manualStatusExpiry: expiry } : prev)
                    } catch (err) {
                        console.error('❌ [Auto-repair] Failed to update expiry:', err)
                    }
                } else {
                    console.warn('⚠️ [Auto-repair] Could not calculate expiry for:', business.name)
                }
                return
            }

            // Case 2: Manual status has expired → clean up both fields
            const expiry = toSafeDate(business.manualStatusExpiry)
            if (expiry && new Date() >= expiry) {
                console.log('🧹 [Cleanup] Manual status expired for:', business.name, '- clearing...')
                try {
                    await updateBusiness(business.id, { manualStoreStatus: null as any, manualStatusExpiry: null as any, manualCloseReason: null as any })
                    console.log('✅ [Cleanup] Manual status cleared for:', business.name)
                    setBusiness(prev => prev?.id === business.id ? { ...prev, manualStoreStatus: undefined, manualStatusExpiry: undefined, manualCloseReason: undefined } : prev)
                } catch (err) {
                    console.error('❌ [Cleanup] Failed to clear expired manual status:', err)
                }
            }
        }
        repairOrCleanup()
    }, [business?.id, business?.manualStoreStatus, !!business?.manualStatusExpiry])

    // Load visits count — DEFERRED: subscribe after 3s to reduce initial burst
    const [visitsCount, setVisitsCount] = useState(0)

    useEffect(() => {
        if (!businessId) return

        const timer = setTimeout(() => {
            const visitRef = getTodayVisitsDocRef(businessId)
            const unsubscribe = onSnapshot(visitRef, (docSnap) => {
                if (docSnap.exists()) {
                    const data = docSnap.data()
                    setVisitsCount(data.count || 0)
                } else {
                    setVisitsCount(0)
                }
            }, (error) => {
                console.error("Error listening to visits:", error)
            })

            cleanupRef.current = unsubscribe
        }, 3000)

        const cleanupRef = { current: () => {} }

        return () => {
            clearTimeout(timer)
            cleanupRef.current()
        }
    }, [businessId])





    // Fetch active deliveries
    useEffect(() => {
        const fetchDeliveries = async () => {
            try {
                const deliveries = await getDeliveriesByStatus('activo')
                setAvailableDeliveries(deliveries)
            } catch (error) {
                console.error("Error fetching deliveries", error)
            }
        }
        fetchDeliveries()
    }, [])

    // Real-time orders listener
    // Sound notification ref
    const isFirstOrdersLoad = React.useRef(true)
    const businessRef = React.useRef<Business | null>(business)
    businessRef.current = business
    const handlePrintRef = React.useRef<((order: Order, silent?: boolean) => Promise<void>) | null>(null)
    const autoPrintedOrderIdsRef = React.useRef<Set<string>>(new Set())
    const msgAudioCtxRef = React.useRef<AudioContext | null>(null)
    const lastMsgSoundAtRef = React.useRef<number>(0)

    const playNotificationSound = () => {
        try {
            const audio = new Audio('/notification-sound.mp3')
            audio.play().catch(e => console.log("Autoplay blocked or error:", e))
        } catch (e) {
            console.error("Error playing sound:", e)
        }
    }

    const playMessageNotificationSound = React.useCallback(() => {
        const now = Date.now()
        if (now - lastMsgSoundAtRef.current < 600) return
        lastMsgSoundAtRef.current = now

        try {
            const AudioCtx = window.AudioContext || (window as any).webkitAudioContext
            if (AudioCtx) {
                if (!msgAudioCtxRef.current || msgAudioCtxRef.current.state === 'closed') {
                    msgAudioCtxRef.current = new AudioCtx()
                }
                const ctx = msgAudioCtxRef.current
                if (ctx.state === 'suspended') {
                    void ctx.resume()
                }
                const t0 = ctx.currentTime
                // Dos notas suaves estilo mensaje de chat (Do6 -> Mi6)
                const notes = [
                    { freq: 1046.5, start: t0, duration: 0.11, peak: 0.18 },
                    { freq: 1318.5, start: t0 + 0.085, duration: 0.16, peak: 0.22 },
                ]
                notes.forEach(({ freq, start, duration, peak }) => {
                    const osc = ctx.createOscillator()
                    const gain = ctx.createGain()
                    osc.type = 'sine'
                    osc.frequency.setValueAtTime(freq, start)
                    gain.gain.setValueAtTime(0.0001, start)
                    gain.gain.exponentialRampToValueAtTime(peak, start + 0.015)
                    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration)
                    osc.connect(gain)
                    gain.connect(ctx.destination)
                    osc.start(start)
                    osc.stop(start + duration + 0.02)
                })
                return
            }
        } catch {
            // Fallback al audio mp3 si Web Audio API falla
        }
        try {
            const audio = new Audio('/notification-sound.mp3')
            audio.volume = 0.65
            audio.play().catch(() => {})
        } catch {
            // Ignorar bloqueo de autoplay
        }
    }, [])

    // Desbloquear AudioContext tras la primera interacción del usuario en el navegador
    useEffect(() => {
        const unlock = () => {
            if (msgAudioCtxRef.current && msgAudioCtxRef.current.state === 'suspended') {
                void msgAudioCtxRef.current.resume()
            }
        }
        window.addEventListener('pointerdown', unlock, { passive: true })
        window.addEventListener('keydown', unlock, { passive: true })
        return () => {
            window.removeEventListener('pointerdown', unlock)
            window.removeEventListener('keydown', unlock)
        }
    }, [])

    useEffect(() => {
        if (!businessId) return

        // Solo mostrar pantalla de carga en la primera apertura absoluta del dashboard
        setLoading(prev => business ? false : prev)
        isFirstOrdersLoad.current = true // Reset on business change
        autoPrintedOrderIdsRef.current.clear()

        // Timeout de seguridad: no mantener al usuario bloqueado en loading más de 1.5s ante latencia de red
        const safetyTimer = setTimeout(() => {
            setLoading(false)
        }, 1500)

        // Calculate start and end of today
        const now = new Date()
        const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate())
        const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)

        // Map to hold and merge orders from all queries
        ordersMapRef.current.clear()
        const ordersMap = ordersMapRef.current
        let activeQueryLoaded = false
        let createdQueryLoaded = false
        let scheduledQueryLoaded = false
        let multiStoreQueryLoaded = false

        const isActiveOrder = (order: Order) => ['borrador', 'pending', 'confirmed', 'preparing', 'ready', 'on_way'].includes(order.status)
        const isScheduledOrder = (order: Order) => order.timing?.type === 'scheduled' && Boolean(order.timing.scheduledDate)
        const getOrderReferenceDate = (order: Order) => order.timing?.type === 'scheduled' && order.timing.scheduledDate
            ? toSafeDate(order.timing.scheduledDate)
            : toSafeDate(order.createdAt)
        const isOrderForToday = (order: Order) => {
            if (order.status === 'delivered') {
                const deliveredDate = order.deliveredAt
                    ? toSafeDate(order.deliveredAt)
                    : (order.statusHistory?.deliveredAt ? toSafeDate(order.statusHistory.deliveredAt) : null)
                if (deliveredDate && deliveredDate >= startOfDay && deliveredDate < endOfDay) {
                    return true
                }
            }
            if (order.status === 'cancelled') {
                const cancelledDate = (order.statusHistory as any)?.cancelledAt
                    ? toSafeDate((order.statusHistory as any).cancelledAt)
                    : (order.updatedAt ? toSafeDate(order.updatedAt) : null)
                if (cancelledDate && cancelledDate >= startOfDay && cancelledDate < endOfDay) {
                    return true
                }
            }
            const orderDate = getOrderReferenceDate(order)
            return orderDate >= startOfDay && orderDate < endOfDay
        }
        const shouldShowInTodayOrders = (order: Order) => {
            if (isScheduledOrder(order)) return isOrderForToday(order)
            return isActiveOrder(order) || isOrderForToday(order)
        }

        const updateOrdersState = () => {
            const allMergedOrders = Array.from(ordersMap.values())

            // Scheduled orders only belong here when their scheduled date is today.
            const firestoreTodayOrders = allMergedOrders.filter(shouldShowInTodayOrders)

            // Preservar órdenes optimistas que aún no se hayan guardado en Firestore.
            // Una orden optimista se descarta cuando aparece su equivalente real en la data de Firestore.
            setOrders(prev => {
                const optimisticOrders = prev.filter(o => (o as any)._isOptimistic)
                const firestoreIds = new Set(firestoreTodayOrders.map(o => o.id))

                // Mantener solo las optimistas que NO tienen aún su versión real
                const stillPendingOptimistic = optimisticOrders.filter(opt => {
                    // Si por alguna razón el ID coincide exactamente, descartar la optimista
                    if (firestoreIds.has(opt.id)) return false

                    // Buscar una orden real que coincida en datos clave (mismo cliente + total + status + businessId)
                    const hasRealMatch = firestoreTodayOrders.some(real =>
                        real.customer?.phone === opt.customer?.phone &&
                        real.customer?.name === opt.customer?.name &&
                        Math.abs(real.total - opt.total) < 0.01 &&
                        real.status === opt.status &&
                        (real as any).businessId === (opt as any).businessId
                    )
                    return !hasRealMatch
                })

                // Sort by time (nearest first)
                const combined = [...firestoreTodayOrders, ...stillPendingOptimistic]
                combined.sort((a, b) => {
                    const getMinutes = (o: Order) => {
                        if (o.timing?.type === 'scheduled' && o.timing.scheduledTime) {
                            const [h, m] = o.timing.scheduledTime.split(':').map(Number);
                            return h * 60 + m;
                        }
                        const date = toSafeDate(o.createdAt);
                        return date.getHours() * 60 + date.getMinutes();
                    };
                    return getMinutes(a) - getMinutes(b);
                })

                return combined
            })
            
            // OPTIMIZACIÓN P0: Desbloquear carga tan pronto como respondan las órdenes activas, creadas hoy o programadas
            if (activeQueryLoaded || createdQueryLoaded || scheduledQueryLoaded) {
                setLoading(false)
            }
            if (activeQueryLoaded && createdQueryLoaded && scheduledQueryLoaded && multiStoreQueryLoaded) {
                isFirstOrdersLoad.current = false
            }
        }

        // OPTIMIZACIÓN P2: Microtask batching para evitar re-ordenamientos y re-renders múltiples cuando varios listeners reciben snapshots en el mismo tick
        // fallback por compatibilidad con Safari/iPhone antiguos: queueMicrotask no está disponible en todas las versiones
        let pendingBatchUpdate = false
        const scheduleUpdateOrdersState = () => {
            if (pendingBatchUpdate) return
            pendingBatchUpdate = true

            const flushUpdate = () => {
                pendingBatchUpdate = false
                updateOrdersState()
            }

            if (typeof queueMicrotask === 'function') {
                queueMicrotask(flushUpdate)
            } else {
                Promise.resolve().then(flushUpdate)
            }
        }

        const handleDocChanges = (snapshot: any, isListenerLoaded: boolean) => {
            if (!isListenerLoaded) return
            snapshot.docChanges().forEach((change: any) => {
                if (change.type === 'added' && !ordersMap.has(change.doc.id)) {
                    const orderData = change.doc.data() as Order

                    if (orderData.status !== 'borrador' && shouldShowInTodayOrders(orderData)) {
                        playNotificationSound()

                        // Auto-impresión al instante que entra la orden (sin intervención humana)
                        const ns = businessRef.current?.notificationSettings
                        const effectiveAutoPrintMode =
                            ns?.autoPrintMode ?? (ns?.autoPrintOnConfirm === false ? 'off' : 'on_confirm')
                        if (
                            effectiveAutoPrintMode === 'on_arrival' &&
                            !orderData.isPrinted &&
                            orderData.status !== 'cancelled' &&
                            orderData.status !== 'delivered' &&
                            !autoPrintedOrderIdsRef.current.has(change.doc.id)
                        ) {
                            autoPrintedOrderIdsRef.current.add(change.doc.id)
                            const fullOrder: Order = { ...orderData, id: change.doc.id }
                            void handlePrintRef.current?.(fullOrder, true)
                        }
                    }
                }
            })
        }

        const applyDocToOrdersMap = (docId: string, docData: any, hasPendingWrites: boolean = false) => {
            const recent = recentStatusUpdatesRef.current.get(docId)
            let orderToSave = { id: docId, ...docData, _hasPendingWrites: hasPendingWrites } as Order
            if (recent && Date.now() - recent.timestamp < 15000) {
                if (orderToSave.status !== recent.status) {
                    orderToSave = {
                        ...orderToSave,
                        status: recent.status
                    }
                } else {
                    recentStatusUpdatesRef.current.delete(docId)
                }
            }
            ordersMap.set(docId, orderToSave)
        }

        // Listener 1: Orders created today
        const qCreatedToday = query(
            collection(db, 'orders'),
            where('businessId', '==', businessId),
            where('createdAt', '>=', Timestamp.fromDate(startOfDay)),
            where('createdAt', '<', Timestamp.fromDate(endOfDay))
        )
        const unsubCreated = onSnapshot(qCreatedToday, { includeMetadataChanges: true }, (snapshot) => {
            handleDocChanges(snapshot, createdQueryLoaded)
            snapshot.docs.forEach(doc => {
                applyDocToOrdersMap(doc.id, doc.data(), doc.metadata.hasPendingWrites)
            })
            snapshot.docChanges().forEach(change => {
                if (change.type === 'removed') {
                    const existing = ordersMap.get(change.doc.id)
                    if (existing && shouldShowInTodayOrders(existing)) {
                        return
                    }
                    ordersMap.delete(change.doc.id)
                }
            })
            createdQueryLoaded = true
            scheduleUpdateOrdersState()
        }, (error) => {
            console.error("Error in unsubCreated:", error)
            createdQueryLoaded = true
            scheduleUpdateOrdersState()
        })

        // Listener 2: Active orders from any time (pending, preparing, etc.)
        const qActive = query(
            collection(db, 'orders'),
            where('businessId', '==', businessId),
            where('status', 'in', ['borrador', 'pending', 'confirmed', 'preparing', 'ready', 'on_way'])
        )
        const unsubActive = onSnapshot(qActive, { includeMetadataChanges: true }, (snapshot) => {
            handleDocChanges(snapshot, activeQueryLoaded)
            snapshot.docs.forEach(doc => {
                applyDocToOrdersMap(doc.id, doc.data(), doc.metadata.hasPendingWrites)
            })
            snapshot.docChanges().forEach(change => {
                if (change.type === 'removed') {
                    const existing = ordersMap.get(change.doc.id)
                    const recent = recentStatusUpdatesRef.current.get(change.doc.id)
                    // Si ya está en memoria o fue marcado recientemente como 'delivered' o 'cancelled',
                    // NO sobreescribir con datos obsoletos de la consulta de activas ni borrar si sigue perteneciendo a hoy
                    if (existing && (['delivered', 'cancelled'].includes(existing.status) || (recent && ['delivered', 'cancelled'].includes(recent.status)))) {
                        return
                    }

                    const orderData = change.doc.data() as Order
                    if (shouldShowInTodayOrders(orderData)) {
                        ordersMap.set(change.doc.id, { ...orderData, id: change.doc.id } as Order)
                    } else {
                        ordersMap.delete(change.doc.id)
                    }
                }
            })
            activeQueryLoaded = true
            scheduleUpdateOrdersState()
        }, (error) => {
            console.error("Error in unsubActive:", error)
            activeQueryLoaded = true
            scheduleUpdateOrdersState()
        })

        // Listener 3: Scheduled orders for today (estandarizado como Firestore Timestamp)
        const qScheduledToday = query(
            collection(db, 'orders'),
            where('businessId', '==', businessId),
            where('timing.type', '==', 'scheduled'),
            where('timing.scheduledDate', '>=', Timestamp.fromDate(startOfDay)),
            where('timing.scheduledDate', '<', Timestamp.fromDate(endOfDay))
        )
        const unsubScheduled = onSnapshot(qScheduledToday, (snapshot) => {
            handleDocChanges(snapshot, scheduledQueryLoaded)
            snapshot.docs.forEach(doc => {
                applyDocToOrdersMap(doc.id, doc.data(), (doc as any).metadata?.hasPendingWrites ?? false)
            })
            snapshot.docChanges().forEach(change => {
                if (change.type === 'removed') {
                    const existing = ordersMap.get(change.doc.id)
                    if (existing && shouldShowInTodayOrders(existing)) {
                        return
                    }
                    ordersMap.delete(change.doc.id)
                }
            })
            scheduledQueryLoaded = true
            scheduleUpdateOrdersState()
        }, (error) => {
            console.error("Error in unsubScheduled:", error)
            scheduledQueryLoaded = true
            scheduleUpdateOrdersState()
        })

        // Listener 4: Multi-store active orders where this business is a participant
        const qMultiStore = query(
            collection(db, 'orders'),
            where('businessIds', 'array-contains', businessId),
            where('status', 'in', ['borrador', 'pending', 'confirmed', 'preparing', 'ready', 'on_way'])
        )
        const unsubMultiStore = onSnapshot(qMultiStore, (snapshot) => {
            handleDocChanges(snapshot, multiStoreQueryLoaded)
            snapshot.docs.forEach(doc => {
                applyDocToOrdersMap(doc.id, doc.data(), (doc as any).metadata?.hasPendingWrites ?? false)
            })
            snapshot.docChanges().forEach(change => {
                if (change.type === 'removed') {
                    const existing = ordersMap.get(change.doc.id)
                    const recent = recentStatusUpdatesRef.current.get(change.doc.id)
                    if (existing && (['delivered', 'cancelled'].includes(existing.status) || (recent && ['delivered', 'cancelled'].includes(recent.status)))) {
                        return
                    }

                    const orderData = change.doc.data() as Order
                    if (shouldShowInTodayOrders(orderData)) {
                        ordersMap.set(change.doc.id, { ...orderData, id: change.doc.id } as Order)
                    } else {
                        ordersMap.delete(change.doc.id)
                    }
                }
            })
            multiStoreQueryLoaded = true
            scheduleUpdateOrdersState()
        }, (error) => {
            console.error("Error in unsubMultiStore:", error)
            multiStoreQueryLoaded = true
            scheduleUpdateOrdersState()
        })

        return () => {
            clearTimeout(safetyTimer)
            unsubCreated()
            unsubActive()
            unsubScheduled()
            unsubMultiStore()
        }
    }, [businessId, ordersRefreshTrigger])

    // Sincronizar órdenes optimistas cuando terminan de guardarse en Firestore
    useEffect(() => {
        const handleOptimisticSaved = (e: any) => {
            const { tempId, realOrderId } = e.detail || {}
            if (!tempId || !realOrderId) return
            setOrders(prev => {
                const hasReal = prev.some(o => o.id === realOrderId)
                if (hasReal) {
                    return prev.filter(o => o.id !== tempId)
                }
                return prev.map(o => {
                    if (o.id === tempId) {
                        return { ...o, id: realOrderId, _isOptimistic: false }
                    }
                    return o
                })
            })
        }

        const handleOptimisticFailed = (e: any) => {
            const { tempId } = e.detail || {}
            if (!tempId) return
            setOrders(prev => prev.filter(o => o.id !== tempId))
            alert('Hubo un error al guardar el pedido en la base de datos. Por favor inténtalo de nuevo.')
        }

        window.addEventListener('optimistic-order-saved', handleOptimisticSaved)
        window.addEventListener('optimistic-order-failed', handleOptimisticFailed)
        return () => {
            window.removeEventListener('optimistic-order-saved', handleOptimisticSaved)
            window.removeEventListener('optimistic-order-failed', handleOptimisticFailed)
        }
    }, [])

    // Fetch all upcoming orders (future scheduled)
    useEffect(() => {
        if (!businessId) return

        const now = new Date()
        const startOfTomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)

        const q = query(
            collection(db, 'orders'),
            where('businessId', '==', businessId),
            where('timing.type', '==', 'scheduled'),
            where('timing.scheduledDate', '>=', Timestamp.fromDate(startOfTomorrow)),
            orderBy('timing.scheduledDate', 'asc')
        )

        const unsubscribe = onSnapshot(q, (snapshot) => {
            const data = snapshot.docs.map(doc => ({
                id: doc.id,
                ...doc.data()
            })) as Order[]
            setAllUpcomingOrders(data)
        }, (error) => {
            console.error("Error fetching upcoming orders:", error)
        })

        return () => unsubscribe()
    }, [businessId])

    // Load History
    const loadHistory = async () => {
        if (!businessId || historyLoading || (historyLoaded && !hasMoreHistory)) return
        setHistoryLoading(true)
        try {
            // Obtenemos los pedidos para el historial de forma paginada
            const { orders: data, lastDoc } = await getOrdersByBusinessPaginated(businessId, 20, lastHistoryDoc)
            
            // Filtrar duplicados por si acaso
            setHistoricalOrders(prev => {
                const existingIds = new Set(prev.map(o => o.id))
                const newOrders = data.filter(o => !existingIds.has(o.id))
                return [...prev, ...newOrders]
            })
            
            setLastHistoryDoc(lastDoc)
            if (data.length < 20) {
                setHasMoreHistory(false)
            }
            setHistoryLoaded(true)
        } catch (error) {
            console.error("Error loading history", error)
        } finally {
            setHistoryLoading(false)
        }
    }

    // Buscar pedidos de una fecha específica en el historial (consulta directa a Firestore)
    const handleHistoryDateChange = useCallback(async (dateStr: string) => {
        const requestId = ++historyDateRequestIdRef.current
        setSelectedHistoryDate(dateStr)

        if (!dateStr || !businessId) {
            setDateFilteredOrders([])
            setDateFilterLoading(false)
            return
        }

        setDateFilterLoading(true)
        try {
            const data = await getOrdersByBusinessAndDate(businessId, dateStr)
            if (historyDateRequestIdRef.current === requestId) {
                setDateFilteredOrders(data)
            }
        } catch (error) {
            console.error("Error loading orders by date", error)
            if (historyDateRequestIdRef.current === requestId) {
                setDateFilteredOrders([])
            }
        } finally {
            if (historyDateRequestIdRef.current === requestId) {
                setDateFilterLoading(false)
            }
        }
    }, [businessId])

    // Reset history when business changes
    useEffect(() => {
        historyDateRequestIdRef.current += 1
        setHistoricalOrders([])
        setAllUpcomingOrders([])
        setLastHistoryDoc(null)
        setHasMoreHistory(true)
        setHistoryLoaded(false)
        setSelectedHistoryDate('')
        setDateFilteredOrders([])
        setDateFilterLoading(false)
    }, [businessId])

    useEffect(() => {
        if (ordersSubTab === 'history') {
            loadHistory()
        }
    }, [ordersSubTab, businessId])

    // Pre-cargar tiendas administradas desde cache local inmediatamente (0 ms)
    useEffect(() => {
        if (!user?.uid) return;
        const cached = getCachedUserBusinessAccess(user.uid);
        if (cached && cached.hasAccess) {
            const all = [...cached.ownedBusinesses, ...cached.adminBusinesses];
            const unique = all.filter((b: Business, i: number, self: Business[]) =>
                i === self.findIndex((x: Business) => x.id === b.id) && !b.isHidden
            );
            if (unique.length > 0) {
                setBusinesses(unique);
                setBusinessesLoaded(true);
            }
        }
    }, [user?.uid]);

    // Load all user businesses on demand when opening dropdown
    const loadUserBusinesses = useCallback(async (force = false) => {
        if (!user || !isAuthenticated) return;
        if (businessesLoaded && !force) return;
        setLoadingBusinesses(true);
        try {
            const businessAccess = await getUserBusinessAccess(user.email || '', user.uid, { bypassCache: force });
            if (businessAccess.hasAccess) {
                const all = [...businessAccess.ownedBusinesses, ...businessAccess.adminBusinesses];
                const unique = all.filter((b: Business, i: number, self: Business[]) =>
                    i === self.findIndex((x: Business) => x.id === b.id) && !b.isHidden
                );
                setBusinesses(unique);
                setBusinessesLoaded(true);
            }
        } catch (e) {
            console.error("Error loading businesses", e);
        } finally {
            setLoadingBusinesses(false);
        }
    }, [user, isAuthenticated, businessesLoaded]);

    const handleToggleBusinessDropdown = () => {
        const next = !showBusinessDropdown;
        setShowBusinessDropdown(next);
        if (next && !businessesLoaded && !loadingBusinesses) {
            loadUserBusinesses();
        }
    };

    // Close business dropdown when clicking outside
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (businessDropdownRef.current && !businessDropdownRef.current.contains(event.target as Node)) {
                setShowBusinessDropdown(false)
            }
        }

        if (showBusinessDropdown) {
            document.addEventListener('mousedown', handleClickOutside)
        }

        return () => {
            document.removeEventListener('mousedown', handleClickOutside)
        }
    }, [showBusinessDropdown])

    // Close more menu popover when clicking outside
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
                setShowMoreMenu(false)
            }
        }

        if (showMoreMenu) {
            document.addEventListener('mousedown', handleClickOutside)
        }

        return () => {
            document.removeEventListener('mousedown', handleClickOutside)
        }
    }, [showMoreMenu])

    // Close printer popover when clicking outside
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (printerContainerRef.current && !printerContainerRef.current.contains(event.target as Node)) {
                setShowPrinterPopover(false)
            }
        }

        if (showPrinterPopover) {
            document.addEventListener('mousedown', handleClickOutside)
        }

        return () => {
            document.removeEventListener('mousedown', handleClickOutside)
        }
    }, [showPrinterPopover])

    // Escuchar la cola de impresión del negocio en tiempo real
    useEffect(() => {
        if (!businessId) {
            setPrintJobs([])
            return
        }

        const jobsQuery = query(
            collection(db, 'printJobs'),
            where('businessId', '==', businessId)
        )

        const unsubscribe = onSnapshot(jobsQuery, (snapshot) => {
            // Limpiar automáticamente de Firestore los trabajos que ya finalizaron
            snapshot.docs.forEach((d) => {
                if (d.data().status === 'printed') {
                    deleteDoc(d.ref).catch(() => undefined)
                }
            })

            const list: PrintJob[] = snapshot.docs
                .map(d => ({
                    id: d.id,
                    ...d.data()
                } as PrintJob))
                .filter(job => job.status !== 'printed')

            list.sort((a, b) => {
                const dateA = toSafeDate(a.createdAt).getTime()
                const dateB = toSafeDate(b.createdAt).getTime()
                return dateB - dateA
            })

            setPrintJobs(list.slice(0, 50))
        }, (error) => {
            console.error('[Print Queue] Error escuchando cola de impresión:', error)
        })

        return () => unsubscribe()
    }, [businessId])

    // Dashboard Handlers
    const handleLogout = () => {
        logout()
        router.push('/business/login')
    }

    const handleBusinessChange = (newBusinessId: string) => {
        if (!newBusinessId || newBusinessId === businessId) return;
        const found = businesses.find(b => b.id === newBusinessId);
        if (found) {
            setBusiness(found);
        }
        setBusinessId(newBusinessId);
    }

    const handleSetStoreStatus = (newStatus: 'open' | 'closed' | null, reason?: string | null) => {
        if (!business?.id) return Promise.resolve()
        const targetBusinessId = business.id
        const previousState = {
            manualStoreStatus: business.manualStoreStatus,
            manualStatusExpiry: business.manualStatusExpiry,
            manualCloseReason: business.manualCloseReason,
        }

        let expiryTime: Date | null = null
        if (newStatus !== null) {
            expiryTime = calculateManualStatusExpiry(business, newStatus)
        }

        const cleanedReason =
            newStatus === 'closed' && typeof reason === 'string' && reason.trim().length > 0
                ? reason.trim().slice(0, 240)
                : null

        const optimisticPatch = {
            manualStoreStatus: newStatus,
            manualStatusExpiry: expiryTime || undefined,
            manualCloseReason: cleanedReason,
        }

        const applyStatus = (patch: Partial<Business>) => {
            setBusiness(prev => prev?.id === targetBusinessId ? { ...prev, ...patch } : prev)
            setBusinesses(prev => prev.map(b => b.id === targetBusinessId ? { ...b, ...patch } : b))
        }

        // Actualización optimista inmediata + guardado en segundo plano
        applyStatus(optimisticPatch)
        setUpdatingStoreStatus(true)

        const updateData: any = {
            manualStoreStatus: newStatus,
            manualStatusExpiry: expiryTime,
            manualCloseReason: cleanedReason
        }

        return updateBusiness(targetBusinessId, updateData)
            .then(() => {
                showToastMessage('Estado de tienda actualizado', 'bi-check-circle-fill')
            })
            .catch((e) => {
                console.error('❌ Error updating store status:', e)
                applyStatus(previousState)
                showToastMessage('No se pudo actualizar el estado de la tienda', 'bi-exclamation-triangle')
                throw e
            })
            .finally(() => {
                setUpdatingStoreStatus(false)
            })
    }

    const handleSaveStoreSchedule = (updatedSchedule: Business['schedule']) => {
        if (!business?.id) return Promise.resolve()
        const targetBusinessId = business.id
        const previousSchedule = business.schedule

        const applySchedule = (schedule: Business['schedule']) => {
            setBusiness(prev => prev?.id === targetBusinessId ? { ...prev, schedule } : prev)
            setEditedBusiness(prev => prev?.id === targetBusinessId ? { ...prev, schedule } : prev)
            setBusinesses(prev => prev.map(b => b.id === targetBusinessId ? { ...b, schedule } : b))
        }

        // Actualización optimista inmediata + guardado en segundo plano
        applySchedule(updatedSchedule)
        setSavingStoreSchedule(true)

        return updateBusiness(targetBusinessId, { schedule: updatedSchedule })
            .then(() => {
                showToastMessage('Horario guardado', 'bi-check-circle-fill')
            })
            .catch((e) => {
                console.error('❌ Error updating store schedule:', e)
                applySchedule(previousSchedule)
                showToastMessage('No se pudo guardar el horario', 'bi-exclamation-triangle')
                throw e
            })
            .finally(() => {
                setSavingStoreSchedule(false)
            })
    }

    const handleSaveSpecialDays = (updatedSpecialDays: NonNullable<Business['specialDays']>) => {
        if (!business?.id) return Promise.resolve()
        const targetBusinessId = business.id
        const todayStr = getTodayDateString(new Date())
        const cleaned = pruneExpiredSpecialDays(updatedSpecialDays, todayStr)
        const previousSpecialDays = business.specialDays
        const previousManual = {
            manualStoreStatus: business.manualStoreStatus,
            manualStatusExpiry: business.manualStatusExpiry,
            manualCloseReason: business.manualCloseReason,
        }
        const todaySpecial = cleaned[todayStr]
        const clearManualForToday = Boolean(todaySpecial && !todaySpecial.isOpen)

        const applyPatch = (patch: Partial<Business>) => {
            setBusiness(prev => prev?.id === targetBusinessId ? { ...prev, ...patch } : prev)
            setEditedBusiness(prev => prev?.id === targetBusinessId ? { ...prev, ...patch } : prev)
            setBusinesses(prev => prev.map(b => b.id === targetBusinessId ? { ...b, ...patch } : b))
        }

        const updateData: any = {
            specialDays: cleaned,
            ...(clearManualForToday
                ? {
                    manualStoreStatus: null,
                    manualStatusExpiry: null,
                    manualCloseReason: todaySpecial?.reason || null,
                }
                : {}),
        }

        applyPatch({
            specialDays: cleaned,
            ...(clearManualForToday
                ? {
                    manualStoreStatus: null,
                    manualStatusExpiry: undefined,
                    manualCloseReason: todaySpecial?.reason || null,
                }
                : {}),
        })

        return updateBusiness(targetBusinessId, updateData)
            .then(() => {
                showToastMessage('Días especiales actualizados', 'bi-check-circle-fill')
            })
            .catch((e) => {
                console.error('❌ Error updating special days:', e)
                applyPatch({
                    specialDays: previousSpecialDays,
                    ...previousManual,
                })
                showToastMessage('No se pudieron guardar los días especiales', 'bi-exclamation-triangle')
                throw e
            })
    }

    const handleUpdateDeliveryTime = (minutes: number) => {
        if (!business?.id) return Promise.resolve()
        const targetBusinessId = business.id
        const previousTimes = {
            deliveryTime: business.deliveryTime,
            defaultDeliveryTime: business.defaultDeliveryTime,
        }

        const baseTime = getConfiguredDeliveryTime(business)
        const currentTime = business.deliveryTime ?? baseTime
        const newTime = minutes === 0 ? baseTime : Math.max(1, currentTime + minutes)
        const updateData: Partial<Business> = { deliveryTime: newTime }

        if (business.defaultDeliveryTime == null) {
            updateData.defaultDeliveryTime = baseTime
        }

        const applyTimes = (patch: Partial<Business>) => {
            setBusiness(prev => prev?.id === targetBusinessId ? { ...prev, ...patch } : prev)
            setBusinesses(prev => prev.map(b => b.id === targetBusinessId ? { ...b, ...patch } : b))
        }

        applyTimes(updateData)
        setUpdatingDeliveryTime(true)

        return updateBusiness(targetBusinessId, updateData)
            .then(() => {
                showToastMessage(`Tiempo de preparación: ${newTime} min`, 'bi-check-circle-fill')
            })
            .catch((e) => {
                console.error('❌ Error updating delivery time:', e)
                applyTimes(previousTimes)
                showToastMessage('No se pudo actualizar el tiempo de preparación', 'bi-exclamation-triangle')
            })
            .finally(() => {
                setUpdatingDeliveryTime(false)
            })
    }

    const handleUpdatePreparationTime = async (orderId: string, minutes: number) => {
        patchOrderEverywhere(orderId, order => ({
            ...order,
            preparationTime: minutes,
            updatedAt: new Date(),
        }))

        try {
            await updateOrder(orderId, { preparationTime: minutes })
        } catch (error) {
            console.error('Error al actualizar tiempo de preparación:', error)
        }
    }

    const handleNewOrder = () => {
        // Notification bell callback
    }

    const handleStatusChange = async (orderId: string, newStatus: Order['status'], reason?: string) => {
        const previousOrder = orders.find(o => o.id === orderId)
            || historicalOrders.find(o => o.id === orderId)
            || allUpcomingOrders.find(o => o.id === orderId);

        if (!previousOrder) return;

        // Auto-asignación de delivery si la tienda lo tiene configurado como automático
        const isScheduled = previousOrder.timing?.type === 'scheduled';
        const isDelivery = previousOrder.delivery?.type === 'delivery';
        const hasNoDeliveryAssigned = !previousOrder.delivery?.assignedDelivery;
        const isAutoAssignMode = business?.deliveryAssignmentMode !== 'manual';

        let assignedDeliveryId: string | undefined = undefined;
        let deliveryPayload: any = null;

        if (isDelivery && hasNoDeliveryAssigned && isAutoAssignMode) {
            const isConfirmingImmediate = previousOrder.status === 'pending' && newStatus !== 'cancelled' && newStatus !== 'pending' && !isScheduled;
            const isPreparingScheduled = previousOrder.status === 'confirmed' && newStatus === 'preparing' && isScheduled;

            if (isConfirmingImmediate || isPreparingScheduled) {
                try {
                    assignedDeliveryId = await autoAssignDeliveryForOrder(previousOrder, business || undefined);
                    if (assignedDeliveryId) {
                        const dData = availableDeliveries.find(d => d.id === assignedDeliveryId) || await getDelivery(assignedDeliveryId);
                        if (dData) {
                            deliveryPayload = {
                                id: dData.id,
                                nombres: dData.nombres,
                                celular: dData.celular || '',
                                fotoUrl: dData.fotoUrl || '',
                                email: dData.email || ''
                            };
                        }
                    }
                } catch (assignError) {
                    console.error("Error auto-assigning delivery on status change:", assignError);
                }
            }
        }

        // Actualización optimista de la UI: reflejar el cambio de estado (y delivery asignado si aplica) inmediatamente
        patchOrderEverywhere(orderId, order => ({
            ...order,
            status: newStatus,
            updatedAt: new Date(),
            ...(newStatus === 'delivered' ? { deliveredAt: new Date() } : {}),
            ...(reason ? { cancellationReason: reason } : {}),
            ...(assignedDeliveryId ? {
                delivery: {
                    ...order.delivery,
                    assignedDelivery: assignedDeliveryId,
                    assignedDeliveryData: deliveryPayload,
                    acceptanceStatus: 'pending' as const
                }
            } : {})
        }))

        try {
            await updateOrderStatus(orderId, newStatus, reason, 'app')
            if (assignedDeliveryId) {
                const { commitWrite } = await import('@/lib/offlineWrite')
                await commitWrite(updateDoc(doc(db, 'orders', orderId), {
                    'delivery.assignedDelivery': assignedDeliveryId,
                    'delivery.assignedDeliveryData': deliveryPayload,
                    'delivery.acceptanceStatus': 'pending'
                }), { label: `autoAssignDelivery:${orderId}` })
            }

            if (newStatus === 'delivered' && whatsappPendingConversations.length > 0) {
                const orderClientId = String(previousOrder.customer?.id || '').trim()
                const orderPhoneDigits = String(previousOrder.customer?.phone || '').replace(/\D/g, '')
                const orderPhoneKey = orderPhoneDigits.length >= 9 ? orderPhoneDigits.slice(-9) : orderPhoneDigits

                const matchingConvs = whatsappPendingConversations.filter(conv => {
                    if (conv.status === 'closed') return false
                    if (orderClientId && conv.fuddiClientId && String(conv.fuddiClientId).trim() === orderClientId) {
                        return true
                    }
                    if (orderPhoneKey) {
                        const cDigits = String(conv.phone || conv.rawPhone || '').replace(/\D/g, '')
                        const cKey = cDigits.length >= 9 ? cDigits.slice(-9) : cDigits
                        if (cKey && cKey === orderPhoneKey) return true
                    }
                    return false
                })

                for (const conv of matchingConvs) {
                    void handleCloseWhatsAppConversation(conv.docId)
                }
            }
        } catch (error) {
            console.error("Error updating status:", error)
            // Solo alertar y revertir si no fue por desconexión
            if (typeof navigator !== 'undefined' && navigator.onLine) {
                updateOrderEverywhere(previousOrder)
                alert("Error al actualizar estado")
            }
        }
    }

    const handleDeliveryStatusClick = useCallback((order: Order) => {
        setSelectedOrderForStatusModal(order)
        setDeliveryStatusModalOpen(true)
    }, [])

    const handleEditOrder = useCallback((order: Order) => {
        setSelectedOrderForEdit(order)
        setManualSidebarMode('edit')
        setManualOrderSidebarOpen(true)
    }, [])

    useEffect(() => {
        const bizId = business?.id || businessId
        if (!bizId) {
            setWhatsappPendingConversations([])
            setWhatsappLoading(false)
            return
        }
        // Esperar a que Firebase Auth termine de restaurar la sesión antes de suscribir a whatsappPending
        // (protegido por isBusinessMember en firestore.rules). De lo contrario, el primer render con
        // businessId desde localStorage falla con permission-denied y mata el onSnapshot permanentemente.
        if (!user?.uid) {
            if (!authLoading) {
                setWhatsappPendingConversations([])
                setWhatsappLoading(false)
            } else {
                setWhatsappLoading(true)
            }
            return
        }
        setWhatsappLoading(true)
        let isFirstWhatsAppSnapshot = true
        const prevConvMeta = new Map<string, { unreadCount: number; lastIncomingTs: number }>()
        const q = query(
            collection(db, 'businesses', bizId, 'whatsappPending'),
            orderBy('timestampMillis', 'desc'),
            limit(100)
        )
        const unsub = onSnapshot(q, (snap) => {
            const toRevive: Array<{ docId: string; timestampMillis: number }> = []
            let hasNewIncomingMessage = false
            const list: PendingWhatsAppConversation[] = snap.docs.map((d) => {
                const data = d.data() || {}
                const timestampMillis = typeof data.timestampMillis === 'number' ? data.timestampMillis : Date.now()
                const closedAtMillis = typeof data.closedAtMillis === 'number' ? data.closedAtMillis : null
                let status: 'pending' | 'confirmed' | 'closed' =
                    data.status === 'confirmed' || data.status === 'closed' ? data.status : 'pending'
                let reopenedAtMillis = typeof data.reopenedAtMillis === 'number' ? data.reopenedAtMillis : null

                // Si el cliente volvió a escribir después de archivar, la conversación revive
                if (status === 'closed' && closedAtMillis && timestampMillis > closedAtMillis + 1000) {
                    status = 'pending'
                    reopenedAtMillis = timestampMillis
                    toRevive.push({ docId: d.id, timestampMillis })
                }

                // Normalizar fuddiClientId: si por un bug anterior se guardó el objeto completo del cliente, extraer solo .id y reparar en Firestore
                const rawFuddiClientId = data.fuddiClientId
                let normalizedFuddiClientId = ''
                if (typeof rawFuddiClientId === 'string') {
                    normalizedFuddiClientId = rawFuddiClientId.trim()
                } else if (rawFuddiClientId && typeof rawFuddiClientId === 'object') {
                    normalizedFuddiClientId = typeof rawFuddiClientId.id === 'string' ? rawFuddiClientId.id.trim() : ''
                    updateDoc(d.ref, { fuddiClientId: normalizedFuddiClientId }).catch(() => {})
                }

                return {
                    docId: d.id,
                    id: data.id || d.id,
                    channel: (data.channel === 'instagram' || data.sourcePackage === 'instagram' || d.id.startsWith('ig:')) ? 'instagram' : 'whatsapp',
                    instagramSenderId: data.instagramSenderId || '',
                    instagramUsername: data.instagramUsername || null,
                    profilePictureUrl: typeof data.profilePictureUrl === 'string' && data.profilePictureUrl.trim() ? data.profilePictureUrl.trim() : null,
                    phone: data.phone || '',
                    rawPhone: data.rawPhone || '',
                    displayName: data.displayName || '',
                    effectiveName: data.effectiveName || '',
                    fuddiClientName: data.fuddiClientName || '',
                    fuddiClientId: normalizedFuddiClientId,
                    fuddiClientEmail: data.fuddiClientEmail || '',
                    fuddiClientNotes: data.fuddiClientNotes || '',
                    isRegisteredClient: Boolean(data.isRegisteredClient),
                    lastMessage: data.lastMessage || '',
                    recentMessages: Array.isArray(data.recentMessages) ? data.recentMessages : [],
                    sentReplies: Array.isArray(data.sentReplies) ? data.sentReplies : [],
                    chatHistory: Array.isArray(data.chatHistory) ? data.chatHistory : [],
                    canReplyDirectly: Boolean(data.canReplyDirectly),
                    pendingReply: data.pendingReply && typeof data.pendingReply === 'object' ? data.pendingReply : null,
                    detectedLocationLink: data.detectedLocationLink || null,
                    timestampMillis,
                    unreadCount: typeof data.unreadCount === 'number' ? data.unreadCount : 1,
                    status,
                    confirmedOrderId: data.confirmedOrderId || '',
                    confirmedOrderSource: data.confirmedOrderSource || '',
                    confirmedOrderTotal: typeof data.confirmedOrderTotal === 'number' ? data.confirmedOrderTotal : null,
                    confirmedOrderSummary: data.confirmedOrderSummary || '',
                    confirmedAtMillis: typeof data.confirmedAtMillis === 'number' ? data.confirmedAtMillis : null,
                    closedAtMillis: status === 'closed' ? closedAtMillis : null,
                    resolvedAtMillis: typeof data.resolvedAtMillis === 'number' ? data.resolvedAtMillis : null,
                    reopenedAtMillis,
                    preorderState: data.preorderState && typeof data.preorderState === 'object' ? data.preorderState : null,
                    labels: Array.isArray(data.labels)
                        ? data.labels.filter((l: any) => typeof l === 'string' && l.trim()).map((l: string) => l.trim())
                        : [],
                    aiPaused: Boolean(data.aiPaused),
                    aiPausedUntilMillis: typeof data.aiPausedUntilMillis === 'number' ? data.aiPausedUntilMillis : null,
                    contactPresence:
                        data.contactPresence === 'composing' || data.contactPresence === 'recording'
                            ? data.contactPresence
                            : null,
                    contactPresenceUpdatedAtMillis:
                        typeof data.contactPresenceUpdatedAtMillis === 'number'
                            ? data.contactPresenceUpdatedAtMillis
                            : null
                }
            })

            // Detectar si llegó un mensaje nuevo del cliente después de la carga inicial
            const nowMs = Date.now()
            list.forEach((conv) => {
                const hist = Array.isArray(conv.chatHistory) ? conv.chatHistory : []
                let lastIncomingTs = 0
                for (let i = hist.length - 1; i >= 0; i--) {
                    const m = hist[i]
                    if (m && !m.fromMe) {
                        lastIncomingTs = typeof m.timestampMillis === 'number' ? m.timestampMillis : conv.timestampMillis || 0
                        break
                    }
                }
                if (lastIncomingTs === 0 && hist.length === 0 && (conv.unreadCount || 0) > 0) {
                    lastIncomingTs = conv.timestampMillis || 0
                }
                const currentUnread = typeof conv.unreadCount === 'number' ? conv.unreadCount : 0
                const prev = prevConvMeta.get(conv.docId)

                if (!isFirstWhatsAppSnapshot && !snap.metadata.fromCache) {
                    if (!prev) {
                        if (
                            (currentUnread > 0 || lastIncomingTs > 0) &&
                            (conv.timestampMillis || 0) > nowMs - 60_000
                        ) {
                            hasNewIncomingMessage = true
                        }
                    } else if (
                        currentUnread > prev.unreadCount ||
                        (lastIncomingTs > prev.lastIncomingTs && lastIncomingTs > nowMs - 60_000)
                    ) {
                        hasNewIncomingMessage = true
                    }
                }
                prevConvMeta.set(conv.docId, { unreadCount: currentUnread, lastIncomingTs })
            })

            if (isFirstWhatsAppSnapshot && !snap.metadata.fromCache) {
                isFirstWhatsAppSnapshot = false
            } else if (hasNewIncomingMessage) {
                playMessageNotificationSound()
            }

            setWhatsappPendingConversations(list)
            setWhatsappLoading(false)

            // Persistir la reactivación (solo desde el servidor para evitar escrituras con caché obsoleta)
            if (!snap.metadata.fromCache) {
                toRevive.forEach(({ docId, timestampMillis }) => {
                    if (revivedWhatsAppIdsRef.current.has(docId)) return
                    revivedWhatsAppIdsRef.current.add(docId)
                    updateDoc(doc(db, 'businesses', bizId, 'whatsappPending', docId), {
                        status: 'pending',
                        reopenedAtMillis: timestampMillis,
                        closedAtMillis: null,
                        resolvedAtMillis: null
                    })
                        .catch((err) => console.error('Error reviving WhatsApp conversation:', err))
                        .finally(() => revivedWhatsAppIdsRef.current.delete(docId))
                })
            }
        }, (err) => {
            console.error('Error listening to whatsappPending:', err)
            setWhatsappLoading(false)
        })
        return () => unsub()
    }, [business?.id, businessId, user?.uid, authLoading])

    const isFuddiSupportChat = (c: PendingWhatsAppConversation) => {
        if (c.channel === 'instagram') return false
        const toKey = (val?: string) => {
            const digits = String(val || '').replace(/\D/g, '')
            return digits.length >= 9 ? digits.slice(-9) : digits
        }
        return [toKey(c.rawPhone), toKey(c.phone), toKey(c.docId), toKey(c.id)].includes('995661584')
    }

    const hasPendingPreorder = (c: PendingWhatsAppConversation): boolean => {
        if ((c.status || 'pending') === 'closed') return false
        const p = c.preorderState
        if (!p || typeof p !== 'object') return false
        const hasItems = Array.isArray(p.items) && p.items.length > 0
        const hasScheduled = p.timingType === 'scheduled' && Boolean(p.scheduledDate || p.scheduledTime)
        return hasItems || hasScheduled
    }

    const whatsappActivePendingCount = useMemo(() => {
        const startOfToday = new Date()
        startOfToday.setHours(0, 0, 0, 0)
        const startOfTodayMs = startOfToday.getTime()
        return whatsappPendingConversations.filter((c) => {
            if (isFuddiSupportChat(c)) return false
            if ((c.status || 'pending') !== 'pending') return false
            if (hasPendingPreorder(c)) return true
            const activityTs = Math.max(c.timestampMillis || 0, c.reopenedAtMillis || 0, c.confirmedAtMillis || 0)
            return activityTs >= startOfTodayMs
        }).length
    }, [whatsappPendingConversations])

    const whatsappUnreadChatsCount = useMemo(() => {
        const startOfToday = new Date()
        startOfToday.setHours(0, 0, 0, 0)
        const startOfTodayMs = startOfToday.getTime()
        return whatsappPendingConversations.filter((c) => {
            if (isFuddiSupportChat(c)) return false
            if ((c.status || 'pending') === 'closed' || (c.unreadCount || 0) <= 0) return false
            if (hasPendingPreorder(c)) return true
            const activityTs = Math.max(c.timestampMillis || 0, c.reopenedAtMillis || 0, c.confirmedAtMillis || 0)
            return activityTs >= startOfTodayMs
        }).length
    }, [whatsappPendingConversations])

    useEffect(() => {
        const bizId = business?.id
        if (!bizId) {
            setActiveCheckoutCount(0)
            return
        }
        const q = query(
            collection(db, 'checkoutProgress'),
            where('businessId', '==', bizId),
            orderBy('updatedAt', 'desc'),
            limit(30)
        )
        const unsub = onSnapshot(
            q,
            (snap) => {
                const startOfToday = new Date()
                startOfToday.setHours(0, 0, 0, 0)
                const startOfTodayMs = startOfToday.getTime()
                const count = snap.docs.filter((d) => {
                    const data = d.data()
                    if ((data.currentStep || 0) < 1) return false
                    if (data.status && data.status !== 'active') return false
                    const updatedMs = toSafeDate(data.updatedAt || data.createdAt).getTime()
                    return updatedMs >= startOfTodayMs
                }).length
                setActiveCheckoutCount(count)
            },
            () => {}
        )
        return () => unsub()
    }, [business?.id])

    const handleCloseWhatsAppConversation = useCallback(async (docId: string) => {
        if (!business?.id || !docId) return
        try {
            const nowMillis = Date.now()
            await updateDoc(doc(db, 'businesses', business.id, 'whatsappPending', docId), {
                status: 'closed',
                closedAtMillis: nowMillis,
                resolvedAtMillis: nowMillis,
                unreadCount: 0,
                preorderState: null
            })
        } catch (err) {
            console.error('Error closing WhatsApp conversation:', err)
        }
    }, [business?.id])

    const handleReopenWhatsAppConversation = useCallback(async (docId: string) => {
        if (!business?.id || !docId) return
        try {
            await updateDoc(doc(db, 'businesses', business.id, 'whatsappPending', docId), {
                status: 'pending',
                reopenedAtMillis: Date.now(),
                closedAtMillis: null,
                resolvedAtMillis: null
            })
        } catch (err) {
            console.error('Error reopening WhatsApp conversation:', err)
        }
    }, [business?.id])

    const handleConfirmWhatsAppConversation = useCallback(async (docId: string, orderObj?: any) => {
        if (!business?.id || !docId) return
        try {
            const nowMillis = Date.now()
            const itemsSummary = Array.isArray(orderObj?.items)
                ? orderObj.items
                    .map((it: any) => `${it?.quantity || 1}x ${it?.productName || it?.name || 'Producto'}`)
                    .join(', ')
                : ''
            await updateDoc(doc(db, 'businesses', business.id, 'whatsappPending', docId), {
                status: 'confirmed',
                confirmedOrderId: orderObj?.id ? String(orderObj.id) : '',
                confirmedOrderSource: orderObj?.createdByAdmin === false ? 'checkout' : 'manual',
                confirmedOrderTotal: typeof orderObj?.total === 'number' ? orderObj.total : null,
                confirmedOrderSummary: itemsSummary,
                confirmedAtMillis: nowMillis,
                resolvedAtMillis: nowMillis,
                reopenedAtMillis: null,
                unreadCount: 0,
                preorderState: null
            })
        } catch (err) {
            console.error('Error confirming WhatsApp conversation:', err)
        }
    }, [business?.id])

    const handleRemoveWhatsAppConversation = useCallback(async (docId: string) => {
        if (!business?.id || !docId) return
        try {
            await deleteDoc(doc(db, 'businesses', business.id, 'whatsappPending', docId))
        } catch (err) {
            console.error('Error removing WhatsApp pending conversation:', err)
        }
    }, [business?.id])

    const handleClearAllWhatsAppConversations = useCallback(async () => {
        const pendingOnes = whatsappPendingConversations.filter((c) => (c.status || 'pending') === 'pending')
        if (!business?.id || pendingOnes.length === 0) return
        try {
            const nowMillis = Date.now()
            await Promise.all(
                pendingOnes.map((c) =>
                    updateDoc(doc(db, 'businesses', business.id, 'whatsappPending', c.docId), {
                        status: 'closed',
                        closedAtMillis: nowMillis,
                        resolvedAtMillis: nowMillis,
                        unreadCount: 0,
                        preorderState: null
                    })
                )
            )
        } catch (err) {
            console.error('Error closing WhatsApp pending conversations:', err)
        }
    }, [business?.id, whatsappPendingConversations])

    // Auto-reconciliar conversaciones de WhatsApp con ventas de hoy (manuales o desde checkout)
    useEffect(() => {
        if (!business?.id || whatsappPendingConversations.length === 0 || todayOrders.length === 0) return
        const validTodayOrders = todayOrders.filter(
            (o: any) => o && o.id && !String(o.id).startsWith('temp-') && o.status !== 'cancelled' && o.status !== 'borrador'
        )
        if (validTodayOrders.length === 0) return

        whatsappPendingConversations.forEach((conv) => {
            const st = conv.status || 'pending'
            const needsOrderSync =
                st === 'pending' ||
                (st === 'confirmed' && (!conv.confirmedOrderId || String(conv.confirmedOrderId).startsWith('temp-')))
            if (!needsOrderSync) return

            const convPhone = normalizeWhatsAppConversationPhone(conv.phone || conv.rawPhone)
            const convClientId = typeof conv.fuddiClientId === 'string' ? conv.fuddiClientId.trim() : ''

            const matchedOrder = validTodayOrders.find((o: any) => {
                const orderPhone = normalizeWhatsAppConversationPhone(o.customer?.phone)
                const orderClientId = String(o.customer?.id || (o as any).clientId || '').trim()
                const phoneMatch = convPhone.length >= 9 && orderPhone === convPhone
                const clientMatch = Boolean(convClientId && orderClientId && convClientId === orderClientId)
                if (!phoneMatch && !clientMatch) return false

                const minOrderMillis = Math.max(conv.reopenedAtMillis || 0, conv.closedAtMillis || 0)
                if (minOrderMillis > 0) {
                    if (conv.confirmedOrderId && String(o.id) === String(conv.confirmedOrderId)) {
                        return false
                    }
                    const rawCreated = o.createdAt as any
                    const orderMillis = rawCreated?.toDate
                        ? rawCreated.toDate().getTime()
                        : rawCreated instanceof Date
                            ? rawCreated.getTime()
                            : typeof rawCreated?.seconds === 'number'
                                ? rawCreated.seconds * 1000
                                : typeof rawCreated === 'number'
                                    ? rawCreated
                                    : typeof rawCreated === 'string'
                                        ? (new Date(rawCreated).getTime() || 0)
                                        : 0
                    if (orderMillis <= 0 || orderMillis <= minOrderMillis) {
                        return false
                    }
                }
                return true
            })

            if (matchedOrder && conv.confirmedOrderId !== matchedOrder.id) {
                void handleConfirmWhatsAppConversation(conv.docId, matchedOrder)
            }
        })
    }, [business?.id, whatsappPendingConversations, todayOrders, handleConfirmWhatsAppConversation])

    const handleCustomerClick = useCallback((order: Order) => {
        setSelectedOrderForCustomerContact(order)
        setCustomerContactModalOpen(true)
    }, [])

    const handleDeliveryAssignment = useCallback(async (orderId: string, deliveryId: string) => {
        try {
            let deliveryPayload: any = null
            if (deliveryId) {
                const found = availableDeliveries.find(d => d.id === deliveryId)
                const dData = found || await getDelivery(deliveryId)
                if (dData) {
                    deliveryPayload = {
                        id: dData.id,
                        nombres: dData.nombres,
                        celular: dData.celular || '',
                        fotoUrl: dData.fotoUrl || '',
                        email: dData.email || ''
                    }
                }
            }

            const orderRef = doc(db, 'orders', orderId)
            const currentOrder =
                orders.find(o => o.id === orderId) ||
                historicalOrders.find(o => o.id === orderId) ||
                allUpcomingOrders.find(o => o.id === orderId) ||
                (selectedOrderForStatusModal?.id === orderId ? selectedOrderForStatusModal : undefined)
            const previousDeliveryId = currentOrder?.delivery?.assignedDelivery || ''
            const isDifferentDelivery = !deliveryId || previousDeliveryId !== deliveryId

            const applyDeliveryUpdate = (order: Order) => order.id === orderId
                ? {
                    ...order,
                    delivery: {
                        ...order.delivery,
                        assignedDelivery: deliveryId || undefined,
                        assignedDeliveryData: deliveryPayload,
                        acceptanceStatus: 'pending' as const,
                        ...(isDifferentDelivery
                            ? { whatsappNotifiedAt: null, whatsappNotifiedDeliveryId: null }
                            : {})
                    }
                }
                : order
            setOrders(prev => prev.map(applyDeliveryUpdate))
            setHistoricalOrders(prev => prev.map(applyDeliveryUpdate))
            setAllUpcomingOrders(prev => prev.map(applyDeliveryUpdate))
            setSelectedOrderForStatusModal(prev => prev?.id === orderId ? applyDeliveryUpdate(prev) : prev)

            const { commitWrite } = await import('@/lib/offlineWrite')
            await commitWrite(updateDoc(orderRef, {
                'delivery.assignedDelivery': deliveryId || null,
                'delivery.assignedDeliveryData': deliveryPayload,
                'delivery.acceptanceStatus': 'pending',
                ...(isDifferentDelivery
                    ? {
                        'delivery.whatsappNotifiedAt': null,
                        'delivery.whatsappNotifiedDeliveryId': null
                    }
                    : {})
            }), { label: `handleDeliveryAssignment:${orderId}` })
        } catch (error) {
            console.error("Error assigning delivery:", error)
        }
    }, [availableDeliveries, orders, historicalOrders, allUpcomingOrders, selectedOrderForStatusModal])

    const handleMarkDeliveryNotified = useCallback(async (orderId: string, deliveryId: string) => {
        const nowDate = new Date()
        const applyNotifiedUpdate = (order: Order) => order.id === orderId
            ? {
                ...order,
                delivery: {
                    ...order.delivery,
                    whatsappNotifiedAt: nowDate,
                    whatsappNotifiedDeliveryId: deliveryId
                }
            }
            : order
        setOrders(prev => prev.map(applyNotifiedUpdate))
        setHistoricalOrders(prev => prev.map(applyNotifiedUpdate))
        setAllUpcomingOrders(prev => prev.map(applyNotifiedUpdate))
        setSelectedOrderForStatusModal(prev => prev?.id === orderId ? applyNotifiedUpdate(prev) : prev)

        try {
            const { commitWrite } = await import('@/lib/offlineWrite')
            await commitWrite(updateDoc(doc(db, 'orders', orderId), {
                'delivery.whatsappNotifiedAt': nowDate,
                'delivery.whatsappNotifiedDeliveryId': deliveryId
            }), { label: `handleMarkDeliveryNotified:${orderId}` })
        } catch (error) {
            console.error('Error registrando notificación al delivery:', error)
        }
    }, [])

    const handleAutoAssignFuddi = async (orderToAssign: Order) => {
        try {
            const assignedId = await autoAssignDeliveryForOrder(orderToAssign, undefined)
            if (assignedId) {
                await handleDeliveryAssignment(orderToAssign.id, assignedId)
                const deliveryObj = availableDeliveries.find(d => d.id === assignedId)
                alert(`Delivery Fuddi asignado exitosamente: ${deliveryObj?.nombres || 'Repartidor'}`)
            } else {
                alert('No se encontró repartidor de Delivery Fuddi activo en esta zona en este momento.')
            }
        } catch (error) {
            console.error('Error al auto-asignar Delivery Fuddi:', error)
            alert('Ocurrió un error al buscar repartidor de Delivery Fuddi.')
        }
    }

    const handleUpdateDefaultDelivery = useCallback(async (deliveryId: string | undefined) => {
        if (!business?.id) return
        try {
            const cleanId = deliveryId || ''
            await updateBusiness(business.id, { defaultDeliveryId: cleanId })
            setBusiness(prev => prev ? { ...prev, defaultDeliveryId: cleanId } : null)
        } catch (error) {
            console.error("Error al actualizar delivery predeterminado:", error)
            alert("No se pudo actualizar el repartidor predeterminado.")
        }
    }, [business?.id])

    const handlePaymentClick = useCallback((order: Order) => {
        setSelectedOrderForPayment(order)
        setPaymentModalOpen(true)
    }, [])

    const handleOrderUpdatedFromModal = (updatedOrder: Order) => {
        updateOrderEverywhere(updatedOrder)
    }

    const handleSendWhatsAppToDelivery = useCallback(async (order: Order) => {
        try {
            const orderBusiness = businesses.find(b => b.id === order.businessId) || business
            await sendWhatsAppToDelivery(
                order,
                availableDeliveries,
                orderBusiness
            )
        } catch (e) {
            console.error("Error sending WhatsApp", e)
            alert("Error al enviar WhatsApp")
        }
    }, [businesses, business, availableDeliveries])

    const handleDeleteOrder = useCallback(async (orderId: string) => {
        // Buscar la orden en el estado local del dashboard
        const targetOrder = orders.find(o => o.id === orderId) ||
            historicalOrders.find(o => o.id === orderId) ||
            allUpcomingOrders.find(o => o.id === orderId) ||
            dateFilteredOrders.find(o => o.id === orderId)

        const isCreatedByAdmin = targetOrder?.createdByAdmin === true

        // Cualquier tienda puede borrar pedidos si fueron creados por el administrador
        if (!isCreatedByAdmin && business?.id !== MUNCHYS_BUSINESS_ID) {
            alert('Las órdenes generadas por clientes no se pueden eliminar directamente, deben ser canceladas.')
            return
        }

        if (!window.confirm('¿Estás seguro de que deseas eliminar este pedido?')) return

        try {
            await deleteOrder(orderId)
            removeOrderEverywhere(orderId)
        } catch (error) {
            console.error("Error deleting order", error)
            alert("No se pudo eliminar el pedido")
        }
    }, [orders, historicalOrders, allUpcomingOrders, dateFilteredOrders, business?.id, removeOrderEverywhere])

    const handleRefreshDashboardData = useCallback(async () => {
        if (isCurrentlySyncing || !businessId) return
        setIsSyncingOrders(true)

        try {
            // 1. Probar conectividad real y procesar colas offline pendientes si hay conexión
            const isOnlineNow = await checkNow()
            if (isOnlineNow) {
                try {
                    const queue = getOfflineQueue()
                    if (queueStatus?.failed && queueStatus.failed > 0) {
                        await queue.retryFailed()
                        // Si tras el reintento persisten tareas con error irrecuperable, limpiarlas
                        const updated = queue.getQueueStatus()
                        if (updated.failed > 0) {
                            queue.clearFailed()
                        }
                    } else {
                        await queue.processQueue()
                    }
                } catch (e) {
                    console.warn('[Refresh] Error procesando cola offline:', e)
                }
            }

            // 2. Re-ejecutar listeners en tiempo real
            setOrdersRefreshTrigger(prev => prev + 1)

            // 3. Consultar órdenes de hoy con timeout para evitar cuelgues si la red o caché están ocupadas
            const now = new Date()
            const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate())
            const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)

            const qCreatedToday = query(
                collection(db, 'orders'),
                where('businessId', '==', businessId),
                where('createdAt', '>=', Timestamp.fromDate(startOfDay)),
                where('createdAt', '<', Timestamp.fromDate(endOfDay))
            )
            const qActive = query(
                collection(db, 'orders'),
                where('businessId', '==', businessId),
                where('status', 'in', ['borrador', 'pending', 'confirmed', 'preparing', 'ready', 'on_way'])
            )
            const jobsQuery = query(
                collection(db, 'printJobs'),
                where('businessId', '==', businessId)
            )

            const fetchWithTimeout = <T,>(p: Promise<T>, timeoutMs = 6000): Promise<T | null> => {
                let timer: NodeJS.Timeout | undefined
                const timeoutPromise = new Promise<null>(resolve => {
                    timer = setTimeout(() => resolve(null), timeoutMs)
                })
                return Promise.race([p, timeoutPromise]).finally(() => {
                    if (timer) clearTimeout(timer)
                })
            }

            const [snapToday, snapActive, snapJobs] = await Promise.all([
                fetchWithTimeout(getDocs(qCreatedToday)).catch((err) => {
                    console.error('[Refresh] Error obteniendo pedidos de hoy:', err)
                    return null
                }),
                fetchWithTimeout(getDocs(qActive)).catch((err) => {
                    console.error('[Refresh] Error obteniendo pedidos activos:', err)
                    return null
                }),
                fetchWithTimeout(getDocs(jobsQuery)).catch((err) => {
                    console.error('[Refresh] Error obteniendo cola de impresión:', err)
                    return null
                })
            ])

            if (snapToday || snapActive) {
                const freshOrdersMap = new Map<string, Order>()
                snapToday?.docs.forEach(doc => {
                    freshOrdersMap.set(doc.id, { id: doc.id, ...doc.data() } as Order)
                })
                snapActive?.docs.forEach(doc => {
                    freshOrdersMap.set(doc.id, { id: doc.id, ...doc.data() } as Order)
                })

                if (freshOrdersMap.size > 0) {
                    setOrders(prev => {
                        const merged = new Map<string, Order>()
                        prev.forEach(o => merged.set(o.id, o))
                        freshOrdersMap.forEach((val, key) => merged.set(key, val))
                        const arr = Array.from(merged.values())
                        arr.sort((a, b) => {
                            const getMinutes = (o: Order) => {
                                if (o.timing?.type === 'scheduled' && o.timing.scheduledTime) {
                                    const [h, m] = o.timing.scheduledTime.split(':').map(Number);
                                    return h * 60 + m;
                                }
                                const date = toSafeDate(o.createdAt);
                                return date.getHours() * 60 + date.getMinutes();
                            };
                            return getMinutes(a) - getMinutes(b);
                        })
                        return arr
                    })
                }
            }

            if (snapJobs) {
                snapJobs.docs.forEach((d) => {
                    if (d.data().status === 'printed') {
                        deleteDoc(d.ref).catch(() => undefined)
                    }
                })
                const list: PrintJob[] = snapJobs.docs
                    .map(d => ({
                        id: d.id,
                        ...d.data()
                    } as PrintJob))
                    .filter(job => job.status !== 'printed')

                list.sort((a, b) => {
                    const dateA = toSafeDate(a.createdAt).getTime()
                    const dateB = toSafeDate(b.createdAt).getTime()
                    return dateB - dateA
                })
                setPrintJobs(list.slice(0, 50))
            }

            setShowSyncedNotice(true)
            setTimeout(() => setShowSyncedNotice(false), 3500)
            showToastMessage('Pedidos y cola de impresión sincronizados', 'bi-check2-circle')
        } catch (error) {
            console.error('Error sincronizando pedidos y cola de impresión:', error)
            showToastMessage('Error al sincronizar datos', 'bi-exclamation-triangle')
        } finally {
            setTimeout(() => {
                setIsSyncingOrders(false)
            }, 500)
        }
    }, [businessId, isCurrentlySyncing, checkNow, retryFailed])

    const handleSyncOrders = handleRefreshDashboardData

    const cleanFirestoreData = (obj: any): any => {
        if (obj === null || obj === undefined) return null
        if (Array.isArray(obj)) {
            return obj.map(cleanFirestoreData)
        }
        if (typeof obj === 'object') {
            const cleaned: Record<string, any> = {}
            for (const [key, value] of Object.entries(obj)) {
                if (value !== undefined) {
                    cleaned[key] = cleanFirestoreData(value)
                }
            }
            return cleaned
        }
        return obj
    }

    const handlePrint = useCallback(async (order: Order, silent: boolean = false) => {
        if (silent && (order.isPrinted || (order as any).printed || order.printedAt)) {
            return
        }
        if (!silent) {
            showToastMessage('Imprimiendo...', 'bi-printer')
        }
        const orderBusiness = businesses.find(b => b.id === order.businessId) || business
        const targetBusinessId = order.businessId || business?.id
        const cleanedOrder = cleanFirestoreData(order)

        // Marcar la orden como enviada a imprimir inmediatamente
        patchOrderEverywhere(order.id, o => ({
            ...o,
            isPrinted: true,
            printedAt: new Date()
        }))

        if (order.id) {
            updateDoc(doc(db, 'orders', order.id), {
                isPrinted: true,
                printedAt: serverTimestamp()
            }).catch(err => {
                console.warn('[Print] Error actualizando isPrinted en Firestore:', err)
            })
        }

        try {
            if (printMode === 'bluetooth') {
                if (typeof navigator === 'undefined' || !('bluetooth' in navigator)) {
                    if (targetBusinessId) {
                        await addDoc(collection(db, 'printJobs'), {
                            businessId: targetBusinessId,
                            order: cleanedOrder,
                            businessName: orderBusiness?.name || 'Negocio',
                            businessLogo: orderBusiness?.image || null,
                            groupItemsByProduct: orderBusiness?.notificationSettings?.groupItemsByProduct ?? true,
                            status: 'pending',
                            createdAt: serverTimestamp(),
                            source: 'browser-relay'
                        })
                    }
                    if (!silent) showToastMessage('Enviado al Android de impresión', 'bi-send-check')
                    return
                }

                let jobDocRef: any = null
                if (targetBusinessId) {
                    try {
                        jobDocRef = await addDoc(collection(db, 'printJobs'), {
                            businessId: targetBusinessId,
                            order: cleanedOrder,
                            businessName: orderBusiness?.name || 'Negocio',
                            businessLogo: orderBusiness?.image || null,
                            groupItemsByProduct: orderBusiness?.notificationSettings?.groupItemsByProduct ?? true,
                            status: 'processing',
                            createdAt: serverTimestamp(),
                            source: 'direct-bluetooth'
                        })
                    } catch (e) {
                        console.warn('[Print] No se pudo guardar trabajo en la cola:', e)
                    }
                }

                try {
                    const { printOrderBluetooth } = await import('@/lib/bluetooth-print-utils')
                    await printOrderBluetooth({
                        order: order as any,
                        businessName: orderBusiness?.name || "Negocio",
                        businessLogo: orderBusiness?.image,
                        groupItemsByProduct: orderBusiness?.notificationSettings?.groupItemsByProduct ?? true,
                        currentBusinessId: business?.id || targetBusinessId || undefined
                    })
                    if (jobDocRef) {
                        await updateDoc(jobDocRef, {
                            status: 'printed',
                            printedAt: serverTimestamp()
                        }).catch(() => undefined)
                        setTimeout(() => {
                            deleteDoc(jobDocRef).catch(() => undefined)
                        }, 1200)
                    }
                } catch (err: any) {
                    if (jobDocRef) {
                        await updateDoc(jobDocRef, {
                            status: 'failed',
                            error: err?.message || 'Error al imprimir por Bluetooth',
                            failedAt: serverTimestamp()
                        }).catch(() => undefined)
                    }
                    throw err
                }
            } else {
                let jobDocRef: any = null
                if (targetBusinessId) {
                    try {
                        jobDocRef = await addDoc(collection(db, 'printJobs'), {
                            businessId: targetBusinessId,
                            order: cleanedOrder,
                            businessName: orderBusiness?.name || 'Negocio',
                            businessLogo: orderBusiness?.image || null,
                            groupItemsByProduct: orderBusiness?.notificationSettings?.groupItemsByProduct ?? true,
                            status: 'processing',
                            createdAt: serverTimestamp(),
                            source: 'direct-pdf'
                        })
                    } catch (e) {
                        console.warn('[Print] No se pudo guardar trabajo en la cola:', e)
                    }
                }

                try {
                    const { printOrder } = await import('@/lib/print-utils')
                    await printOrder({
                        order: order as any,
                        businessName: orderBusiness?.name || "Negocio",
                        businessLogo: orderBusiness?.image,
                        groupItemsByProduct: orderBusiness?.notificationSettings?.groupItemsByProduct ?? true,
                        currentBusinessId: business?.id || targetBusinessId || undefined
                    })
                    if (jobDocRef) {
                        await updateDoc(jobDocRef, {
                            status: 'printed',
                            printedAt: serverTimestamp()
                        }).catch(() => undefined)
                        setTimeout(() => {
                            deleteDoc(jobDocRef).catch(() => undefined)
                        }, 1200)
                    }
                } catch (err: any) {
                    if (jobDocRef) {
                        await updateDoc(jobDocRef, {
                            status: 'failed',
                            error: err?.message || 'Error al generar PDF',
                            failedAt: serverTimestamp()
                        }).catch(() => undefined)
                    }
                    throw err
                }
            }
        } catch (e: any) {
            console.error("Error printing", e)
            if (silent) return; // No alerts in silent mode
            
            if (printMode === 'bluetooth' && e.name === 'NotFoundError') {
                // User cancelled or no device found
                return
            }
            alert("Error al imprimir: " + (e.message || "Error desconocido"))
        }
    }, [businesses, business, printMode, patchOrderEverywhere])

    handlePrintRef.current = handlePrint

    const shouldAutoPrintOnConfirm = (() => {
        const ns = business?.notificationSettings
        if (ns?.autoPrintMode) return ns.autoPrintMode === 'on_confirm'
        return ns?.autoPrintOnConfirm ?? true
    })()

    // Puente de impresión: un navegador Android conectado toma los trabajos enviados desde iPhone.
    useEffect(() => {
        if (!businessId || typeof navigator === 'undefined' || !('bluetooth' in navigator)) return
        if (!printerStatus.connected) return

        if (!printBridgeIdRef.current) {
            printBridgeIdRef.current = `browser-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        }

        const jobsQuery = query(
            collection(db, 'printJobs'),
            where('businessId', '==', businessId)
        )

        const unsubscribe = onSnapshot(jobsQuery, (snapshot) => {
            snapshot.docs
                .filter(jobSnapshot => jobSnapshot.data().status === 'pending')
                .forEach((jobSnapshot) => {
                    const jobId = jobSnapshot.id
                    if (processingPrintJobsRef.current.has(jobId)) return
                    processingPrintJobsRef.current.add(jobId)

                    void (async () => {
                        const jobRef = doc(db, 'printJobs', jobId)
                        try {
                            const claimed = await runTransaction(db, async (transaction) => {
                                const currentJob = await transaction.get(jobRef)
                                if (!currentJob.exists() || currentJob.data().status !== 'pending') return false

                                transaction.update(jobRef, {
                                    status: 'processing',
                                    processorId: printBridgeIdRef.current,
                                    processingAt: serverTimestamp()
                                })
                                return true
                            })

                            if (!claimed) return

                            const job = jobSnapshot.data()
                            const { printOrderBluetooth } = await import('@/lib/bluetooth-print-utils')
                            await printOrderBluetooth({
                                order: job.order,
                                businessName: job.businessName || business?.name || 'Negocio',
                                businessLogo: job.businessLogo || business?.image,
                                groupItemsByProduct: job.groupItemsByProduct ?? true
                            })
                            await updateDoc(jobRef, {
                                status: 'printed',
                                printedAt: serverTimestamp()
                            })
                            setTimeout(() => {
                                deleteDoc(jobRef).catch(() => undefined)
                            }, 1200)
                        } catch (error: any) {
                            console.error('[Print Bridge] Error procesando trabajo:', error)
                            await updateDoc(jobRef, {
                                status: 'failed',
                                error: error?.message || 'Error desconocido',
                                failedAt: serverTimestamp()
                            }).catch(() => undefined)
                        } finally {
                            processingPrintJobsRef.current.delete(jobId)
                        }
                    })()
                })
        }, (error) => {
            console.error('[Print Bridge] Error escuchando trabajos:', error)
        })

        return unsubscribe
    }, [businessId, business, printerStatus.connected])

    const handleOpenManualOrderFromCheckout = (checkoutSession: CheckoutSession) => {
        logDebug('checkout', 'Admin presiona Completar en sesión de checkout activo', {
            checkoutSessionId: checkoutSession.id,
            customerData: checkoutSession.customerData,
            timingData: checkoutSession.timingData,
            deliveryData: checkoutSession.deliveryData,
            cartItemsCount: checkoutSession.cartItems?.length || 0,
            businessId: checkoutSession.businessId || business?.id
        }, {
            businessId: checkoutSession.businessId || business?.id,
            businessName: business?.name,
            level: 'info'
        })

        // Crear una orden temporal basada en los datos del checkout para prellenar el formulario
        const checkoutSubtotal = checkoutSession.cartItems?.reduce((acc: number, item: any) => acc + ((item.price || item.product?.price || 0) * item.quantity), 0) || 0
        const checkoutDeliveryCost = checkoutSession.deliveryData?.type === 'pickup' ? 0 : parseFloat(checkoutSession.deliveryData?.tarifa || '0')
        const checkoutCreditUsed = (checkoutSession.paymentData as any)?.useCredits ? Number((checkoutSession.paymentData as any)?.creditsAmount || 0) : 0
        const tempOrder: any = {
            id: `checkout-${checkoutSession.id}`, // ID temporal solo para prellenar
            businessId: checkoutSession.businessId || checkoutSession.cartItems?.[0]?.originalBusinessId || business?.id || '',
            customer: checkoutSession.customerData,
            delivery: {
                type: checkoutSession.deliveryData?.type || 'delivery',
                address: checkoutSession.deliveryData?.address || '',
                references: checkoutSession.deliveryData?.references || '',
                deliveryCost: checkoutDeliveryCost,
                latlong: checkoutSession.deliveryData?.latlong || '',
                photo: (checkoutSession.deliveryData as any)?.photo || ''
            },
            timing: checkoutSession.timingData,
            payment: {
                ...checkoutSession.paymentData,
                paymentStatus: 'pending'
            },
            items: checkoutSession.cartItems,
            subtotal: checkoutSubtotal,
            creditUsed: checkoutCreditUsed,
            total: Math.max(0, checkoutSubtotal + checkoutDeliveryCost - checkoutCreditUsed),
            status: 'pending',
            createdAt: new Date(),
            checkoutSessionId: checkoutSession.id,
            _isFromCheckout: true // Bandera para identificar que viene de un checkout
        }

        // Usar el mismo sidebar pero en modo edit con datos precargados
        setSelectedOrderForEdit(tempOrder)
        setManualSidebarMode('edit')
        setManualOrderSidebarOpen(true)
    }

    const showChatEmbeddedInDesktop = Boolean(
        (activeWhatsAppChatView &&
            (
                activeWhatsAppChatView.openedFromEmbeddedHistory ||
                (
                    isDesktopLg &&
                    activeTab === 'orders' &&
                    ordersSubTab === 'today' &&
                    !liveCheckoutsFullScreenOpen
                )
            )) ||
        (activeCheckoutChatSession &&
            isDesktopLg &&
            activeTab === 'orders' &&
            ordersSubTab === 'today' &&
            !liveCheckoutsFullScreenOpen)
    )
    const showWhatsAppHistoryEmbeddedInDesktop = Boolean(
        whatsappModalOpen &&
        isDesktopLg &&
        activeTab === 'orders' &&
        ordersSubTab === 'today' &&
        !liveCheckoutsFullScreenOpen
    )

    const isMessagesFullScreenOverlay = Boolean(liveCheckoutsFullScreenOpen && businessId)
    const isHistoryFullScreenOverlay = Boolean(whatsappModalOpen && !showWhatsAppHistoryEmbeddedInDesktop)
    const isChatFullScreenOverlay = Boolean((activeWhatsAppChatView || activeCheckoutChatSession) && !showChatEmbeddedInDesktop)
    const mobileMessagesOverlayDepth =
        (isMessagesFullScreenOverlay ? 1 : 0) +
        (isHistoryFullScreenOverlay ? 1 : 0) +
        (isChatFullScreenOverlay ? 1 : 0)

    const pushedOverlayDepthRef = useRef(0)
    const ignorePopStateCountRef = useRef(0)
    const overlayStateRef = useRef({
        isChat: isChatFullScreenOverlay,
        isHistory: isHistoryFullScreenOverlay,
        isMessages: isMessagesFullScreenOverlay,
    })
    overlayStateRef.current = {
        isChat: isChatFullScreenOverlay,
        isHistory: isHistoryFullScreenOverlay,
        isMessages: isMessagesFullScreenOverlay,
    }

    useEffect(() => {
        if (typeof window === 'undefined') return
        if (mobileMessagesOverlayDepth > pushedOverlayDepthRef.current) {
            for (let d = pushedOverlayDepthRef.current + 1; d <= mobileMessagesOverlayDepth; d += 1) {
                window.history.pushState(
                    { ...(window.history.state || {}), __fuddiMessagesOverlayDepth: d },
                    '',
                    window.location.href
                )
            }
            pushedOverlayDepthRef.current = mobileMessagesOverlayDepth
        } else if (mobileMessagesOverlayDepth < pushedOverlayDepthRef.current) {
            const delta = mobileMessagesOverlayDepth - pushedOverlayDepthRef.current
            pushedOverlayDepthRef.current = mobileMessagesOverlayDepth
            ignorePopStateCountRef.current += 1
            window.history.go(delta)
        }
    }, [mobileMessagesOverlayDepth])

    useEffect(() => {
        if (typeof window === 'undefined') return
        const handlePopState = () => {
            if (ignorePopStateCountRef.current > 0) {
                ignorePopStateCountRef.current -= 1
                return
            }
            if (pushedOverlayDepthRef.current <= 0) return
            const stateDepth = typeof window.history.state?.__fuddiMessagesOverlayDepth === 'number'
                ? window.history.state.__fuddiMessagesOverlayDepth
                : 0
            if (stateDepth >= pushedOverlayDepthRef.current) return
            const stepsToClose = Math.max(1, pushedOverlayDepthRef.current - stateDepth)
            pushedOverlayDepthRef.current = Math.max(0, stateDepth)

            let remaining = stepsToClose
            let { isChat, isHistory, isMessages } = overlayStateRef.current
            while (remaining > 0) {
                if (isChat) {
                    isChat = false
                    setActiveWhatsAppChatView(null)
                    setActiveCheckoutChatSession(null)
                } else if (isHistory) {
                    isHistory = false
                    setWhatsappModalOpen(false)
                } else if (isMessages) {
                    isMessages = false
                    setLiveCheckoutsFullScreenOpen(false)
                } else {
                    break
                }
                remaining -= 1
            }
        }

        window.addEventListener('popstate', handlePopState)
        return () => {
            window.removeEventListener('popstate', handlePopState)
        }
    }, [])

    // ... (rendering) ...

    if (authLoading && !businessId) {
        return (
            <div className="min-h-screen bg-gray-100 p-4 flex items-center justify-center">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-red-600"></div>
            </div>
        )
    }

    const canDeleteOrders = userRole === 'owner' ||
        userRole === 'atencion_cliente' ||
        userRole === 'admin' ||
        userRole === 'manager' ||
        currentUserPermissions?.deleteOrders !== false ||
        currentUserPermissions?.manageOrders !== false ||
        business?.id === MUNCHYS_BUSINESS_ID
    const canChangeDelivery = true

    const renderActiveWhatsAppChat = (embedded: boolean) => {
        if (!activeWhatsAppChatView) return null
        const liveConv =
            whatsappPendingConversations.find(
                c => (c.docId || c.id) === activeWhatsAppChatView.docId
            ) || activeWhatsAppChatView.conversation
        const convPhoneKey = normalizeWhatsAppConversationPhone(
            activeWhatsAppChatView.resolvedProfile?.clientPhone || liveConv.phone || liveConv.rawPhone
        )
        const rawActiveClientId = activeWhatsAppChatView.resolvedProfile?.clientId || liveConv.fuddiClientId || ''
        const convClientId =
            typeof rawActiveClientId === 'string'
                ? rawActiveClientId.trim()
                : typeof (rawActiveClientId as any)?.id === 'string'
                    ? (rawActiveClientId as any).id.trim()
                    : ''
        const matchedClientOrders = [...orders, ...historicalOrders].filter((o) => {
            if (!o) return false
            if (liveConv.confirmedOrderId && String(o.id) === String(liveConv.confirmedOrderId)) return true
            if (convClientId && o.customer?.id && String(o.customer.id).trim() === convClientId) return true
            const orderPhoneKey = normalizeWhatsAppConversationPhone(o.customer?.phone)
            return Boolean(convPhoneKey && orderPhoneKey && convPhoneKey === orderPhoneKey)
        })
        return (
            <WhatsAppChatPreorderView
                embedded={embedded}
                flushEmbedded={embedded}
                key={activeWhatsAppChatView.docId}
                businessId={business?.id}
                conversation={liveConv}
                initialTab={activeWhatsAppChatView.initialTab}
                initialProfile={activeWhatsAppChatView.resolvedProfile}
                activeOrder={activeWhatsAppChatView.activeOrder}
                clientOrders={matchedClientOrders}
                storeOrders={[...todayOrders, ...orders, ...allUpcomingOrders, ...historicalOrders]}
                products={products}
                onBack={() => setActiveWhatsAppChatView(null)}
                onCreateOrder={(conv, draft) => {
                    setSelectedWhatsAppConversation(conv)
                    setSelectedWhatsAppDraft(draft || null)
                    setSelectedOrderForEdit(null)
                    setManualSidebarMode('create')
                    setManualOrderSidebarOpen(true)
                }}
                onCloseConversation={handleCloseWhatsAppConversation}
                onInspectOrder={handleEditOrder}
                onAssignDelivery={handleDeliveryStatusClick}
                onPrintOrder={handlePrint}
            />
        )
    }

    const renderActiveCheckoutChat = (embedded: boolean) => {
        if (!activeCheckoutChatSession) return null
        return (
            <CheckoutSessionChatView
                embedded={embedded}
                flushEmbedded={embedded}
                key={activeCheckoutChatSession.id}
                session={activeCheckoutChatSession}
                onBack={() => setActiveCheckoutChatSession(null)}
                onOpenManualOrder={(session) => handleOpenManualOrderFromCheckout(session)}
                onCloseCheckout={async (session) => {
                    try {
                        await updateDoc(doc(db, 'checkoutProgress', session.id), {
                            status: 'closed',
                            closedAtMillis: Date.now(),
                        })
                    } catch (err) {
                        console.error('[Dashboard] Error closing checkout session:', err)
                    }
                    setActiveCheckoutChatSession(null)
                }}
            />
        )
    }

    const renderWhatsAppHistory = (embedded: boolean) => (
        <WhatsAppPendingModal
            isOpen={true}
            asPage={!embedded}
            embedded={embedded}
            flushEmbedded={embedded && showChatEmbeddedInDesktop}
            businessId={business?.id}
            conversations={whatsappPendingConversations}
            orders={[...todayOrders, ...orders, ...allUpcomingOrders, ...historicalOrders]}
            onClose={() => setWhatsappModalOpen(false)}
            onOpenChatView={(conv, initialTab, resolvedProfile, activeOrder) => {
                setActiveWhatsAppChatView({
                    docId: conv.docId || conv.id,
                    conversation: conv,
                    initialTab,
                    resolvedProfile,
                    activeOrder,
                    openedFromEmbeddedHistory: embedded
                })
            }}
            renderOrderCard={(order) => (
                <WhatsAppOrderNoticeCard
                    key={order.id}
                    order={order}
                    defaultExpanded={true}
                    collapsible={false}
                    onAssignDelivery={handleDeliveryStatusClick}
                    onPrintOrder={handlePrint}
                    onEditOrder={handleEditOrder}
                />
            )}
            onSelectConversation={(conv) => {
                setSelectedWhatsAppConversation(conv)
                setSelectedWhatsAppDraft(null)
                setSelectedOrderForEdit(null)
                setManualSidebarMode('create')
                setManualOrderSidebarOpen(true)
            }}
            onCompleteCheckout={(session) => handleOpenManualOrderFromCheckout(session)}
            onCloseConversation={handleCloseWhatsAppConversation}
            onReopenConversation={handleReopenWhatsAppConversation}
            onRemoveConversation={handleRemoveWhatsAppConversation}
            onClearAll={handleClearAllWhatsAppConversations}
            onInspectOrder={(orderId, orderObj) => {
                const found =
                    orderObj ||
                    orders.find((o) => o.id === orderId) ||
                    todayOrders.find((o) => o.id === orderId) ||
                    historicalOrders.find((o) => o.id === orderId)
                if (found) {
                    setSelectedOrderForEdit(found as Order)
                    setManualSidebarMode('edit')
                    setManualOrderSidebarOpen(true)
                }
            }}
        />
    )

    return (
        <div className="h-[100dvh] overflow-hidden bg-gray-100 flex flex-col">
            <div className="flex flex-1 overflow-hidden">
                {/* Sidebar Overlay for Mobile */}
                {sidebarOpen && (
                    <div
                        className="fixed inset-0 bg-black bg-opacity-50 z-40 lg:hidden"
                        onClick={() => setSidebarOpen(false)}
                    />
                )}

                {/* Dashboard Sidebar */}
                <DashboardSidebar
                    sidebarOpen={sidebarOpen}
                    setSidebarOpen={setSidebarOpen}
                    activeTab={activeTab}
                    setActiveTab={setActiveTab}
                    profileSubTab={profileSubTab}
                    setProfileSubTab={setProfileSubTab}
                    reportsSubTab={reportsSubTab}
                    setReportsSubTab={setReportsSubTab}
                    isTiendaMenuOpen={isTiendaMenuOpen}
                    setIsTiendaMenuOpen={setIsTiendaMenuOpen}
                    isReportsMenuOpen={isReportsMenuOpen}
                    setIsReportsMenuOpen={setIsReportsMenuOpen}
                    ordersCount={orders.length}
                    isIOS={isIOS}
                    needsUserAction={needsUserAction}
                    requestPermission={requestPermission}
                    user={user}
                    onLogout={handleLogout}
                    ordersSubTab={ordersSubTab}
                    setOrdersSubTab={setOrdersSubTab}
                    currentBusinessName={business?.name || businesses.find(b => b.id === businessId)?.name}
                    business={business}
                    businesses={businesses}
                    loadingBusinesses={loadingBusinesses}
                    onBusinessChange={handleBusinessChange}
                    onOpenBusinessSelector={handleToggleBusinessDropdown}
                    userRole={userRole}
                    permissions={currentUserPermissions || undefined}
                    canManageAdmins={canManageAdmins}
                />

                <div className={`flex-1 min-h-0 transition-all duration-300 ease-in-out overflow-y-auto w-full ${sidebarOpen ? 'lg:ml-72' : ''}`}>
                    {/* Header */}
                    <header className="bg-white shadow-sm border-b sticky top-0 z-30 w-full">
                        <div className="px-3 sm:px-5">
                            <div className="flex justify-between items-center py-2 sm:py-2.5">
                                <div className="flex items-center space-x-3">
                                    <button
                                        onClick={() => setSidebarOpen(!sidebarOpen)}
                                        className="p-2 rounded-lg text-gray-600 hover:bg-gray-100 transition-colors"
                                    >
                                        <i className="bi bi-list text-2xl"></i>
                                    </button>

                                    <button
                                        onClick={() => {
                                            setActiveTab('orders')
                                            setOrdersSubTab('today')
                                        }}
                                        className="text-xl sm:text-2xl font-bold text-red-600 hover:opacity-80 transition-opacity"
                                    >
                                        Fuddi
                                    </button>
                                    <span className="hidden sm:inline text-gray-600">Pedidos de Hoy</span>
                                </div>

                                <div className="flex items-center space-x-2 sm:space-x-4">
                                    {/* Control de Estado de Tienda (Abierto / Cerrado) */}
                                    {business && (() => {
                                        const isManualActive = business.manualStoreStatus && (!business.manualStatusExpiry || new Date() < toSafeDate(business.manualStatusExpiry))
                                        const isOpen = isStoreOpen(business)
                                        const iconName = isManualActive
                                            ? (business.manualStoreStatus === 'open' ? 'bi-unlock-fill' : 'bi-lock-fill')
                                            : (isOpen ? 'bi-clock-fill' : 'bi-clock')

                                        return (
                                            <button
                                                onClick={() => setStoreStatusModalOpen(true)}
                                                className={`p-2 rounded-lg transition-colors ${
                                                    isOpen
                                                        ? 'text-emerald-600 bg-emerald-50 hover:bg-emerald-100'
                                                        : 'text-rose-600 bg-rose-50 hover:bg-rose-100'
                                                }`}
                                                title={`Tienda: ${isOpen ? 'Abierta' : 'Cerrada'} ${isManualActive ? '(Manual)' : '(Horario Automático)'} - Clic para gestionar estado y horario`}
                                                aria-label={`Tienda ${isOpen ? 'abierta' : 'cerrada'} ${isManualActive ? 'manual' : 'horario'}, abrir estado y horario`}
                                            >
                                                <i className={`bi ${iconName} text-xl`}></i>
                                            </button>
                                        )
                                    })()}

                                    {/* Clientes comprando ahora (vista pantalla completa) */}
                                    {business?.id && (() => {
                                        const liveBadgeCount = whatsappUnreadChatsCount + activeCheckoutCount
                                        return (
                                            <button
                                                type="button"
                                                onClick={() => setLiveCheckoutsFullScreenOpen(true)}
                                                className="lg:hidden relative p-2 rounded-lg transition-colors text-emerald-600 bg-emerald-50 hover:bg-emerald-100"
                                                title="Clientes comprando ahora"
                                                aria-label="Abrir Clientes comprando ahora"
                                            >
                                                <i className={`bi ${liveBadgeCount > 0 ? 'bi-chat-dots-fill' : 'bi-chat-dots'} text-xl`}></i>
                                                {liveBadgeCount > 0 && (
                                                    <span className="absolute -top-1 -right-1 flex h-4 min-w-[16px] px-1 items-center justify-center rounded-full bg-emerald-600 text-[10px] font-black text-white shadow-sm ring-2 ring-white">
                                                        {liveBadgeCount > 99 ? '99+' : liveBadgeCount}
                                                    </span>
                                                )}
                                            </button>
                                        )
                                    })()}

                                    {/* Stock de ingredientes favoritos */}
                                    {business && (
                                        <FavoriteIngredientsStockBar
                                            business={business}
                                            orders={todayOrders}
                                            products={products}
                                        />
                                    )}

                                    {/* Conexión de impresora térmica y cola de impresión */}
                                    <div className="relative" ref={printerContainerRef}>
                                        <button
                                            onClick={() => { setShowPrinterPopover(!showPrinterPopover); setPrinterError('') }}
                                            className={`relative p-2 rounded-lg transition-colors ${printerStatus.connected ? 'text-emerald-600 bg-emerald-50 hover:bg-emerald-100' : 'text-gray-500 hover:bg-gray-100'}`}
                                            title={printerStatus.connected ? `Impresora conectada: ${printerStatus.deviceName || 'Bluetooth'}` : 'Conectar impresora / Ver cola'}
                                            aria-label={printerStatus.connected ? 'Gestionar impresora y cola' : 'Conectar impresora y ver cola'}
                                        >
                                            <i className="bi bi-printer text-xl"></i>
                                            {/* Badge indicador de cola */}
                                            {printJobs.some(j => j.status === 'failed') ? (
                                                <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-rose-500 text-[10px] font-black text-white shadow-sm ring-2 ring-white">
                                                    !
                                                </span>
                                            ) : printJobs.filter(j => j.status === 'pending' || j.status === 'processing').length > 0 ? (
                                                <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-amber-500 text-[10px] font-black text-white shadow-sm ring-2 ring-white animate-pulse">
                                                    {printJobs.filter(j => j.status === 'pending' || j.status === 'processing').length}
                                                </span>
                                            ) : null}
                                        </button>

                                        <PrinterModal
                                            isOpen={showPrinterPopover}
                                            onClose={() => setShowPrinterPopover(false)}
                                            businessId={businessId}
                                            printerStatus={printerStatus}
                                            connectingPrinter={connectingPrinter}
                                            printerError={printerError}
                                            printMode={printMode}
                                            onConnect={handleConnectPrinter}
                                            onDisconnect={handleDisconnectPrinter}
                                            onTogglePrintMode={togglePrintMode}
                                            onPrintOrder={handlePrint}
                                            printJobs={printJobs}
                                        />
                                    </div>

                                    {/* Bell */}
                                    {business?.id && (
                                        <NotificationsBell businessId={business.id} onNewOrder={handleNewOrder} />
                                    )}

                                    {/* Menú de más acciones (3 puntos) */}
                                    <div className="relative" ref={moreMenuRef}>
                                        <button
                                            type="button"
                                            onClick={() => setShowMoreMenu(!showMoreMenu)}
                                            className={`relative p-2 rounded-lg transition-colors ${
                                                showMoreMenu
                                                    ? 'bg-gray-200 text-gray-900'
                                                    : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
                                            }`}
                                            title="Más opciones"
                                            aria-label="Más opciones"
                                            aria-expanded={showMoreMenu}
                                        >
                                            <i className="bi bi-three-dots-vertical text-xl block"></i>
                                            {(totalPendingChanges > 0 || !online) && (
                                                <span
                                                    className="absolute top-1 right-1 h-2.5 w-2.5 rounded-full ring-2 ring-white bg-amber-500"
                                                />
                                            )}
                                        </button>

                                        {showMoreMenu && (
                                            <div className="absolute right-0 mt-2 w-72 bg-white rounded-xl shadow-xl border border-gray-100 py-2 z-50">
                                                {/* Sincronizar Pedidos y Cola de Impresión */}
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        handleSyncOrders()
                                                        setShowMoreMenu(false)
                                                    }}
                                                    disabled={isCurrentlySyncing}
                                                    className="w-full px-3.5 py-2.5 text-left hover:bg-gray-50 flex items-center justify-between transition-colors disabled:opacity-60"
                                                >
                                                    <div className="flex items-center space-x-3">
                                                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                                                            isCurrentlySyncing
                                                                ? 'bg-blue-50 text-blue-600'
                                                                : !online || totalPendingChanges > 0
                                                                ? 'bg-amber-50 text-amber-700'
                                                                : showSyncedNotice
                                                                ? 'bg-emerald-50 text-emerald-700'
                                                                : 'bg-gray-100 text-gray-600'
                                                        }`}>
                                                            {showSyncedNotice && !isCurrentlySyncing && totalPendingChanges === 0 ? (
                                                                <i className="bi bi-check2-circle text-base"></i>
                                                            ) : !online && totalPendingChanges === 0 ? (
                                                                <i className="bi bi-wifi-off text-base"></i>
                                                            ) : (
                                                                <i className={`bi bi-arrow-repeat text-base ${isCurrentlySyncing ? 'animate-spin' : ''}`}></i>
                                                            )}
                                                        </div>
                                                        <div>
                                                            <p className="text-xs font-bold text-gray-900">Sincronizar</p>
                                                            <p className="text-[11px] text-gray-500">
                                                                {isCurrentlySyncing
                                                                    ? 'Sincronizando...'
                                                                    : !online
                                                                    ? 'Sin conexión'
                                                                    : totalPendingChanges > 0
                                                                    ? `${totalPendingChanges} cambio${totalPendingChanges !== 1 ? 's' : ''} pendiente${totalPendingChanges !== 1 ? 's' : ''}`
                                                                    : showSyncedNotice
                                                                    ? 'Todo sincronizado'
                                                                    : 'Pedidos y cola de impresión'}
                                                            </p>
                                                        </div>
                                                    </div>
                                                    {totalPendingChanges > 0 && (
                                                        <span className={`min-w-[20px] h-5 px-1.5 rounded-full text-white text-[10px] font-black flex items-center justify-center ${
                                                            !online ? 'bg-amber-600' : 'bg-blue-600'
                                                        }`}>
                                                            {totalPendingChanges > 99 ? '99+' : totalPendingChanges}
                                                        </span>
                                                    )}
                                                </button>
                                            </div>
                                        )}
                                    </div>

                                </div>
                            </div>
                        </div>
                    </header>

                    {/* Main Content Area: Conditional Rendering */}
                    {activeWhatsAppChatView && !showChatEmbeddedInDesktop ? (
                        renderActiveWhatsAppChat(false)
                    ) : activeCheckoutChatSession && !showChatEmbeddedInDesktop ? (
                        renderActiveCheckoutChat(false)
                    ) : whatsappModalOpen && !showWhatsAppHistoryEmbeddedInDesktop ? (
                        renderWhatsAppHistory(false)
                    ) : liveCheckoutsFullScreenOpen && businessId ? (
                        <LiveCheckoutsPanel
                            fullScreen={true}
                            onBack={() => setLiveCheckoutsFullScreenOpen(false)}
                            businessId={businessId}
                            business={business}
                            orders={todayOrders}
                            activeOrders={[...orders, ...allUpcomingOrders, ...historicalOrders]}
                            products={products}
                            onCountChange={setCheckoutCount}
                            onOpenManualOrder={handleOpenManualOrderFromCheckout}
                            onInspectOrder={handleEditOrder}
                            onAssignDelivery={handleDeliveryStatusClick}
                            onPrintOrder={handlePrint}
                            onUpdateOrderStatus={(order, nextStatus) => handleStatusChange(order.id, nextStatus)}
                            renderOrderCard={(order) => (
                                <WhatsAppOrderNoticeCard
                                    key={order.id}
                                    order={order}
                                    defaultExpanded={true}
                                    collapsible={false}
                                    onAssignDelivery={handleDeliveryStatusClick}
                                    onPrintOrder={handlePrint}
                                    onEditOrder={handleEditOrder}
                                />
                            )}
                            whatsappPendingCount={whatsappActivePendingCount}
                            whatsappConversations={whatsappPendingConversations}
                            whatsappLoading={whatsappLoading}
                            onOpenWhatsApp={() => setWhatsappModalOpen(true)}
                            onOpenWhatsAppChat={(conv, initialTab, resolvedProfile, activeOrder) => {
                                setActiveCheckoutChatSession(null)
                                setActiveWhatsAppChatView({
                                    docId: conv.docId || conv.id,
                                    conversation: conv,
                                    initialTab,
                                    resolvedProfile,
                                    activeOrder
                                })
                            }}
                            onOpenCheckoutChat={(session) => {
                                setActiveWhatsAppChatView(null)
                                setActiveCheckoutChatSession(session)
                            }}
                            onSelectWhatsAppConversation={(conv, draft) => {
                                setSelectedWhatsAppConversation(conv)
                                setSelectedWhatsAppDraft(draft || null)
                                setSelectedOrderForEdit(null)
                                setManualSidebarMode('create')
                                setManualOrderSidebarOpen(true)
                            }}
                            onCloseWhatsAppConversation={handleCloseWhatsAppConversation}
                        />
                    ) : activeTab === 'admins' || (activeTab === 'profile' && profileSubTab === 'admins') ? (
                        <div className="p-4 sm:p-6">
                            {business && (
                                <AdministratorsManagementView
                                    business={business}
                                    currentUserEmail={user?.email}
                                    currentUserRole={userRole}
                                    onAddAdmin={handleAddAdminData}
                                    onUpdateAdmin={handleUpdateAdminData}
                                    onSaveAdminPassword={handleSaveAdminPasswordData}
                                    onRemoveAdmin={handleRemoveAdmin}
                                    onTransferOwnership={handleTransferOwnership}
                                />
                            )}
                        </div>
                    ) : activeTab === 'stats' ? (
                        <div className="p-4 sm:p-6">
                            <StatisticsView key={business?.id} orders={[...orders, ...historicalOrders]} businessId={business?.id} />
                        </div>
                    ) : activeTab === 'wallet' ? (
                        <div className="p-4 sm:p-6">
                            {business && <WalletView business={business} orders={orders} historicalOrders={historicalOrders} />}
                        </div>
                    ) : activeTab === 'expenses' ? (
                        <div className="p-4 sm:p-6">
                            <ExpensesView business={business} user={user} />
                        </div>

                    ) : activeTab === 'reports' ? (
                        <div className="p-4 sm:p-6">
                            <CostReports key={reportsSubTab} business={business} initialReportType={reportsSubTab as any} />
                        </div>
                    ) : activeTab === 'qrcodes' ? (
                        <div className="p-4 sm:p-6">
                            <QRCodesContent businessId={businessId} />
                        </div>
                    ) : activeTab === 'profile' && profileSubTab === 'general' ? (
                        <div className="p-4 sm:p-6">
                            {business && (
                                <BusinessProfileEditor
                                    business={business}
                                    onSave={handleSaveProfileGeneral}
                                    onCancel={() => setActiveTab('orders')}
                                    saving={savingProfile}
                                />
                            )}
                        </div>
                    ) : activeTab === 'profile' && profileSubTab !== 'products' && profileSubTab !== 'general' ? (
                        <div className="p-4 sm:p-6">
                            {business && (
                                <BusinessProfileDashboard
                                    key={profileSubTab}
                                    business={business}
                                    editedBusiness={editedBusiness}
                                    isEditingProfile={isEditingProfile}
                                    uploadingCover={uploadingCover}
                                    uploadingProfile={uploadingProfile}
                                    uploadingLocation={uploadingLocation}
                                    products={products}
                                    categories={categories}
                                    onCoverImageUpload={handleCoverImageUpload}
                                    onProfileImageUpload={handleProfileImageUpload}
                                    onLocationImageUpload={handleLocationImageUpload}
                                    onEditProfile={handleEditProfile}
                                    onCancelEdit={handleCancelEdit}
                                    onSaveProfile={handleSaveProfile}
                                    onBusinessFieldChange={handleBusinessFieldChange}
                                    onScheduleFieldChange={handleScheduleFieldChange}
                                    onToggleDayOpen={handleToggleDayOpen}
                                    onProductsChange={handleProductsChange}
                                    onCategoriesChange={handleCategoriesChange}
                                    initialTab={profileSubTab}
                                    onDirectUpdate={handleDirectUpdate}
                                    onSwitchBusiness={handleBusinessChange}
                                    onAddAdmin={canManageAdmins ? () => setShowAddAdminModal(true) : undefined}
                                    onRemoveAdmin={handleRemoveAdmin}
                                    onEditAdminPassword={canManageAdmins ? (email) => {
                                        setPasswordAdminEmail(email)
                                        setAdminPassword('')
                                    } : undefined}
                                    onTransferOwnership={handleTransferOwnership}
                                    userRole={userRole}
                                    printMode={printMode}
                                    onTogglePrintMode={togglePrintMode}
                                />
                            )}
                        </div>
                    ) : activeTab === 'profile' && profileSubTab === 'products' ? (
                        <div className="p-4 sm:p-6">
                            <ProductList
                                business={business}
                                onBusinessChange={handleBusinessChange}
                                products={products.filter(p => !(p as any).isShared)}
                                categories={categories}
                                onProductsChange={handleProductsChange}
                                onCategoriesChange={handleCategoriesChange}
                                onDirectUpdate={handleDirectUpdate}
                            />
                        </div>
                    ) : (
                        <>
                            {/* Sub-tabs for Orders removed - managed by sidebar */}

                            {ordersSubTab === 'history' ? (
                                <div className="p-4 sm:p-6">
                                    <OrderHistory
                                        orders={selectedHistoryDate ? dateFilteredOrders : mergedHistoryOrders}
                                        onLoadMore={loadHistory}
                                        hasMore={hasMoreHistory}
                                        loadingMore={historyLoading}
                                        selectedDate={selectedHistoryDate}
                                        onDateChange={handleHistoryDateChange}
                                        dateFilterLoading={dateFilterLoading}
                                        onOrderEdit={(o) => {
                                            setSelectedOrderForEdit(o)
                                            setManualSidebarMode('edit')
                                            setManualOrderSidebarOpen(true)
                                        }}
                                        onOrderDelete={canDeleteOrders ? (id) => handleDeleteOrder(id) : undefined}
                                        onOrderStatusChange={handleStatusChange}
                                        getStatusColor={getStatusColor}
                                        getStatusText={getStatusText}
                                        getOrderDateTime={(o) => {
                                            if (o.timing?.type === 'scheduled' && o.timing.scheduledDate) {
                                                const date = toSafeDate(o.timing.scheduledDate)
                                                if (o.timing.scheduledTime) {
                                                    const [h, m] = o.timing.scheduledTime.split(':').map(Number)
                                                    date.setHours(h, m, 0, 0)
                                                }
                                                return date
                                            }
                                            return toSafeDate(o.createdAt)
                                        }}
                                        availableDeliveries={availableDeliveries}
                                        onDeliveryAssign={handleDeliveryAssignment}
                                        onPaymentEdit={(order) => {
                                            handlePaymentClick(order)
                                        }}
                                        onWhatsAppDelivery={(order) => {
                                            // WhatsApp logic here if needed
                                        }}
                                        onPrint={(order, silent) => handlePrint(order as Order, silent)}
                                        onDeliveryStatusClick={(order) => {
                                            setSelectedOrderForStatusModal(order)
                                            setDeliveryStatusModalOpen(true)
                                        }}
                                        onCustomerClick={(order) => {
                                            setSelectedOrderForCustomerContact(order)
                                            setCustomerContactModalOpen(true)
                                        }}
                                        businessPhone={business?.phone}
                                        autoPrintOnConfirm={shouldAutoPrintOnConfirm}
                                        canDeleteOrders={canDeleteOrders}
                                    />
                                    {!selectedHistoryDate && historyLoading && (
                                        <div className="flex justify-center py-8">
                                            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-red-600"></div>
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <>
                                    <div className="px-3 sm:px-4 py-3 flex flex-col gap-3">
                                        {/* Daily Check-in Banner */}
                                        {business && business.requireDailyCheckIn && (
                                            <DailyCheckInBanner
                                                business={business}
                                                onBusinessUpdate={(updated) => {
                                                    setBusiness(prev => prev ? { ...prev, ...updated } : prev)
                                                }}
                                            />
                                        )}


                                        {loading ? (
                                            <div className="space-y-6">
                                                {/* Mobile summary skeleton */}
                                                <div className="lg:hidden bg-white rounded-xl border border-gray-100 p-4 mb-4 shadow-sm animate-pulse">
                                                    <div className="grid grid-cols-3 gap-2">
                                                        <div className="h-10 bg-gray-100 rounded-lg"></div>
                                                        <div className="h-10 bg-gray-100 rounded-lg"></div>
                                                        <div className="h-10 bg-gray-100 rounded-lg"></div>
                                                    </div>
                                                </div>

                                                {/* Desktop 3-column skeleton */}
                                                <div className="flex flex-col lg:flex-row gap-6 items-start animate-pulse">
                                                    {[1, 2, 3].map((col) => (
                                                        <div key={col} className="w-full lg:flex-1 space-y-4">
                                                            <div className="h-8 bg-gray-200/80 rounded-xl w-2/5"></div>
                                                            <div className="bg-white rounded-2xl border border-gray-100 p-4 space-y-3 shadow-sm">
                                                                <div className="flex justify-between items-center">
                                                                    <div className="h-4 bg-gray-200 rounded w-1/3"></div>
                                                                    <div className="h-4 bg-gray-100 rounded w-14"></div>
                                                                </div>
                                                                <div className="h-3 bg-gray-100 rounded w-1/2"></div>
                                                                <div className="h-8 bg-gray-50 rounded-lg w-full mt-2"></div>
                                                            </div>
                                                            <div className="bg-white rounded-2xl border border-gray-100 p-4 space-y-3 shadow-sm">
                                                                <div className="flex justify-between items-center">
                                                                    <div className="h-4 bg-gray-200 rounded w-2/5"></div>
                                                                    <div className="h-4 bg-gray-100 rounded w-12"></div>
                                                                </div>
                                                                <div className="h-3 bg-gray-100 rounded w-3/5"></div>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        ) : (
                                            <>
                                                {/* Totals Summary for Mobile (Top) */}
                                                <div 
                                                    onClick={() => setSummaryExpanded(!summaryExpanded)}
                                                    className="lg:hidden bg-white rounded-xl border border-gray-100 p-4 mb-4 shadow-sm cursor-pointer hover:bg-gray-50 transition-all relative"
                                                >
                                                    <div className="grid grid-cols-2 gap-2">
                                                        <div
                                                            className="text-left group cursor-pointer hover:bg-gray-50 rounded-lg px-1 -mx-1 transition-colors"
                                                            onClick={(e) => {
                                                                e.stopPropagation()
                                                                setLiveCheckoutsFullScreenOpen(true)
                                                            }}
                                                            title="Abrir Clientes comprando ahora"
                                                        >
                                                            <div className="flex items-center gap-1.5 mb-1">
                                                                <p className="text-[10px] text-gray-500 font-bold uppercase tracking-wider group-hover:text-blue-500 transition-colors">Visitas</p>
                                                            </div>
                                                            <p className="text-lg font-bold text-gray-900 flex items-center gap-1">
                                                                <i className="bi bi-people text-gray-400 text-xs"></i>
                                                                {visitsCount}
                                                            </p>
                                                        </div>

                                                        <div className="text-right">
                                                            <div className="flex flex-col items-end">
                                                                <p className="text-lg font-bold text-emerald-600">
                                                                    ${totalTodaySales.toFixed(2)}
                                                                </p>
                                                                {totalTodayPublicSales > totalTodaySales && (
                                                                    <p className="text-[9px] font-bold text-gray-400 uppercase tracking-widest leading-none">
                                                                        Público: ${totalTodayPublicSales.toFixed(2)}
                                                                    </p>
                                                                )}
                                                            </div>
                                                        </div>
                                                        {summaryExpanded && (
                                                            <div className="col-span-2 mt-2 pt-2 border-t border-gray-100 animate-in fade-in slide-in-from-top-2 flex justify-end">
                                                                <div className="flex flex-col items-end gap-1">
                                                                    <div 
                                                                        className="group cursor-pointer"
                                                                        onClick={(e) => {
                                                                            e.stopPropagation()
                                                                            setActiveTab('expenses')
                                                                        }}
                                                                    >
                                                                        <p className="text-[10px] text-gray-500 font-bold uppercase tracking-wider mb-1 group-hover:text-red-500 transition-colors text-right">Gastos</p>
                                                                        <p className="text-sm font-bold text-red-600 transition-all">
                                                                            -${totalTodayExpenses.toFixed(2)}
                                                                        </p>
                                                                    </div>
                                                                    <div className="text-right">
                                                                        <p className="text-[10px] text-gray-400 font-medium italic">
                                                                            Neto: ${(totalTodaySales - totalTodayExpenses).toFixed(2)}
                                                                        </p>
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>

                                                {/* Aviso móvil cuando no hay pedidos */}
                                                {todayOrders.length === 0 && (
                                                    <div className="lg:hidden space-y-4 mb-4">
                                                        <div className="flex flex-col items-center justify-center py-16 px-4 text-center bg-white rounded-2xl border border-gray-100 shadow-sm max-w-sm mx-auto animate-in fade-in duration-300">
                                                            <div className="w-12 h-12 bg-red-50 rounded-2xl flex items-center justify-center text-[#aa1918] mb-4">
                                                                <i className="bi bi-inbox text-xl"></i>
                                                            </div>
                                                            <h3 className="text-sm font-black text-gray-900 uppercase tracking-wider mb-1">Sin pedidos para hoy</h3>
                                                            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-wider leading-relaxed">Aquí aparecerán los pedidos de tus clientes conforme vayan llegando.</p>
                                                        </div>
                                                    </div>
                                                )}

                                                <div className="flex flex-col lg:flex-row gap-4 items-start">
                                                {/* Columna Izquierda en PC: Lista de mensajes (siempre visible) + Chat abierto al lado */}
                                                {businessId && (
                                                    <div
                                                        className={`hidden lg:flex relative lg:shrink-0 lg:sticky lg:top-16 ${
                                                            showChatEmbeddedInDesktop
                                                                ? 'overflow-hidden rounded-xl border border-blue-100/80 shadow-sm bg-white'
                                                                : ''
                                                        }`}
                                                        style={{ height: 'calc(100dvh - 6rem)' }}
                                                    >
                                                        <div
                                                            className={`relative h-full overflow-hidden transition-[width] duration-200 ease-out ${
                                                                showChatEmbeddedInDesktop
                                                                    ? 'lg:w-[290px] xl:w-[320px] lg:shrink-0 border-r border-blue-100/80'
                                                                    : 'lg:w-[360px] xl:w-[400px]'
                                                            }`}
                                                        >
                                                            <div
                                                                className={`absolute inset-0 transition-all duration-200 ease-out ${
                                                                    showWhatsAppHistoryEmbeddedInDesktop
                                                                        ? 'opacity-100 translate-x-0 z-20 pointer-events-auto'
                                                                        : 'opacity-0 translate-x-3 z-0 pointer-events-none'
                                                                }`}
                                                                aria-hidden={!showWhatsAppHistoryEmbeddedInDesktop}
                                                            >
                                                                {renderWhatsAppHistory(true)}
                                                            </div>
                                                            <div
                                                                className={`absolute inset-0 transition-all duration-200 ease-out ${
                                                                    !showWhatsAppHistoryEmbeddedInDesktop
                                                                        ? 'opacity-100 translate-x-0 z-10 pointer-events-auto'
                                                                        : 'opacity-0 -translate-x-3 z-0 pointer-events-none'
                                                                }`}
                                                                aria-hidden={showWhatsAppHistoryEmbeddedInDesktop}
                                                            >
                                                                <LiveCheckoutsPanel
                                                                fullScreen={false}
                                                                flush={showChatEmbeddedInDesktop}
                                                                isVisible={true}
                                                                businessId={businessId}
                                                                business={business}
                                                                orders={todayOrders}
                                                                activeOrders={[...orders, ...allUpcomingOrders, ...historicalOrders]}
                                                                products={products}
                                                                onCountChange={setCheckoutCount}
                                                                onOpenManualOrder={handleOpenManualOrderFromCheckout}
                                                                onInspectOrder={handleEditOrder}
                                                                onAssignDelivery={handleDeliveryStatusClick}
                                                                onPrintOrder={handlePrint}
                                                                onUpdateOrderStatus={(order, nextStatus) => handleStatusChange(order.id, nextStatus)}
                                                                renderOrderCard={(order) => (
                                                                    <WhatsAppOrderNoticeCard
                                                                        key={order.id}
                                                                        order={order}
                                                                        defaultExpanded={true}
                                                                        collapsible={false}
                                                                        onAssignDelivery={handleDeliveryStatusClick}
                                                                        onPrintOrder={handlePrint}
                                                                        onEditOrder={handleEditOrder}
                                                                    />
                                                                )}
                                                                whatsappPendingCount={whatsappActivePendingCount}
                                                                whatsappConversations={whatsappPendingConversations}
                                                                whatsappLoading={whatsappLoading}
                                                                onOpenWhatsApp={() => setWhatsappModalOpen(true)}
                                                                onOpenWhatsAppChat={(conv, initialTab, resolvedProfile, activeOrder) => {
                                                                    setActiveCheckoutChatSession(null)
                                                                    setActiveWhatsAppChatView({
                                                                        docId: conv.docId || conv.id,
                                                                        conversation: conv,
                                                                        initialTab,
                                                                        resolvedProfile,
                                                                        activeOrder
                                                                    })
                                                                }}
                                                                onOpenCheckoutChat={(session) => {
                                                                    setActiveWhatsAppChatView(null)
                                                                    setActiveCheckoutChatSession(session)
                                                                }}
                                                                onSelectWhatsAppConversation={(conv, draft) => {
                                                                    setSelectedWhatsAppConversation(conv)
                                                                    setSelectedWhatsAppDraft(draft || null)
                                                                    setSelectedOrderForEdit(null)
                                                                    setManualSidebarMode('create')
                                                                    setManualOrderSidebarOpen(true)
                                                                }}
                                                                onCloseWhatsAppConversation={handleCloseWhatsAppConversation}
                                                            />
                                                            </div>
                                                        </div>

                                                        {showChatEmbeddedInDesktop && (activeWhatsAppChatView || activeCheckoutChatSession) && (
                                                            <div className="relative lg:w-[330px] xl:w-[380px] lg:shrink-0 h-full overflow-hidden animate-in fade-in slide-in-from-left-2 duration-150">
                                                                {activeWhatsAppChatView
                                                                    ? renderActiveWhatsAppChat(true)
                                                                    : renderActiveCheckoutChat(true)}
                                                            </div>
                                                        )}
                                                    </div>
                                                )}

                                                {/* Sección Derecha: Pedidos de hoy + Resumen */}
                                                {(() => {
                                                    const sharedOrderColumnProps = {
                                                        orders: todayOrders,
                                                        availableDeliveries,
                                                        handleStatusChange,
                                                        handleDeliveryAssignment,
                                                        handlePaymentClick,
                                                        handleSendWhatsAppToDelivery,
                                                        handlePrint,
                                                        handleDeliveryStatusClick,
                                                        handleEditOrder,
                                                        handleDeleteOrder,
                                                        handleCustomerClick,
                                                        handlePreparationTimeChange: handleUpdatePreparationTime,
                                                        business,
                                                        canChangeDelivery,
                                                        canDeleteOrders,
                                                        deliveryTimeMinutes: currentDeliveryTime,
                                                        autoPrintOnConfirm: shouldAutoPrintOnConfirm,
                                                        clientsWithNotes,
                                                        singleColumn: showChatEmbeddedInDesktop
                                                    }

                                                    const desktopSummaryCard = (
                                                        <div
                                                            onClick={() => setSummaryExpanded(!summaryExpanded)}
                                                            className="hidden lg:block bg-white rounded-xl border border-gray-100 p-3.5 shadow-sm cursor-pointer hover:bg-gray-50 transition-all relative"
                                                        >
                                                            <div className="grid grid-cols-2 gap-3 items-center">
                                                                <div
                                                                    className="min-w-0 text-left group cursor-pointer hover:bg-gray-50 rounded-lg px-1.5 -mx-1.5 transition-colors"
                                                                    onClick={(e) => {
                                                                        e.stopPropagation()
                                                                        setLiveCheckoutsFullScreenOpen(true)
                                                                    }}
                                                                    title="Abrir Clientes comprando ahora"
                                                                >
                                                                    <div className="flex items-center gap-1.5 mb-0.5">
                                                                        <p className="text-[10px] text-gray-500 font-bold uppercase tracking-wider truncate group-hover:text-blue-500 transition-colors">Visitas Hoy</p>
                                                                    </div>
                                                                    <p className="text-lg font-bold text-gray-900 flex items-center gap-1.5">
                                                                        <i className="bi bi-people text-gray-400 text-sm"></i>
                                                                        {visitsCount}
                                                                    </p>
                                                                </div>

                                                                <div className="min-w-0 text-right">
                                                                    <div className="flex flex-col items-end">
                                                                        <p className="text-lg font-bold text-emerald-600 leading-tight">
                                                                            ${totalTodaySales.toFixed(2)}
                                                                        </p>
                                                                        {totalTodayPublicSales > totalTodaySales && (
                                                                            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider truncate max-w-full">
                                                                                Público: ${totalTodayPublicSales.toFixed(2)}
                                                                            </p>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                                {summaryExpanded && (
                                                                    <div className="col-span-2 mt-2 pt-2 border-t border-gray-100 animate-in fade-in slide-in-from-top-2 flex justify-end px-1">
                                                                        <div className="flex flex-col items-end gap-1.5">
                                                                            <div
                                                                                className="group cursor-pointer"
                                                                                onClick={(e) => {
                                                                                    e.stopPropagation()
                                                                                    setActiveTab('expenses')
                                                                                }}
                                                                            >
                                                                                <p className="text-[10px] text-gray-500 font-bold uppercase tracking-wider mb-0.5 group-hover:text-red-500 transition-colors text-right">Gastos Hoy</p>
                                                                                <p className="text-base font-bold text-red-600 transition-all">
                                                                                    -${totalTodayExpenses.toFixed(2)}
                                                                                </p>
                                                                            </div>
                                                                            <div className="text-right">
                                                                                <p className="text-[10px] text-gray-400 font-medium italic">
                                                                                    Neto: ${(totalTodaySales - totalTodayExpenses).toFixed(2)}
                                                                                </p>
                                                                            </div>
                                                                        </div>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                    )

                                                    const activeColumnsCount =
                                                        (showCol1 ? 1 : 0) +
                                                        (showCol2 ? 1 : 0) +
                                                        (showCol3 || todayOrders.length > 0 ? 1 : 0)

                                                    const ordersGridDirectionClass = showChatEmbeddedInDesktop
                                                        ? 'flex flex-col gap-5'
                                                        : activeColumnsCount >= 3
                                                            ? 'flex flex-col 2xl:flex-row gap-4 items-start'
                                                            : 'flex flex-col xl:flex-row gap-4 items-start'

                                                    if (todayOrders.length === 0) {
                                                        return (
                                                            <div className="w-full lg:flex-1 lg:min-w-0 flex flex-col gap-4 pb-20">
                                                                {desktopSummaryCard}
                                                                <div
                                                                    className="hidden lg:flex w-full"
                                                                    style={{ height: 'calc(100dvh - 12rem)' }}
                                                                >
                                                                    <div className="flex flex-col items-center justify-center h-full px-6 text-center bg-white rounded-2xl border border-gray-100 shadow-sm w-full animate-in fade-in duration-300">
                                                                        <div className="w-12 h-12 bg-red-50 rounded-2xl flex items-center justify-center text-[#aa1918] mb-4">
                                                                            <i className="bi bi-inbox text-xl"></i>
                                                                        </div>
                                                                        <h3 className="text-sm font-black text-gray-900 uppercase tracking-wider mb-1">Sin pedidos para hoy</h3>
                                                                        <p className="text-[10px] text-gray-400 font-bold uppercase tracking-wider leading-relaxed">Aquí aparecerán los pedidos de tus clientes conforme vayan llegando.</p>
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        )
                                                    }

                                                    return (
                                                        <div className={`w-full lg:flex-1 lg:min-w-0 pb-20 ${ordersGridDirectionClass}`}>
                                                            {/* Cuando el chat está abierto en PC (1 columna), el resumen va arriba del todo */}
                                                            {showChatEmbeddedInDesktop && desktopSummaryCard}

                                                            {/* Columna 1: Borrador y Pendiente */}
                                                            {showCol1 && (
                                                                <div className="w-full lg:flex-1 lg:min-w-0 space-y-5">
                                                                    <OrderStatusColumn
                                                                        statuses={['borrador', 'pending']}
                                                                        {...sharedOrderColumnProps}
                                                                    />
                                                                </div>
                                                            )}

                                                            {/* Columna 2: Confirmados */}
                                                            {showCol2 && (
                                                                <div className="w-full lg:flex-1 lg:min-w-0 space-y-5">
                                                                    <OrderStatusColumn
                                                                        statuses={['confirmed']}
                                                                        {...sharedOrderColumnProps}
                                                                    />
                                                                </div>
                                                            )}

                                                            {/* Columna 3: Resumen (cuando no hay chat abierto) + Resto de estados */}
                                                            <div className={`${showCol3 || todayOrders.length > 0 ? 'block' : 'hidden'} w-full lg:flex-1 lg:min-w-0 space-y-5`}>
                                                                {!showChatEmbeddedInDesktop && desktopSummaryCard}
                                                                <OrderStatusColumn
                                                                    statuses={[
                                                                        'preparing',
                                                                        { key: 'delivered-group', title: 'Entregado', statuses: ['ready', 'on_way', 'delivered'], statusColor: 'delivered', countStatus: 'delivered', defaultExpanded: false },
                                                                        'cancelled'
                                                                    ]}
                                                                    {...sharedOrderColumnProps}
                                                                />
                                                                {previousActiveOrders.length > 0 && (
                                                                    <div className="border-t-2 border-dashed border-amber-200/80 pt-4">
                                                                        <CollapsibleSection
                                                                            title="Órdenes anteriores pendientes"
                                                                            count={previousActiveOrders.length}
                                                                            status="borrador"
                                                                            defaultExpanded={false}
                                                                        >
                                                                            <div className="mb-3 px-1">
                                                                                <p className="text-xs text-amber-800 bg-amber-50/80 border border-amber-200 rounded-lg p-2.5 flex items-center gap-2">
                                                                                    <i className="bi bi-info-circle-fill text-amber-600 text-sm shrink-0"></i>
                                                                                    <span>Estos pedidos fueron creados o programados en días anteriores y continúan activos sin haberse marcado como entregados o cancelados.</span>
                                                                                </p>
                                                                            </div>
                                                                            <div className="grid grid-cols-1 gap-4">
                                                                                {previousActiveOrders.map(order => (
                                                                                    <OrderCard
                                                                                        key={order.id}
                                                                                        order={order}
                                                                                        availableDeliveries={availableDeliveries}
                                                                                        onStatusChange={handleStatusChange}
                                                                                        onDeliveryAssign={handleDeliveryAssignment}
                                                                                        onPaymentEdit={handlePaymentClick}
                                                                                        onWhatsAppDelivery={handleSendWhatsAppToDelivery}
                                                                                        onPrint={handlePrint}
                                                                                        onDeliveryStatusClick={handleDeliveryStatusClick}
                                                                                        onEdit={handleEditOrder}
                                                                                        onDelete={handleDeleteOrder}
                                                                                        onCustomerClick={handleCustomerClick}
                                                                                        onPreparationTimeChange={handleUpdatePreparationTime}
                                                                                        businessPhone={business?.phone}
                                                                                        canChangeDelivery={canChangeDelivery}
                                                                                        canDeleteOrders={canDeleteOrders}
                                                                                        deliveryTimeMinutes={currentDeliveryTime}
                                                                                        autoPrintOnConfirm={shouldAutoPrintOnConfirm}
                                                                                        customerNote={clientsWithNotes[order.customer?.phone || '']}
                                                                                    />
                                                                                ))}
                                                                            </div>
                                                                        </CollapsibleSection>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                    )
                                                })()}
                                            </div>
                                        </>
                                    )}
                                    </div>
                                </>
                            )}

                            {/* Floating Action Button for Manual Order */}
                            <button
                                onClick={() => {
                                    setManualSidebarMode('create')
                                    setSelectedOrderForEdit(null)
                                    setManualOrderSidebarOpen(true)
                                }}
                                className="fixed bottom-6 right-6 w-14 h-14 bg-red-600 text-white rounded-full shadow-lg flex items-center justify-center hover:bg-red-700 hover:scale-105 transition-all z-40"
                                style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
                            >
                                <i className="bi bi-plus-lg text-2xl"></i>
                            </button>

                        </>
                    )}

                    <PaymentManagementModals
                        isOpen={paymentModalOpen}
                        onClose={() => setPaymentModalOpen(false)}
                        order={selectedOrderForPayment}
                        onOrderUpdated={handleOrderUpdatedFromModal}
                    />

                    <DeliveryStatusModal
                        isOpen={deliveryStatusModalOpen}
                        onClose={() => setDeliveryStatusModalOpen(false)}
                        order={selectedOrderForStatusModal}
                        deliveryAgent={availableDeliveries.find(d => d.id === selectedOrderForStatusModal?.delivery?.assignedDelivery)}
                        availableDeliveries={availableDeliveries}
                        canChangeDelivery={canChangeDelivery}
                        onDeliveryAssign={handleDeliveryAssignment}
                        deliveryServiceType={business?.deliveryServiceType ?? 'fuddi'}
                        defaultDeliveryId={business?.defaultDeliveryId}
                        business={business}
                        onUpdateDefaultDelivery={handleUpdateDefaultDelivery}
                        onAutoAssignFuddi={handleAutoAssignFuddi}
                        onMarkMessageSent={handleMarkDeliveryNotified}
                        onWhatsApp={() => {
                            if (selectedOrderForStatusModal) {
                                handleSendWhatsAppToDelivery(selectedOrderForStatusModal)
                            }
                        }}
                    />

                    <CustomerContactModal
                        isOpen={customerContactModalOpen}
                        onClose={() => setCustomerContactModalOpen(false)}
                        order={selectedOrderForCustomerContact}
                    />

                    <ManualOrderSidebar
                        isOpen={manualOrderSidebarOpen}
                        onClose={() => {
                            setManualOrderSidebarOpen(false)
                            setSelectedOrderForEdit(null)
                            setSelectedWhatsAppConversation(null)
                            setSelectedWhatsAppDraft(null)
                            setManualSidebarMode('create')
                        }}
                        business={business}
                        businesses={businesses}
                        onBusinessChange={handleBusinessChange}
                        loadingBusinessProducts={productsLoading}
                        products={products}
                        initialCustomerPhone={selectedWhatsAppConversation?.phone || null}
                        initialCustomerName={
                            selectedWhatsAppConversation?.fuddiClientName ||
                            selectedWhatsAppConversation?.displayName ||
                            null
                        }
                        initialLocationInput={
                            selectedWhatsAppDraft?.customLocationInput ||
                            selectedWhatsAppConversation?.detectedLocationLink ||
                            null
                        }
                        initialPreorderDraft={selectedWhatsAppDraft}
                        onOrderCreated={(optimisticOrder) => {
                            if (optimisticOrder) {
                                setOrders(prev => [optimisticOrder as Order, ...prev])
                            }
                            if (selectedWhatsAppConversation?.docId) {
                                void handleConfirmWhatsAppConversation(selectedWhatsAppConversation.docId, optimisticOrder)
                            }
                            setSelectedWhatsAppConversation(null)
                            setSelectedWhatsAppDraft(null)
                            setManualOrderSidebarOpen(false)
                        }}
                        mode={manualSidebarMode}
                        editOrder={selectedOrderForEdit}
                        onOrderUpdated={(updatedOrder) => {
                            if (updatedOrder) {
                                updateOrderEverywhere(updatedOrder as Order)
                            }
                            setManualOrderSidebarOpen(false)
                            setSelectedOrderForEdit(null)
                            setManualSidebarMode('create')
                        }}
                        setActiveTab={setActiveTab}
                        setProfileSubTab={setProfileSubTab}
                    />

                    {business && (
                        <StoreStatusAndScheduleModal
                            isOpen={storeStatusModalOpen}
                            onClose={() => setStoreStatusModalOpen(false)}
                            business={business}
                            updatingStoreStatus={updatingStoreStatus}
                            savingSchedule={savingStoreSchedule}
                            onSetStoreStatus={handleSetStoreStatus}
                            onSaveSchedule={handleSaveStoreSchedule}
                            onSaveSpecialDays={handleSaveSpecialDays}
                            updatingDeliveryTime={updatingDeliveryTime}
                            onUpdateDeliveryTime={handleUpdateDeliveryTime}
                        />
                    )}


                    {/* Toast Notification */}
                    {toast?.show && (
                        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-3 bg-gray-900/95 backdrop-blur-md text-white px-4 py-3 rounded-2xl shadow-2xl border border-gray-800 animate-in slide-in-from-bottom-5 fade-in duration-200">
                            <div className="w-8 h-8 rounded-xl bg-blue-500/20 text-blue-400 flex items-center justify-center">
                                <i className={`bi ${toast.icon || 'bi-printer'} text-lg animate-pulse`}></i>
                            </div>
                            <span className="text-sm font-semibold pr-1">{toast.message}</span>
                        </div>
                    )}
                </div>
            </div>
        </div>
    )
}

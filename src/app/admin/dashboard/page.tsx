'use client'

import { useState, useEffect, lazy, Suspense, useCallback } from 'react'
import { useSearchParams } from 'next/navigation'
import AdminMetricsOverview from '@/components/admin/AdminMetricsOverview'
import {
  getAllOrders,
  getAllBusinesses,
  getAllUserCreditsGlobal,
  getAllReferralLinksGlobal,
  getAllClientsGlobal,
  forceLogoutClients,
} from '@/lib/database'
import { normalizeEcuadorianPhone } from '@/lib/validation'
import { Order, Business } from '@/types'

const TelegramTemplateEditor = lazy(() => import('@/components/TelegramTemplateEditor'))
const WhatsAppTemplateEditor = lazy(() => import('@/components/WhatsAppTemplateEditor'))
const CustomerBroadcastPanel = lazy(() => import('@/components/CustomerBroadcastPanel'))
const ProductsList = lazy(() => import('@/components/ProductsList'))
const RecommendersTab = lazy(() => import('@/components/admin/RecommendersTab'))
const GoogleContactsSettings = lazy(() =>
  import('@/components/GoogleContactsSettings').then((m) => ({ default: m.GoogleContactsSettings }))
)

type DashboardTab = 'general' | 'customers' | 'recommenders' | 'templates' | 'products' | 'orders'

export default function AdminDashboard() {
  const searchParams = useSearchParams()
  const [activeTab, setActiveTab] = useState<DashboardTab>('general')
  const [activeTemplateTab, setActiveTemplateTab] = useState<'whatsapp' | 'telegram' | 'broadcast'>('whatsapp')

  // Datos cargados bajo demanda (solo cuando se abre Clientes, Recomendadores o Historial)
  const [orders, setOrders] = useState<Order[]>([])
  const [businesses, setBusinesses] = useState<Business[]>([])
  const [customers, setCustomers] = useState<any[]>([])
  const [recommenders, setRecommenders] = useState<any[]>([])
  const [allReferralLinks, setAllReferralLinks] = useState<any[]>([])
  const [globalClients, setGlobalClients] = useState<any[]>([])

  const [loadedCoreOrders, setLoadedCoreOrders] = useState(false)
  const [loadedCustomersData, setLoadedCustomersData] = useState(false)
  const [loadedRecommendersData, setLoadedRecommendersData] = useState(false)
  const [loadingTabData, setLoadingTabData] = useState(false)

  // Estados para filtros del historial de órdenes
  const [filterOrdersBusiness, setFilterOrdersBusiness] = useState<string>('all')
  const [filterOrdersDeliveryType, setFilterOrdersDeliveryType] = useState<'all' | 'delivery' | 'pickup'>('all')
  const [filterOrdersDateRange, setFilterOrdersDateRange] = useState({
    start: (() => {
      const d = new Date()
      d.setDate(d.getDate() - 29)
      return d.toISOString().split('T')[0]
    })(),
    end: new Date().toISOString().split('T')[0],
  })

  // Estados para pestaña Clientes
  const [customerSyncFilter, setCustomerSyncFilter] = useState<'all' | 'synced' | 'pending'>('all')
  const [customerSearch, setCustomerSearch] = useState('')
  const [selectedCustomerKeys, setSelectedCustomerKeys] = useState<string[]>([])
  const [forcingLogout, setForcingLogout] = useState(false)
  const [forceLogoutFeedback, setForceLogoutFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null)
  const [confirmForceLogoutTargets, setConfirmForceLogoutTargets] = useState<
    Array<{ key: string; id?: string; name: string; phone: string }> | null
  >(null)

  useEffect(() => {
    document.title = 'Admin - Fuddi.shop'
  }, [])

  useEffect(() => {
    setActiveTab('general')
  }, [searchParams])

  // Carga bajo demanda de órdenes + negocios (para Historial, Clientes y Recomendadores)
  const ensureOrdersAndBusinesses = useCallback(async (force = false) => {
    if (loadedCoreOrders && !force) {
      return { validOrders: orders, validBusinesses: businesses }
    }
    const [allBusinesses, allOrders] = await Promise.all([
      getAllBusinesses(),
      getAllOrders(),
    ])
    const validBusinesses = allBusinesses.filter((b) => b && b.id && b.name)
    const validOrders = allOrders.filter(
      (o) => o && o.id && o.customer && o.customer.name && typeof o.total === 'number' && o.createdAt
    )
    setBusinesses(validBusinesses)
    setOrders(validOrders)
    setLoadedCoreOrders(true)
    return { validOrders, validBusinesses }
  }, [loadedCoreOrders, orders, businesses])

  // Construye la lista unificada de clientes a partir de órdenes + clientes globales
  const buildProcessedCustomers = (validOrders: Order[], allGlobalClients: any[]) => {
    const clientByNormPhone = new Map<string, any>()
    const clientById = new Map<string, any>()

    allGlobalClients.forEach((gc) => {
      if (gc.id) clientById.set(gc.id, gc)
      const phone = gc.celular || (gc as any).phone
      if (phone) {
        const norm = normalizeEcuadorianPhone(phone)
        const keys = [phone, norm].filter(Boolean) as string[]
        keys.forEach((k) => {
          const existing = clientByNormPhone.get(k)
          if (!existing || (!existing.googleContactSynced && gc.googleContactSynced)) {
            clientByNormPhone.set(k, gc)
          }
        })
      }
    })

    const customerMap = new Map<string, any>()
    validOrders.forEach((order) => {
      const phone = order.customer.phone
      if (!phone) return
      if (!customerMap.has(phone)) {
        customerMap.set(phone, {
          name: order.customer.name,
          phone,
          totalOrders: 0,
          spent: 0,
          lastOrder: order.createdAt,
        })
      }
      const c = customerMap.get(phone)
      c.totalOrders += 1
      c.spent += order.total || 0
      if (new Date(order.createdAt) > new Date(c.lastOrder)) {
        c.lastOrder = order.createdAt
      }
    })

    const processedCustomersPhoneSet = new Set<string>()
    const processedCustomers: any[] = []

    customerMap.forEach((cust) => {
      const norm = normalizeEcuadorianPhone(cust.phone)
      if (norm) processedCustomersPhoneSet.add(norm)
      processedCustomersPhoneSet.add(cust.phone)

      const globalClient = clientByNormPhone.get(norm) || clientByNormPhone.get(cust.phone)
      processedCustomers.push({
        ...cust,
        id: globalClient?.id,
        googleContactSynced: globalClient ? Boolean(globalClient.googleContactSynced) : false,
        sessionVersion: typeof globalClient?.sessionVersion === 'number' ? globalClient.sessionVersion : 0,
        forceLogoutAt: globalClient?.forceLogoutAt || null,
      })
    })

    allGlobalClients.forEach((gc) => {
      const phone = gc.celular || (gc as any).phone
      if (!phone) return
      const norm = normalizeEcuadorianPhone(phone)
      if (!processedCustomersPhoneSet.has(phone) && (!norm || !processedCustomersPhoneSet.has(norm))) {
        processedCustomersPhoneSet.add(phone)
        if (norm) processedCustomersPhoneSet.add(norm)
        processedCustomers.push({
          id: gc.id,
          name: gc.nombres || (gc as any).name || phone,
          phone,
          totalOrders: 0,
          spent: 0,
          lastOrder: gc.fecha_de_registro || new Date().toISOString(),
          googleContactSynced: Boolean(gc.googleContactSynced),
          sessionVersion: typeof gc.sessionVersion === 'number' ? gc.sessionVersion : 0,
          forceLogoutAt: gc.forceLogoutAt || null,
        })
      }
    })

    processedCustomers.sort((a, b) => b.spent - a.spent)
    return { processedCustomers, clientByNormPhone, clientById }
  }

  const loadCustomersData = useCallback(async (force = false) => {
    if (loadedCustomersData && !force) return
    setLoadingTabData(true)
    try {
      const [{ validOrders }, allGlobalClients] = await Promise.all([
        ensureOrdersAndBusinesses(force),
        getAllClientsGlobal(),
      ])
      setGlobalClients(allGlobalClients)
      const { processedCustomers } = buildProcessedCustomers(validOrders, allGlobalClients)
      setCustomers(processedCustomers)
      setLoadedCustomersData(true)
    } catch (error) {
      console.error('Error loading customers tab data:', error)
    } finally {
      setLoadingTabData(false)
    }
  }, [loadedCustomersData, ensureOrdersAndBusinesses])

  const loadRecommendersData = useCallback(async (force = false) => {
    if (loadedRecommendersData && !force) return
    setLoadingTabData(true)
    try {
      const [{ validOrders }, allCredits, allLinks, allGlobalClients] = await Promise.all([
        ensureOrdersAndBusinesses(force),
        getAllUserCreditsGlobal(),
        getAllReferralLinksGlobal(),
        globalClients.length > 0 && !force ? Promise.resolve(globalClients) : getAllClientsGlobal(),
      ])

      setGlobalClients(allGlobalClients)
      setAllReferralLinks(allLinks)

      const { processedCustomers, clientByNormPhone, clientById } = buildProcessedCustomers(
        validOrders,
        allGlobalClients
      )
      setCustomers(processedCustomers)
      setLoadedCustomersData(true)

      const linksByCreatedBy = new Map<string, any[]>()
      allLinks.forEach((l) => {
        if (!l.createdBy) return
        if (!linksByCreatedBy.has(l.createdBy)) linksByCreatedBy.set(l.createdBy, [])
        linksByCreatedBy.get(l.createdBy)!.push(l)
      })

      const customerByPhone = new Map<string, any>()
      processedCustomers.forEach((c) => {
        customerByPhone.set(c.phone, c)
        const norm = normalizeEcuadorianPhone(c.phone)
        if (norm) customerByPhone.set(norm, c)
      })

      const creditByUser = new Map<string, any>()
      allCredits.forEach((credit) => {
        const userId = credit.userId
        if (!userId) return
        const existing = creditByUser.get(userId) || { totalCredits: 0, credits: 0, id: credit.id }
        existing.totalCredits += credit.totalCredits || 0
        existing.credits += credit.availableCredits || 0
        creditByUser.set(userId, existing)

        const norm = normalizeEcuadorianPhone(userId)
        if (norm) {
          const existingNorm = creditByUser.get(norm) || { totalCredits: 0, credits: 0, id: credit.id }
          existingNorm.totalCredits += credit.totalCredits || 0
          existingNorm.credits += credit.availableCredits || 0
          creditByUser.set(norm, existingNorm)
        }
      })

      const allCreators = new Set<string>()
      allLinks.forEach((l) => {
        if (l.createdBy) allCreators.add(l.createdBy)
      })
      allCredits.forEach((c) => {
        if (c.userId) allCreators.add(c.userId)
      })

      const recommenderMap = new Map<string, any>()
      allCreators.forEach((creatorId) => {
        const normCreatorId = normalizeEcuadorianPhone(creatorId)
        const userLinks = [
          ...(linksByCreatedBy.get(creatorId) || []),
          ...(normCreatorId && normCreatorId !== creatorId ? linksByCreatedBy.get(normCreatorId) || [] : []),
        ]

        const uniqueLinksMap = new Map<string, any>()
        userLinks.forEach((l) => uniqueLinksMap.set(l.id || l.code, l))
        const uniqueUserLinks = Array.from(uniqueLinksMap.values())

        const creditData = creditByUser.get(creatorId) || (normCreatorId ? creditByUser.get(normCreatorId) : null)
        if (uniqueUserLinks.length === 0 && (!creditData || creditData.totalCredits === 0)) return

        const totalClicks = uniqueUserLinks.reduce((sum, l) => sum + (l.clicks || 0), 0)
        const totalConversions = uniqueUserLinks.reduce((sum, l) => sum + (l.conversions || 0), 0)

        const customerFromOrders = customerByPhone.get(creatorId) || (normCreatorId ? customerByPhone.get(normCreatorId) : null)
        const globalClient = clientByNormPhone.get(creatorId) || (normCreatorId ? clientByNormPhone.get(normCreatorId) : null)
        const globalClientById = clientById.get(creatorId)

        const canonicalKey = normCreatorId || globalClient?.id || creatorId

        if (recommenderMap.has(canonicalKey)) {
          const existing = recommenderMap.get(canonicalKey)
          existing.linksCount = Math.max(existing.linksCount, uniqueUserLinks.length)
          existing.clicks = Math.max(existing.clicks, totalClicks)
          existing.conversions = Math.max(existing.conversions, totalConversions)
          if (creditData) {
            existing.credits = Math.max(existing.credits, creditData.credits || 0)
            existing.totalCredits = Math.max(existing.totalCredits, creditData.totalCredits || 0)
          }
        } else {
          recommenderMap.set(canonicalKey, {
            id: creditData?.id || globalClient?.id || creatorId,
            userId: creatorId,
            phone: globalClient?.celular || customerFromOrders?.phone || creatorId,
            name: customerFromOrders?.name || globalClient?.nombres || globalClientById?.nombres || creatorId,
            image: globalClient?.photoURL || globalClientById?.photoURL || null,
            credits: creditData?.credits || 0,
            totalCredits: creditData?.totalCredits || 0,
            linksCount: uniqueUserLinks.length,
            clicks: totalClicks,
            conversions: totalConversions,
          })
        }
      })

      const recommenderData = Array.from(recommenderMap.values()).sort((a, b) => {
        if (b.conversions !== a.conversions) return b.conversions - a.conversions
        return b.totalCredits - a.totalCredits
      })
      setRecommenders(recommenderData)
      setLoadedRecommendersData(true)
    } catch (error) {
      console.error('Error loading recommenders tab data:', error)
    } finally {
      setLoadingTabData(false)
    }
  }, [loadedRecommendersData, ensureOrdersAndBusinesses, globalClients])

  // Disparar carga perezosa solo al entrar a pestañas secundarias
  useEffect(() => {
    if (activeTab === 'orders' && !loadedCoreOrders) {
      setLoadingTabData(true)
      void ensureOrdersAndBusinesses(false).finally(() => setLoadingTabData(false))
    } else if (activeTab === 'customers' && !loadedCustomersData) {
      void loadCustomersData(false)
    } else if (activeTab === 'recommenders' && !loadedRecommendersData) {
      void loadRecommendersData(false)
    }
  }, [
    activeTab,
    loadedCoreOrders,
    loadedCustomersData,
    loadedRecommendersData,
    ensureOrdersAndBusinesses,
    loadCustomersData,
    loadRecommendersData,
  ])

  const getCustomerRowKey = (c: any) => c.id || normalizeEcuadorianPhone(c.phone || '') || c.phone || c.name

  const formatForceLogoutDate = (raw: any): string | null => {
    if (!raw) return null
    try {
      const date =
        raw instanceof Date
          ? raw
          : typeof raw?.toDate === 'function'
            ? raw.toDate()
            : typeof raw?.seconds === 'number'
              ? new Date(raw.seconds * 1000)
              : new Date(raw)
      if (Number.isNaN(date.getTime())) return null
      return date.toLocaleString('es-EC', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    } catch {
      return null
    }
  }

  const handleConfirmForceLogout = async () => {
    if (!confirmForceLogoutTargets || confirmForceLogoutTargets.length === 0) return
    setForcingLogout(true)
    setForceLogoutFeedback(null)
    try {
      const result = await forceLogoutClients(
        confirmForceLogoutTargets.map((t) => ({ clientId: t.id, phone: t.phone }))
      )
      const now = result.forceLogoutAt
      const targetKeys = new Set(confirmForceLogoutTargets.map((t) => t.key))

      setCustomers((prev) =>
        prev.map((c) => {
          const rowKey = getCustomerRowKey(c)
          if (!targetKeys.has(rowKey)) return c
          return {
            ...c,
            sessionVersion: (typeof c.sessionVersion === 'number' ? c.sessionVersion : 0) + 1,
            forceLogoutAt: now,
          }
        })
      )
      setSelectedCustomerKeys((prev) => prev.filter((k) => !targetKeys.has(k)))

      if (result.updatedClientCount > 0) {
        const msg =
          result.updatedClientCount === 1
            ? `Sesión cerrada para ${confirmForceLogoutTargets[0].name}. Deberá ingresar su número nuevamente.`
            : `Sesión cerrada para ${result.updatedClientCount} clientes seleccionados.${result.failedCount > 0 ? ` (${result.failedCount} sin registro en clientes)` : ''}`
        setForceLogoutFeedback({ type: 'success', message: msg })
      } else {
        setForceLogoutFeedback({
          type: 'error',
          message: 'No se encontró registro activo en la colección de clientes para los seleccionados.',
        })
      }
      setConfirmForceLogoutTargets(null)
    } catch (err: any) {
      console.error('Error forcing client logout:', err)
      setForceLogoutFeedback({
        type: 'error',
        message: err?.message || 'Error al cerrar sesión del cliente.',
      })
    } finally {
      setForcingLogout(false)
    }
  }

  const renderLoadingSpinner = (label = 'Cargando datos...') => (
    <div className="flex flex-col items-center justify-center h-56 gap-2 bg-white rounded-2xl border border-[#E8E1D3]">
      <div className="animate-spin rounded-full h-8 w-8 border-2 border-[#E8E1D3] border-t-[#C11640]" />
      <span className="text-xs font-medium text-[#6E655D]">{label}</span>
    </div>
  )

  const renderCustomersTab = () => {
    if (loadingTabData && !loadedCustomersData) {
      return renderLoadingSpinner('Cargando base de clientes...')
    }

    const normalizeQuery = (text: string) =>
      (text || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()

    const queryNorm = normalizeQuery(customerSearch)
    const queryDigits = customerSearch.replace(/\D/g, '')

    const filteredCustomers = customers.filter((c) => {
      if (customerSyncFilter === 'synced' && !c.googleContactSynced) return false
      if (customerSyncFilter === 'pending' && c.googleContactSynced) return false
      if (queryNorm) {
        const nameNorm = normalizeQuery(c.name || '')
        const phoneDigits = String(c.phone || '').replace(/\D/g, '')
        const matchesName = nameNorm.includes(queryNorm)
        const matchesPhone = queryDigits
          ? phoneDigits.includes(queryDigits)
          : String(c.phone || '').toLowerCase().includes(queryNorm)
        if (!matchesName && !matchesPhone) return false
      }
      return true
    })

    const syncedCount = customers.filter((c) => c.googleContactSynced).length
    const pendingCount = customers.filter((c) => !c.googleContactSynced).length

    const selectedSet = new Set(selectedCustomerKeys)
    const visibleKeys = filteredCustomers.map(getCustomerRowKey)
    const allVisibleSelected = visibleKeys.length > 0 && visibleKeys.every((k) => selectedSet.has(k))
    const selectedCustomerObjects = customers.filter((c) => selectedSet.has(getCustomerRowKey(c)))

    const toggleRowSelection = (key: string) => {
      setSelectedCustomerKeys((prev) =>
        prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
      )
    }

    const toggleSelectAllVisible = () => {
      if (allVisibleSelected) {
        const visibleSet = new Set(visibleKeys)
        setSelectedCustomerKeys((prev) => prev.filter((k) => !visibleSet.has(k)))
      } else {
        setSelectedCustomerKeys((prev) => Array.from(new Set([...prev, ...visibleKeys])))
      }
    }

    return (
      <div className="space-y-4">
        <Suspense
          fallback={
            <div className="p-5 bg-white rounded-2xl border border-[#E8E1D3] text-center text-xs text-[#6E655D] animate-pulse">
              Cargando integración de Google Contacts...
            </div>
          }
        >
          <GoogleContactsSettings
            customersList={customers}
            onSyncComplete={() => void loadCustomersData(true)}
          />
        </Suspense>

        <div className="bg-white rounded-2xl shadow-sm border border-[#E8E1D3]">
          <div className="p-4 sm:p-5 border-b border-[#E8E1D3]/70 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-extrabold text-[#1F1A17]">Base de Clientes</h3>
                <p className="text-xs text-[#6E655D]">
                  Mostrando {filteredCustomers.length} de {customers.length} clientes registrados
                  {(customerSyncFilter !== 'all' || customerSearch.trim()) && (
                    <button
                      onClick={() => {
                        setCustomerSyncFilter('all')
                        setCustomerSearch('')
                      }}
                      className="ml-2 text-xs font-bold text-[#C11640] hover:underline"
                    >
                      (Ver todos)
                    </button>
                  )}
                </p>
              </div>

              <div className="flex items-center gap-2 text-xs flex-wrap">
                <button
                  onClick={() => setCustomerSyncFilter('all')}
                  className={`px-3 py-1 rounded-full font-semibold transition-all ${
                    customerSyncFilter === 'all'
                      ? 'bg-[#465945] text-white shadow-xs'
                      : 'bg-white border border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0]'
                  }`}
                >
                  Todos ({customers.length})
                </button>
                <button
                  onClick={() => setCustomerSyncFilter((prev) => (prev === 'synced' ? 'all' : 'synced'))}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-semibold transition-all ${
                    customerSyncFilter === 'synced'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${customerSyncFilter === 'synced' ? 'bg-white' : 'bg-emerald-500'}`} />
                  {syncedCount} Sincronizados
                </button>
                <button
                  onClick={() => setCustomerSyncFilter((prev) => (prev === 'pending' ? 'all' : 'pending'))}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-semibold transition-all ${
                    customerSyncFilter === 'pending'
                      ? 'bg-amber-600 text-white shadow-xs'
                      : 'bg-gray-50 text-gray-600 border border-gray-200 hover:bg-gray-100'
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${customerSyncFilter === 'pending' ? 'bg-white' : 'bg-gray-400'}`} />
                  {pendingCount} Pendientes
                </button>
              </div>
            </div>

            <div className="relative">
              <i className="bi bi-search absolute left-3.5 top-1/2 -translate-y-1/2 text-[#6E655D]" />
              <input
                type="text"
                value={customerSearch}
                onChange={(e) => setCustomerSearch(e.target.value)}
                placeholder="Buscar cliente por nombre o número de celular..."
                className="w-full pl-10 pr-10 py-2 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] placeholder:text-[#6E655D]/70 focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
              {customerSearch && (
                <button
                  type="button"
                  onClick={() => setCustomerSearch('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#6E655D] hover:text-[#1F1A17]"
                >
                  <i className="bi bi-x-circle-fill" />
                </button>
              )}
            </div>

            {forceLogoutFeedback && (
              <div
                className={`flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl text-xs font-semibold border ${
                  forceLogoutFeedback.type === 'success'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-rose-50 text-rose-800 border-rose-200'
                }`}
              >
                <div className="flex items-center gap-2">
                  <i
                    className={`bi ${
                      forceLogoutFeedback.type === 'success'
                        ? 'bi-check-circle-fill text-emerald-600'
                        : 'bi-exclamation-triangle-fill text-rose-600'
                    }`}
                  />
                  <span>{forceLogoutFeedback.message}</span>
                </div>
                <button type="button" onClick={() => setForceLogoutFeedback(null)} className="opacity-70 hover:opacity-100">
                  <i className="bi bi-x-lg" />
                </button>
              </div>
            )}

            {selectedCustomerObjects.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-2xl bg-[#F9F5E9] border border-[#E8E1D3]">
                <div className="flex items-center gap-2 text-xs font-bold text-[#1F1A17]">
                  <span className="inline-flex items-center justify-center min-w-6 h-6 px-1.5 rounded-full bg-[#465945] text-white text-[11px] font-black">
                    {selectedCustomerObjects.length}
                  </span>
                  <span>
                    {selectedCustomerObjects.length === 1 ? 'cliente seleccionado' : 'clientes seleccionados'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedCustomerKeys([])}
                    className="px-3 py-1.5 rounded-full text-xs font-semibold text-[#6E655D] hover:bg-[#F2ECE0]"
                  >
                    Limpiar selección
                  </button>
                  <button
                    type="button"
                    disabled={forcingLogout}
                    onClick={() =>
                      setConfirmForceLogoutTargets(
                        selectedCustomerObjects.map((c) => ({
                          key: getCustomerRowKey(c),
                          id: c.id,
                          name: c.name || c.phone || 'Cliente',
                          phone: c.phone || '',
                        }))
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-[#C11640] hover:bg-[#A31135] disabled:opacity-60 text-white text-xs font-bold shadow-sm transition-all active:scale-95"
                  >
                    <i className="bi bi-box-arrow-right" />
                    Cerrar sesión ({selectedCustomerObjects.length})
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-[#E8E1D3]/60">
              <thead className="bg-[#F9F5E9]">
                <tr>
                  <th className="px-4 py-2.5 text-left w-10">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAllVisible}
                      aria-label="Seleccionar todos los clientes visibles"
                      className="w-4 h-4 rounded border-gray-300 text-[#C11640] focus:ring-[#C11640] cursor-pointer"
                    />
                  </th>
                  <th className="px-4 py-2.5 text-left text-[11px] font-bold text-[#6E655D] uppercase tracking-wider">Cliente</th>
                  <th className="px-4 py-2.5 text-left text-[11px] font-bold text-[#6E655D] uppercase tracking-wider">Teléfono</th>
                  <th className="px-4 py-2.5 text-center text-[11px] font-bold text-[#6E655D] uppercase tracking-wider">Órdenes</th>
                  <th className="px-4 py-2.5 text-center text-[11px] font-bold text-[#6E655D] uppercase tracking-wider">Gastado</th>
                  <th className="px-4 py-2.5 text-center text-[11px] font-bold text-[#6E655D] uppercase tracking-wider">Google Contacts</th>
                  <th className="px-4 py-2.5 text-left text-[11px] font-bold text-[#6E655D] uppercase tracking-wider">Última Compra</th>
                  <th className="px-4 py-2.5 text-right text-[11px] font-bold text-[#6E655D] uppercase tracking-wider">Sesión</th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-[#E8E1D3]/50">
                {filteredCustomers.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-6 py-10 text-center text-xs text-[#6E655D]">
                      No hay clientes para mostrar con estos filtros.
                    </td>
                  </tr>
                ) : (
                  filteredCustomers.map((c, idx) => {
                    const rowKey = getCustomerRowKey(c)
                    const isSelected = selectedSet.has(rowKey)
                    const lastLogoutLabel = formatForceLogoutDate(c.forceLogoutAt)
                    return (
                      <tr key={rowKey || idx} className={`transition-colors ${isSelected ? 'bg-[#F9F5E9]/70' : 'hover:bg-[#F9F5E9]/40'}`}>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleRowSelection(rowKey)}
                            aria-label={`Seleccionar a ${c.name || c.phone}`}
                            className="w-4 h-4 rounded border-gray-300 text-[#C11640] focus:ring-[#C11640] cursor-pointer"
                          />
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-sm font-bold text-[#1F1A17]">{c.name}</td>
                        <td className="px-4 py-3 whitespace-nowrap text-[#6E655D] font-mono text-xs">{c.phone}</td>
                        <td className="px-4 py-3 whitespace-nowrap text-center text-[#1F1A17] font-bold text-sm tabular-nums">{c.totalOrders}</td>
                        <td className="px-4 py-3 whitespace-nowrap text-center text-emerald-700 font-black text-sm tabular-nums">${c.spent.toFixed(2)}</td>
                        <td className="px-4 py-3 whitespace-nowrap text-center">
                          {c.googleContactSynced ? (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                              Sincronizado
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-gray-50 text-gray-500 border border-gray-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-gray-300" />
                              Pendiente
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-[#6E655D] text-xs">{new Date(c.lastOrder).toLocaleDateString()}</td>
                        <td className="px-4 py-3 whitespace-nowrap text-right">
                          <div className="inline-flex flex-col items-end gap-0.5">
                            <button
                              type="button"
                              disabled={forcingLogout}
                              onClick={() =>
                                setConfirmForceLogoutTargets([
                                  {
                                    key: rowKey,
                                    id: c.id,
                                    name: c.name || c.phone || 'Cliente',
                                    phone: c.phone || '',
                                  },
                                ])
                              }
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold text-[#C11640] bg-rose-50 hover:bg-[#C11640] hover:text-white border border-rose-200 hover:border-[#C11640] transition-all disabled:opacity-50"
                            >
                              <i className="bi bi-box-arrow-right" />
                              Cerrar sesión
                            </button>
                            {lastLogoutLabel && (
                              <span className="text-[10px] font-medium text-[#6E655D]">Cerrada: {lastLogoutLabel}</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    )
  }

  const renderOrdersHistoryTab = () => {
    if (loadingTabData && !loadedCoreOrders) {
      return renderLoadingSpinner('Cargando historial de órdenes...')
    }

    let filteredOrders = orders.filter((order) => {
      if (filterOrdersBusiness !== 'all' && order.businessId !== filterOrdersBusiness) return false

      if (filterOrdersDeliveryType !== 'all') {
        const deliveryType = order.delivery?.type || 'pickup'
        if (filterOrdersDeliveryType === 'delivery' && deliveryType !== 'delivery') return false
        if (filterOrdersDeliveryType === 'pickup' && deliveryType !== 'pickup') return false
      }

      if (order.createdAt) {
        try {
          const orderDate = new Date(order.createdAt)
          const startDate = new Date(filterOrdersDateRange.start)
          const endDate = new Date(filterOrdersDateRange.end)
          startDate.setHours(0, 0, 0, 0)
          endDate.setHours(23, 59, 59, 999)
          if (orderDate < startDate || orderDate > endDate) return false
        } catch {
          return false
        }
      }
      return true
    })

    filteredOrders = filteredOrders.sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    )

    const totalOrders = filteredOrders.length
    const totalRevenue = filteredOrders.reduce((sum, order) => sum + (order.total || 0), 0)
    const deliveryOrders = filteredOrders.filter((o) => o.delivery?.type === 'delivery').length
    const pickupOrders = filteredOrders.filter((o) => o.delivery?.type !== 'delivery').length

    const statusConfig: Record<string, { bg: string; text: string; icon: string }> = {
      pending: { bg: 'bg-amber-50', text: 'text-amber-700', icon: 'bi-clock-history' },
      confirmed: { bg: 'bg-blue-50', text: 'text-blue-700', icon: 'bi-check2-circle' },
      preparing: { bg: 'bg-orange-50', text: 'text-orange-700', icon: 'bi-fire' },
      ready: { bg: 'bg-green-50', text: 'text-green-700', icon: 'bi-bag-check' },
      delivered: { bg: 'bg-gray-50', text: 'text-gray-600', icon: 'bi-house-check' },
      cancelled: { bg: 'bg-red-50', text: 'text-red-700', icon: 'bi-x-circle' },
    }

    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-white rounded-2xl p-3.5 border border-[#E8E1D3]">
            <p className="text-xs font-semibold text-[#6E655D]">Órdenes</p>
            <p className="text-xl font-black text-[#1F1A17] tabular-nums mt-0.5">{totalOrders}</p>
          </div>
          <div className="bg-white rounded-2xl p-3.5 border border-[#E8E1D3]">
            <p className="text-xs font-semibold text-[#6E655D]">Ingresos</p>
            <p className="text-xl font-black text-emerald-700 tabular-nums mt-0.5">${totalRevenue.toFixed(0)}</p>
          </div>
          <div className="bg-white rounded-2xl p-3.5 border border-[#E8E1D3]">
            <p className="text-xs font-semibold text-[#6E655D]">Delivery</p>
            <p className="text-xl font-black text-[#465945] tabular-nums mt-0.5">{deliveryOrders}</p>
          </div>
          <div className="bg-white rounded-2xl p-3.5 border border-[#E8E1D3]">
            <p className="text-xs font-semibold text-[#6E655D]">Retiro</p>
            <p className="text-xl font-black text-[#C11640] tabular-nums mt-0.5">{pickupOrders}</p>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-[#E8E1D3] p-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-bold text-[#6E655D] mb-1">Tienda</label>
              <select
                value={filterOrdersBusiness}
                onChange={(e) => setFilterOrdersBusiness(e.target.value)}
                className="w-full px-3 py-2 bg-[#F9F5E9] border border-[#E8E1D3] rounded-xl text-xs font-semibold text-[#1F1A17] focus:outline-none"
              >
                <option value="all">Todas las tiendas</option>
                {businesses.map((business) => (
                  <option key={business.id} value={business.id}>
                    {business.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-[#6E655D] mb-1">Tipo de Entrega</label>
              <select
                value={filterOrdersDeliveryType}
                onChange={(e) => setFilterOrdersDeliveryType(e.target.value as 'all' | 'delivery' | 'pickup')}
                className="w-full px-3 py-2 bg-[#F9F5E9] border border-[#E8E1D3] rounded-xl text-xs font-semibold text-[#1F1A17] focus:outline-none"
              >
                <option value="all">Todos</option>
                <option value="delivery">Delivery</option>
                <option value="pickup">Retiro en tienda</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-[#6E655D] mb-1">Rango de Fechas</label>
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={filterOrdersDateRange.start}
                  onChange={(e) => setFilterOrdersDateRange((prev) => ({ ...prev, start: e.target.value }))}
                  className="flex-1 px-2.5 py-2 bg-[#F9F5E9] border border-[#E8E1D3] rounded-xl text-xs font-semibold text-[#1F1A17] focus:outline-none"
                />
                <span className="text-[#6E655D] text-xs">→</span>
                <input
                  type="date"
                  value={filterOrdersDateRange.end}
                  onChange={(e) => setFilterOrdersDateRange((prev) => ({ ...prev, end: e.target.value }))}
                  className="flex-1 px-2.5 py-2 bg-[#F9F5E9] border border-[#E8E1D3] rounded-xl text-xs font-semibold text-[#1F1A17] focus:outline-none"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-[#E8E1D3] overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E8E1D3]/70 flex items-center justify-between">
            <h3 className="text-sm font-extrabold text-[#1F1A17]">Historial de Órdenes</h3>
            <span className="text-xs text-[#6E655D]">
              Mostrando {filteredOrders.length} de {orders.length}
            </span>
          </div>

          {filteredOrders.length === 0 ? (
            <div className="p-8 text-center">
              <i className="bi bi-inbox text-3xl text-[#E8E1D3] mb-2 block" />
              <p className="text-xs text-[#6E655D] font-medium">No hay órdenes que coincidan con los filtros</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-[#E8E1D3]/60">
                <thead className="bg-[#F9F5E9]">
                  <tr>
                    <th className="px-4 py-2.5 text-left text-[11px] font-bold text-[#6E655D] uppercase">ID</th>
                    <th className="px-4 py-2.5 text-left text-[11px] font-bold text-[#6E655D] uppercase">Tienda</th>
                    <th className="px-4 py-2.5 text-left text-[11px] font-bold text-[#6E655D] uppercase">Cliente</th>
                    <th className="px-4 py-2.5 text-left text-[11px] font-bold text-[#6E655D] uppercase">Tipo</th>
                    <th className="px-4 py-2.5 text-right text-[11px] font-bold text-[#6E655D] uppercase">Total</th>
                    <th className="px-4 py-2.5 text-left text-[11px] font-bold text-[#6E655D] uppercase">Estado</th>
                    <th className="px-4 py-2.5 text-left text-[11px] font-bold text-[#6E655D] uppercase">Fecha</th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-[#E8E1D3]/50">
                  {filteredOrders.slice(0, 200).map((order) => {
                    const business = businesses.find((b) => b.id === order.businessId)
                    const deliveryType = order.delivery?.type === 'delivery' ? 'Delivery' : 'Retiro'
                    const status = statusConfig[order.status] || statusConfig.pending

                    return (
                      <tr key={order.id} className="hover:bg-[#F9F5E9]/40 transition-colors">
                        <td className="px-4 py-3 whitespace-nowrap text-xs font-mono font-semibold text-[#C11640]">
                          {order.id.slice(0, 8)}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-xs font-bold text-[#1F1A17]">
                          {business?.name || 'N/A'}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="text-xs font-bold text-[#1F1A17]">{order.customer?.name || 'Sin nombre'}</div>
                          <div className="text-[11px] text-[#6E655D]">{order.customer?.phone || ''}</div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                              deliveryType === 'Delivery'
                                ? 'bg-[#F2ECE0] text-[#465945]'
                                : 'bg-rose-50 text-[#C11640]'
                            }`}
                          >
                            <i className={`bi ${deliveryType === 'Delivery' ? 'bi-scooter' : 'bi-house-door'}`} />
                            {deliveryType}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-right text-xs font-black text-[#1F1A17] tabular-nums">
                          ${order.total?.toFixed(2) || '0.00'}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${status.bg} ${status.text}`}>
                            <i className={`bi ${status.icon}`} />
                            {order.status === 'pending'
                              ? 'Pendiente'
                              : order.status === 'confirmed'
                                ? 'Confirmado'
                                : order.status === 'preparing'
                                  ? 'Preparando'
                                  : order.status === 'ready'
                                    ? 'Listo'
                                    : order.status === 'delivered'
                                      ? 'Entregado'
                                      : 'Cancelado'}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-xs text-[#6E655D]">
                          {order.createdAt
                            ? new Date(order.createdAt).toLocaleDateString('es-EC', {
                                day: '2-digit',
                                month: '2-digit',
                                year: '2-digit',
                              })
                            : 'Sin fecha'}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    )
  }

  const tabs: Array<{ id: DashboardTab; label: string; icon: string }> = [
    { id: 'general', label: 'Métricas', icon: 'bi-bar-chart-fill' },
    { id: 'customers', label: 'Clientes', icon: 'bi-people' },
    { id: 'recommenders', label: 'Recomendadores', icon: 'bi-share' },
    { id: 'templates', label: 'Plantillas', icon: 'bi-chat-left-text' },
    { id: 'products', label: 'Productos', icon: 'bi-box-seam' },
    { id: 'orders', label: 'Historial', icon: 'bi-receipt' },
  ]

  return (
    <div className="space-y-4">
      {/* Cabecera compacta + Tabs en una sola fila en desktop */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2.5">
        <div>
          <h1 className="text-lg md:text-2xl font-black text-[#1F1A17] tracking-tight leading-tight">
            Estadísticas
          </h1>
        </div>

        <div className="flex items-center gap-1 bg-white p-1 rounded-full border border-[#E8E1D3] overflow-x-auto scrollbar-hide shadow-[0_2px_8px_rgba(38,30,22,0.03)]">
          {tabs.map((tab) => {
            const active = activeTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex-shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold rounded-full transition-all ${
                  active
                    ? 'bg-[#465945] text-white shadow-xs'
                    : 'text-[#6E655D] hover:text-[#1F1A17] hover:bg-[#F9F5E9]'
                }`}
              >
                <i className={`bi ${tab.icon}`} />
                {tab.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Contenido de pestaña activa */}
      {activeTab === 'general' ? (
        <AdminMetricsOverview />
      ) : activeTab === 'customers' ? (
        renderCustomersTab()
      ) : activeTab === 'templates' ? (
        <Suspense fallback={renderLoadingSpinner('Cargando plantillas...')}>
          <div className="space-y-4">
            <div className="bg-white rounded-2xl border border-[#E8E1D3] p-3">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setActiveTemplateTab('whatsapp')}
                  className={`px-3.5 py-1.5 text-xs font-bold rounded-full transition-all ${
                    activeTemplateTab === 'whatsapp'
                      ? 'bg-[#465945] text-white shadow-xs'
                      : 'bg-[#F9F5E9] text-[#6E655D] hover:text-[#1F1A17]'
                  }`}
                >
                  <i className="bi bi-whatsapp me-1.5" />
                  WhatsApp
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTemplateTab('telegram')}
                  className={`px-3.5 py-1.5 text-xs font-bold rounded-full transition-all ${
                    activeTemplateTab === 'telegram'
                      ? 'bg-sky-600 text-white shadow-xs'
                      : 'bg-[#F9F5E9] text-[#6E655D] hover:text-[#1F1A17]'
                  }`}
                >
                  <i className="bi bi-telegram me-1.5" />
                  Telegram
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTemplateTab('broadcast')}
                  className={`px-3.5 py-1.5 text-xs font-bold rounded-full transition-all ${
                    activeTemplateTab === 'broadcast'
                      ? 'bg-[#C11640] text-white shadow-xs'
                      : 'bg-[#F9F5E9] text-[#6E655D] hover:text-[#1F1A17]'
                  }`}
                >
                  <i className="bi bi-megaphone me-1.5" />
                  Broadcast
                </button>
              </div>
            </div>

            <div>
              {activeTemplateTab === 'whatsapp' ? (
                <WhatsAppTemplateEditor />
              ) : activeTemplateTab === 'telegram' ? (
                <TelegramTemplateEditor />
              ) : (
                <CustomerBroadcastPanel />
              )}
            </div>
          </div>
        </Suspense>
      ) : activeTab === 'products' ? (
        <Suspense fallback={renderLoadingSpinner('Cargando productos...')}>
          <ProductsList />
        </Suspense>
      ) : activeTab === 'orders' ? (
        renderOrdersHistoryTab()
      ) : loadingTabData && !loadedRecommendersData ? (
        renderLoadingSpinner('Cargando recomendadores...')
      ) : (
        <Suspense fallback={renderLoadingSpinner('Cargando recomendadores...')}>
          <RecommendersTab
            customers={customers}
            globalClients={globalClients}
            recommenders={recommenders}
            businesses={businesses}
            allReferralLinks={allReferralLinks}
            orders={orders}
          />
        </Suspense>
      )}

      {/* Modal de confirmación de cierre de sesión remoto */}
      {confirmForceLogoutTargets && confirmForceLogoutTargets.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
          onClick={() => !forcingLogout && setConfirmForceLogoutTargets(null)}
        >
          <div
            className="bg-white rounded-3xl max-w-md w-full p-6 border border-[#E8E1D3] shadow-2xl space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-rose-50 text-[#C11640] flex items-center justify-center shrink-0">
                  <i className="bi bi-box-arrow-right text-xl" />
                </div>
                <div>
                  <h3 className="text-lg font-black text-[#1F1A17] tracking-tight leading-tight">
                    Cerrar sesión de {confirmForceLogoutTargets.length === 1 ? 'cliente' : `${confirmForceLogoutTargets.length} clientes`}
                  </h3>
                  <p className="text-xs font-medium text-[#6E655D] mt-0.5">
                    Tendrán que volver a ingresar su número al abrir Fuddi o Checkout.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={forcingLogout}
                onClick={() => setConfirmForceLogoutTargets(null)}
                className="w-8 h-8 rounded-full hover:bg-[#F2ECE0] text-[#6E655D] flex items-center justify-center transition-colors shrink-0"
              >
                <i className="bi bi-x-lg text-xs" />
              </button>
            </div>

            <div className="max-h-48 overflow-y-auto divide-y divide-[#E8E1D3]/70 border-y border-[#E8E1D3]/70">
              {confirmForceLogoutTargets.map((target) => (
                <div key={target.key} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                  <span className="font-bold text-[#1F1A17] truncate">{target.name}</span>
                  <span className="font-mono text-xs text-[#6E655D] shrink-0">{target.phone || 'Sin teléfono'}</span>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={forcingLogout}
                onClick={() => setConfirmForceLogoutTargets(null)}
                className="px-4 py-2.5 rounded-full text-xs font-bold text-[#6E655D] hover:bg-[#F2ECE0] transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={forcingLogout}
                onClick={() => void handleConfirmForceLogout()}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#C11640] hover:bg-[#A31135] disabled:opacity-60 text-white text-xs font-bold shadow-[0_8px_20px_rgba(193,22,64,0.22)] transition-all active:scale-95"
              >
                {forcingLogout ? (
                  <>
                    <span className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                    Cerrando...
                  </>
                ) : (
                  <>
                    <i className="bi bi-box-arrow-right" />
                    Sí, cerrar sesión
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

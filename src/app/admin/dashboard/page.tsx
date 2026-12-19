'use client'

import { useState, useEffect, Fragment, lazy, Suspense } from 'react'
import { useSearchParams } from 'next/navigation'

const TelegramTemplateEditor = lazy(() => import('@/components/TelegramTemplateEditor'))
const WhatsAppTemplateEditor = lazy(() => import('@/components/WhatsAppTemplateEditor'))
const CustomerBroadcastPanel = lazy(() => import('@/components/CustomerBroadcastPanel'))
const ProductsList = lazy(() => import('@/components/ProductsList'))
const RecommendersTab = lazy(() => import('@/components/admin/RecommendersTab'))
const PaymentManagementModals = lazy(() => import('@/components/PaymentManagementModals'))
const GoogleContactsSettings = lazy(() => import('@/components/GoogleContactsSettings').then(m => ({ default: m.GoogleContactsSettings })))
import {
  getAllOrders,
  getAllBusinesses,
  getVisitsForBusiness,
  getTodayVisitsForBusiness,
  getAllUserCreditsGlobal,
  getAllReferralLinksGlobal,
  getAllClientsGlobal,
  getAllDeliveries,
  getCoverageGroups,
  updateOrder,
  updateBusiness,
  getCoverageZoneForLocation,
  getCoverageZones,
  forceLogoutClients
} from '@/lib/database'
import { normalizeEcuadorianPhone } from '@/lib/validation'
import { isStoreOpen } from '@/lib/store-utils'
import { Order, Business, Delivery } from '@/types'
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer
} from 'recharts';

export default function AdminDashboard() {
  const searchParams = useSearchParams()
  const [stats, setStats] = useState({
    totalOrdersToday: 0,
    revenueToday: 0,
    activeStores: 0,
    totalOrders: 0,
    totalRevenue: 0
  })
  const [orders, setOrders] = useState<Order[]>([])
  const [businesses, setBusinesses] = useState<Business[]>([])
  const [visitsMap, setVisitsMap] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<'general' | 'customers' | 'recommenders' | 'templates' | 'products' | 'orders'>('general')
  const [activeTemplateTab, setActiveTemplateTab] = useState<'whatsapp' | 'telegram' | 'broadcast'>('whatsapp')
  const [coverageGroups, setCoverageGroups] = useState<any[]>([])
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const [updatingBusinessId, setUpdatingBusinessId] = useState<string | null>(null)
  const [showManualZoneModal, setShowManualZoneModal] = useState(false)
  const [selectedBusinessForManualZone, setSelectedBusinessForManualZone] = useState<Business | null>(null)
  const [coverageZones, setCoverageZones] = useState<any[]>([])
  const [paymentModalOpen, setPaymentModalOpen] = useState(false)
  const [selectedOrderForPayment, setSelectedOrderForPayment] = useState<Order | null>(null)
  const [validatingPaymentOrderId, setValidatingPaymentOrderId] = useState<string | null>(null)

  // Estados para filtros del historial de órdenes
  const [filterOrdersBusiness, setFilterOrdersBusiness] = useState<string>('all')
  const [filterOrdersDeliveryType, setFilterOrdersDeliveryType] = useState<'all' | 'delivery' | 'pickup'>('all')
  const [filterOrdersDateRange, setFilterOrdersDateRange] = useState({
    start: (() => {
      const d = new Date()
      d.setDate(d.getDate() - 30)
      return d.toISOString().split('T')[0]
    })(),
    end: new Date().toISOString().split('T')[0]
  })

  const [customerSyncFilter, setCustomerSyncFilter] = useState<'all' | 'synced' | 'pending'>('all')
  const [customerSearch, setCustomerSearch] = useState('')
  const [selectedCustomerKeys, setSelectedCustomerKeys] = useState<string[]>([])
  const [forcingLogout, setForcingLogout] = useState(false)
  const [forceLogoutFeedback, setForceLogoutFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null)
  const [confirmForceLogoutTargets, setConfirmForceLogoutTargets] = useState<Array<{ key: string; id?: string; name: string; phone: string }> | null>(null)
  const [customers, setCustomers] = useState<any[]>([])
  const [recommenders, setRecommenders] = useState<any[]>([])
  const [allReferralLinks, setAllReferralLinks] = useState<any[]>([])
  const [deliveries, setDeliveries] = useState<Delivery[]>([])
  const [chartData, setChartData] = useState<any[]>([])
  const [telegramChartData, setTelegramChartData] = useState<any[]>([])
  const [commissionChartData, setCommissionChartData] = useState<any[]>([])
  const [linkedClients, setLinkedClients] = useState<any[]>([])
  const [globalClients, setGlobalClients] = useState<any[]>([])
  const [todayVisitsChartData, setTodayVisitsChartData] = useState<any[]>([])

  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split('T')[0])

  // Estados para rango de fechas del gráfico
  const [dateRange, setDateRange] = useState({
    start: (() => {
      const d = new Date()
      d.setDate(d.getDate() - 13) // Default 14 días (incluyendo hoy)
      return d.toISOString().split('T')[0]
    })(),
    end: new Date().toISOString().split('T')[0]
  })

  useEffect(() => {
    document.title = 'Admin - Fuddi.shop'
  }, [])

  useEffect(() => {
    setActiveTab('general')
  }, [searchParams])

  useEffect(() => {
    loadData()
    loadVisitsFromStorage()
  }, [])

  const loadVisitsFromStorage = () => {
    try {
      const map: Record<string, number> = {}
      // Leer todas las keys de localStorage que empiecen con 'visits:'
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (!key) continue
        if (key.startsWith('visits:')) {
          const businessId = key.replace('visits:', '')
          const value = parseInt(localStorage.getItem(key) || '0', 10) || 0
          map[businessId] = value
        }
      }
      setVisitsMap(map)
    } catch (e) {
      console.error('Error loading visits from storage:', e)
    }
  }

  // Effect para procesar datos del gráfico según el rango de fechas
  useEffect(() => {
    if (orders.length === 0) return

    const processChartData = () => {
      const start = new Date(dateRange.start)
      const end = new Date(dateRange.end)

      // Ajustar horas para comparación
      start.setHours(0, 0, 0, 0)
      end.setHours(0, 0, 0, 0)

      const days: Date[] = []
      const current = new Date(start)

      // Generar array de días en el rango (max 90 días por seguridad)
      let count = 0
      while (current <= end && count < 90) {
        days.push(new Date(current))
        current.setDate(current.getDate() + 1)
        count++
      }

      const groupedData = days.map(date => {
        const dateStr = date.toLocaleDateString('es-EC', { day: '2-digit', month: '2-digit' })
        const dayOrders = orders.filter((order: Order) => {
          const orderDate = new Date(order.createdAt)
          orderDate.setHours(0, 0, 0, 0)
          return orderDate.getTime() === date.getTime()
        })

        const manual = dayOrders.filter(o => o.createdByAdmin).length
        const client = dayOrders.length - manual

        return {
          name: dateStr,
          manual,
          client
        }
      })
      setChartData(groupedData)
    }

    processChartData()

    // Actualizar estado de apertura cada minuto
    const interval = setInterval(() => {
      setBusinesses(prev => prev.map(b => ({
        ...b,
        isOpen: isStoreOpen(b)
      })))
    }, 60000)

    return () => clearInterval(interval)
  }, [orders, dateRange])

  // New useEffect to fetch and process client data for Telegram chart
  useEffect(() => {
    const fetchTelegramData = async () => {
      try {
        const clients = globalClients.length > 0 ? globalClients : await getAllClientsGlobal();

        // Filter clients with Telegram link
        const filteredLinkedClients = clients.filter(c => c.lastTelegramLinkDate);

        // Process for list
        const processedClients = filteredLinkedClients.map(client => {
          let date: Date | null = null;
          const dateVal = client.lastTelegramLinkDate;

          if (dateVal && typeof dateVal === 'object' && 'seconds' in dateVal) {
            date = new Date(dateVal.seconds * 1000);
          } else if (dateVal instanceof Date) {
            date = dateVal;
          } else if (typeof dateVal === 'string') {
            date = new Date(dateVal);
          }

          return {
            ...client,
            normalizedDate: date
          };
        }).sort((a, b) => {
          if (!a.normalizedDate || !b.normalizedDate) return 0;
          return b.normalizedDate.getTime() - a.normalizedDate.getTime();
        });

        setLinkedClients(processedClients);

        // Group by date for chart
        const grouped = filteredLinkedClients.reduce((acc: any, client) => {
          let dateStr = '';
          const dateVal = client.lastTelegramLinkDate;
          let date: Date | null = null;

          if (dateVal && typeof dateVal === 'object' && 'seconds' in dateVal) {
            date = new Date(dateVal.seconds * 1000);
          } else if (dateVal instanceof Date) {
            date = dateVal;
          } else if (typeof dateVal === 'string') {
            date = new Date(dateVal);
          }

          if (date && !isNaN(date.getTime())) {
            const day = date.getDate().toString().padStart(2, '0');
            const month = (date.getMonth() + 1).toString().padStart(2, '0');
            dateStr = `${day}/${month}`;
          } else {
            return acc;
          }

          if (!acc[dateStr]) {
            acc[dateStr] = 0;
          }
          acc[dateStr]++;
          return acc;
        }, {});

        // Generate all days in the range to ensure no gaps
        const start = new Date(dateRange.start)
        const end = new Date(dateRange.end)
        start.setHours(0, 0, 0, 0)
        end.setHours(0, 0, 0, 0)

        const days: Date[] = []
        const current = new Date(start)
        let count = 0
        while (current <= end && count < 90) {
          days.push(new Date(current))
          current.setDate(current.getDate() + 1)
          count++
        }

        // Create complete dataset with all days
        const formattedData = days.map(date => {
          const day = date.getDate().toString().padStart(2, '0');
          const month = (date.getMonth() + 1).toString().padStart(2, '0');
          const dateStr = `${day}/${month}`;
          
          return {
            date: dateStr,
            count: grouped[dateStr] || 0 // Use 0 for days with no links
          };
        });

        setTelegramChartData(formattedData);
      } catch (error) {
        console.error('Error fetching telegram stats:', error);
      }
    };

    if (activeTab === 'general') {
      fetchTelegramData();
      processCommissionData();
    }
  }, [activeTab, orders, dateRange, globalClients]);

  // Effect to process commission data
  const processCommissionData = () => {
    if (orders.length === 0) return;

    const start = new Date(dateRange.start)
    const end = new Date(dateRange.end)

    // Ajustar horas para comparación
    start.setHours(0, 0, 0, 0)
    end.setHours(0, 0, 0, 0)

    const days: Date[] = []
    const current = new Date(start)

    // Generar array de días en el rango (max 90 días por seguridad)
    let count = 0
    while (current <= end && count < 90) {
      days.push(new Date(current))
      current.setDate(current.getDate() + 1)
      count++
    }

    const groupedData = days.map(date => {
      const dateStr = date.toLocaleDateString('es-EC', { day: '2-digit', month: '2-digit' })
      const dayOrders = orders.filter((order: Order) => {
        const orderDate = new Date(order.createdAt)
        orderDate.setHours(0, 0, 0, 0)
        return orderDate.getTime() === date.getTime()
      })

      let totalCommission = 0

      dayOrders.forEach(order => {
        if (order.items && order.items.length > 0) {
          order.items.forEach((item: any) => {
            const qty = item.quantity || 1
            totalCommission += (item.commission || 0) * qty
          })
        }
      })

      return {
        name: dateStr,
        commission: totalCommission
      }
    })

    setCommissionChartData(groupedData)
  }

  const loadData = async () => {
    try {
      setLoading(true)

      // Cargar datos prioritarios para renderizado inicial rápido
      const [allBusinesses, allOrders, allGroups, allZones] = await Promise.all([
        getAllBusinesses(),
        getAllOrders(),
        getCoverageGroups(),
        getCoverageZones()
      ])

      const validBusinesses = allBusinesses
        .filter(business => business && business.id && business.name)
        .map(b => ({
          ...b,
          isOpen: isStoreOpen(b)
        }))
      setBusinesses(validBusinesses)

      const validOrders = allOrders.filter(order =>
        order &&
        order.id &&
        order.customer &&
        order.customer.name &&
        typeof order.total === 'number' &&
        order.createdAt
      )
      setOrders(validOrders)

      setCoverageGroups(allGroups)
      setCoverageZones(allZones)

      // Calcular estadísticas primarias
      const today = new Date()
      today.setHours(0, 0, 0, 0)

      const ordersToday = validOrders.filter((order: Order) => {
        try {
          const orderDate = new Date(order.createdAt)
          orderDate.setHours(0, 0, 0, 0)
          return orderDate.getTime() === today.getTime()
        } catch (e) {
          return false
        }
      })

      const revenueToday = ordersToday.reduce((sum: number, order: Order) => sum + (order?.total || 0), 0)
      const totalRevenue = validOrders.reduce((sum: number, order: Order) => sum + (order?.total || 0), 0)

      setStats({
        totalOrdersToday: ordersToday.length,
        revenueToday,
        activeStores: validBusinesses.length,
        totalOrders: validOrders.length,
        totalRevenue
      })

      // Liberar la pantalla de carga para renderizado visual inmediato
      setLoading(false)

      // Cargar visitas y datos secundarios de forma asíncrona en segundo plano
      loadVisitsAsync(validBusinesses)
      loadSecondaryDataAsync(validOrders)

    } catch (error) {
      console.error('Error loading admin data:', error)
      setStats({
        totalOrdersToday: 0,
        revenueToday: 0,
        activeStores: 0,
        totalOrders: 0,
        totalRevenue: 0
      })
      setLoading(false)
    }
  }

  const loadVisitsAsync = async (validBusinesses: Business[]) => {
    try {
      const visitPromises = validBusinesses.map(b => getTodayVisitsForBusiness(b.id))
      const visitResults = await Promise.all(visitPromises)
      const map: Record<string, number> = {}
      const chartDataPoints: any[] = []

      validBusinesses.forEach((b, idx) => {
        const visits = visitResults[idx] || 0
        map[b.id] = visits
        if (visits > 0) {
          chartDataPoints.push({
            name: b.name,
            visits: visits
          })
        }
      })

      const top10Visits = chartDataPoints
        .sort((a, b) => b.visits - a.visits)
        .slice(0, 10)

      setTodayVisitsChartData(top10Visits)
      setVisitsMap(map)
    } catch (e) {
      console.error('Error loading visits for businesses:', e)
    }
  }

  const loadSecondaryDataAsync = async (validOrders: Order[]) => {
    try {
      const [allCredits, allLinks, allGlobalClients, allDeliveries] = await Promise.all([
        getAllUserCreditsGlobal(),
        getAllReferralLinksGlobal(),
        getAllClientsGlobal(),
        getAllDeliveries()
      ])

      setDeliveries(allDeliveries)
      setGlobalClients(allGlobalClients)
      setAllReferralLinks(allLinks)

      // Indexar clientes globales por teléfono normalizado, teléfono crudo e ID (O(1))
      const clientByNormPhone = new Map<string, any>()
      const clientById = new Map<string, any>()

      allGlobalClients.forEach(gc => {
        if (gc.id) clientById.set(gc.id, gc)
        const phone = gc.celular || (gc as any).phone
        if (phone) {
          const norm = normalizeEcuadorianPhone(phone)
          const keys = [phone, norm].filter(Boolean) as string[]
          keys.forEach(k => {
            const existing = clientByNormPhone.get(k)
            if (!existing || (!existing.googleContactSynced && gc.googleContactSynced)) {
              clientByNormPhone.set(k, gc)
            }
          })
        }
      })

      // Procesar órdenes para construir customerMap
      const customerMap = new Map<string, any>()
      validOrders.forEach(order => {
        const phone = order.customer.phone
        if (!phone) return
        if (!customerMap.has(phone)) {
          customerMap.set(phone, {
            name: order.customer.name,
            phone: phone,
            totalOrders: 0,
            spent: 0,
            lastOrder: order.createdAt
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

      customerMap.forEach(cust => {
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

      allGlobalClients.forEach(gc => {
        const phone = gc.celular || (gc as any).phone
        if (!phone) return
        const norm = normalizeEcuadorianPhone(phone)
        if (!processedCustomersPhoneSet.has(phone) && (!norm || !processedCustomersPhoneSet.has(norm))) {
          processedCustomersPhoneSet.add(phone)
          if (norm) processedCustomersPhoneSet.add(norm)
          processedCustomers.push({
            id: gc.id,
            name: gc.nombres || (gc as any).name || phone,
            phone: phone,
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
      setCustomers(processedCustomers)

      // Indexar recomendadores y links (O(1))
      const linksByCreatedBy = new Map<string, any[]>()
      allLinks.forEach(l => {
        if (!l.createdBy) return
        if (!linksByCreatedBy.has(l.createdBy)) {
          linksByCreatedBy.set(l.createdBy, [])
        }
        linksByCreatedBy.get(l.createdBy)!.push(l)
      })

      const customerByPhone = new Map<string, any>()
      processedCustomers.forEach(c => {
        customerByPhone.set(c.phone, c)
        const norm = normalizeEcuadorianPhone(c.phone)
        if (norm) customerByPhone.set(norm, c)
      })

      const recommenderMap = new Map<string, any>()

      // Indexar créditos por userId y por teléfono normalizado
      const creditByUser = new Map<string, any>()
      allCredits.forEach(credit => {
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

      // Recopilar todos los creadores de links y de créditos
      const allCreators = new Set<string>()
      allLinks.forEach(l => {
        if (l.createdBy) allCreators.add(l.createdBy)
      })
      allCredits.forEach(c => {
        if (c.userId) allCreators.add(c.userId)
      })

      allCreators.forEach(creatorId => {
        const normCreatorId = normalizeEcuadorianPhone(creatorId)
        // Obtener todos los links asociados a este creador (por ID o teléfono normalizado)
        const userLinks = [
          ...(linksByCreatedBy.get(creatorId) || []),
          ...(normCreatorId && normCreatorId !== creatorId ? (linksByCreatedBy.get(normCreatorId) || []) : [])
        ]

        // Eliminar links duplicados si los hubiere
        const uniqueLinksMap = new Map<string, any>()
        userLinks.forEach(l => uniqueLinksMap.set(l.id || l.code, l))
        const uniqueUserLinks = Array.from(uniqueLinksMap.values())

        const creditData = creditByUser.get(creatorId) || (normCreatorId ? creditByUser.get(normCreatorId) : null)

        // Si no tiene links y tampoco créditos, omitir
        if (uniqueUserLinks.length === 0 && (!creditData || creditData.totalCredits === 0)) return

        const totalClicks = uniqueUserLinks.reduce((sum, l) => sum + (l.clicks || 0), 0)
        const totalConversions = uniqueUserLinks.reduce((sum, l) => sum + (l.conversions || 0), 0)

        const customerFromOrders = customerByPhone.get(creatorId) || (normCreatorId ? customerByPhone.get(normCreatorId) : null)
        const globalClient = clientByNormPhone.get(creatorId) || (normCreatorId ? clientByNormPhone.get(normCreatorId) : null)
        const globalClientById = clientById.get(creatorId)

        // Llave canónica para unificar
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
            conversions: totalConversions
          })
        }
      })

      const recommenderData = Array.from(recommenderMap.values()).sort((a, b) => {
        if (b.conversions !== a.conversions) return b.conversions - a.conversions
        return b.totalCredits - a.totalCredits
      })
      setRecommenders(recommenderData)

    } catch (error) {
      console.error('Error loading secondary admin data:', error)
    }
  }



  const handleRefreshBusinessGroup = async (business: Business) => {
    if (!business.id || updatingBusinessId) return

    // Verificar si tiene coordenadas
    const latlong = business.pickupSettings?.latlong
    if (!latlong) {
      // No tiene coordenadas, abrir modal para selección manual
      setSelectedBusinessForManualZone(business)
      setShowManualZoneModal(true)
      return
    }

    // Tiene coordenadas, proceder con actualización automática
    await performAutomaticUpdate(business)
  }

  const performAutomaticUpdate = async (business: Business) => {
    if (!business.id || updatingBusinessId) return

    setUpdatingBusinessId(business.id)
    try {
      const latlong = business.pickupSettings?.latlong
      if (!latlong) {
        alert('Este negocio no tiene coordenadas configuradas en pickupSettings.')
        return
      }

      const [lat, lng] = latlong.split(',').map(Number)
      if (isNaN(lat) || isNaN(lng)) {
        alert('Coordenadas inválidas.')
        return
      }

      const zoneInfo = await getCoverageZoneForLocation({ lat, lng })
      
      const updates = {
        groupId: zoneInfo?.groupId || 'external',
        zoneId: zoneInfo?.id || 'none'
      }

      await updateBusiness(business.id, updates)
      
      // Actualizar estado local
      setBusinesses(prev => prev.map(b => 
        b.id === business.id ? { ...b, ...updates } : b
      ))
      
      // Feedback visual temporal
      setTimeout(() => setUpdatingBusinessId(null), 2000)
    } catch (error) {
      console.error('Error refreshing business group:', error)
      alert('Error al actualizar el grupo. Revisa la consola.')
      setUpdatingBusinessId(null)
    }
  }

  const handleManualZoneSelection = async (zoneId: string) => {
    if (!selectedBusinessForManualZone?.id || updatingBusinessId) return

    setUpdatingBusinessId(selectedBusinessForManualZone.id)
    try {
      // Encontrar la zona seleccionada
      const selectedZone = coverageZones.find(z => z.id === zoneId)
      if (!selectedZone) {
        alert('Zona no encontrada')
        return
      }

      // El groupId viene de la zona seleccionada
      const updates = {
        zoneId: selectedZone.id,
        groupId: selectedZone.groupId || 'external'
      }

      await updateBusiness(selectedBusinessForManualZone.id, updates)
      
      // Actualizar estado local
      setBusinesses(prev => prev.map(b => 
        b.id === selectedBusinessForManualZone.id ? { ...b, ...updates } : b
      ))
      
      // Cerrar modal y limpiar estado
      setShowManualZoneModal(false)
      setSelectedBusinessForManualZone(null)
      
      // Feedback visual temporal
      setTimeout(() => setUpdatingBusinessId(null), 2000)
    } catch (error) {
      console.error('Error updating business with manual zone:', error)
      alert('Error al actualizar la zona manualmente. Revisa la consola.')
      setUpdatingBusinessId(null)
    }
  }
  // ─────────────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>
    )
  }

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

  const renderCustomersTab = () => {
    const normalizeQuery = (text: string) =>
      (text || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()

    const queryNorm = normalizeQuery(customerSearch)
    const queryDigits = customerSearch.replace(/\D/g, '')

    const filteredCustomers = customers.filter(c => {
      if (customerSyncFilter === 'synced' && !c.googleContactSynced) return false
      if (customerSyncFilter === 'pending' && c.googleContactSynced) return false
      if (queryNorm) {
        const nameNorm = normalizeQuery(c.name || '')
        const phoneDigits = String(c.phone || '').replace(/\D/g, '')
        const matchesName = nameNorm.includes(queryNorm)
        const matchesPhone = queryDigits ? phoneDigits.includes(queryDigits) : String(c.phone || '').toLowerCase().includes(queryNorm)
        if (!matchesName && !matchesPhone) return false
      }
      return true
    })

    const syncedCount = customers.filter(c => c.googleContactSynced).length
    const pendingCount = customers.filter(c => !c.googleContactSynced).length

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
      <div className="space-y-6">
        <Suspense fallback={
          <div className="p-6 bg-white rounded-2xl border border-gray-100 shadow-sm text-center text-xs text-gray-400 font-medium animate-pulse">
            Cargando tarjeta de integración de Google Contacts...
          </div>
        }>
          <GoogleContactsSettings customersList={customers} onSyncComplete={loadData} />
        </Suspense>

        <div className="bg-white rounded-2xl shadow-sm border border-[#E8E1D3]">
          <div className="p-6 border-b border-gray-100 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-extrabold text-[#1F1A17]">Base de Clientes</h3>
                <p className="text-sm text-[#6E655D]">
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

              {/* Badges / Filtros de estado */}
              <div className="flex items-center gap-2 text-xs flex-wrap">
                <button
                  onClick={() => setCustomerSyncFilter('all')}
                  className={`px-3.5 py-1.5 rounded-full font-semibold transition-all ${
                    customerSyncFilter === 'all'
                      ? 'bg-[#465945] text-white shadow-sm'
                      : 'bg-white border border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0]'
                  }`}
                >
                  Todos ({customers.length})
                </button>

                <button
                  onClick={() => setCustomerSyncFilter(prev => prev === 'synced' ? 'all' : 'synced')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full font-semibold transition-all ${
                    customerSyncFilter === 'synced'
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                  }`}
                  title="Filtrar por clientes sincronizados"
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${customerSyncFilter === 'synced' ? 'bg-white' : 'bg-emerald-500'}`}></span>
                  {syncedCount} Sincronizados
                </button>

                <button
                  onClick={() => setCustomerSyncFilter(prev => prev === 'pending' ? 'all' : 'pending')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full font-semibold transition-all ${
                    customerSyncFilter === 'pending'
                      ? 'bg-amber-600 text-white shadow-sm'
                      : 'bg-gray-50 text-gray-600 border border-gray-200 hover:bg-gray-100'
                  }`}
                  title="Filtrar por clientes pendientes de sincronizar"
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${customerSyncFilter === 'pending' ? 'bg-white' : 'bg-gray-400'}`}></span>
                  {pendingCount} Pendientes
                </button>
              </div>
            </div>

            {/* Buscador por nombre o teléfono */}
            <div className="relative">
              <i className="bi bi-search absolute left-3.5 top-1/2 -translate-y-1/2 text-[#6E655D]"></i>
              <input
                type="text"
                value={customerSearch}
                onChange={(e) => setCustomerSearch(e.target.value)}
                placeholder="Buscar cliente por nombre o número de celular (ej. Olga, Madelyne, 099...)"
                className="w-full pl-10 pr-10 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] placeholder:text-[#6E655D]/70 focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640] transition-all"
              />
              {customerSearch && (
                <button
                  type="button"
                  onClick={() => setCustomerSearch('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#6E655D] hover:text-[#1F1A17]"
                  title="Limpiar búsqueda"
                >
                  <i className="bi bi-x-circle-fill"></i>
                </button>
              )}
            </div>

            {/* Feedback de cierre de sesión remoto */}
            {forceLogoutFeedback && (
              <div
                className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl text-xs font-semibold border ${
                  forceLogoutFeedback.type === 'success'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-rose-50 text-rose-800 border-rose-200'
                }`}
              >
                <div className="flex items-center gap-2">
                  <i className={`bi ${forceLogoutFeedback.type === 'success' ? 'bi-check-circle-fill text-emerald-600' : 'bi-exclamation-triangle-fill text-rose-600'} text-sm`}></i>
                  <span>{forceLogoutFeedback.message}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setForceLogoutFeedback(null)}
                  className="opacity-70 hover:opacity-100"
                >
                  <i className="bi bi-x-lg"></i>
                </button>
              </div>
            )}

            {/* Barra de acciones para clientes seleccionados */}
            {selectedCustomerObjects.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-[#F9F5E9] border border-[#E8E1D3]">
                <div className="flex items-center gap-2 text-xs font-bold text-[#1F1A17]">
                  <span className="inline-flex items-center justify-center min-w-6 h-6 px-1.5 rounded-full bg-[#465945] text-white text-[11px] font-black">
                    {selectedCustomerObjects.length}
                  </span>
                  <span>
                    {selectedCustomerObjects.length === 1
                      ? 'cliente seleccionado'
                      : 'clientes seleccionados'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedCustomerKeys([])}
                    className="px-3.5 py-2 rounded-full text-xs font-semibold text-[#6E655D] hover:bg-[#F2ECE0] transition-colors"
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
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#C11640] hover:bg-[#A31135] disabled:opacity-60 text-white text-xs font-bold shadow-sm transition-all active:scale-95"
                  >
                    <i className="bi bi-box-arrow-right"></i>
                    Cerrar sesión ({selectedCustomerObjects.length})
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-3 text-left w-10">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAllVisible}
                      aria-label="Seleccionar todos los clientes visibles"
                      className="w-4 h-4 rounded border-gray-300 text-[#C11640] focus:ring-[#C11640] cursor-pointer"
                    />
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Cliente</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Teléfono</th>
                  <th className="px-4 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider">Órdenes</th>
                  <th className="px-4 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider">Gastado Acum.</th>
                  <th className="px-4 py-3 text-center text-xs font-medium text-gray-500 uppercase tracking-wider">Google Contacts</th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Última Compra</th>
                  <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">Sesión</th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {filteredCustomers.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-6 py-10 text-center text-xs text-gray-400 font-medium">
                      No hay clientes para mostrar con estos filtros.
                    </td>
                  </tr>
                ) : (
                  filteredCustomers.map((c, idx) => {
                    const rowKey = getCustomerRowKey(c)
                    const isSelected = selectedSet.has(rowKey)
                    const lastLogoutLabel = formatForceLogoutDate(c.forceLogoutAt)
                    return (
                      <tr
                        key={rowKey || idx}
                        className={`transition-colors ${isSelected ? 'bg-[#F9F5E9]/70' : 'hover:bg-gray-50'}`}
                      >
                        <td className="px-4 py-4 whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleRowSelection(rowKey)}
                            aria-label={`Seleccionar a ${c.name || c.phone}`}
                            className="w-4 h-4 rounded border-gray-300 text-[#C11640] focus:ring-[#C11640] cursor-pointer"
                          />
                        </td>
                        <td className="px-4 py-4 whitespace-nowrap font-bold text-[#1F1A17]">{c.name}</td>
                        <td className="px-4 py-4 whitespace-nowrap text-gray-600 font-mono text-xs">{c.phone}</td>
                        <td className="px-4 py-4 whitespace-nowrap text-center text-gray-900 font-bold">{c.totalOrders}</td>
                        <td className="px-4 py-4 whitespace-nowrap text-center text-emerald-600 font-black">${c.spent.toFixed(2)}</td>
                        <td className="px-4 py-4 whitespace-nowrap text-center">
                          {c.googleContactSynced ? (
                            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                              Sincronizado
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium bg-gray-50 text-gray-500 border border-gray-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-gray-300"></span>
                              Pendiente
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-4 whitespace-nowrap text-gray-500 text-xs">{new Date(c.lastOrder).toLocaleDateString()}</td>
                        <td className="px-4 py-4 whitespace-nowrap text-right">
                          <div className="inline-flex flex-col items-end gap-1">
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
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold text-[#C11640] bg-rose-50 hover:bg-[#C11640] hover:text-white border border-rose-200 hover:border-[#C11640] transition-all active:scale-95 disabled:opacity-50"
                              title="Cerrar sesión en los navegadores de este cliente"
                            >
                              <i className="bi bi-box-arrow-right"></i>
                              Cerrar sesión
                            </button>
                            {lastLogoutLabel && (
                              <span className="text-[10px] font-medium text-[#6E655D]">
                                Cerrada: {lastLogoutLabel}
                              </span>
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
    );
  };

  const handlePaymentClick = (order: Order) => {
    setSelectedOrderForPayment(order)
    setPaymentModalOpen(true)
  }

  const handleOrderUpdatedFromPaymentModal = (updatedOrder: Order) => {
    setOrders(prevOrders =>
      prevOrders.map(order => order.id === updatedOrder.id ? updatedOrder : order)
    )
    setSelectedOrderForPayment(updatedOrder)
  }

  const handleValidateTransferPayment = async (order: Order) => {
    if (!order?.id) return

    const updatedPayment = {
      ...order.payment,
      paymentStatus: 'paid' as const
    }
    const updatedOrder = {
      ...order,
      payment: updatedPayment
    }

    setValidatingPaymentOrderId(order.id)
    try {
      await updateOrder(order.id, { payment: updatedPayment } as any)
      setOrders(prevOrders =>
        prevOrders.map(currentOrder => currentOrder.id === order.id ? updatedOrder : currentOrder)
      )
      if (selectedOrderForPayment?.id === order.id) {
        setSelectedOrderForPayment(updatedOrder)
      }
    } catch (error) {
      console.error('Error validating transfer payment:', error)
      alert('Error al validar la transferencia')
    } finally {
      setValidatingPaymentOrderId(null)
    }
  }


  const renderOrdersHistoryTab = () => {
    // Aplicar filtros a las órdenes
    let filteredOrders = orders.filter(order => {
      // Filtro por tienda
      if (filterOrdersBusiness !== 'all' && order.businessId !== filterOrdersBusiness) {
        return false;
      }

      // Filtro por tipo de entrega
      if (filterOrdersDeliveryType !== 'all') {
        const deliveryType = order.delivery?.type || 'pickup';
        if (filterOrdersDeliveryType === 'delivery' && deliveryType !== 'delivery') {
          return false;
        }
        if (filterOrdersDeliveryType === 'pickup' && deliveryType !== 'pickup') {
          return false;
        }
      }

      // Filtro por rango de fechas
      if (order.createdAt) {
        try {
          const orderDate = new Date(order.createdAt);
          const startDate = new Date(filterOrdersDateRange.start);
          const endDate = new Date(filterOrdersDateRange.end);

          startDate.setHours(0, 0, 0, 0);
          endDate.setHours(23, 59, 59, 999);

          if (orderDate < startDate || orderDate > endDate) {
            return false;
          }
        } catch (e) {
          return false;
        }
      }

      return true;
    });

    // Ordenar por fecha descendente
    filteredOrders = filteredOrders.sort((a, b) => {
      const dateA = new Date(a.createdAt).getTime();
      const dateB = new Date(b.createdAt).getTime();
      return dateB - dateA;
    });

    // Calcular estadísticas de órdenes filtradas
    const totalOrders = filteredOrders.length;
    const totalRevenue = filteredOrders.reduce((sum, order) => sum + (order.total || 0), 0);
    const deliveryOrders = filteredOrders.filter(o => o.delivery?.type === 'delivery').length;
    const pickupOrders = filteredOrders.filter(o => o.delivery?.type !== 'delivery').length;

    const statusConfig: Record<string, { bg: string; text: string; icon: string }> = {
      pending: { bg: 'bg-amber-50', text: 'text-amber-700', icon: 'bi-clock-history' },
      confirmed: { bg: 'bg-blue-50', text: 'text-blue-700', icon: 'bi-check2-circle' },
      preparing: { bg: 'bg-orange-50', text: 'text-orange-700', icon: 'bi-fire' },
      ready: { bg: 'bg-green-50', text: 'text-green-700', icon: 'bi-bag-check' },
      delivered: { bg: 'bg-gray-50', text: 'text-gray-600', icon: 'bi-house-check' },
      cancelled: { bg: 'bg-red-50', text: 'text-red-700', icon: 'bi-x-circle' }
    };

    return (
      <div className="space-y-6">
        {/* Tarjetas de estadísticas */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
          <div className="bg-white rounded-lg shadow-sm p-3 md:p-4 border border-gray-200">
            <p className="text-xs md:text-sm font-medium text-gray-500">Órdenes</p>
            <p className="text-xl md:text-2xl font-bold text-gray-900 mt-1">{totalOrders}</p>
          </div>
          <div className="bg-white rounded-lg shadow-sm p-3 md:p-4 border border-gray-200">
            <p className="text-xs md:text-sm font-medium text-gray-500">Ingresos</p>
            <p className="text-xl md:text-2xl font-bold text-green-600 mt-1">${totalRevenue.toFixed(0)}</p>
          </div>
          <div className="bg-white rounded-lg shadow-sm p-3 md:p-4 border border-gray-200">
            <p className="text-xs md:text-sm font-medium text-gray-500">Delivery</p>
            <p className="text-xl md:text-2xl font-bold text-blue-600 mt-1">{deliveryOrders}</p>
          </div>
          <div className="bg-white rounded-lg shadow-sm p-3 md:p-4 border border-gray-200">
            <p className="text-xs md:text-sm font-medium text-gray-500">Retiro</p>
            <p className="text-xl md:text-2xl font-bold text-purple-600 mt-1">{pickupOrders}</p>
          </div>
        </div>

        {/* Filtros */}
        <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4 md:p-6">
          <h3 className="text-lg font-semibold text-gray-900 mb-4">Filtros</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Filtro de Tienda */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Tienda</label>
              <select
                value={filterOrdersBusiness}
                onChange={(e) => setFilterOrdersBusiness(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                <option value="all">Todas las tiendas</option>
                {businesses.map((business) => (
                  <option key={business.id} value={business.id}>
                    {business.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Filtro de Tipo de Entrega */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Tipo de Entrega</label>
              <select
                value={filterOrdersDeliveryType}
                onChange={(e) => setFilterOrdersDeliveryType(e.target.value as 'all' | 'delivery' | 'pickup')}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                <option value="all">Todos</option>
                <option value="delivery">Delivery</option>
                <option value="pickup">Retiro en tienda</option>
              </select>
            </div>

            {/* Filtro de Rango de Fechas */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">Rango de Fechas</label>
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={filterOrdersDateRange.start}
                  onChange={(e) =>
                    setFilterOrdersDateRange((prev) => ({
                      ...prev,
                      start: e.target.value,
                    }))
                  }
                  className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                <span className="text-gray-400">a</span>
                <input
                  type="date"
                  value={filterOrdersDateRange.end}
                  onChange={(e) =>
                    setFilterOrdersDateRange((prev) => ({
                      ...prev,
                      end: e.target.value,
                    }))
                  }
                  className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Tabla de Órdenes */}
        <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
          <div className="p-4 md:p-6 border-b border-gray-100">
            <h3 className="text-lg font-bold text-gray-900">Historial de Órdenes</h3>
            <p className="text-sm text-gray-500 mt-1">
              Mostrando {filteredOrders.length} de {orders.length} órdenes
            </p>
          </div>

          {filteredOrders.length === 0 ? (
            <div className="p-8 text-center">
              <i className="bi bi-inbox text-4xl text-gray-300 mb-3 block"></i>
              <p className="text-gray-500 font-medium">No hay órdenes que coincidan con los filtros seleccionados</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 md:px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">ID Orden</th>
                    <th className="px-4 md:px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Tienda</th>
                    <th className="px-4 md:px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Cliente</th>
                    <th className="px-4 md:px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Tipo</th>
                    <th className="px-4 md:px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">Total</th>
                    <th className="px-4 md:px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Estado</th>
                    <th className="px-4 md:px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Fecha</th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                  {filteredOrders.map((order) => {
                    const business = businesses.find((b) => b.id === order.businessId);
                    const deliveryType = order.delivery?.type === 'delivery' ? 'Delivery' : 'Retiro';
                    const status = statusConfig[order.status] || statusConfig.pending;

                    return (
                      <tr key={order.id} className="hover:bg-gray-50 transition-colors">
                        <td className="px-4 md:px-6 py-4 whitespace-nowrap text-sm font-medium text-blue-600">
                          {order.id.slice(0, 8)}...
                        </td>
                        <td className="px-4 md:px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                          {business?.name || 'N/A'}
                        </td>
                        <td className="px-4 md:px-6 py-4 whitespace-nowrap">
                          <div className="text-sm font-medium text-gray-900">{order.customer?.name || 'Sin nombre'}</div>
                          <div className="text-xs text-gray-500">{order.customer?.phone || 'Sin teléfono'}</div>
                        </td>
                        <td className="px-4 md:px-6 py-4 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs font-medium ${deliveryType === 'Delivery'
                              ? 'bg-blue-50 text-blue-700'
                              : 'bg-purple-50 text-purple-700'
                              }`}
                          >
                            <i
                              className={`bi ${deliveryType === 'Delivery' ? 'bi-scooter' : 'bi-house-door'
                                }`}
                            ></i>
                            {deliveryType}
                          </span>
                        </td>
                        <td className="px-4 md:px-6 py-4 whitespace-nowrap text-right text-sm font-bold text-gray-900">
                          ${order.total?.toFixed(2) || '0.00'}
                        </td>
                        <td className="px-4 md:px-6 py-4 whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-medium ${status.bg} ${status.text}`}>
                            <i className={`bi ${status.icon}`}></i>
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
                        <td className="px-4 md:px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                          {order.createdAt
                            ? new Date(order.createdAt).toLocaleDateString('es-EC', {
                              day: '2-digit',
                              month: '2-digit',
                              year: '2-digit',
                            })
                            : 'Sin fecha'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  };


  return (
    <div className="space-y-4 md:space-y-8">
      {/* Header - Compacto en móvil */}
      <div className="flex flex-col gap-3">
        <h1 className="text-xl md:text-3xl font-bold text-gray-900">Dashboard Admin</h1>

        {/* Tabs - Scroll horizontal en móvil */}
        <div className="flex items-center gap-1 bg-gray-100 p-1 rounded-xl border border-gray-200 overflow-x-auto -mx-4 px-4 md:mx-0 md:px-1 scrollbar-hide">
          <button
            onClick={() => setActiveTab('general')}
            className={`flex-shrink-0 px-4 py-2 text-sm font-medium rounded-lg transition-all ${activeTab === 'general' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
          >
            <i className="bi bi-grid-1x2 md:hidden me-1.5"></i>
            General
          </button>
          <button
            onClick={() => setActiveTab('customers')}
            className={`flex-shrink-0 px-4 py-2 text-sm font-medium rounded-lg transition-all ${activeTab === 'customers' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
          >
            <i className="bi bi-people md:hidden me-1.5"></i>
            Clientes
          </button>
          <button
            onClick={() => setActiveTab('recommenders')}
            className={`flex-shrink-0 px-4 py-2 text-sm font-medium rounded-lg transition-all ${activeTab === 'recommenders' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
          >
            <i className="bi bi-share md:hidden me-1.5"></i>
            Recomendadores
          </button>
          <button
            onClick={() => setActiveTab('templates')}
            className={`flex-shrink-0 px-4 py-2 text-sm font-medium rounded-lg transition-all ${activeTab === 'templates' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
          >
            <i className="bi bi-chat-left-text md:hidden me-1.5"></i>
            Plantillas
          </button>
          <button
            onClick={() => setActiveTab('products')}
            className={`flex-shrink-0 px-4 py-2 text-sm font-medium rounded-lg transition-all ${activeTab === 'products' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
          >
            <i className="bi bi-box-seam md:hidden me-1.5"></i>
            Productos
          </button>
          <button
            onClick={() => setActiveTab('orders')}
            className={`flex-shrink-0 px-4 py-2 text-sm font-medium rounded-lg transition-all ${activeTab === 'orders' ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
          >
            <i className="bi bi-receipt md:hidden me-1.5"></i>
            Historial
          </button>
        </div>
      </div>

      {activeTab === 'general' ? (
        <>
          {/* Stats Grid - 2x2 en móvil */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-6">
            <div className="bg-white rounded-xl shadow-sm p-4 md:p-6 border border-gray-200">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs md:text-sm font-medium text-gray-500">Pedidos Hoy</p>
                  <p className="text-xl md:text-2xl font-bold text-gray-900">{stats.totalOrdersToday}</p>
                </div>
                <div className="p-2 md:p-3 bg-blue-50 rounded-lg">
                  <i className="bi bi-cart-check text-lg md:text-xl text-blue-600"></i>
                </div>
              </div>
            </div>

            <div className="bg-white rounded-xl shadow-sm p-4 md:p-6 border border-gray-200">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs md:text-sm font-medium text-gray-500">Ingresos Hoy</p>
                  <p className="text-xl md:text-2xl font-bold text-green-600">${stats.revenueToday.toFixed(0)}</p>
                </div>
                <div className="p-2 md:p-3 bg-green-50 rounded-lg">
                  <i className="bi bi-cash-stack text-lg md:text-xl text-green-600"></i>
                </div>
              </div>
            </div>

            <div className="bg-white rounded-xl shadow-sm p-4 md:p-6 border border-gray-200">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs md:text-sm font-medium text-gray-500">Tiendas</p>
                  <p className="text-xl md:text-2xl font-bold text-gray-900">{stats.activeStores}</p>
                </div>
                <div className="p-2 md:p-3 bg-purple-50 rounded-lg">
                  <i className="bi bi-shop text-lg md:text-xl text-purple-600"></i>
                </div>
              </div>
            </div>

            <div className="bg-white rounded-xl shadow-sm p-4 md:p-6 border border-gray-200">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs md:text-sm font-medium text-gray-500">Total Ventas</p>
                  <p className="text-xl md:text-2xl font-bold text-gray-900">${stats.totalRevenue.toFixed(0)}</p>
                </div>
                <div className="p-2 md:p-3 bg-orange-50 rounded-lg">
                  <i className="bi bi-graph-up text-lg md:text-xl text-orange-600"></i>
                </div>
              </div>
            </div>
          </div>

          {/* Accesos Rápidos - Scroll horizontal en móvil */}
          <div className="flex gap-3 overflow-x-auto pb-2 -mx-4 px-4 md:mx-0 md:px-0 md:grid md:grid-cols-3 lg:grid-cols-3 scrollbar-hide">
            <a
              href="/admin/coverage-zones"
              className="flex-shrink-0 w-36 md:w-auto bg-gradient-to-br from-purple-50 to-purple-100 rounded-xl shadow-sm p-4 md:p-6 border border-purple-200 hover:shadow-md active:scale-[0.98] transition-all cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold text-purple-700">Zonas</p>
                  <p className="text-[11px] text-purple-600 mt-0.5">Cobertura</p>
                </div>
                <i className="bi bi-map text-xl md:text-2xl text-purple-600"></i>
              </div>
            </a>
            <a
              href="/admin/deliveries"
              className="flex-shrink-0 w-36 md:w-auto bg-gradient-to-br from-green-50 to-green-100 rounded-xl shadow-sm p-4 md:p-6 border border-green-200 hover:shadow-md active:scale-[0.98] transition-all cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold text-green-700">Deliveries</p>
                  <p className="text-[11px] text-green-600 mt-0.5">Gestión</p>
                </div>
                <i className="bi bi-scooter text-xl md:text-2xl text-green-600"></i>
              </div>
            </a>
            <a
              href="/business"
              className="flex-shrink-0 w-36 md:w-auto bg-gradient-to-br from-blue-50 to-blue-100 rounded-xl shadow-sm p-4 md:p-6 border border-blue-200 hover:shadow-md active:scale-[0.98] transition-all cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold text-blue-700">Negocios</p>
                  <p className="text-[11px] text-blue-600 mt-0.5">Administrar</p>
                </div>
                <i className="bi bi-shop text-xl md:text-2xl text-blue-600"></i>
              </div>
            </a>
            <a
              href="/admin/products"
              className="flex-shrink-0 w-36 md:w-auto bg-gradient-to-br from-indigo-50 to-indigo-100 rounded-xl shadow-sm p-4 md:p-6 border border-indigo-200 hover:shadow-md active:scale-[0.98] transition-all cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold text-indigo-700">Productos</p>
                  <p className="text-[11px] text-indigo-600 mt-0.5">Comisiones</p>
                </div>
                <i className="bi bi-box-seam text-xl md:text-2xl text-indigo-600"></i>
              </div>
            </a>
          </div>

          {/* Charts Section */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            {/* Fuddi Commission Chart */}
            <div className="bg-white rounded-lg shadow-sm p-6 border border-gray-200">
              <div className="mb-6">
                <h3 className="text-lg font-bold text-gray-900">Comisión Fuddi</h3>
                <p className="text-sm text-gray-500">Ganancias de la plataforma por comisiones</p>
              </div>
              
              {/* Total Global de Comisiones */}
              <div className="mb-4 p-4 bg-green-50 rounded-lg border border-green-200">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-green-700">Total de comisiones en el período</span>
                  <span className="text-xl font-bold text-green-900">
                    ${commissionChartData.reduce((sum, item) => sum + (item.commission || 0), 0).toFixed(2)}
                  </span>
                </div>
              </div>
              
              <div className="h-80 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={commissionChartData}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="name"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: '#9ca3af', fontSize: 12 }}
                      dy={10}
                    />
                    <YAxis
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: '#9ca3af', fontSize: 12 }}
                    />
                    <Tooltip
                      contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
                      cursor={{ fill: '#f3f4f6' }}
                      formatter={(value: any) => [`$${Number(value).toFixed(2)}`, 'Comisión']}
                    />
                    <Bar
                      dataKey="commission"
                      name="Comisión"
                      fill="#10b981"
                      radius={[4, 4, 0, 0]}
                      barSize={30}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Telegram Chart */}
            <div className="bg-white rounded-lg shadow-sm p-6 border border-gray-200">
              <div className="mb-6">
                <h3 className="text-lg font-bold text-gray-900">Vinculaciones de Telegram</h3>
                <p className="text-sm text-gray-500">Usuarios que han activado notificaciones</p>
              </div>
              <div className="h-80 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={telegramChartData}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="date"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: '#9ca3af', fontSize: 12 }}
                      dy={10}
                    />
                    <YAxis
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: '#9ca3af', fontSize: 12 }}
                    />
                    <Tooltip
                      contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
                      cursor={{ fill: '#f3f4f6' }}
                    />
                    <Bar
                      dataKey="count"
                      name="Usuarios"
                      fill="#0ea5e9"
                      radius={[4, 4, 0, 0]}
                      barSize={30}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Lista de Clientes Vinculados */}
            <div className="bg-white rounded-xl shadow-sm border border-gray-200 lg:col-span-2 overflow-hidden">
              <div className="p-6 border-b border-gray-100">
                <h3 className="text-lg font-bold text-gray-900">Clientes Vinculados recientemente</h3>
                <p className="text-sm text-gray-500">Listado de usuarios con Telegram activo</p>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Cliente</th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Teléfono</th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Fecha</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-200">
                    {linkedClients.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="px-6 py-10 text-center text-gray-500">
                          No hay clientes vinculados aún.
                        </td>
                      </tr>
                    ) : (
                      linkedClients.slice(0, 10).map((client, idx) => (
                        <tr key={idx} className="hover:bg-gray-50">
                          <td className="px-6 py-4 whitespace-nowrap">
                            <div className="flex items-center gap-3">
                              <div className="w-8 h-8 rounded-full bg-blue-100 flex items-center justify-center text-blue-600">
                                <i className="bi bi-person"></i>
                              </div>
                              <div className="text-sm font-bold text-gray-900">{client.nombres || 'Usuario'}</div>
                            </div>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                            {client.celular}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                            {client.normalizedDate?.toLocaleDateString()} {client.normalizedDate?.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' })}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Gráfico de Pedidos (Nuevo) */}
            <div className="bg-white rounded-lg shadow-sm p-6 border border-gray-200 lg:col-span-2">
              <div className="flex items-center justify-between mb-6">
                <div className="flex flex-col md:flex-row md:items-center gap-4">
                  <div>
                    <h3 className="text-lg font-semibold text-gray-900">Volumen de Pedidos</h3>
                    <p className="text-sm text-gray-500">Manuales vs Clientes (Apilado)</p>
                  </div>
                  <div className="flex items-center gap-2 bg-gray-50 p-1.5 rounded-lg border border-gray-200">
                    <input
                      type="date"
                      value={dateRange.start}
                      onChange={(e) => setDateRange(prev => ({ ...prev, start: e.target.value }))}
                      className="bg-transparent text-xs font-medium text-gray-600 focus:outline-none cursor-pointer"
                    />
                    <span className="text-gray-400 text-xs">al</span>
                    <input
                      type="date"
                      value={dateRange.end}
                      onChange={(e) => setDateRange(prev => ({ ...prev, end: e.target.value }))}
                      className="bg-transparent text-xs font-medium text-gray-600 focus:outline-none cursor-pointer"
                    />
                  </div>
                </div>
                <div className="flex items-center space-x-4">
                  <div className="flex items-center">
                    <div className="w-3 h-3 bg-blue-500 rounded-full mr-2"></div>
                    <span className="text-xs text-gray-600 font-medium">Tienda (Manual)</span>
                  </div>
                  <div className="flex items-center">
                    <div className="w-3 h-3 bg-red-500 rounded-full mr-2"></div>
                    <span className="text-xs text-gray-600 font-medium">Cliente (Checkout)</span>
                  </div>
                </div>
              </div>

              <div className="h-[350px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={chartData}
                    margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f3f4f6" />
                    <XAxis
                      dataKey="name"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: '#9ca3af', fontSize: 12 }}
                      dy={10}
                    />
                    <YAxis
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: '#9ca3af', fontSize: 12 }}
                    />
                    <Tooltip
                      cursor={{ fill: '#f9fafb' }}
                      contentStyle={{
                        borderRadius: '12px',
                        border: 'none',
                        boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.1)',
                        padding: '12px'
                      }}
                    />
                    <Bar
                      dataKey="manual"
                      fill="#3b82f6"
                      stackId="a"
                      radius={[0, 0, 0, 0]}
                      barSize={20}
                    />
                    <Bar
                      dataKey="client"
                      fill="#ef4444"
                      stackId="a"
                      radius={[4, 4, 0, 0]}
                      barSize={20}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Top 10 Visitas Hoy (NUEVO) */}
            <div className="bg-white rounded-lg shadow-sm p-6 border border-gray-200 lg:col-span-2">
              <div className="mb-6">
                <h3 className="text-lg font-bold text-gray-900">Top 10 Tiendas (Visitas de Hoy)</h3>
                <p className="text-sm text-gray-500">Tiendas con más tráfico el día de hoy (Hoy: {new Date().toLocaleDateString('es-EC')})</p>
              </div>
              
              <div className="h-80 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={todayVisitsChartData} layout="vertical" margin={{ left: 20, right: 30 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={true} horizontal={false} stroke="#f3f4f6" />
                    <XAxis type="number" axisLine={false} tickLine={false} tick={{ fill: '#9ca3af', fontSize: 12 }} />
                    <YAxis 
                      dataKey="name" 
                      type="category" 
                      axisLine={false} 
                      tickLine={false} 
                      tick={{ fill: '#4b5563', fontSize: 11, fontWeight: 'bold' }} 
                      width={120}
                    />
                    <Tooltip
                      contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
                      cursor={{ fill: '#f3f4f6' }}
                      formatter={(value: any) => [value, 'Visitas hoy']}
                    />
                    <Bar
                      dataKey="visits"
                      name="Visitas"
                      fill="#8b5cf6"
                      radius={[0, 4, 4, 0]}
                      barSize={20}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>


                      </div>
        </>
      ) : activeTab === 'customers' ? (
        renderCustomersTab()
      ) : activeTab === 'templates' ? (
        <Suspense fallback={<div className="flex items-center justify-center h-64"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div></div>}>
          <div className="space-y-6">
            <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-4">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setActiveTemplateTab('whatsapp')}
                  className={`px-4 py-2 text-sm font-semibold rounded-xl transition-all ${
                    activeTemplateTab === 'whatsapp'
                      ? 'bg-green-600 text-white shadow-sm'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  <i className="bi bi-whatsapp me-2"></i>
                  WhatsApp
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTemplateTab('telegram')}
                  className={`px-4 py-2 text-sm font-semibold rounded-xl transition-all ${
                    activeTemplateTab === 'telegram'
                      ? 'bg-sky-600 text-white shadow-sm'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  <i className="bi bi-telegram me-2"></i>
                  Telegram - Plantillas
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTemplateTab('broadcast')}
                  className={`px-4 py-2 text-sm font-semibold rounded-xl transition-all ${
                    activeTemplateTab === 'broadcast'
                      ? 'bg-purple-600 text-white shadow-sm'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  <i className="bi bi-megaphone me-2"></i>
                  Broadcast a Clientes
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
        <Suspense fallback={<div className="flex items-center justify-center h-64"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div></div>}>
          <ProductsList />
        </Suspense>
      ) : activeTab === 'orders' ? (
        renderOrdersHistoryTab()
      ) : (
        <Suspense fallback={<div className="flex items-center justify-center h-64"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div></div>}>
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

      {/* Modal para Selección Manual de Zona */}
      {showManualZoneModal && selectedBusinessForManualZone && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl shadow-xl max-w-2xl w-full max-h-[80vh] overflow-hidden">
            <div className="p-6 border-b border-gray-100">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold text-gray-900">
                    Seleccionar Zona Manualmente
                  </h3>
                  <p className="text-sm text-gray-500 mt-1">
                    Tienda: <span className="font-semibold">{selectedBusinessForManualZone.name}</span>
                  </p>
                </div>
                <button
                  onClick={() => {
                    setShowManualZoneModal(false)
                    setSelectedBusinessForManualZone(null)
                  }}
                  className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
                >
                  <i className="bi bi-x-lg text-gray-500"></i>
                </button>
              </div>
            </div>

            <div className="p-6 overflow-y-auto max-h-[60vh]">
              <div className="space-y-4">
                {coverageGroups.length === 0 || coverageZones.length === 0 ? (
                  <div className="text-center py-8">
                    <i className="bi bi-info-circle text-4xl text-gray-300 mb-3 block"></i>
                    <p className="text-gray-500">No hay zonas de cobertura disponibles</p>
                  </div>
                ) : (
                  coverageGroups.map(group => {
                    const groupZones = coverageZones.filter(zone => zone.groupId === group.id)
                    if (groupZones.length === 0) return null

                    return (
                      <div key={group.id} className="space-y-2">
                        <h4 className="font-semibold text-gray-900 text-sm uppercase tracking-wider">
                          {group.name}
                        </h4>
                        <div className="grid grid-cols-1 gap-2">
                          {groupZones.map(zone => (
                            <button
                              key={zone.id}
                              onClick={() => handleManualZoneSelection(zone.id)}
                              className="p-3 text-left border border-gray-200 rounded-lg hover:bg-blue-50 hover:border-blue-200 transition-all group"
                            >
                              <div className="flex items-center justify-between">
                                <div>
                                  <div className="font-medium text-gray-900 group-hover:text-blue-600">
                                    {zone.name}
                                  </div>
                                  <div className="text-xs text-gray-500 mt-1">
                                    Tarifa de delivery: ${zone.deliveryFee?.toFixed(2) || '0.00'}
                                  </div>
                                </div>
                                <i className="bi bi-chevron-right text-gray-400 group-hover:text-blue-600"></i>
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
            </div>
          </div>
        </div>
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
                  <i className="bi bi-box-arrow-right text-xl"></i>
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
                <i className="bi bi-x-lg text-xs"></i>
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
                    <span className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin"></span>
                    Cerrando...
                  </>
                ) : (
                  <>
                    <i className="bi bi-box-arrow-right"></i>
                    Sí, cerrar sesión
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      <style jsx global>{`
        @keyframes fadeIn {
          from { opacity: 0; transform: translateY(10px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .animate-fadeIn {
          animation: fadeIn 0.3s ease-out forwards;
        }
      `}</style>
    </div>
  );
}

'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useState, useCallback } from 'react'
import { useAuth } from '@/contexts/AuthContext'
import { Flame, Clock, CheckCircle2, PackageCheck, Bike, AlertCircle, XCircle, ArrowRight, Edit3, Info, Store, Orbit } from 'lucide-react'
import dynamic from 'next/dynamic'
import { useClientRecommendations } from '@/hooks/useClientRecommendations'

const OrderSidebar = dynamic(() => import('@/components/OrderSidebar'), { ssr: false })
const ClientRecommendationsSidebar = dynamic(
  () => import('@/components/UserSidebar').then((m) => m.ClientRecommendationsSidebar),
  { ssr: false }
)
const ReferralModal = dynamic(() => import('@/components/ReferralModal'), { ssr: false })

function getPaymentBadgeConfig(paymentStatus?: string, hasReceipt?: boolean) {
  switch (paymentStatus) {
    case 'paid':
      return { label: 'Pagado', className: 'bg-emerald-50 text-emerald-700 border-emerald-200/80', icon: CheckCircle2 }
    case 'pre_validated':
      return { label: 'Pago pre-validado', className: 'bg-teal-50 text-teal-700 border-teal-200/80', icon: CheckCircle2 }
    case 'validating':
      return { label: 'Validando pago', className: 'bg-amber-50 text-amber-700 border-amber-200/80', icon: Clock }
    case 'rejected':
      return { label: 'Pago rechazado', className: 'bg-red-50 text-red-700 border-red-200/80', icon: XCircle }
    case 'pending':
    default:
      if (hasReceipt) {
        return { label: 'Validando pago', className: 'bg-amber-50 text-amber-700 border-amber-200/80', icon: Clock }
      }
      return { label: 'Pago pendiente', className: 'bg-orange-50 text-orange-700 border-orange-200/80', icon: AlertCircle }
  }
}

function getOrderStatusBadgeConfig(status: string) {
  switch (status) {
    case 'pending':
      return { label: 'Pendiente', className: 'bg-yellow-50 text-yellow-700 border-yellow-200', icon: Clock }
    case 'borrador':
      return { label: 'Borrador', className: 'bg-slate-50 text-slate-700 border-slate-200', icon: Edit3 }
    case 'confirmed':
      return { label: 'Confirmado', className: 'bg-blue-50 text-blue-700 border-blue-200', icon: CheckCircle2 }
    case 'preparing':
      return { label: 'Preparando', className: 'bg-amber-50 text-amber-700 border-amber-200', icon: Flame }
    case 'ready':
      return { label: 'Listo', className: 'bg-emerald-50 text-emerald-700 border-emerald-200', icon: PackageCheck }
    case 'on_way':
      return { label: 'En camino', className: 'bg-indigo-50 text-indigo-700 border-indigo-200', icon: Bike }
    case 'delivered':
      return { label: 'Entregado', className: 'bg-emerald-100 text-emerald-800 border-emerald-300', icon: CheckCircle2 }
    case 'cancelled':
      return { label: 'Cancelado', className: 'bg-red-50 text-red-700 border-red-200', icon: XCircle }
    default:
      return { label: status, className: 'bg-gray-50 text-gray-700 border-gray-200', icon: Info }
  }
}

export default function BottomNavigation() {
  const pathname = usePathname() ?? ''
  const { user } = useAuth()
  
  const isBusinessRoute = pathname.startsWith('/business')
  const isDeliveryRoute = pathname.startsWith('/delivery')
  const isCheckoutRoute = pathname === '/checkout'
  const isDownloadRoute = pathname === '/download'
  const isAdminRoute = pathname.startsWith('/admin')
  const isOrderRoute = pathname.startsWith('/o/')
  const isPedidosRoute = pathname.startsWith('/pedidos')
  const isTmaRoute = pathname.startsWith('/tma')

  // Rutas reservadas que NO son perfiles de tienda
  const reservedRoutes = [
    'checkout', 'profile', 'my-orders', 'my-locations',
    'collection', 'restaurants', 'restaurant', 'scan', 'delivery', 'admin', 'o', 'business', 'tiendas', 'pedidos', 'tma', 'fuddies', 'fuddiverso', 'download'
  ]
  const pathSegments = pathname.split('/').filter(Boolean)
  const isStorePage = pathSegments.length === 1 && !reservedRoutes.includes(pathSegments[0])

  const showNav = !isBusinessRoute && !isDeliveryRoute && !isCheckoutRoute && !isDownloadRoute && !isAdminRoute && !isOrderRoute && !isPedidosRoute && !isTmaRoute

  const [activeUrl, setActiveUrl] = useState('')
  const [showOrdersSheet, setShowOrdersSheet] = useState(false)
  const [activeOrders, setActiveOrders] = useState<any[]>([])
  const [loadingOrders, setLoadingOrders] = useState(false)
  
  const [isOrderSidebarOpen, setIsOrderSidebarOpen] = useState(false)
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null)

  // ESTADOS Y GESTIÓN OPTIMIZADA DE RECOMENDACIONES (SWR + Idle prefetch + ventas prioritarias)
  const [showRecommendationsSidebar, setShowRecommendationsSidebar] = useState(false)
  const {
    referrals: clientReferrals,
    walletBalance,
    referralStats,
    loading: loadingRecommendations,
    isRefreshing: isRefreshingRecommendations,
    loadRecommendations,
    prefetchRecommendations,
    refreshRecommendations
  } = useClientRecommendations(user)

  const [referralModalOpen, setReferralModalOpen] = useState(false)
  const [selectedReferralProduct, setSelectedReferralProduct] = useState<any>(null)
  const [selectedReferralLink, setSelectedReferralLink] = useState('')
  const [selectedReferralBusinessName, setSelectedReferralBusinessName] = useState('')

  // Prefetch no bloqueante en estado ocioso (después de 4 segundos, NO compite con la carga inicial de la app)
  useEffect(() => {
    if (!user?.id) return
    const timer = setTimeout(() => {
      if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
        window.requestIdleCallback(() => {
          prefetchRecommendations()
        }, { timeout: 3000 })
      } else {
        prefetchRecommendations()
      }
    }, 4000)
    return () => clearTimeout(timer)
  }, [user?.id, prefetchRecommendations])

  useEffect(() => {
    if (showRecommendationsSidebar && user) {
      loadRecommendations()
    }
  }, [showRecommendationsSidebar, user, loadRecommendations])

  const handleReferralClick = (referral: any) => {
    if (!referral) return

    const bizUser = referral.businessUsername || referral.businessId || ''
    const pSlug = referral.productSlug || referral.slug || referral.productId || ''
    const bizName = referral.businessName || ''

    const prod = referral.product || {
      id: referral.productId || referral.id,
      name: referral.productName || referral.name || 'Producto recomendado',
      image: referral.productImage || referral.image || '',
      price: referral.productPrice || referral.price || 0,
      businessId: referral.businessId,
      businessUsername: bizUser,
      businessName: bizName,
      slug: pSlug
    }

    const origin = typeof window !== 'undefined' ? window.location.origin : ''
    const code = referral.code || ''
    const link = referral.referralLink || (code ? `${origin}/${bizUser}/${pSlug}?ref=${code}` : '')

    setSelectedReferralProduct(prod)
    setSelectedReferralLink(link)
    setSelectedReferralBusinessName(bizName)
    setReferralModalOpen(true)
  }

  const formatNotificationDate = (value: any) => {
    if (!value) return ''
    const date = value?.toDate ? value.toDate() : new Date(value)
    return date.toLocaleDateString('es-EC', { day: '2-digit', month: 'short' })
  }

  useEffect(() => {
    setActiveUrl(window.location.pathname + window.location.search)
  }, [pathname])

  // Lógica de active orders (migrada de ActiveOrdersBubble)
  useEffect(() => {
    if (user?.celular && showNav) {
      setLoadingOrders(true)
      const fetchOrders = async () => {
        try {
          const { getOrdersByClient, getBusiness } = await import('@/lib/database')
          const orders = await getOrdersByClient(user.celular)
          const active = orders.filter((o: any) =>
            !['delivered', 'cancelled', 'borrador'].includes(o.status)
          )

          const enriched = await Promise.all(active.map(async (o: any) => {
            const biz = await getBusiness(o.businessId)
            return { ...o, businessName: biz?.name, businessImage: biz?.image }
          }))

          setActiveOrders(enriched)
        } catch (error) {
          console.error('Error fetching active orders for bottom nav:', error)
        } finally {
          setLoadingOrders(false)
        }
      }

      fetchOrders()
      const interval = setInterval(fetchOrders, 15000) 
      return () => clearInterval(interval)
    } else {
      setActiveOrders([])
    }
  }, [user, showNav])

  if (!showNav) return null

  const isActive = (path: string, exact: boolean = false) => {
    if (exact) {
      return activeUrl === path || (path === '/' && activeUrl === '')
    }
    return activeUrl.includes(path)
  }

  const getStatusInfo = (status: string) => {
    switch(status) {
      case 'pending': return { text: 'Pendiente', icon: 'bi-clock', color: 'bg-orange-100 text-orange-700', dot: 'bg-orange-500' }
      case 'confirmed': return { text: 'Confirmado', icon: 'bi-check-circle', color: 'bg-blue-100 text-blue-700', dot: 'bg-blue-500' }
      case 'preparing': return { text: 'Preparando', icon: 'bi-fire', color: 'bg-yellow-100 text-yellow-700', dot: 'bg-yellow-500' }
      case 'ready': return { text: 'Listo', icon: 'bi-bag-check', color: 'bg-green-100 text-green-700', dot: 'bg-green-500' }
      case 'assigned': return { text: 'En Camino', icon: 'bi-bicycle', color: 'bg-indigo-100 text-indigo-700', dot: 'bg-indigo-500' }
      case 'delivering': return { text: 'Cerca', icon: 'bi-geo-alt', color: 'bg-purple-100 text-purple-700', dot: 'bg-purple-500' }
      default: return { text: 'Activo', icon: 'bi-info-circle', color: 'bg-gray-100 text-gray-700', dot: 'bg-gray-500' }
    }
  }

  return (
    <>
      <div className="pb-16" /> 

      {/* MODAL BOTTOM SHEET DE PEDIDOS */}
      {showOrdersSheet && (
        <div className="fixed inset-0 z-[60] bg-black/40 backdrop-blur-sm flex flex-col justify-end">
          <div 
            className="flex-1" 
            onClick={() => setShowOrdersSheet(false)} 
          />
          <div className="bg-gray-50 rounded-t-3xl p-5 pb-6 shadow-2xl animate-in slide-in-from-bottom-full duration-300 md:max-w-md md:mx-auto md:rounded-b-3xl md:mb-4 max-h-[85vh] flex flex-col overflow-hidden">
            <div className="flex justify-between items-center mb-4 flex-shrink-0">
              <div className="flex items-center gap-2">
                <h2 className="text-xl font-bold tracking-tight text-gray-900">Mis Pedidos</h2>
                {activeOrders.length > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-700">
                    {activeOrders.length}
                  </span>
                )}
              </div>
              <button 
                onClick={() => setShowOrdersSheet(false)}
                className="w-8 h-8 rounded-full bg-gray-200 flex items-center justify-center text-gray-600 hover:bg-gray-300 transition-colors"
              >
                <i className="bi bi-x-lg text-sm"></i>
              </button>
            </div>

            <div className="overflow-y-auto flex-1 space-y-4 pr-1 pb-4">
              {loadingOrders && activeOrders.length === 0 ? (
                <div className="flex justify-center py-8">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[#aa1918]"></div>
                </div>
              ) : activeOrders.length > 0 ? (
                <div className="space-y-3">
                  {activeOrders.map((order) => {
                    const itemsSummary = Array.isArray(order.items) && order.items.length > 0
                      ? order.items.map((i: any) => `${i.quantity || 1}x ${i.name || i.producto || 'Producto'}`).join(', ')
                      : 'Detalle del pedido no disponible'

                    const paymentBadge = getPaymentBadgeConfig(order.payment?.paymentStatus, Boolean(order.payment?.receiptImageUrl))
                    const statusBadge = getOrderStatusBadgeConfig(order.status)
                    const PaymentIcon = paymentBadge.icon
                    const StatusIcon = statusBadge.icon

                    return (
                      <div
                        key={order.id}
                        onClick={() => {
                          setSelectedOrderId(order.id)
                          setIsOrderSidebarOpen(true)
                          setShowOrdersSheet(false)
                        }}
                        className="w-full bg-white p-4 rounded-2xl border border-gray-200 hover:border-gray-900 shadow-sm hover:shadow-md transition-all group cursor-pointer text-left space-y-3"
                      >
                        {/* Header: Logo + Flow (Tienda -> Dirección) + Valor a Pagar / Estado Pago Unificado */}
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <div className="w-11 h-11 rounded-xl overflow-hidden bg-gray-50 border border-gray-100 flex-shrink-0 shadow-sm group-hover:scale-105 transition-transform">
                              <img
                                src={order.businessImage || '/default-restaurant-og.svg'}
                                alt={order.businessName || 'Tienda'}
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <h4 className="font-black text-gray-900 text-sm tracking-tight leading-tight truncate">
                                {order.businessName || 'Tienda'}
                              </h4>
                              <div className="flex items-center gap-1.5 mt-1 min-w-0">
                                <ArrowRight size={12} className="text-emerald-500 flex-shrink-0" />
                                <span
                                  className="text-xs font-medium text-gray-600 truncate"
                                  title={order.delivery?.type === 'pickup' ? 'Retiro en local' : (order.delivery?.references || (order.delivery as any)?.reference || 'Entrega a domicilio')}
                                >
                                  {order.delivery?.type === 'pickup'
                                    ? 'Retiro en local'
                                    : (order.delivery?.references || (order.delivery as any)?.reference || order.delivery?.sector || 'Entrega a domicilio')}
                                </span>
                              </div>
                            </div>
                          </div>
                          {/* Esquina Superior Derecha: Unificación de Valor y Estado del Pago */}
                          <div className="text-right flex-shrink-0">
                            <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border ${paymentBadge.className}`}>
                              <PaymentIcon size={11} />
                              <span className="text-xs font-black">${(order.total || 0).toFixed(2)}</span>
                              <span className="text-[10px] font-bold border-l border-current/20 pl-1.5">{paymentBadge.label}</span>
                            </span>
                          </div>
                        </div>

                        {/* Detalle del pedido */}
                        <div className="bg-gray-50/90 p-2.5 rounded-xl border border-gray-100">
                          <p className="text-[11px] font-medium text-gray-700 leading-snug line-clamp-2">
                            {itemsSummary}
                          </p>
                        </div>

                        {/* Footer: Estado del Pedido */}
                        <div className="flex items-center justify-between pt-1 gap-2 border-t border-gray-100">
                          <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Estado del pedido</span>
                          <div className="flex items-center gap-1 flex-shrink-0">
                            <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-1 rounded-full border ${statusBadge.className}`}>
                              <StatusIcon size={11} />
                              <span>{statusBadge.label}</span>
                            </span>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="bg-white rounded-2xl p-6 text-center shadow-sm border border-gray-100 flex flex-col items-center">
                  <div className="w-12 h-12 bg-gray-100 rounded-full flex items-center justify-center mb-3">
                    <i className="bi bi-box-seam text-xl text-gray-400"></i>
                  </div>
                  <h3 className="font-bold text-gray-600">Sin órdenes activas</h3>
                  <p className="text-xs text-gray-400 mt-1">No tienes pedidos en curso ahora mismo.</p>
                </div>
              )}

              <Link 
                href="/my-orders"
                onClick={() => {
                  setShowOrdersSheet(false)
                  setActiveUrl('/my-orders')
                }}
                className="w-full bg-white border border-gray-200 text-gray-900 font-bold tracking-wide py-3.5 rounded-2xl flex items-center justify-center gap-2 hover:bg-gray-50 active:scale-[0.98] transition-all shadow-sm"
              >
                <i className="bi bi-list-ul"></i>
                Historial completo de pedidos
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* Sidebar Lateral en PC (Solo en Perfil de Tienda) */}
      {isStorePage && (
        <aside
          className="hidden md:flex fixed top-0 left-0 bottom-0 md:w-20 lg:w-64 bg-white border-r border-gray-100 z-[65] flex-col justify-between py-6 px-3 shadow-[2px_0_12px_rgba(0,0,0,0.02)] select-none"
          aria-label="Navegación principal lateral"
        >
          {/* Logo y Encabezado de la Barra Lateral */}
          <div className="flex flex-col items-center lg:items-start px-2 pt-1">
            <Link
              href="/"
              onClick={() => setActiveUrl('/')}
              className="flex items-center gap-3 group transition-transform active:scale-95"
              title="Ir a Tiendas en Fuddi"
            >
              <div className="w-11 h-11 rounded-2xl bg-red-50 text-[#aa1918] flex items-center justify-center font-black shadow-xs group-hover:bg-[#aa1918] group-hover:text-white transition-all">
                <Store size={22} strokeWidth={2.2} />
              </div>
              <div className="hidden lg:block leading-tight">
                <span className="text-xl font-black text-gray-900 tracking-tight block">
                  fuddi<span className="text-[#aa1918]">.</span>
                </span>
                <span className="text-[10px] font-bold text-gray-400 tracking-wider uppercase block">
                  Delivery & Tiendas
                </span>
              </div>
            </Link>
          </div>

          {/* Menú de Navegación Vertical */}
          <nav className="flex-1 flex flex-col justify-center gap-2 py-6">
            {/* TIENDAS */}
            <Link
              href="/"
              onClick={() => setActiveUrl('/')}
              className={`flex items-center gap-3.5 px-3 py-3 rounded-2xl transition-all group ${
                isActive('/', true)
                  ? 'bg-red-50 text-[#aa1918] font-black shadow-2xs'
                  : 'text-gray-500 hover:text-gray-900 hover:bg-gray-50 font-bold'
              }`}
              title="Tiendas"
            >
              <div
                className={`p-2 rounded-xl transition-colors ${
                  isActive('/', true)
                    ? 'bg-red-100/70 text-[#aa1918]'
                    : 'text-gray-400 group-hover:text-gray-900 group-hover:bg-gray-100'
                }`}
              >
                <Store size={20} strokeWidth={isActive('/', true) ? 2.5 : 2} />
              </div>
              <div className="hidden lg:block text-left">
                <span className="block text-sm leading-snug">Tiendas</span>
                <span className="block text-[11px] font-normal text-gray-400">Explorar locales</span>
              </div>
            </Link>

            {/* FUDDIVERSO */}
            <Link
              href="/fuddiverso"
              onClick={() => setActiveUrl('/fuddiverso')}
              className={`flex items-center gap-3.5 px-3 py-3 rounded-2xl transition-all group ${
                isActive('/fuddiverso') || isActive('/fuddies')
                  ? 'bg-red-50 text-[#aa1918] font-black shadow-2xs'
                  : 'text-gray-500 hover:text-gray-900 hover:bg-gray-50 font-bold'
              }`}
              title="Fuddiverso"
            >
              <div
                className={`p-2 rounded-xl transition-colors ${
                  isActive('/fuddiverso') || isActive('/fuddies')
                    ? 'bg-red-100/70 text-[#aa1918]'
                    : 'text-gray-400 group-hover:text-gray-900 group-hover:bg-gray-100'
                }`}
              >
                <Orbit size={20} strokeWidth={isActive('/fuddiverso') || isActive('/fuddies') ? 2.5 : 2} />
              </div>
              <div className="hidden lg:block text-left">
                <span className="block text-sm leading-snug">Fuddiverso</span>
                <span className="block text-[11px] font-normal text-gray-400">Comunidad & fotos</span>
              </div>
            </Link>

            {/* RECOMENDADOS */}
            <button
              type="button"
              onMouseEnter={() => {
                if (user) prefetchRecommendations()
              }}
              onClick={() => {
                if (user) {
                  setShowRecommendationsSidebar(true)
                  loadRecommendations()
                } else {
                  window.location.href = '/'
                }
              }}
              className={`flex items-center gap-3.5 px-3 py-3 rounded-2xl transition-all group w-full text-left cursor-pointer ${
                showRecommendationsSidebar
                  ? 'bg-red-50 text-[#aa1918] font-black shadow-2xs'
                  : 'text-gray-500 hover:text-gray-900 hover:bg-gray-50 font-bold'
              }`}
              title="Recomendados"
            >
              <div
                className={`p-2 rounded-xl transition-colors ${
                  showRecommendationsSidebar
                    ? 'bg-red-100/70 text-[#aa1918]'
                    : 'text-gray-400 group-hover:text-gray-900 group-hover:bg-gray-100'
                }`}
              >
                <Flame size={20} strokeWidth={showRecommendationsSidebar ? 2.5 : 2} />
              </div>
              <div className="hidden lg:block text-left">
                <span className="block text-sm leading-snug">Recomendados</span>
                <span className="block text-[11px] font-normal text-gray-400">Gana recompensas</span>
              </div>
            </button>

            {/* PEDIDOS */}
            <button
              type="button"
              onClick={() => {
                if (user) {
                  setShowOrdersSheet(true)
                  setActiveUrl('/my-orders')
                } else {
                  window.location.href = '/'
                }
              }}
              className={`flex items-center gap-3.5 px-3 py-3 rounded-2xl transition-all group w-full text-left cursor-pointer ${
                isActive('/my-orders') || showOrdersSheet
                  ? 'bg-red-50 text-[#aa1918] font-black shadow-2xs'
                  : 'text-gray-500 hover:text-gray-900 hover:bg-gray-50 font-bold'
              }`}
              title="Pedidos"
            >
              {activeOrders.length > 0 ? (
                <div className="relative p-1 rounded-xl">
                  <div className="w-8 h-8 rounded-full overflow-hidden border border-gray-200 bg-white shadow-2xs">
                    <img
                      src={activeOrders[0].businessImage || '/default-restaurant-og.svg'}
                      alt="Tienda"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <span
                    className={`absolute top-0 right-0 w-2.5 h-2.5 rounded-full border-2 border-white ${
                      getStatusInfo(activeOrders[0].status).dot
                    } animate-pulse`}
                  ></span>
                </div>
              ) : (
                <div
                  className={`p-2 rounded-xl transition-colors ${
                    isActive('/my-orders') || showOrdersSheet
                      ? 'bg-red-100/70 text-[#aa1918]'
                      : 'text-gray-400 group-hover:text-gray-900 group-hover:bg-gray-100'
                  }`}
                >
                  <i
                    className={`bi bi-receipt${
                      isActive('/my-orders') || showOrdersSheet ? '-cutoff' : ''
                    } text-xl leading-none`}
                  ></i>
                </div>
              )}
              <div className="hidden lg:block text-left flex-1 min-w-0">
                <div className="flex items-center justify-between gap-1">
                  <span className="block text-sm leading-snug">Pedidos</span>
                  {activeOrders.length > 0 && (
                    <span
                      className={`text-[9px] font-black px-1.5 py-0.5 rounded-full uppercase tracking-tight ${
                        getStatusInfo(activeOrders[0].status).color
                      }`}
                    >
                      {getStatusInfo(activeOrders[0].status).text}
                    </span>
                  )}
                </div>
                <span className="block text-[11px] font-normal text-gray-400 truncate">
                  {activeOrders.length > 0 ? activeOrders[0].businessName : 'Historial y estado'}
                </span>
              </div>
            </button>
          </nav>

          {/* Pie de la Barra Lateral */}
          <div className="px-1 pt-3 border-t border-gray-100">
            {activeOrders.length > 0 ? (
              <div
                onClick={() => {
                  setSelectedOrderId(activeOrders[0].id)
                  setIsOrderSidebarOpen(true)
                }}
                className="cursor-pointer p-2.5 rounded-2xl bg-gradient-to-br from-amber-50 to-orange-50 border border-amber-200/60 hover:shadow-xs transition-all text-left group"
                title="Ver pedido activo"
              >
                <div className="hidden lg:flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl overflow-hidden bg-white shadow-2xs shrink-0 border border-amber-200">
                    <img
                      src={activeOrders[0].businessImage || '/default-restaurant-og.svg'}
                      alt={activeOrders[0].businessName}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-black text-gray-900 truncate leading-tight">
                      {activeOrders[0].businessName}
                    </p>
                    <p className="text-[10px] font-bold text-amber-700 flex items-center gap-1 mt-0.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span>
                      {getStatusInfo(activeOrders[0].status).text}
                    </p>
                  </div>
                </div>
                <div className="lg:hidden flex justify-center">
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-500 animate-pulse"></span>
                </div>
              </div>
            ) : (
              <div className="hidden lg:block text-center py-1 text-[11px] font-semibold text-gray-400">
                <span>fuddi.shop</span>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Menú Inferior (En Perfil de Tienda solo se muestra en Móvil; en otras páginas sigue igual) */}
      <div 
        className={`fixed bottom-0 left-0 right-0 bg-white border-t border-gray-100 z-[65] shadow-[0_-5px_10px_rgb(0,0,0,0.02)] ${
          isStorePage
            ? 'md:hidden'
            : 'md:max-w-md md:mx-auto md:rounded-t-2xl md:border-x md:border-gray-100'
        }`}
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="flex justify-around items-center h-16 px-2">
          {/* TIENDAS */}
          <Link 
            href="/" 
            onClick={() => setActiveUrl('/')}
            className={`flex flex-col items-center justify-center w-full h-full gap-1 transition-all ${isActive('/', true) ? 'text-[#aa1918]' : 'text-gray-400 hover:text-gray-900'}`}
          >
            <div className={`relative p-1 rounded-xl transition-all ${isActive('/', true) ? 'bg-red-50' : ''}`}>
              <Store size={20} strokeWidth={isActive('/', true) ? 2.5 : 1.5} />
            </div>
            <span className="text-[10px] font-bold tracking-tight">Tiendas</span>
          </Link>
          
          {/* FUDDIVERSO - SOCIAL / OPINIONES */}
          <Link 
            href="/fuddiverso" 
            onClick={() => setActiveUrl('/fuddiverso')}
            className={`flex flex-col items-center justify-center w-full h-full gap-1 transition-all ${(isActive('/fuddiverso') || isActive('/fuddies')) ? 'text-[#aa1918]' : 'text-gray-400 hover:text-gray-900'}`}
          >
            <div className={`relative p-1 rounded-xl transition-all ${(isActive('/fuddiverso') || isActive('/fuddies')) ? 'bg-red-50' : ''}`}>
              <Orbit size={20} strokeWidth={(isActive('/fuddiverso') || isActive('/fuddies')) ? 2.5 : 1.5} className="transition-transform" />
            </div>
            <span className="text-[10px] font-bold tracking-tight">Fuddiverso</span>
          </Link>

          {/* RECOMENDACIONES - AHORA ABRE EL SIDEBAR */}
          <button
            type="button"
            onMouseEnter={() => {
              if (user) prefetchRecommendations()
            }}
            onTouchStart={() => {
              if (user) prefetchRecommendations()
            }}
            onClick={() => {
              if (user) {
                setShowRecommendationsSidebar(true)
                loadRecommendations()
              } else {
                window.location.href = "/"
              }
            }}
            className={`flex flex-col items-center justify-center w-full h-full gap-1 transition-all ${showRecommendationsSidebar ? 'text-[#aa1918]' : 'text-gray-400 hover:text-gray-900'}`}
          >
            <div className={`relative p-1 rounded-xl transition-all ${showRecommendationsSidebar ? 'bg-red-50' : ''}`}>
              <Flame size={20} strokeWidth={showRecommendationsSidebar ? 2.5 : 1.5} />
            </div>
            <span className="text-[10px] font-bold tracking-tight">Recomendados</span>
          </button>

          {/* PEDIDOS - AHORA ABRE EL MODAL */}
          <button
            onClick={() => {
              if (user) {
                setShowOrdersSheet(true)
                setActiveUrl('/my-orders')
              } else {
                window.location.href = "/" // Fallback if no user
              }
            }}
            className={`flex flex-col items-center justify-center w-full h-full gap-1 transition-all relative ${isActive('/my-orders') || showOrdersSheet ? 'text-[#aa1918]' : 'text-gray-400 hover:text-gray-900'}`}
          >
            {activeOrders.length > 0 ? (
              <>
                <div className={`relative p-0.5 rounded-full transition-all ${isActive('/my-orders') || showOrdersSheet ? 'bg-red-100 ring-2 ring-red-100' : 'bg-gray-100 ring-1 ring-gray-100'}`}>
                  <div className="w-6 h-6 rounded-full overflow-hidden bg-white">
                    <img src={activeOrders[0].businessImage || '/default-restaurant-og.svg'} alt="Tienda" className="w-full h-full object-cover" />
                  </div>
                  <span className={`absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full border-2 border-white ${getStatusInfo(activeOrders[0].status).dot} animate-pulse`}></span>
                </div>
                <span className={`text-[9px] font-black tracking-tight uppercase line-clamp-1 px-0.5 ${getStatusInfo(activeOrders[0].status).color.split(' ')[1] || ''}`}>
                  {getStatusInfo(activeOrders[0].status).text}
                </span>
              </>
            ) : (
              <>
                <div className={`relative p-1 rounded-xl transition-all ${isActive('/my-orders') || showOrdersSheet ? 'bg-red-50' : ''}`}>
                  <i className={`bi bi-receipt${isActive('/my-orders') || showOrdersSheet ? '-cutoff' : ''} text-xl leading-none`}></i>
                </div>
                <span className="text-[10px] font-bold tracking-tight">Pedidos</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Sidebar de Recomendaciones */}
      {showRecommendationsSidebar && (
        <ClientRecommendationsSidebar
          isOpen={showRecommendationsSidebar}
          onClose={() => setShowRecommendationsSidebar(false)}
          referrals={clientReferrals}
          referralStats={referralStats}
          walletBalance={walletBalance}
          loading={loadingRecommendations}
          formatDate={formatNotificationDate}
          onReferralClick={handleReferralClick}
          onRefresh={refreshRecommendations}
          isRefreshing={isRefreshingRecommendations}
        />
      )}

      {/* Modal de Detalle de Referido */}
      {referralModalOpen && (
        <ReferralModal
          isOpen={referralModalOpen}
          onClose={() => setReferralModalOpen(false)}
          product={selectedReferralProduct}
          referralLink={selectedReferralLink}
          businessName={selectedReferralBusinessName}
        />
      )}

      {/* Sidebar de Detalles de Orden */}
      {isOrderSidebarOpen && selectedOrderId && (
        <div className="z-[70] relative">
          <OrderSidebar 
            isOpen={isOrderSidebarOpen}
            orderId={selectedOrderId}
            onClose={() => setIsOrderSidebarOpen(false)}
          />
        </div>
      )}
    </>
  )
}

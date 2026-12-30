'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { onAuthStateChanged, User as FirebaseUser } from 'firebase/auth'
import { useAuth } from '@/contexts/AuthContext'
import { auth } from '@/lib/firebase'
import { Flame, User, Ticket, Headphones, Bell, Info, Store, Heart, Star, ChevronRight, ChevronUp, ChevronDown, X, ArrowLeft, ArrowRight, MapPin, Wallet, Settings, Map, LogOut, Trash2, CircleDollarSign, Clock, CheckCircle2, PackageCheck, Bike, AlertCircle, XCircle, Edit3, RotateCw, Sparkles, TrendingUp, BarChart2, Target, Zap, Award, Share2, Loader2 } from 'lucide-react'
import {
    searchClientByPhone, createClient, updateClient, getClientLocations,
    serverTimestamp, createClientLocation, deleteLocation,
    getUserReferrals, getAllUserCredits, getOrdersByClient, getBusiness,
    getClientNotifications, markClientNotificationAsRead, getClientStoreRatings, updateStoreRatingById,
    getUserBusinessAccess, getAllUserQRProgress, getQRCodesByBusiness, updateOrderStatus
} from '@/lib/database'
import { normalizeEcuadorianPhone, validateEcuadorianPhone, getPhoneValidationMessage, formatEcuadorianPhone } from '@/lib/validation'
import { getClientInitials, getGoogleAvatarColor } from '@/lib/avatar-utils'
import LocationSelectionModal from '@/components/LocationSelectionModal'
import OrderSidebar from '@/components/OrderSidebar'
import ReferralModal from '@/components/ReferralModal'
import { ClientLocation } from '@/lib/database'
import { formatRelativeTime } from '@/lib/date-utils'
import { readBusinessCart } from '@/lib/cart-store'
import { useClientRecommendations } from '@/hooks/useClientRecommendations'

interface UserSidebarProps {
    isOpen: boolean
    onClose: () => void
    onLogin?: () => void
}

const USER_SIDEBAR_PANEL_BASE_CLASS = 'absolute left-0 top-0 h-full w-full sm:w-[420px] bg-white transform transition-transform duration-500 cubic-bezier(0.4, 0, 0.2, 1)'
const getUserSidebarPanelStateClass = (isOpen: boolean) =>
    isOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-[calc(100%+3rem)] shadow-none'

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

const STATUS_STEPS = [
  { status: 'pending', label: 'Recibido', desc: 'Tu pedido fue recibido y está en espera.', icon: 'bi-clipboard-check' },
  { status: 'confirmed', label: 'Confirmado', desc: '¡El negocio confirmó tu pedido!', icon: 'bi-check-circle' },
  { status: 'preparing', label: 'Preparando', desc: 'Estamos preparando tus productos.', icon: 'bi-fire' },
  { status: 'ready', label: 'Listo', desc: 'Tu pedido está listo.', icon: 'bi-box-seam' },
  { status: 'on_way', label: 'En Camino', desc: 'Tu pedido va rumbo a tu dirección.', icon: 'bi-bicycle' },
  { status: 'delivered', label: 'Entregado', desc: '¡Pedido entregado con éxito!', icon: 'bi-house-heart' },
  { status: 'cancelled', label: 'Cancelado', desc: 'El pedido fue cancelado.', icon: 'bi-x-circle' }
]

function getDynamicTimelineStepsForOrder(order: any) {
  if (!order || !order.status) return []

  let currentIndex = STATUS_STEPS.findIndex(step => step.status === order.status)
  if (currentIndex === -1) {
    currentIndex = 0
  }

  const result: any[] = []

  // 1. Estado Actual (activo / destacado)
  const currentStepDef = STATUS_STEPS[currentIndex]
  const currentTimestamp = order.statusHistory?.[`${currentStepDef.status}At`] || order.createdAt || null

  result.push({
    ...currentStepDef,
    timestamp: currentTimestamp,
    isCurrent: true,
    isDone: true
  })

  // 2. Estado Siguiente (inactivo / en gris)
  if (currentIndex + 1 < STATUS_STEPS.length) {
    const nextStepDef = STATUS_STEPS[currentIndex + 1]
    const nextTimestamp = order.statusHistory?.[`${nextStepDef.status}At`] || null

    result.push({
      ...nextStepDef,
      timestamp: nextTimestamp,
      isCurrent: false,
      isDone: false
    })
  }

  return result
}

function formatTimelineStepTime(timestamp: any) {
  if (!timestamp) return ''
  try {
    let date: Date
    if (typeof timestamp === 'object' && 'seconds' in timestamp) {
      date = new Date(timestamp.seconds * 1000)
    } else {
      date = new Date(timestamp)
    }
    return date.toLocaleTimeString('es-EC', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    })
  } catch (e) {
    return ''
  }
}

function ClientReviewsSidebar({
    isOpen,
    onClose,
    reviews,
    loading,
    savingReviewId,
    onSaveReview,
    formatDate
}: {
    isOpen: boolean
    onClose: () => void
    reviews: any[]
    loading: boolean
    savingReviewId: string | null
    onSaveReview: (review: any, rating: number, comment: string) => Promise<void>
    formatDate: (value: any) => string
}) {
    const [editingReviewId, setEditingReviewId] = useState<string | null>(null)
    const [draftRating, setDraftRating] = useState(0)
    const [draftComment, setDraftComment] = useState('')

    const startEditing = (review: any) => {
        setEditingReviewId(review.id)
        setDraftRating(review.rating || 0)
        setDraftComment(review.comment || '')
    }

    const cancelEditing = () => {
        setEditingReviewId(null)
        setDraftRating(0)
        setDraftComment('')
    }

    const handleSave = async (review: any) => {
        if (!draftRating || savingReviewId) return
        await onSaveReview(review, draftRating, draftComment)
        cancelEditing()
    }

    return (
        <div className={`fixed inset-0 z-[130] overflow-hidden ${isOpen ? 'pointer-events-auto' : 'pointer-events-none'}`}>
            <div
                className={`absolute inset-0 bg-black/40 backdrop-blur-[2px] transition-opacity duration-500 ${isOpen ? 'opacity-100' : 'opacity-0'}`}
                onClick={onClose}
            />

            <div
                className={`${USER_SIDEBAR_PANEL_BASE_CLASS} ${getUserSidebarPanelStateClass(isOpen)}`}
            >
                <div className="h-full flex flex-col overflow-y-auto scrollbar-hide bg-white">
                    <div className="sticky top-0 bg-white z-50 border-b border-gray-100">
                        <div className="px-6 pt-6 pb-4">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-4 min-w-0">
                                    <button
                                        onClick={onClose}
                                        className="w-10 h-10 flex items-center justify-center text-gray-500 hover:text-gray-900 hover:bg-gray-50 rounded-xl transition-all"
                                        title="Volver"
                                    >
                                        <ArrowLeft size={20} />
                                    </button>
                                    <div className="min-w-0">
                                        <h2 className="text-xl font-semibold text-gray-900 leading-tight">Reseñas</h2>
                                        <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mt-1">
                                            {reviews.length > 0 ? `${reviews.length} publicadas` : 'Sin reseñas'}
                                        </p>
                                    </div>
                                </div>
                                <button
                                    onClick={onClose}
                                    className="w-10 h-10 flex items-center justify-center text-gray-500 hover:text-gray-900 transition-colors"
                                    title="Cerrar"
                                >
                                    <X size={20} />
                                </button>
                            </div>
                        </div>
                    </div>

                    <div className="flex-1 px-6 py-6 space-y-4 overflow-y-auto">
                        {loading ? (
                            <div className="bg-white rounded-xl border border-gray-200 p-4 text-xs font-bold text-gray-400">
                                Cargando...
                            </div>
                        ) : reviews.length === 0 ? (
                            <div className="text-center py-12 bg-white rounded-xl border border-dashed border-gray-200">
                                <div className="w-12 h-12 rounded-xl bg-gray-50 text-gray-300 flex items-center justify-center mx-auto mb-4">
                                    <Star size={20} />
                                </div>
                                <p className="text-xs font-black uppercase tracking-widest text-gray-400">Aun no has escrito reseñas</p>
                            </div>
                        ) : (
                            <div className="space-y-3">
                                {reviews.map((review) => (
                                    <div key={`${review.businessId}-${review.id}`} className="bg-white rounded-xl border border-gray-200 p-4 hover:border-gray-900 transition-all">
                                        <div className="flex items-start gap-3">
                                            <div className="w-10 h-10 rounded-lg overflow-hidden bg-gray-50 border border-gray-100 flex-shrink-0">
                                                {review.businessImage ? (
                                                    <img src={review.businessImage} alt={review.businessName || 'Tienda'} className="w-full h-full object-cover" />
                                                ) : (
                                                    <div className="w-full h-full flex items-center justify-center text-gray-300">
                                                        <Store size={16} />
                                                    </div>
                                                )}
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <div className="flex items-start justify-between gap-2">
                                                    <div className="min-w-0">
                                                        <p className="text-sm font-black text-gray-900 truncate leading-tight">{review.businessName || 'Tienda'}</p>
                                                        {editingReviewId === review.id ? (
                                                            <div className="flex items-center gap-1 mt-2 text-amber-400">
                                                                {[1, 2, 3, 4, 5].map((star) => (
                                                                    <button
                                                                        key={star}
                                                                        type="button"
                                                                        onClick={() => setDraftRating(star)}
                                                                        className="w-7 h-7 flex items-center justify-center rounded-lg hover:bg-amber-50 transition-all"
                                                                        title={`${star} estrellas`}
                                                                    >
                                                                        <Star size={16} fill={star <= draftRating ? 'currentColor' : 'none'} />
                                                                    </button>
                                                                ))}
                                                            </div>
                                                        ) : (
                                                            <div className="flex items-center gap-0.5 mt-1 text-amber-400">
                                                                {[1, 2, 3, 4, 5].map((star) => (
                                                                    <Star key={star} size={12} fill={star <= review.rating ? 'currentColor' : 'none'} />
                                                                ))}
                                                            </div>
                                                        )}
                                                    </div>
                                                    <span className="text-[9px] font-bold text-gray-400 uppercase whitespace-nowrap">
                                                        {formatRelativeTime(review.createdAt)}
                                                    </span>
                                                </div>

                                                {editingReviewId === review.id ? (
                                                    <textarea
                                                        value={draftComment}
                                                        onChange={(e) => setDraftComment(e.target.value)}
                                                        rows={3}
                                                        className="mt-3 w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-xl text-xs text-gray-700 outline-none focus:bg-white focus:border-gray-900 transition-all resize-none"
                                                        placeholder="Actualiza tu comentario..."
                                                    />
                                                ) : (
                                                    review.comment ? (
                                                        <p className="text-xs text-gray-500 leading-snug mt-3 border-l-2 border-red-100 pl-3">
                                                            {review.comment}
                                                        </p>
                                                    ) : (
                                                        <p className="text-xs text-gray-400 leading-snug mt-3">Sin comentario escrito.</p>
                                                    )
                                                )}

                                                <div className="flex items-center gap-4 mt-3 pt-3 border-t border-gray-100">
                                                    <span className="text-[10px] font-black uppercase tracking-widest text-gray-400">
                                                        {review.likes?.length || 0} likes
                                                    </span>
                                                    <span className="text-[10px] font-black uppercase tracking-widest text-gray-400">
                                                        {review.replies?.length || 0} comentarios
                                                    </span>
                                                </div>

                                                {editingReviewId === review.id ? (
                                                    <div className="flex items-center justify-end gap-2 mt-3">
                                                        <button
                                                            type="button"
                                                            onClick={cancelEditing}
                                                            disabled={savingReviewId === review.id}
                                                            className="px-3 py-2 rounded-xl bg-gray-100 text-gray-700 text-[10px] font-black uppercase tracking-widest hover:bg-gray-200 transition-all disabled:opacity-50"
                                                        >
                                                            Cancelar
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleSave(review)}
                                                            disabled={!draftRating || savingReviewId === review.id}
                                                            className="px-4 py-2 rounded-xl bg-gray-900 text-white text-[10px] font-black uppercase tracking-widest hover:bg-black transition-all disabled:opacity-50 flex items-center gap-2"
                                                        >
                                                            {savingReviewId === review.id ? 'Guardando...' : 'Guardar'}
                                                        </button>
                                                    </div>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        onClick={() => startEditing(review)}
                                                        className="mt-3 w-full py-2.5 rounded-xl bg-gray-50 text-gray-700 text-[10px] font-black uppercase tracking-widest hover:bg-gray-900 hover:text-white transition-all"
                                                    >
                                                        Editar reseña
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    )
}

export function ClientRecommendationsSidebar({
    isOpen,
    onClose,
    referrals,
    referralStats,
    walletBalance,
    loading,
    formatDate,
    onReferralClick,
    onRefresh,
    isRefreshing
}: {
    isOpen: boolean
    onClose: () => void
    referrals: any[]
    referralStats: { totalClicks: number; totalSales: number; totalCredits: number }
    walletBalance: { referralCredits: number; manualBalance: number }
    loading: boolean
    formatDate: (value: any) => string
    onReferralClick: (referral: any) => void
    onRefresh?: () => void
    isRefreshing?: boolean
}) {
    const [filter, setFilter] = useState<'suggestions' | 'sales' | 'all' | 'analytics'>('suggestions')

    // Al abrir el sidebar, "Cuál volver a recomendar" es la pestaña principal activa al inicio
    useEffect(() => {
        if (isOpen) {
            setFilter('suggestions')
        }
    }, [isOpen])

    const referralsWithSales = useMemo(() => {
        return referrals.filter(r => (r.conversions || 0) > 0 || r.hasSales)
    }, [referrals])

    const displayedReferrals = useMemo(() => {
        if (filter === 'sales') {
            return referralsWithSales
        }
        return referrals
    }, [referrals, filter, referralsWithSales])

    // Estadísticas calculadas de rendimiento del recomendador
    const performanceMetrics = useMemo(() => {
        const totalClicks = referralStats.totalClicks || 0
        const totalSales = referralStats.totalSales || 0
        const totalEarnings = totalSales * 0.25

        const conversionRate = totalClicks > 0
            ? Math.min(100, Math.round((totalSales / totalClicks) * 1000) / 10)
            : 0

        const earningsPerClick = totalClicks > 0
            ? (totalEarnings / totalClicks).toFixed(2)
            : '0.00'

        const clicksPerSale = totalSales > 0
            ? Math.round((totalClicks / totalSales) * 10) / 10
            : null

        const successfulReferralsCount = referrals.filter(r => (r.conversions || 0) > 0).length
        const activationRate = referrals.length > 0
            ? Math.round((successfulReferralsCount / referrals.length) * 100)
            : 0

        return {
            totalClicks,
            totalSales,
            totalEarnings,
            conversionRate,
            earningsPerClick,
            clicksPerSale,
            activationRate,
            successfulReferralsCount,
            totalProducts: referrals.length
        }
    }, [referrals, referralStats])

    // Sugerencias inteligentes de cuál producto volver a recomendar
    const smartSuggestions = useMemo(() => {
        if (!referrals || referrals.length === 0) return []

        const suggestions: Array<{
            referral: any
            badge: string
            badgeColor: string
            reason: string
        }> = []

        const seenIds = new Set<string>()

        // 1. Mayor efectividad: producto con ventas y mejor ratio conversiones/clics
        const candidatesWithSales = referrals
            .filter(r => (r.conversions || 0) > 0)
            .map(r => {
                const clicks = Math.max(r.clicks || 0, r.conversions || 1)
                const rate = (r.conversions || 0) / clicks
                return { referral: r, rate }
            })
            .sort((a, b) => b.rate - a.rate || (b.referral.conversions || 0) - (a.referral.conversions || 0))

        if (candidatesWithSales.length > 0) {
            const top = candidatesWithSales[0]
            seenIds.add(top.referral.id)
            suggestions.push({
                referral: top.referral,
                badge: '🏆 Mayor Efectividad',
                badgeColor: 'bg-amber-50 text-amber-800 border-amber-200',
                reason: `${Math.round(top.rate * 100)}% de conversión · ${top.referral.conversions} venta${top.referral.conversions > 1 ? 's' : ''} con ${top.referral.clicks || top.referral.conversions} clics`
            })
        }

        // 2. Listo para reactivar: producto que generó ventas pasadas pero tiene margen de reimpulso
        const dormants = referrals
            .filter(r => !seenIds.has(r.id) && (r.conversions || 0) > 0)
            .sort((a, b) => {
                const timeA = a.lastSaleAt instanceof Date ? a.lastSaleAt.getTime() : 0
                const timeB = b.lastSaleAt instanceof Date ? b.lastSaleAt.getTime() : 0
                return timeA - timeB
            })

        if (dormants.length > 0) {
            const dormant = dormants[0]
            seenIds.add(dormant.id)
            suggestions.push({
                referral: dormant,
                badge: '⚡ Listo para reactivar',
                badgeColor: 'bg-emerald-50 text-emerald-800 border-emerald-200',
                reason: `Ya demostró que vende (${dormant.conversions} venta${dormant.conversions > 1 ? 's' : ''}). Vuelve a compartirlo en tus estados o grupos.`
            })
        }

        // 3. A punto de convertir: tiene clics e interés (>= 2) pero todavía 0 ventas
        const nearConversion = referrals
            .filter(r => !seenIds.has(r.id) && (!r.conversions || r.conversions === 0) && (r.clicks || 0) >= 2)
            .sort((a, b) => (b.clicks || 0) - (a.clicks || 0))

        if (nearConversion.length > 0) {
            const near = nearConversion[0]
            seenIds.add(near.id)
            suggestions.push({
                referral: near,
                badge: '🎯 A punto de convertir',
                badgeColor: 'bg-blue-50 text-blue-800 border-blue-200',
                reason: `${near.clicks} clics acumulados con interés activo. Compártelo para cerrar tu primera venta en este producto.`
            })
        }

        // 4. Si aún no tenemos 3 sugerencias, añadir los más populares por clics
        if (suggestions.length < 3) {
            const remaining = referrals
                .filter(r => !seenIds.has(r.id))
                .sort((a, b) => (b.clicks || 0) - (a.clicks || 0))

            for (const rem of remaining) {
                if (suggestions.length >= 3) break
                seenIds.add(rem.id)
                suggestions.push({
                    referral: rem,
                    badge: '✨ Oportunidad recomendada',
                    badgeColor: 'bg-purple-50 text-purple-800 border-purple-200',
                    reason: rem.clicks > 0
                        ? `Tiene ${rem.clicks} clics registrados. Compártelo con amigos para convertir el interés en saldo.`
                        : 'Aún no lo has difundido mucho. Compártelo para empezar a sumar tus primeras ganancias.'
                })
            }
        }

        return suggestions
    }, [referrals])

    return (
        <div className={`fixed inset-0 z-[130] overflow-hidden ${isOpen ? 'pointer-events-auto' : 'pointer-events-none'}`}>
            <div
                className={`absolute inset-0 bg-black/40 backdrop-blur-[2px] transition-opacity duration-500 ${isOpen ? 'opacity-100' : 'opacity-0'}`}
                onClick={onClose}
            />

            <div
                className={`${USER_SIDEBAR_PANEL_BASE_CLASS} ${getUserSidebarPanelStateClass(isOpen)}`}
            >
                <div className="h-full flex flex-col overflow-y-auto scrollbar-hide bg-white">
                    <div className="sticky top-0 bg-white z-50 border-b border-gray-100">
                        <div className="px-6 pt-6 pb-4">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-4 min-w-0">
                                    <button
                                        onClick={onClose}
                                        className="w-10 h-10 flex items-center justify-center text-gray-500 hover:text-gray-900 hover:bg-gray-50 rounded-xl transition-all"
                                        title="Volver"
                                    >
                                        <ArrowLeft size={20} />
                                    </button>
                                    <div className="min-w-0">
                                        <h2 className="text-xl font-black text-gray-900 tracking-tight leading-tight">Recomendaciones</h2>
                                        <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mt-1">
                                            {referrals.length > 0 ? `${referrals.length} productos` : 'Sin recomendaciones'}
                                        </p>
                                    </div>
                                </div>
                                <div className="flex items-center gap-1">
                                    {onRefresh && (
                                        <button
                                            onClick={onRefresh}
                                            disabled={isRefreshing || loading}
                                            className="w-10 h-10 flex items-center justify-center text-gray-400 hover:text-gray-900 hover:bg-gray-50 rounded-xl transition-all disabled:opacity-50"
                                            title="Actualizar datos"
                                        >
                                            <RotateCw size={18} className={isRefreshing ? 'animate-spin text-emerald-600' : ''} />
                                        </button>
                                    )}
                                    <button
                                        onClick={onClose}
                                        className="w-10 h-10 flex items-center justify-center text-gray-500 hover:text-gray-900 transition-colors"
                                        title="Cerrar"
                                    >
                                        <X size={20} />
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div className="flex-1 px-6 py-6 space-y-4 overflow-y-auto">
                        {/* Resumen de billetera */}
                        <div className="bg-gradient-to-r from-gray-900 to-gray-800 rounded-2xl p-4 text-white shadow-lg">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 bg-white/10 rounded-xl flex items-center justify-center">
                                        <Wallet size={20} />
                                    </div>
                                    <div>
                                        <p className="text-gray-300 text-[10px] font-black uppercase tracking-widest leading-none mb-1">Disponible</p>
                                        <p className="text-white font-black text-2xl leading-tight">
                                            ${(walletBalance.referralCredits + walletBalance.manualBalance).toFixed(2)}
                                        </p>
                                    </div>
                                </div>
                                <div className="text-right">
                                    <p className="text-[10px] font-black text-white/50 uppercase tracking-widest">Ventas</p>
                                    <p className="text-xl font-black text-white">{referralStats.totalSales}</p>
                                </div>
                            </div>
                            <div className="mt-4 grid grid-cols-2 gap-2">
                                <div className="bg-white/5 rounded-xl px-3 py-2 border border-white/5">
                                    <p className="text-[10px] font-bold text-gray-300 uppercase tracking-widest">Recomendaciones</p>
                                    <p className="text-sm font-black text-white">${walletBalance.referralCredits.toFixed(2)}</p>
                                </div>
                                <div className="bg-white/5 rounded-xl px-3 py-2 border border-white/5">
                                    <p className="text-[10px] font-bold text-gray-300 uppercase tracking-widest">Clics</p>
                                    <p className="text-sm font-black text-white">{referralStats.totalClicks}</p>
                                </div>
                            </div>
                        </div>

                        {/* Pestañas de navegación de recomendaciones: "Cuál volver a recomendar" AL INICIO */}
                        {referrals.length > 0 && (
                            <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide py-1">
                                <button
                                    type="button"
                                    onClick={() => setFilter('suggestions')}
                                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-black transition-all flex-shrink-0 ${
                                        filter === 'suggestions'
                                            ? 'bg-amber-500 text-white shadow-sm ring-2 ring-amber-500/20'
                                            : 'bg-amber-50 text-amber-800 hover:bg-amber-100'
                                    }`}
                                >
                                    <Target size={13} className={filter === 'suggestions' ? 'text-white' : 'text-amber-600'} />
                                    <span>Cuál volver a recomendar</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setFilter('sales')}
                                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-black transition-all flex-shrink-0 ${
                                        filter === 'sales'
                                            ? 'bg-emerald-600 text-white shadow-sm ring-2 ring-emerald-600/20'
                                            : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                    }`}
                                >
                                    <Flame size={13} className={filter === 'sales' ? 'text-white' : 'text-emerald-600'} />
                                    <span>Con ventas ({referralsWithSales.length})</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setFilter('all')}
                                    className={`px-3 py-1.5 rounded-full text-xs font-black transition-all flex-shrink-0 ${
                                        filter === 'all'
                                            ? 'bg-gray-900 text-white shadow-sm'
                                            : 'bg-gray-100 text-gray-600 hover:text-gray-900'
                                    }`}
                                >
                                    Todos ({referrals.length})
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setFilter('analytics')}
                                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-black transition-all flex-shrink-0 ${
                                        filter === 'analytics'
                                            ? 'bg-indigo-600 text-white shadow-sm ring-2 ring-indigo-600/20'
                                            : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                                    }`}
                                >
                                    <BarChart2 size={13} className={filter === 'analytics' ? 'text-white' : 'text-indigo-600'} />
                                    <span>Rendimiento</span>
                                </button>
                            </div>
                        )}

                        {loading && referrals.length === 0 ? (
                            /* Skeleton loader de alta estética para evitar saltos visuales */
                            <div className="space-y-3 pt-2">
                                {[1, 2, 3].map((idx) => (
                                    <div key={idx} className="bg-white rounded-xl border border-gray-100 p-4 animate-pulse">
                                        <div className="flex items-center gap-3">
                                            <div className="w-12 h-12 rounded-xl bg-gray-200 flex-shrink-0" />
                                            <div className="flex-1 space-y-2">
                                                <div className="h-4 bg-gray-200 rounded-md w-3/4" />
                                                <div className="h-3 bg-gray-100 rounded-md w-1/3" />
                                            </div>
                                            <div className="w-10 h-8 bg-gray-100 rounded-lg flex-shrink-0" />
                                        </div>
                                        <div className="mt-3 pt-3 border-t border-gray-100 grid grid-cols-2 gap-2">
                                            <div className="h-10 bg-gray-100 rounded-xl" />
                                            <div className="h-10 bg-emerald-50/50 rounded-xl" />
                                        </div>
                                    </div>
                                ))}
                            </div>
                        ) : referrals.length === 0 ? (
                            <div className="text-center py-12 bg-white rounded-xl border border-dashed border-gray-200">
                                <div className="w-12 h-12 rounded-xl bg-gray-50 text-gray-300 flex items-center justify-center mx-auto mb-4">
                                    <Flame size={20} />
                                </div>
                                <p className="text-xs font-black uppercase tracking-widest text-gray-400">Aún no has recomendado productos</p>
                                <p className="text-[11px] font-medium text-gray-500 mt-2 max-w-[240px] mx-auto leading-relaxed">
                                    Recomienda platos y productos de tus restaurantes favoritos para ganar saldo en cada compra.
                                </p>
                            </div>
                        ) : filter === 'suggestions' ? (
                            /* PESTAÑA PRINCIPAL AL INICIO: CUÁL VOLVER A RECOMENDAR */
                            <div className="space-y-4 pt-1">
                                <div className="flex items-center gap-2">
                                    <Target size={16} className="text-amber-500" />
                                    <div>
                                        <h3 className="text-xs font-black uppercase tracking-wider text-gray-900 leading-tight">
                                            Cuál Volver a Recomendar
                                        </h3>
                                        <p className="text-[10px] font-medium text-gray-500">
                                            Sugerencias automáticas para maximizar tus ganancias
                                        </p>
                                    </div>
                                </div>

                                {smartSuggestions.length === 0 ? (
                                    <div className="text-center py-8 bg-gray-50 rounded-xl border border-dashed border-gray-200">
                                        <p className="text-xs font-bold text-gray-400">Sin datos suficientes para sugerencias</p>
                                        <button
                                            type="button"
                                            onClick={() => setFilter('all')}
                                            className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gray-900 text-white text-xs font-black shadow-sm"
                                        >
                                            Ver todos mis productos ({referrals.length})
                                        </button>
                                    </div>
                                ) : (
                                    <div className="space-y-3">
                                        {smartSuggestions.map((sug, sIdx) => {
                                            const ref = sug.referral
                                            return (
                                                <div
                                                    key={ref.id || sIdx}
                                                    className="bg-white rounded-2xl border border-gray-200 p-4 shadow-sm hover:border-gray-900 transition-all space-y-3"
                                                >
                                                    <div className="flex items-center justify-between gap-2">
                                                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${sug.badgeColor}`}>
                                                            {sug.badge}
                                                        </span>
                                                        <span className="text-[10px] font-bold text-gray-400 uppercase">
                                                            {ref.conversions || 0} ventas · {ref.clicks || 0} clics
                                                        </span>
                                                    </div>

                                                    <div className="flex items-center gap-3">
                                                        <div className="w-12 h-12 rounded-xl overflow-hidden bg-gray-50 border border-gray-100 flex-shrink-0">
                                                            {ref.productImage ? (
                                                                <img
                                                                    src={ref.productImage}
                                                                    alt={ref.productName || 'Producto'}
                                                                    className="w-full h-full object-cover"
                                                                />
                                                            ) : (
                                                                <div className="w-full h-full flex items-center justify-center text-orange-500 bg-orange-50">
                                                                    <Flame size={18} />
                                                                </div>
                                                            )}
                                                        </div>
                                                        <div className="flex-1 min-w-0">
                                                            <p className="text-sm font-black text-gray-900 tracking-tight leading-tight truncate">
                                                                {ref.productName || 'Producto recomendado'}
                                                            </p>
                                                            <p className="text-[11px] font-medium text-gray-500 mt-1 leading-relaxed">
                                                                {sug.reason}
                                                            </p>
                                                        </div>
                                                    </div>

                                                    <div className="pt-2.5 border-t border-gray-100 flex items-center justify-between">
                                                        <span className="text-[11px] font-black text-emerald-700">
                                                            +${((ref.conversions || 0) * 0.25).toFixed(2)} ganado
                                                        </span>
                                                        <button
                                                            type="button"
                                                            onClick={() => onReferralClick(ref)}
                                                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-gray-900 hover:bg-black text-white text-xs font-black tracking-tight transition-all shadow-sm active:scale-95"
                                                        >
                                                            <Share2 size={13} />
                                                            <span>Volver a recomendar</span>
                                                        </button>
                                                    </div>
                                                </div>
                                            )
                                        })}
                                    </div>
                                )}
                            </div>
                        ) : filter === 'analytics' ? (
                            /* VISTA DE RENDIMIENTO */
                            <div className="space-y-4 pt-1">
                                <div className="flex items-center gap-2">
                                    <BarChart2 size={16} className="text-indigo-600" />
                                    <div>
                                        <h3 className="text-xs font-black uppercase tracking-wider text-gray-900 leading-tight">
                                            Estadísticas de Rendimiento
                                        </h3>
                                        <p className="text-[10px] font-medium text-gray-500">Métricas clave de efectividad de tus recomendaciones</p>
                                    </div>
                                </div>

                                <div className="grid grid-cols-2 gap-2.5">
                                    {/* Tasa de conversión */}
                                    <div className="bg-gray-50 border border-gray-100 rounded-2xl p-3.5">
                                        <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Tasa de Conversión</p>
                                        <div className="flex items-baseline gap-1.5 mt-1">
                                            <span className="text-xl font-black text-gray-900">
                                                {performanceMetrics.conversionRate}%
                                            </span>
                                            <span className={`text-[9px] font-black uppercase px-1.5 py-0.5 rounded-full ${
                                                performanceMetrics.conversionRate >= 10
                                                    ? 'bg-emerald-100 text-emerald-800'
                                                    : performanceMetrics.conversionRate > 0
                                                    ? 'bg-blue-100 text-blue-800'
                                                    : 'bg-gray-200 text-gray-600'
                                            }`}>
                                                {performanceMetrics.conversionRate >= 10
                                                    ? 'Alta'
                                                    : performanceMetrics.conversionRate > 0
                                                    ? 'Activa'
                                                    : 'Inicial'}
                                            </span>
                                        </div>
                                        <p className="text-[10px] font-medium text-gray-500 mt-1">
                                            {performanceMetrics.totalSales} ventas de {performanceMetrics.totalClicks} clics
                                        </p>
                                    </div>

                                    {/* Ganancia por Clic */}
                                    <div className="bg-gray-50 border border-gray-100 rounded-2xl p-3.5">
                                        <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Ganancia por Clic</p>
                                        <div className="flex items-baseline gap-1 mt-1">
                                            <span className="text-xl font-black text-emerald-700">
                                                ${performanceMetrics.earningsPerClick}
                                            </span>
                                        </div>
                                        <p className="text-[10px] font-medium text-gray-500 mt-1">
                                            Retorno medio por cada interacción
                                        </p>
                                    </div>

                                    {/* Ritmo de Venta */}
                                    <div className="bg-gray-50 border border-gray-100 rounded-2xl p-3.5">
                                        <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Ritmo de Ventas</p>
                                        <div className="flex items-baseline gap-1 mt-1">
                                            <span className="text-lg font-black text-gray-900">
                                                {performanceMetrics.clicksPerSale ? `~${performanceMetrics.clicksPerSale} clics` : 'Sin ventas aún'}
                                            </span>
                                        </div>
                                        <p className="text-[10px] font-medium text-gray-500 mt-1">
                                            {performanceMetrics.clicksPerSale ? 'Promedio necesario por venta' : 'Comparte tus links para medir'}
                                        </p>
                                    </div>

                                    {/* Catálogo Activo */}
                                    <div className="bg-gray-50 border border-gray-100 rounded-2xl p-3.5">
                                        <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Catálogo Ganador</p>
                                        <div className="flex items-baseline gap-1 mt-1">
                                            <span className="text-lg font-black text-gray-900">
                                                {performanceMetrics.activationRate}%
                                            </span>
                                            <span className="text-[10px] text-gray-400 font-bold">
                                                ({performanceMetrics.successfulReferralsCount}/{performanceMetrics.totalProducts})
                                            </span>
                                        </div>
                                        <p className="text-[10px] font-medium text-gray-500 mt-1">
                                            Recomendaciones que ya vendieron
                                        </p>
                                    </div>
                                </div>
                            </div>
                        ) : filter === 'sales' && displayedReferrals.length === 0 ? (
                            <div className="text-center py-10 bg-gray-50/60 rounded-xl border border-dashed border-gray-200 p-6">
                                <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto mb-3">
                                    <Sparkles size={18} />
                                </div>
                                <p className="text-xs font-black text-gray-900 tracking-tight">Sin ventas aún en tus recomendaciones</p>
                                <p className="text-[11px] font-medium text-gray-500 mt-1 max-w-[250px] mx-auto leading-relaxed">
                                    Comparte tus enlaces por WhatsApp o redes sociales para empezar a generar tus primeras ventas.
                                </p>
                                <button
                                    type="button"
                                    onClick={() => setFilter('all')}
                                    className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gray-900 text-white text-xs font-black hover:bg-gray-800 transition-all shadow-sm"
                                >
                                    <span>Ver todos mis productos ({referrals.length})</span>
                                </button>
                            </div>
                        ) : (
                            <div className="space-y-3">
                                <div className="flex items-center justify-between">
                                    <p className="text-xs font-medium uppercase tracking-wider text-gray-400">
                                        {filter === 'sales' ? 'Productos con ventas generadas' : 'Tus recomendaciones'}
                                    </p>
                                    {isRefreshing && (
                                        <span className="text-[10px] font-bold text-emerald-600 animate-pulse">
                                            Actualizando...
                                        </span>
                                    )}
                                </div>

                                {displayedReferrals.map((referral) => {
                                    const hasSales = Boolean(referral.hasSales || (referral.conversions || 0) > 0)
                                    const recentSaleDateText = referral.lastSaleAt ? formatRelativeTime(referral.lastSaleAt) : null

                                    return (
                                        <button
                                            key={referral.id}
                                            type="button"
                                            onClick={() => onReferralClick(referral)}
                                            className={`w-full text-left bg-white rounded-xl border p-4 transition-all hover:shadow-sm ${
                                                hasSales
                                                    ? 'border-emerald-200/80 hover:border-emerald-500 hover:ring-1 hover:ring-emerald-400/30'
                                                    : 'border-gray-200 hover:border-gray-900'
                                            }`}
                                        >
                                            {/* Insignia de venta reciente */}
                                            {hasSales && (
                                                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-black uppercase tracking-wider mb-2.5 shadow-[0_1px_2px_rgba(16,185,129,0.06)]">
                                                    <Flame size={12} className="text-emerald-600 fill-emerald-500" />
                                                    <span>
                                                        {recentSaleDateText
                                                            ? `Venta reciente · ${recentSaleDateText}`
                                                            : `${referral.conversions} venta${(referral.conversions || 0) > 1 ? 's' : ''} generada${(referral.conversions || 0) > 1 ? 's' : ''}`}
                                                    </span>
                                                </div>
                                            )}

                                            <div className="flex items-center gap-3">
                                                <div className="w-12 h-12 rounded-xl overflow-hidden bg-gray-50 border border-gray-100 flex-shrink-0">
                                                    {referral.productImage ? (
                                                        <img
                                                            src={referral.productImage}
                                                            alt={referral.productName || 'Producto'}
                                                            className="w-full h-full object-cover"
                                                            onError={(e) => {
                                                                e.currentTarget.style.display = 'none'
                                                                const p = e.currentTarget.parentElement
                                                                if (p) {
                                                                    p.classList.add('flex', 'items-center', 'justify-center', 'text-orange-500', 'bg-orange-50')
                                                                    p.innerHTML = '<span class="text-xs">🔥</span>'
                                                                }
                                                            }}
                                                        />
                                                    ) : (
                                                        <div className="w-full h-full flex items-center justify-center text-orange-500 bg-orange-50">
                                                            <Flame size={18} />
                                                        </div>
                                                    )}
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <p className="text-sm font-black text-gray-900 tracking-tight leading-tight truncate">
                                                        {referral.productName || 'Producto recomendado'}
                                                    </p>
                                                    <p className="text-[10px] font-medium text-gray-500 mt-1">
                                                        Recomendado: {formatDate(referral.createdAt)}
                                                    </p>
                                                </div>
                                                <div className="text-right flex-shrink-0">
                                                    <p className={`text-base font-black tracking-tight leading-none ${hasSales ? 'text-emerald-700' : 'text-gray-900'}`}>
                                                        {referral.conversions || 0}
                                                    </p>
                                                    <p className="text-[9px] font-bold text-gray-400 uppercase mt-0.5">ventas</p>
                                                </div>
                                            </div>

                                            <div className="mt-3 pt-3 border-t border-gray-100 grid grid-cols-2 gap-2">
                                                <div className="bg-gray-50 rounded-xl px-3 py-2">
                                                    <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Clics</p>
                                                    <p className="text-sm font-black text-gray-900">{referral.clicks || 0}</p>
                                                </div>
                                                <div className="bg-emerald-50 rounded-xl px-3 py-2">
                                                    <p className="text-[10px] font-black text-emerald-600 uppercase tracking-widest">Ganado</p>
                                                    <p className="text-sm font-black text-emerald-700">${((referral.conversions || 0) * 0.25).toFixed(2)}</p>
                                                </div>
                                            </div>
                                        </button>
                                    )
                                })}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    )
}

function ClientFavoritesSidebar({
    isOpen,
    onClose,
    favorites,
    loading,
    onOpenBusiness,
    onRemoveFavorite
}: {
    isOpen: boolean
    onClose: () => void
    favorites: any[]
    loading: boolean
    onOpenBusiness: (business: any) => void
    onRemoveFavorite: (businessId: string) => void
}) {
    return (
        <div className={`fixed inset-0 z-[130] overflow-hidden ${isOpen ? 'pointer-events-auto' : 'pointer-events-none'}`}>
            <div
                className={`absolute inset-0 bg-black/40 backdrop-blur-[2px] transition-opacity duration-500 ${isOpen ? 'opacity-100' : 'opacity-0'}`}
                onClick={onClose}
            />

            <div
                className={`${USER_SIDEBAR_PANEL_BASE_CLASS} ${getUserSidebarPanelStateClass(isOpen)}`}
            >
                <div className="h-full flex flex-col overflow-y-auto scrollbar-hide bg-white">
                    <div className="sticky top-0 bg-white z-50 border-b border-gray-100">
                        <div className="px-6 pt-6 pb-4">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-4 min-w-0">
                                    <button
                                        onClick={onClose}
                                        className="w-10 h-10 flex items-center justify-center text-gray-500 hover:text-gray-900 hover:bg-gray-50 rounded-xl transition-all"
                                        title="Volver"
                                    >
                                        <ArrowLeft size={20} />
                                    </button>
                                    <div className="min-w-0">
                                        <h2 className="text-xl font-semibold text-gray-900 leading-tight">Favoritos</h2>
                                        <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mt-1">
                                            {favorites.length > 0 ? `${favorites.length} guardados` : 'Sin favoritos'}
                                        </p>
                                    </div>
                                </div>
                                <button
                                    onClick={onClose}
                                    className="w-10 h-10 flex items-center justify-center text-gray-500 hover:text-gray-900 transition-colors"
                                    title="Cerrar"
                                >
                                    <X size={20} />
                                </button>
                            </div>
                        </div>
                    </div>

                    <div className="flex-1 overflow-y-auto px-6 py-6 space-y-3">
                        {loading ? (
                            <div className="bg-white rounded-xl border border-gray-200 p-4 text-xs font-bold text-gray-400">
                                Cargando...
                            </div>
                        ) : favorites.length === 0 ? (
                            <div className="text-center py-12 bg-white rounded-xl border border-dashed border-gray-200">
                                <div className="w-12 h-12 rounded-xl bg-gray-50 text-gray-300 flex items-center justify-center mx-auto mb-4">
                                    <Heart size={20} />
                                </div>
                                <p className="text-xs font-black uppercase tracking-widest text-gray-400">Aun no tienes favoritos</p>
                            </div>
                        ) : (
                            favorites.map((business) => (
                                <div
                                    key={business.id}
                                    className="w-full text-left bg-white rounded-xl border border-gray-200 p-4 hover:border-gray-900 hover:shadow-sm transition-all group"
                                >
                                    <div className="flex items-center gap-3">
                                        <button
                                            type="button"
                                            onClick={() => onOpenBusiness(business)}
                                            className="flex items-center gap-3 flex-1 min-w-0 text-left"
                                        >
                                            <div className="w-12 h-12 rounded-xl overflow-hidden bg-gray-50 border border-gray-100 flex-shrink-0">
                                                {business.image ? (
                                                    <img src={business.image} alt={business.name || 'Negocio'} className="w-full h-full object-cover" />
                                                ) : (
                                                    <div className="w-full h-full flex items-center justify-center text-gray-300">
                                                        <Store size={18} />
                                                    </div>
                                                )}
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <p className="text-sm font-black text-gray-900 truncate">{business.name || 'Negocio favorito'}</p>
                                                <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mt-1 truncate">
                                                    {business.categories?.[0] || business.type || 'Favorito'}
                                                </p>
                                            </div>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => onRemoveFavorite(business.id)}
                                            className="w-9 h-9 rounded-lg bg-red-50 text-[#aa1918] flex items-center justify-center hover:bg-[#aa1918] hover:text-white transition-all flex-shrink-0"
                                            title="Quitar favorito"
                                        >
                                            <Heart size={16} fill="currentColor" />
                                        </button>
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                </div>
            </div>
        </div>
    )
}

function ClientPersonalInfoSidebar({
    isOpen,
    onClose,
    user,
    saving,
    message,
    onSave
}: {
    isOpen: boolean
    onClose: () => void
    user: any
    saving: boolean
    message: { type: 'success' | 'error'; text: string } | null
    onSave: (data: { nombres: string; celular: string; email: string }) => Promise<void>
}) {
    const [isEditing, setIsEditing] = useState(false)
    const [formData, setFormData] = useState({ nombres: '', celular: '', email: '' })

    useEffect(() => {
        if (!user) return
        setFormData({
            nombres: user.nombres || '',
            celular: user.celular || '',
            email: user.email || ''
        })
        setIsEditing(false)
    }, [user, isOpen])

    const handleSave = async () => {
        await onSave(formData)
        setIsEditing(false)
    }

    return (
        <div className={`fixed inset-0 z-[130] overflow-hidden ${isOpen ? 'pointer-events-auto' : 'pointer-events-none'}`}>
            <div
                className={`absolute inset-0 bg-black/40 backdrop-blur-[2px] transition-opacity duration-500 ${isOpen ? 'opacity-100' : 'opacity-0'}`}
                onClick={onClose}
            />

            <div
                className={`${USER_SIDEBAR_PANEL_BASE_CLASS} ${getUserSidebarPanelStateClass(isOpen)}`}
            >
                <div className="h-full flex flex-col overflow-y-auto scrollbar-hide bg-white">
                    <div className="sticky top-0 bg-white z-50 border-b border-gray-100">
                        <div className="px-6 pt-6 pb-4">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-4 min-w-0">
                                    <button
                                        onClick={onClose}
                                        className="w-10 h-10 flex items-center justify-center text-gray-500 hover:text-gray-900 hover:bg-gray-50 rounded-xl transition-all"
                                        title="Volver"
                                    >
                                        <ArrowLeft size={20} />
                                    </button>
                                    <div className="min-w-0">
                                        <h2 className="text-xl font-semibold text-gray-900 leading-tight">Información personal</h2>
                                        <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mt-1">
                                            Datos de tu cuenta
                                        </p>
                                    </div>
                                </div>
                                <button
                                    onClick={onClose}
                                    className="w-10 h-10 flex items-center justify-center text-gray-500 hover:text-gray-900 transition-colors"
                                    title="Cerrar"
                                >
                                    <X size={20} />
                                </button>
                            </div>
                        </div>
                    </div>

                    <div className="flex-1 overflow-y-auto px-6 py-6 space-y-4">
                        <div className="bg-white rounded-xl border border-gray-200 p-4">
                            <div className="flex items-center gap-3">
                                <div className="w-12 h-12 rounded-xl bg-gray-50 text-gray-500 flex items-center justify-center overflow-hidden">
                                    {user?.photoURL ? (
                                        <img src={user.photoURL} alt={user.nombres || 'Usuario'} className="w-full h-full object-cover" />
                                    ) : (
                                        <User size={20} />
                                    )}
                                </div>
                                <div className="min-w-0">
                                    <p className="text-sm font-black text-gray-900 truncate">{user?.nombres || 'Cliente'}</p>
                                    <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mt-1 truncate">
                                        {user?.celular || 'Sin celular'}
                                    </p>
                                </div>
                            </div>
                        </div>

                        {message && (
                            <div className={`rounded-xl px-4 py-3 text-xs font-bold ${message.type === 'success' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
                                {message.text}
                            </div>
                        )}

                        <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-4">
                            <div>
                                <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2">Nombre completo</label>
                                {isEditing ? (
                                    <input
                                        type="text"
                                        value={formData.nombres}
                                        onChange={(e) => setFormData(prev => ({ ...prev, nombres: e.target.value }))}
                                        className="w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl text-sm font-bold focus:border-gray-900 transition-all outline-none"
                                    />
                                ) : (
                                    <p className="text-sm font-bold text-gray-900 py-2 border-b border-gray-100">{user?.nombres || 'No registrado'}</p>
                                )}
                            </div>

                            <div>
                                <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2">Celular</label>
                                {isEditing ? (
                                    <input
                                        type="tel"
                                        value={formData.celular}
                                        onChange={(e) => setFormData(prev => ({ ...prev, celular: e.target.value }))}
                                        maxLength={10}
                                        className="w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl text-sm font-bold focus:border-gray-900 transition-all outline-none"
                                    />
                                ) : (
                                    <p className="text-sm font-bold text-gray-900 py-2 border-b border-gray-100">{user?.celular || 'No registrado'}</p>
                                )}
                            </div>

                            <div>
                                <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2">Correo electrónico</label>
                                {isEditing ? (
                                    <input
                                        type="email"
                                        value={formData.email}
                                        onChange={(e) => setFormData(prev => ({ ...prev, email: e.target.value }))}
                                        placeholder="Opcional"
                                        className="w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl text-sm font-bold focus:border-gray-900 transition-all outline-none"
                                    />
                                ) : (
                                    <p className="text-sm font-bold text-gray-900 py-2 border-b border-gray-100">{user?.email || 'No registrado'}</p>
                                )}
                            </div>
                        </div>

                        <div className="flex gap-3">
                            {isEditing ? (
                                <>
                                    <button
                                        onClick={() => {
                                            setIsEditing(false)
                                            setFormData({
                                                nombres: user?.nombres || '',
                                                celular: user?.celular || '',
                                                email: user?.email || ''
                                            })
                                        }}
                                        className="flex-1 py-3 bg-gray-50 text-gray-700 rounded-xl font-bold hover:bg-gray-100 transition-all"
                                    >
                                        Cancelar
                                    </button>
                                    <button
                                        onClick={handleSave}
                                        disabled={saving}
                                        className="flex-1 py-3 bg-gray-900 text-white rounded-xl font-bold hover:bg-gray-800 transition-all disabled:opacity-60"
                                    >
                                        {saving ? 'Guardando...' : 'Guardar'}
                                    </button>
                                </>
                            ) : (
                                <button
                                    onClick={() => setIsEditing(true)}
                                    className="w-full py-3 bg-gray-900 text-white rounded-xl font-bold hover:bg-gray-800 transition-all"
                                >
                                    Editar información
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    )
}

function ClientCouponsSidebar({
    isOpen,
    onClose,
    cards,
    loading,
    formatDate
}: {
    isOpen: boolean
    onClose: () => void
    cards: any[]
    loading: boolean
    formatDate: (value: any) => string
}) {
    const totalScanned = cards.reduce((sum, card) => sum + (card.scannedCount || 0), 0)
    const availableCount = cards.reduce((sum, card) => sum + card.scannedQRs.filter((qr: any) => qr.status === 'available').length, 0)
    const inCartCount = cards.reduce((sum, card) => sum + card.scannedQRs.filter((qr: any) => qr.status === 'in_cart').length, 0)
    const redeemedCount = cards.reduce((sum, card) => sum + card.scannedQRs.filter((qr: any) => qr.status === 'redeemed').length, 0)

    const statusLabel = (status: string) => {
        if (status === 'in_cart') return 'En canje'
        if (status === 'redeemed') return 'Canjeado'
        return 'Disponible'
    }

    const statusClass = (status: string) => {
        if (status === 'in_cart') return 'bg-orange-50 text-orange-600'
        if (status === 'redeemed') return 'bg-gray-100 text-gray-400'
        return 'bg-emerald-50 text-emerald-700'
    }

    return (
        <div className={`fixed inset-0 z-[130] overflow-hidden ${isOpen ? 'pointer-events-auto' : 'pointer-events-none'}`}>
            <div
                className={`absolute inset-0 bg-black/40 backdrop-blur-[2px] transition-opacity duration-500 ${isOpen ? 'opacity-100' : 'opacity-0'}`}
                onClick={onClose}
            />

            <div
                className={`${USER_SIDEBAR_PANEL_BASE_CLASS} ${getUserSidebarPanelStateClass(isOpen)}`}
            >
                <div className="h-full flex flex-col overflow-y-auto scrollbar-hide bg-white">
                    <div className="sticky top-0 bg-white z-50 border-b border-gray-100">
                        <div className="px-6 pt-6 pb-4">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-4 min-w-0">
                                    <button
                                        onClick={onClose}
                                        className="w-10 h-10 flex items-center justify-center text-gray-500 hover:text-gray-900 hover:bg-gray-50 rounded-xl transition-all"
                                        title="Volver"
                                    >
                                        <ArrowLeft size={20} />
                                    </button>
                                    <div className="min-w-0">
                                        <h2 className="text-xl font-semibold text-gray-900 leading-tight">Cupones</h2>
                                        <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mt-1">
                                            {cards.length > 0 ? `${cards.length} negocios` : 'Sin cupones'}
                                        </p>
                                    </div>
                                </div>
                                <button
                                    onClick={onClose}
                                    className="w-10 h-10 flex items-center justify-center text-gray-500 hover:text-gray-900 transition-colors"
                                    title="Cerrar"
                                >
                                    <X size={20} />
                                </button>
                            </div>
                        </div>
                    </div>

                    <div className="flex-1 overflow-y-auto px-6 py-6 space-y-4">
                        {loading ? (
                            <div className="bg-white rounded-xl border border-gray-200 p-4 text-xs font-bold text-gray-400">
                                Cargando...
                            </div>
                        ) : cards.length === 0 ? (
                            <div className="text-center py-12 bg-white rounded-xl border border-dashed border-gray-200">
                                <div className="w-12 h-12 rounded-xl bg-gray-50 text-gray-300 flex items-center justify-center mx-auto mb-4">
                                    <Ticket size={20} />
                                </div>
                                <p className="text-xs font-black uppercase tracking-widest text-gray-400">Aun no tienes cupones escaneados</p>
                            </div>
                        ) : (
                            <>
                                <div className="bg-gray-900 rounded-2xl p-4 text-white">
                                    <div className="flex items-center justify-between gap-3">
                                        <div>
                                            <p className="text-[10px] font-black uppercase tracking-widest text-white/50">Tarjetas escaneadas</p>
                                            <p className="text-3xl font-black leading-tight mt-1">{totalScanned}</p>
                                        </div>
                                        <div className="w-11 h-11 rounded-xl bg-white/10 flex items-center justify-center">
                                            <Ticket size={20} />
                                        </div>
                                    </div>
                                    <div className="mt-4 grid grid-cols-3 gap-2">
                                        <div className="bg-white/10 rounded-xl px-3 py-2">
                                            <p className="text-[9px] font-black uppercase tracking-widest text-white/50">Disponibles</p>
                                            <p className="text-sm font-black">{availableCount}</p>
                                        </div>
                                        <div className="bg-white/10 rounded-xl px-3 py-2">
                                            <p className="text-[9px] font-black uppercase tracking-widest text-white/50">En canje</p>
                                            <p className="text-sm font-black">{inCartCount}</p>
                                        </div>
                                        <div className="bg-white/10 rounded-xl px-3 py-2">
                                            <p className="text-[9px] font-black uppercase tracking-widest text-white/50">Canjeados</p>
                                            <p className="text-sm font-black">{redeemedCount}</p>
                                        </div>
                                    </div>
                                </div>

                                <div className="space-y-3">
                                    {cards.map((card) => (
                                        <div key={card.businessId} className="bg-white rounded-xl border border-gray-200 p-4 hover:border-gray-900 transition-all">
                                            <div className="flex items-center gap-3">
                                                <div className="w-12 h-12 rounded-full bg-gray-50 border border-gray-100 overflow-hidden flex-shrink-0">
                                                    <img
                                                        src={card.businessImage || '/placeholder.png'}
                                                        alt={card.businessName}
                                                        className="w-full h-full object-cover"
                                                        onError={(e: any) => { e.currentTarget.src = 'https://via.placeholder.com/150' }}
                                                    />
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <h3 className="font-black text-gray-900 text-sm truncate">{card.businessName}</h3>
                                                    <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mt-1">
                                                        {card.scannedCount}/{card.totalCards || card.scannedCount} tarjetas
                                                    </p>
                                                </div>
                                                <div className="text-right flex-shrink-0">
                                                    <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Visita</p>
                                                    <p className="text-xs font-bold text-gray-900">{formatDate(card.lastScanned) || 'Nunca'}</p>
                                                </div>
                                            </div>

                                            {card.totalCards > 0 && (
                                                <div className="mt-3 h-2 bg-gray-100 rounded-full overflow-hidden">
                                                    <div
                                                        className="h-full bg-[#aa1918] rounded-full"
                                                        style={{ width: `${Math.min(100, (card.scannedCount / card.totalCards) * 100)}%` }}
                                                    />
                                                </div>
                                            )}

                                            {card.scannedQRs.length > 0 && (
                                                <div className="mt-4 pt-4 border-t border-gray-100 space-y-2">
                                                    {card.scannedQRs.map((qr: any) => (
                                                        <div key={qr.id} className="flex items-center gap-3 bg-gray-50 rounded-xl p-2">
                                                            <div className="w-10 h-10 rounded-lg overflow-hidden bg-white flex-shrink-0">
                                                                <img
                                                                    src={qr.image || card.businessImage || '/placeholder.png'}
                                                                    alt={qr.name}
                                                                    className="w-full h-full object-cover"
                                                                    onError={(e: any) => { e.currentTarget.src = 'https://via.placeholder.com/150' }}
                                                                />
                                                            </div>
                                                            <div className="flex-1 min-w-0">
                                                                <p className="text-xs font-black text-gray-900 truncate">{qr.name}</p>
                                                                <p className="text-[10px] text-emerald-600 font-bold truncate">{qr.prize || 'Sin premio especificado'}</p>
                                                            </div>
                                                            <span className={`px-2 py-1 rounded-lg text-[9px] font-black uppercase tracking-wider flex-shrink-0 ${statusClass(qr.status)}`}>
                                                                {statusLabel(qr.status)}
                                                            </span>
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            </>
                        )}
                    </div>
                </div>
            </div>
        </div>
    )
}

export default function UserSidebar({ isOpen, onClose, onLogin }: UserSidebarProps) {
    const { user, logout, login } = useAuth()
    const router = useRouter()

    // Authentication states
    const [customerData, setCustomerData] = useState({ name: '', phone: '' })
    const [clientFound, setClientFound] = useState<any>(null)
    const [clientSearching, setClientSearching] = useState(false)
    const [showNameField, setShowNameField] = useState(false)
    const [phoneConfirmation, setPhoneConfirmation] = useState('')
    const [whatsappNotFound, setWhatsappNotFound] = useState(false)
    const [showConfirmModal, setShowConfirmModal] = useState(false)
    const [pendingClient, setPendingClient] = useState<any>(null)
    const [confirmingLogin, setConfirmingLogin] = useState(false)
    const [loginPinLoading, setLoginPinLoading] = useState(false)
    const [phoneError, setPhoneError] = useState('')
    const [nameError, setNameError] = useState('')
    const [registerLoading, setRegisterLoading] = useState(false)
    const [showAuthForm, setShowAuthForm] = useState(false)
    const phoneInputRef = useRef<HTMLInputElement>(null)
    const nameInputRef = useRef<HTMLInputElement>(null)
    const phoneConfirmInputRef = useRef<HTMLInputElement>(null)
    const [currentLocation, setCurrentLocation] = useState<{ lat: number; lng: number } | null>(null)
    const [savedLocation, setSavedLocation] = useState<{ referencia: string; lat: number; lng: number } | null>(null)

    const [userLocations, setUserLocations] = useState<any[]>([])
    const [activeOrders, setActiveOrders] = useState<any[]>([])
    const [loadingOrders, setLoadingOrders] = useState(false)
    const [updatingOrderId, setUpdatingOrderId] = useState<string | null>(null)

    const handleMarkAsDelivered = async (e: React.MouseEvent, orderId: string) => {
        e.stopPropagation()
        try {
            setUpdatingOrderId(orderId)
            await updateOrderStatus(orderId, 'delivered')
            setActiveOrders(prev => prev.filter(o => o.id !== orderId))
        } catch (err) {
            console.error('Error al marcar como entregado:', err)
        } finally {
            setUpdatingOrderId(null)
        }
    }

    const [orderSidebarOpen, setOrderSidebarOpen] = useState(false)
    const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null)
    const [showHowToEarn, setShowHowToEarn] = useState(false)
    const [showRecommendations, setShowRecommendations] = useState(false)
    const {
        referrals: clientReferrals,
        walletBalance,
        referralStats,
        loading: loadingRecommendations,
        isRefreshing: isRefreshingRecommendations,
        loadRecommendations,
        refreshRecommendations
    } = useClientRecommendations(user)
    const [referralModalOpen, setReferralModalOpen] = useState(false)
    const [selectedReferralProduct, setSelectedReferralProduct] = useState<any>(null)
    const [selectedReferralLink, setSelectedReferralLink] = useState('')
    const [selectedReferralBusinessName, setSelectedReferralBusinessName] = useState('')
    const [showFavorites, setShowFavorites] = useState(false)
    const [favoriteBusinesses, setFavoriteBusinesses] = useState<any[]>([])
    const [loadingFavorites, setLoadingFavorites] = useState(false)
    const [showCoupons, setShowCoupons] = useState(false)
    const [couponCards, setCouponCards] = useState<any[]>([])
    const [loadingCoupons, setLoadingCoupons] = useState(false)
    const [showPersonalInfo, setShowPersonalInfo] = useState(false)
    const [savingPersonalInfo, setSavingPersonalInfo] = useState(false)
    const [personalInfoMessage, setPersonalInfoMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
    const [hasOwnedBusiness, setHasOwnedBusiness] = useState(false)
    const [hasGoogleBusinessSession, setHasGoogleBusinessSession] = useState(false)
    const [businessLogoStack, setBusinessLogoStack] = useState<any[]>([])
    const [ownedBusinessCount, setOwnedBusinessCount] = useState(0)
    const [showNotifications, setShowNotifications] = useState(false)
    const [clientNotifications, setClientNotifications] = useState<any[]>([])
    const [loadingNotifications, setLoadingNotifications] = useState(false)
    const [showReviews, setShowReviews] = useState(false)
    const [clientReviews, setClientReviews] = useState<any[]>([])
    const [loadingReviews, setLoadingReviews] = useState(false)
    const [savingReviewId, setSavingReviewId] = useState<string | null>(null)

    useEffect(() => {
        if (isOpen) {
            document.body.style.overflow = 'hidden'
        } else {
            document.body.style.overflow = ''
            setShowConfirmModal(false)
            setPendingClient(null)
            setConfirmingLogin(false)
            setPhoneError('')
            setNameError('')
            setWhatsappNotFound(false)
            setPhoneConfirmation('')
        }
        return () => {
            document.body.style.overflow = ''
        }
    }, [isOpen])

    // Enfoque suave al abrir el formulario de acceso (evita trabar la animación en móvil)
    useEffect(() => {
        if (!isOpen || user || !showAuthForm || showConfirmModal) return
        const timerId = setTimeout(() => {
            if (showNameField) {
                if (whatsappNotFound) {
                    phoneConfirmInputRef.current?.focus()
                } else {
                    nameInputRef.current?.focus()
                }
            } else {
                phoneInputRef.current?.focus()
            }
        }, showNameField ? 160 : 220)
        return () => clearTimeout(timerId)
    }, [isOpen, user, showAuthForm, showNameField, whatsappNotFound, showConfirmModal])

    // Modal states
    const [isLocationModalOpen, setIsLocationModalOpen] = useState(false)
    const [isAddingNewLocation, setIsAddingNewLocation] = useState(false)


    // Capturar y guardar coordenadas en localStorage al montar (oculto para el usuario)
    useEffect(() => {
        if (typeof window !== 'undefined') {
            // Intentar cargar coordenadas existentes
            const storedCoords = localStorage.getItem('userCoordinates')
            let hasLoaded = false
            if (storedCoords) {
                try {
                    const coords = JSON.parse(storedCoords)
                    setCurrentLocation(coords)
                    hasLoaded = true
                } catch (e) {
                    console.error('Error loading coordinates:', e)
                }
            }

            // Obtener ubicación actual SOLO si no hay guardada
            if (!hasLoaded) {
                if ('geolocation' in navigator) {
                    navigator.geolocation.getCurrentPosition(
                        (position) => {
                            const coords = {
                                lat: position.coords.latitude,
                                lng: position.coords.longitude
                            }
                            setCurrentLocation(coords)
                            // Guardar en localStorage para filtrar tiendas cercanas
                            localStorage.setItem('userCoordinates', JSON.stringify(coords))
                        },
                        (error) => {
                            console.warn('Ubicación no detectada, usando ubicación por defecto:', error)
                            // Si falla y no hay guardada, usar coordenadas por defecto (Quito, Ecuador)
                            // Esto permite que el mapa funcione y el usuario pueda seleccionar manualmente
                            const defaultCoords = {
                                lat: -0.180653,
                                lng: -78.467834
                            }
                            setCurrentLocation(defaultCoords)
                        },
                        {
                            enableHighAccuracy: false, // Desactivado para rapidez
                            timeout: 3000,             // Reducido a 3s para evitar congelamiento prolongado
                            maximumAge: 300000         // Permitir caché de 5 minutos
                        }
                    )
                } else {
                    // Navegador no soporta geo y no hay guardada
                    const defaultCoords = {
                        lat: -0.180653,
                        lng: -78.467834
                    }
                    setCurrentLocation(defaultCoords)
                }
            }
        }
    }, [])

    // Helper para verificar coordenadas válidas
    const isValidLatLong = (latlong?: string | null): boolean => {
        if (!latlong || typeof latlong !== 'string' || latlong.startsWith('pluscode:')) return false
        const parts = latlong.split(',').map(n => parseFloat(n.trim()))
        return parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])
    }

    // Cuando el usuario inicia sesión, cargar sus ubicaciones guardadas
    useEffect(() => {
        if (user?.id) {
            getClientLocations(user.id).then(rawLocs => {
                // Filtrar estrictamente solo ubicaciones con coordenadas válidas para el cliente
                const locs = (rawLocs || []).filter(l => isValidLatLong(l?.latlong))
                setUserLocations(locs)

                // Persistence Logic: Try to restore last selected location
                let foundMatch = false
                const storedCoordsStr = typeof window !== 'undefined' ? localStorage.getItem('userCoordinates') : null
                const savedId = typeof window !== 'undefined' ? localStorage.getItem('userSelectedLocationId') : null

                // 1. Prioridad máxima: Ubicación marcada como favorita
                const favoriteLoc = locs.find(l => l.isFavorite)
                if (favoriteLoc) {
                    handleSelectLocation(favoriteLoc)
                    foundMatch = true
                }

                // 2. Intentar por savedId si es una ubicación válida y no había favorita
                if (!foundMatch && savedId && locs && locs.length > 0) {
                    const idMatch = locs.find(l => l.id === savedId)
                    if (idMatch) {
                        handleSelectLocation(idMatch)
                        foundMatch = true
                    }
                }

                // 3. Intentar coincidencia de coordenadas
                if (!foundMatch && storedCoordsStr && locs && locs.length > 0) {
                    try {
                        const stored = JSON.parse(storedCoordsStr)
                        // Find match with strict tolerance
                        const match = locs.find(l => {
                            const [lat, lng] = l.latlong.split(',').map((n: string) => parseFloat(n.trim()))
                            return Math.abs(lat - stored.lat) < 0.0001 && Math.abs(lng - stored.lng) < 0.0001
                        })

                        if (match) {
                            handleSelectLocation(match)
                            foundMatch = true
                        }
                    } catch (e) {
                        console.error("Error restoring location persistency", e)
                    }
                }

                // 4. Fallback a la primera ubicación válida
                if (!foundMatch && locs && locs.length > 0) {
                    handleSelectLocation(locs[0])
                }
            }).catch(console.error)

            // Cargar datos de recomendaciones y billetera (con caché SWR)
            loadRecommendations()

            const loadNotifications = async () => {
                setLoadingNotifications(true)
                try {
                    const ids = [user.id, user.celular].filter(Boolean) as string[]
                    const notifications = await getClientNotifications(ids)
                    setClientNotifications(notifications)
                } catch (e) {
                    console.error('Error loading client notifications:', e)
                } finally {
                    setLoadingNotifications(false)
                }
            }
            loadNotifications()

            const loadFavorites = async () => {
                setLoadingFavorites(true)
                try {
                    const saved = typeof window !== 'undefined' ? localStorage.getItem(`followedBusinesses_${user.id}`) : null
                    const favoriteIds = saved ? JSON.parse(saved) : []
                    if (!Array.isArray(favoriteIds) || favoriteIds.length === 0) {
                        setFavoriteBusinesses([])
                        return
                    }

                    const businesses = await Promise.all(
                        favoriteIds.map(async (id: string) => {
                            try {
                                return await getBusiness(id)
                            } catch (error) {
                                console.error('Error loading favorite business:', error)
                                return null
                            }
                        })
                    )
                    setFavoriteBusinesses(businesses.filter(Boolean))
                } catch (e) {
                    console.error('Error loading favorite businesses in sidebar:', e)
                    setFavoriteBusinesses([])
                } finally {
                    setLoadingFavorites(false)
                }
            }
            loadFavorites()

            const loadCoupons = async () => {
                setLoadingCoupons(true)
                try {
                    const couponUserIds = Array.from(new Set([
                        user.celular ? normalizeEcuadorianPhone(user.celular) : '',
                        user.celular || '',
                        user.id || ''
                    ].filter(Boolean)))

                    const progressResults = await Promise.all(couponUserIds.map(id => getAllUserQRProgress(id)))
                    const progressByBusiness = new globalThis.Map<string, any>()
                    progressResults.flat().forEach((progress: any) => {
                        const existing = progressByBusiness.get(progress.businessId)
                        if (!existing) {
                            progressByBusiness.set(progress.businessId, progress)
                            return
                        }

                        progressByBusiness.set(progress.businessId, {
                            ...existing,
                            scannedCodes: Array.from(new Set([...(existing.scannedCodes || []), ...(progress.scannedCodes || [])])),
                            redeemedPrizeCodes: Array.from(new Set([...(existing.redeemedPrizeCodes || []), ...(progress.redeemedPrizeCodes || [])])),
                            completedRedemptions: Array.from(new Set([...(existing.completedRedemptions || []), ...(progress.completedRedemptions || [])])),
                            lastScanned: (() => {
                                const existingDate = existing.lastScanned ? new Date(existing.lastScanned) : new Date(0)
                                const nextDate = progress.lastScanned ? new Date(progress.lastScanned) : new Date(0)
                                return nextDate.getTime() > existingDate.getTime() ? progress.lastScanned : existing.lastScanned
                            })()
                        })
                    })

                    const progressList = Array.from(progressByBusiness.values())
                    const enriched = await Promise.all(progressList.map(async (progress: any) => {
                        try {
                            const business = await getBusiness(progress.businessId)
                            const allCodes = await getQRCodesByBusiness(progress.businessId, true)
                            const businessCart = readBusinessCart(progress.businessId)

                            const scannedQRs = allCodes
                                .filter(code => (progress.scannedCodes || []).includes(code.id))
                                .map(code => {
                                    const isCompleted = (progress.completedRedemptions || []).includes(code.id)
                                    const isRedeemed = (progress.redeemedPrizeCodes || []).includes(code.id)
                                    const isInCart = businessCart.some((item: any) => item.qrCodeId === code.id || item.id === `premio-qr-${code.id}`)
                                    let status: 'available' | 'in_cart' | 'redeemed' = 'available'
                                    if (isInCart || isRedeemed) status = 'in_cart'
                                    if (isCompleted) status = 'redeemed'

                                    return {
                                        id: code.id,
                                        name: code.name,
                                        prize: code.prize,
                                        image: code.image,
                                        status
                                    }
                                })

                            return {
                                businessId: progress.businessId,
                                businessName: business?.name || 'Negocio desconocido',
                                businessImage: business?.image,
                                scannedCount: (progress.scannedCodes || []).length,
                                totalCards: allCodes.length,
                                lastScanned: progress.lastScanned,
                                scannedQRs
                            }
                        } catch (error) {
                            console.error('Error enriching coupon card:', error)
                            return null
                        }
                    }))

                    const validCards = enriched.filter(Boolean) as any[]
                    validCards.sort((a, b) => {
                        const dateA = a.lastScanned?.toDate ? a.lastScanned.toDate() : a.lastScanned ? new Date(a.lastScanned) : new Date(0)
                        const dateB = b.lastScanned?.toDate ? b.lastScanned.toDate() : b.lastScanned ? new Date(b.lastScanned) : new Date(0)
                        return dateB.getTime() - dateA.getTime()
                    })
                    setCouponCards(validCards)
                } catch (e) {
                    console.error('Error loading coupons in sidebar:', e)
                    setCouponCards([])
                } finally {
                    setLoadingCoupons(false)
                }
            }
            loadCoupons()

            const loadBusinessAccess = async () => {
                try {
                    const firebaseUser = auth.currentUser || await new Promise<FirebaseUser | null>((resolve) => {
                        const unsubscribe = onAuthStateChanged(
                            auth,
                            (currentUser) => {
                                unsubscribe()
                                resolve(currentUser)
                            },
                            () => {
                                unsubscribe()
                                resolve(null)
                            }
                        )
                    })

                    const emailToSearch = firebaseUser?.email || user.googleEmail || user.email || ''
                    const uidToSearch = firebaseUser?.uid || user.googleUid || user.id
                    setHasGoogleBusinessSession(!!firebaseUser || !!user.googleEmail || !!user.googleUid)

                    const access = await getUserBusinessAccess(emailToSearch, uidToSearch)
                    const ownedBusinesses = access.ownedBusinesses.filter((business: any) => !business.isHidden)
                    setHasOwnedBusiness(ownedBusinesses.length > 0)
                    setOwnedBusinessCount(ownedBusinesses.length)
                    setBusinessLogoStack(ownedBusinesses.slice(0, 4))
                } catch (e) {
                    console.error('Error loading business access in sidebar:', e)
                    setHasGoogleBusinessSession(false)
                    setHasOwnedBusiness(false)
                    setOwnedBusinessCount(0)
                    setBusinessLogoStack([])
                }
            }
            loadBusinessAccess()

            const loadReviews = async () => {
                setLoadingReviews(true)
                try {
                    const ids = [user.id, user.celular].filter(Boolean) as string[]
                    const reviews = await getClientStoreRatings(ids)
                    setClientReviews(reviews)
                } catch (e) {
                    console.error('Error loading client reviews:', e)
                } finally {
                    setLoadingReviews(false)
                }
            }
            loadReviews()

            // Cargar órdenes activas
            if (user.celular) {
                setLoadingOrders(true)
                getOrdersByClient(user.celular)
                    .then(async (orders) => {
                        const active = orders.filter((o: any) =>
                            !['delivered', 'cancelled', 'borrador'].includes(o.status)
                        )

                        // Enriquecer con datos básicos del negocio para el logo/nombre
                        const enriched = await Promise.all(active.map(async (o: any) => {
                            const biz = await getBusiness(o.businessId)
                            return { ...o, businessName: biz?.name, businessImage: biz?.image }
                        }))

                        setActiveOrders(enriched)
                    })
                    .catch(console.error)
                    .finally(() => setLoadingOrders(false))
            }
        } else {
            // Si cierra sesión, limpiar datos
            setUserLocations([])
            setSavedLocation(null)
            setActiveOrders([])
            setShowRecommendations(false)
            setReferralModalOpen(false)
            setSelectedReferralProduct(null)
            setSelectedReferralLink('')
            setSelectedReferralBusinessName('')
            setShowFavorites(false)
            setFavoriteBusinesses([])
            setLoadingFavorites(false)
            setShowCoupons(false)
            setCouponCards([])
            setLoadingCoupons(false)
            setShowPersonalInfo(false)
            setSavingPersonalInfo(false)
            setPersonalInfoMessage(null)
            setHasGoogleBusinessSession(false)
            setHasOwnedBusiness(false)
            setOwnedBusinessCount(0)
            setBusinessLogoStack([])
            setClientNotifications([])
            setShowNotifications(false)
            setClientReviews([])
            setShowReviews(false)
        }
    }, [user])

    const handleLocationCreated = (newLocation: ClientLocation) => {
        if (isValidLatLong(newLocation.latlong)) {
            setUserLocations(prev => [...prev.filter(l => l.id !== newLocation.id), newLocation])
            handleSelectLocation(newLocation)
        }
        setIsLocationModalOpen(false)
        setIsAddingNewLocation(false)
    }

    const handleSelectLocation = (loc: any) => {
        if (!loc || !isValidLatLong(loc.latlong)) {
            return
        }
        try {
            const [lat, lng] = loc.latlong.split(',').map((n: string) => parseFloat(n.trim()))
            const newLocation = {
                referencia: loc.referencia,
                lat,
                lng
            }
            setCurrentLocation({ lat, lng })
            setSavedLocation(newLocation)
            // Guardar en localStorage para persistencia
            localStorage.setItem('userCoordinates', JSON.stringify({ lat, lng }))
            localStorage.setItem('userSelectedLocation', JSON.stringify(loc))
            if (loc.id) {
                localStorage.setItem('userSelectedLocationId', loc.id)
            }

            // Notificar a la aplicación del cambio de ubicación
            window.dispatchEvent(new Event('location-changed'))

            // Close modal if open
            setIsLocationModalOpen(false)
        } catch (e) {
            console.error('Error parsing location:', e)
        }
    }



    // Cerrar con tecla Escape respetando modales y sub-sidebars
    useEffect(() => {
        if (!isOpen) return
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return
            if (showConfirmModal) {
                if (!confirmingLogin) {
                    setShowConfirmModal(false)
                    setPendingClient(null)
                }
                return
            }
            if (
                orderSidebarOpen ||
                isLocationModalOpen ||
                referralModalOpen ||
                showReviews ||
                showRecommendations ||
                showFavorites ||
                showCoupons ||
                showPersonalInfo ||
                showNotifications
            ) {
                return
            }
            onClose()
        }
        window.addEventListener('keydown', handleKeyDown)
        return () => window.removeEventListener('keydown', handleKeyDown)
    }, [
        isOpen,
        showConfirmModal,
        confirmingLogin,
        orderSidebarOpen,
        isLocationModalOpen,
        referralModalOpen,
        showReviews,
        showRecommendations,
        showFavorites,
        showCoupons,
        showPersonalInfo,
        showNotifications,
        onClose
    ])

    const resetAuthFlowState = useCallback(() => {
        setCustomerData({ name: '', phone: '' })
        setClientFound(null)
        setPendingClient(null)
        setShowConfirmModal(false)
        setConfirmingLogin(false)
        setShowNameField(false)
        setShowAuthForm(false)
        setWhatsappNotFound(false)
        setPhoneConfirmation('')
        setPhoneError('')
        setNameError('')
    }, [])

    const handlePhoneChange = (value: string) => {
        setCustomerData(prev => ({ ...prev, phone: value }))
        setPhoneError('')
        setNameError('')
        if (showNameField || clientFound || pendingClient || whatsappNotFound || phoneConfirmation) {
            setShowNameField(false)
            setClientFound(null)
            setPendingClient(null)
            setWhatsappNotFound(false)
            setPhoneConfirmation('')
        }
    }

    // Phone search and verification function (with confirmation modal & silent WhatsApp check)
    const handleContinuePhone = async () => {
        const phone = customerData.phone
        if (!phone.trim()) {
            setClientFound(null)
            setShowNameField(false)
            setPhoneError('Ingresa tu número de WhatsApp')
            setWhatsappNotFound(false)
            setPhoneConfirmation('')
            return
        }

        const normalizedPhone = normalizeEcuadorianPhone(phone)

        if (!validateEcuadorianPhone(normalizedPhone)) {
            const errorMsg = getPhoneValidationMessage(phone) || 'Celular ecuatoriano inválido'
            setPhoneError(errorMsg)
            setClientFound(null)
            setShowNameField(false)
            setWhatsappNotFound(false)
            setPhoneConfirmation('')
            return
        }

        setClientSearching(true)
        setPhoneError('')
        setNameError('')
        try {
            const client = await searchClientByPhone(normalizedPhone)
            if (client) {
                setPendingClient(client)
                setShowConfirmModal(true)
                setClientFound(client)
                setWhatsappNotFound(false)
                setPhoneConfirmation('')
                setCustomerData(prev => ({
                    ...prev,
                    phone: normalizedPhone,
                    name: client.nombres || ''
                }))
            } else {
                setClientFound(null)
                setPhoneConfirmation('')
                setCustomerData(prev => ({
                    ...prev,
                    name: '',
                    phone: normalizedPhone
                }))

                // Validación silenciosa en WhatsApp (fail-open con timeout 3s)
                let notOnWhatsApp = false
                const controller = new AbortController()
                const timeoutId = setTimeout(() => controller.abort(), 3000)
                try {
                    const res = await fetch('/api/client-auth/check-whatsapp', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ phone: normalizedPhone }),
                        signal: controller.signal
                    })
                    if (res.ok) {
                        const data = await res.json().catch(() => null)
                        if (data?.checked === true && data?.exists === false) {
                            notOnWhatsApp = true
                        }
                    }
                } catch {
                    // Fail-open
                } finally {
                    clearTimeout(timeoutId)
                }

                setWhatsappNotFound(notOnWhatsApp)
                setShowNameField(true)
            }
        } catch (error) {
            console.error('Error searching client:', error)
            setPhoneError('No pudimos verificar tus datos por la conexión. Ingresa tu nombre para continuar.')
            setClientFound(null)
            setWhatsappNotFound(false)
            setPhoneConfirmation('')
            setShowNameField(true)
        } finally {
            setClientSearching(false)
        }
    }

    // Confirmar acceso de cliente existente (bloquea doble clic)
    const handleConfirmExistingClient = async () => {
        if (!pendingClient || confirmingLogin) return
        setConfirmingLogin(true)
        try {
            const clientToLogin = pendingClient
            const normalizedPhone = normalizeEcuadorianPhone(clientToLogin.celular || customerData.phone)
            if (typeof window !== 'undefined') {
                if (normalizedPhone) localStorage.setItem('loginPhone', normalizedPhone)
                localStorage.setItem('clientData', JSON.stringify(clientToLogin))
            }
            login(clientToLogin as any)
            if (clientToLogin.id) {
                try {
                    await updateClient(clientToLogin.id, {
                        lastLoginAt: serverTimestamp(),
                        loginSource: 'sidebar'
                    })
                } catch (updateErr) {
                    console.warn('No se pudo actualizar lastLoginAt en sidebar:', updateErr)
                }
            }
            resetAuthFlowState()
            onLogin?.()
        } catch (error) {
            console.error('Error confirming login:', error)
            setConfirmingLogin(false)
        }
    }

    // Register function
    const handleRegister = async () => {
        const normalizedPhone = normalizeEcuadorianPhone(customerData.phone)
        if (!validateEcuadorianPhone(normalizedPhone)) {
            setPhoneError(getPhoneValidationMessage(customerData.phone) || 'Celular ecuatoriano inválido')
            setShowNameField(false)
            return
        }

        if (!clientFound && whatsappNotFound) {
            if (!phoneConfirmation.trim() || normalizeEcuadorianPhone(phoneConfirmation) !== normalizedPhone) {
                setPhoneError('Vuelve a escribir tu número para confirmarlo')
                return
            }
        }

        if (!customerData.name.trim()) {
            setNameError('El nombre es requerido')
            return
        }

        setRegisterLoading(true)
        setNameError('')
        setPhoneError('')

        try {
            let finalClient: any

            if (clientFound && clientFound.id) {
                await updateClient(clientFound.id, {
                    nombres: customerData.name.trim(),
                    lastLoginAt: serverTimestamp(),
                    loginSource: 'sidebar'
                })
                finalClient = { ...clientFound, nombres: customerData.name.trim() }
            } else {
                const newClient = await createClient({
                    celular: normalizedPhone,
                    nombres: customerData.name.trim(),
                    fecha_de_registro: new Date().toISOString()
                })

                if (newClient && newClient.id) {
                    try {
                        await updateClient(newClient.id, {
                            lastRegistrationAt: serverTimestamp(),
                            lastLoginAt: serverTimestamp(),
                            loginSource: 'sidebar'
                        })
                    } catch (updateErr) {
                        console.warn('No se pudo actualizar metadata de registro:', updateErr)
                    }
                }
                finalClient = newClient
            }

            if (typeof window !== 'undefined') {
                localStorage.setItem('loginPhone', normalizedPhone)
                localStorage.setItem('clientData', JSON.stringify(finalClient))
            }

            login(finalClient as any)
            resetAuthFlowState()
            onLogin?.()
        } catch (error) {
            console.error('Error in registration:', error)
            setNameError('Error al procesar registro. Intenta nuevamente.')
        } finally {
            setRegisterLoading(false)
        }
    }

    const handleAuthFormSubmit = (e: React.FormEvent) => {
        e.preventDefault()
        if (clientSearching || registerLoading) return
        if (!clientFound && showNameField) {
            void handleRegister()
        } else {
            void handleContinuePhone()
        }
    }

    const handleLogout = () => {
        logout()
        localStorage.removeItem('loginPhone')
        localStorage.removeItem('clientData')
        onClose()
        router.push('/')
    }

    const getInitials = (name: string) => {
        if (!name) return 'U'
        return name
            .split(' ')
            .filter(Boolean)
            .map(word => word.charAt(0))
            .join('')
            .toUpperCase()
            .slice(0, 2)
    }

    const unreadNotifications = clientNotifications.filter(n => !n.read).length

    const formatNotificationDate = (value: any) => {
        const date = value?.toDate ? value.toDate() : value ? new Date(value) : null
        if (!date) return ''
        return date.toLocaleDateString('es-EC', { day: '2-digit', month: 'short' })
    }

    const handleNotificationClick = async (notification: any) => {
        if (!notification.id || notification.read) return
        await markClientNotificationAsRead(notification.id)
        setClientNotifications(prev => prev.map(n => n.id === notification.id ? { ...n, read: true } : n))
    }

    const handleReferralClick = (referral: any) => {
        if (!referral) return

        const bizUser = referral.businessUsername || referral.businessId || ''
        const pSlug = referral.productSlug || referral.slug || referral.productId || ''
        const bizName = referral.businessName || ''

        setSelectedReferralProduct({
            id: referral.productId || referral.id,
            name: referral.productName || referral.name || 'Producto recomendado',
            image: referral.productImage || referral.image || '',
            price: referral.productPrice || referral.price || 0,
            businessId: referral.businessId,
            businessUsername: bizUser,
            businessName: bizName,
            slug: pSlug
        })
        setSelectedReferralBusinessName(bizName)

        const origin = typeof window !== 'undefined' ? window.location.origin : ''
        const code = referral.code || ''
        const link = code ? `${origin}/${bizUser}/${pSlug}?ref=${code}` : ''
        setSelectedReferralLink(link)
        setReferralModalOpen(true)
    }

    const handleOpenFavoriteBusiness = (business: any) => {
        if (!business?.username) return
        setShowFavorites(false)
        onClose()
        router.push(`/${business.username}`)
    }

    const handleRemoveFavoriteBusiness = (businessId: string) => {
        if (!user?.id) return
        const nextFavorites = favoriteBusinesses.filter(business => business.id !== businessId)
        setFavoriteBusinesses(nextFavorites)
        localStorage.setItem(`followedBusinesses_${user.id}`, JSON.stringify(nextFavorites.map(business => business.id)))
    }

    const handleSavePersonalInfo = async (data: { nombres: string; celular: string; email: string }) => {
        if (!user?.id) return
        const nextName = data.nombres.trim()
        const nextPhone = data.celular.trim()
        const nextEmail = data.email.trim()

        if (!nextName) {
            setPersonalInfoMessage({ type: 'error', text: 'El nombre es requerido' })
            return
        }

        if (!validateEcuadorianPhone(nextPhone)) {
            setPersonalInfoMessage({ type: 'error', text: 'El celular debe tener el formato 09XXXXXXXX' })
            return
        }

        if (nextPhone !== user.celular) {
            const existingClient = await searchClientByPhone(nextPhone)
            if (existingClient && existingClient.id !== user.id) {
                setPersonalInfoMessage({ type: 'error', text: 'Este número ya está registrado' })
                return
            }
        }

        setSavingPersonalInfo(true)
        try {
            await updateClient(user.id, {
                nombres: nextName,
                celular: nextPhone,
                email: nextEmail
            })

            login({
                ...user,
                nombres: nextName,
                celular: nextPhone,
                email: nextEmail
            })
            setPersonalInfoMessage({ type: 'success', text: 'Perfil actualizado' })
        } catch (error) {
            console.error('Error saving personal info from sidebar:', error)
            setPersonalInfoMessage({ type: 'error', text: 'Error al actualizar.' })
        } finally {
            setSavingPersonalInfo(false)
        }
    }

    const handleSaveReview = async (review: any, nextRating: number, nextComment: string) => {
        if (!review.businessId || !review.id) return

        setSavingReviewId(review.id)
        try {
            await updateStoreRatingById(review.businessId, review.id, nextRating, nextComment)

            setClientReviews(prev => prev.map(item => {
                if (item.id !== review.id || item.businessId !== review.businessId) return item
                return {
                    ...item,
                    rating: nextRating,
                    comment: nextComment,
                    updatedAt: new Date()
                }
            }))
        } catch (error) {
            console.error('Error saving review from sidebar:', error)
        } finally {
            setSavingReviewId(null)
        }
    }

    return (
        <div className={`fixed inset-0 z-[110] overflow-hidden ${isOpen ? 'pointer-events-auto' : 'pointer-events-none'}`}>
            {/* Overlay */}
            <div
                className={`absolute inset-0 bg-[#1F1A17]/40 backdrop-blur-[3px] transition-opacity duration-500 ${isOpen ? 'opacity-100' : 'opacity-0'}`}
                onClick={onClose}
            />

            {/* Sidebar Content */}
            <div
                className={`${USER_SIDEBAR_PANEL_BASE_CLASS} ${getUserSidebarPanelStateClass(isOpen)}`}
            >
                <div className="h-full flex flex-col overflow-y-auto scrollbar-hide bg-[#F9F5E9]">
                    {/* Header cálido estilo Fuddiverso */}
                    <div className="sticky top-0 bg-[#F9F5E9]/95 backdrop-blur-md border-b border-[#E8E1D3] z-50">
                        {/* User Greeting + Ubicación */}
                        <div className="px-5 pt-5 pb-4 min-w-0 overflow-hidden">
                            <div className="flex items-center justify-between gap-3 min-w-0">
                                <div className="flex items-center gap-3 min-w-0 flex-1">
                                    {user ? (
                                        <div
                                            className="w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 overflow-hidden ring-2 ring-[#E8E1D3] shadow-xs"
                                            style={
                                                user.photoURL
                                                    ? undefined
                                                    : { backgroundColor: getGoogleAvatarColor(user.id || user.celular || user.nombres) }
                                            }
                                        >
                                            {user.photoURL ? (
                                                <img src={user.photoURL} alt={user.nombres} className="w-full h-full rounded-full object-cover" />
                                            ) : (
                                                <span className="text-white text-sm font-black tracking-tight select-none">
                                                    {getClientInitials(user.nombres)}
                                                </span>
                                            )}
                                        </div>
                                    ) : (
                                        <div className="w-11 h-11 rounded-full bg-white border border-[#E8E1D3] text-[#C11640] flex items-center justify-center flex-shrink-0 shadow-xs">
                                            <User size={20} strokeWidth={2.2} />
                                        </div>
                                    )}
                                    <div className="min-w-0 flex-1">
                                        <h2 className="text-lg font-black tracking-tight leading-tight text-[#1F1A17] truncate">
                                            {user?.nombres ? `¡Hola, ${user.nombres.split(' ')[0]}!` : '¡Hola!'}
                                        </h2>
                                        {!user ? (
                                            <p className="text-xs font-medium text-[#6E655D] leading-snug mt-0.5 truncate">
                                                Tu cuenta en Fuddi
                                            </p>
                                        ) : (savedLocation || userLocations.length > 0) ? (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setIsAddingNewLocation(false)
                                                    setIsLocationModalOpen(true)
                                                }}
                                                className="!min-h-[30px] flex items-center bg-white border border-[#E8E1D3] rounded-full px-3 py-1 mt-1.5 text-left group hover:bg-[#F2ECE0] transition-all max-w-full min-w-0"
                                            >
                                                <MapPin size={12} className="text-[#C11640] flex-shrink-0" />
                                                <span className="text-[11px] font-semibold text-[#1F1A17] truncate min-w-0 flex-1 ml-1.5">
                                                    {savedLocation?.referencia || 'Seleccionar ubicación'}
                                                </span>
                                                <ChevronRight size={13} className="text-[#6E655D] flex-shrink-0 ml-1.5 group-hover:text-[#1F1A17] transition-colors" />
                                            </button>
                                        ) : null}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={onClose}
                                    aria-label="Cerrar menú de usuario"
                                    className="w-9 h-9 !min-h-[36px] rounded-full bg-white border border-[#E8E1D3] flex items-center justify-center text-[#6E655D] hover:text-[#1F1A17] hover:bg-[#F2ECE0] transition-colors flex-shrink-0 shadow-xs"
                                >
                                    <X size={18} strokeWidth={2.2} />
                                </button>
                            </div>
                        </div>

                        {/* Credits / How to Earn Banner (Solo para logueados) */}
                        {user && (
                            <div className="px-5 pb-4 space-y-2.5">
                                <button
                                    type="button"
                                    onClick={() => setShowRecommendations(true)}
                                    className="w-full text-left bg-white hover:bg-[#F9F5E9]/40 border border-[#E8E1D3] rounded-2xl p-3.5 flex items-center justify-between cursor-pointer transition-all group shadow-[0_4px_20px_rgba(38,30,22,0.05)]"
                                >
                                    <div className="flex items-center gap-3">
                                        <div className="w-10 h-10 bg-[#D57713]/12 border border-[#D57713]/20 rounded-xl flex items-center justify-center text-[#D57713] group-hover:scale-105 transition-transform">
                                            <Wallet size={19} />
                                        </div>
                                        <div>
                                            <p className="text-[#6E655D] text-[10px] font-bold uppercase tracking-wider leading-none mb-1">Mis créditos</p>
                                            <p className="text-[#1F1A17] font-black text-xl leading-tight tabular-nums">
                                                ${(walletBalance.referralCredits + walletBalance.manualBalance).toFixed(2)}
                                            </p>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                        <span className="text-[11px] font-bold text-[#465945]">Ver más</span>
                                        <ChevronRight size={15} className="text-[#465945] group-hover:translate-x-0.5 transition-transform" />
                                    </div>
                                </button>

                                {/* How to earn option */}
                                <button
                                    type="button"
                                    onClick={() => setShowHowToEarn(!showHowToEarn)}
                                    className="!min-h-[32px] w-full flex items-center justify-between px-1 text-xs font-semibold text-[#6E655D] hover:text-[#1F1A17] transition-colors group"
                                >
                                    <span className="flex items-center gap-2">
                                        <span className="w-6 h-6 rounded-full bg-[#465945]/10 flex items-center justify-center text-[#465945] group-hover:bg-[#465945] group-hover:text-white transition-all">
                                            <CircleDollarSign size={13} />
                                        </span>
                                        ¿Cómo ganar créditos?
                                    </span>
                                    <ChevronDown size={14} className={`transition-transform duration-300 ${showHowToEarn ? 'rotate-180 text-[#1F1A17]' : ''}`} />
                                </button>

                                {showHowToEarn && (
                                    <div className="p-4 bg-white rounded-3xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] animate-in fade-in slide-in-from-top-2 duration-200">
                                        <div className="space-y-3">
                                            <div className="flex gap-3 items-start">
                                                <div className="w-6 h-6 rounded-full bg-[#465945] flex items-center justify-center text-white font-black text-[11px] flex-shrink-0">1</div>
                                                <p className="text-xs font-medium text-[#6E655D] leading-relaxed">Busca tu plato favorito en cualquier tienda de Fuddi.</p>
                                            </div>
                                            <div className="flex gap-3 items-start">
                                                <div className="w-6 h-6 rounded-full bg-[#465945] flex items-center justify-center text-white font-black text-[11px] flex-shrink-0">2</div>
                                                <p className="text-xs font-medium text-[#6E655D] leading-relaxed">Toca el ícono <span className="text-[#D57713] font-bold inline-flex items-center gap-1"><Flame size={13} /> Recomendar</span> del producto.</p>
                                            </div>
                                            <div className="flex gap-3 items-start">
                                                <div className="w-6 h-6 rounded-full bg-[#465945] flex items-center justify-center text-white font-black text-[11px] flex-shrink-0">3</div>
                                                <p className="text-xs font-medium text-[#6E655D] leading-relaxed">Comparte el enlace con tus amigos. Si compran, tú ganas.</p>
                                            </div>
                                            <div className="pt-3 border-t border-[#E8E1D3] flex items-center justify-between">
                                                <span className="text-[11px] font-bold text-[#6E655D] uppercase tracking-wider">Recompensa</span>
                                                <span className="text-sm font-black text-[#465945] tabular-nums">$0.25 por venta</span>
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    <div className="flex-1 px-5 py-5 space-y-5">
                        {/* Login Section */}
                        {!user ? (
                            <div className="space-y-4">
                                {!showAuthForm ? (
                                    <div className="bg-white rounded-3xl p-6 border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] text-center space-y-4">
                                        <div className="w-14 h-14 bg-[#F9F5E9] border border-[#E8E1D3] rounded-2xl flex items-center justify-center mx-auto text-[#D57713]">
                                            <Sparkles size={24} strokeWidth={2.2} />
                                        </div>
                                        <div className="space-y-1.5">
                                            <h3 className="text-lg font-black tracking-tight leading-tight text-[#1F1A17]">
                                                ¿Eres nuevo por aquí?
                                            </h3>
                                            <p className="text-xs font-medium text-[#6E655D] leading-relaxed">
                                                Inicia sesión para ver tus pedidos, guardar tus direcciones y ganar saldo recomendando.
                                            </p>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => setShowAuthForm(true)}
                                            className="w-full py-3.5 px-6 bg-[#C11640] hover:bg-[#A31135] text-white font-extrabold text-sm rounded-full transition-all active:scale-[0.98] shadow-[0_8px_20px_rgba(193,22,64,0.22)]"
                                        >
                                            Iniciar sesión
                                        </button>
                                    </div>
                                ) : (
                                    <form
                                        onSubmit={handleAuthFormSubmit}
                                        noValidate
                                        className="bg-white p-5 rounded-3xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] space-y-4 animate-in fade-in slide-in-from-bottom-3 duration-200"
                                    >
                                        <div className="flex items-center gap-3">
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    if (showNameField) {
                                                        setShowNameField(false)
                                                        setWhatsappNotFound(false)
                                                        setPhoneConfirmation('')
                                                        setPhoneError('')
                                                        setNameError('')
                                                    } else {
                                                        setShowAuthForm(false)
                                                        setPhoneError('')
                                                        setNameError('')
                                                    }
                                                }}
                                                aria-label="Volver"
                                                className="w-8 h-8 !min-h-[32px] rounded-full bg-[#F9F5E9] border border-[#E8E1D3] flex items-center justify-center text-[#6E655D] hover:text-[#1F1A17] hover:bg-[#F2ECE0] transition-colors flex-shrink-0"
                                            >
                                                <ArrowLeft size={16} strokeWidth={2.2} />
                                            </button>
                                            <div className="min-w-0">
                                                <h4 className="text-base font-black tracking-tight leading-tight text-[#1F1A17]">
                                                    {showNameField ? 'Completa tu perfil' : 'Ingresa tu número'}
                                                </h4>
                                                <p className="text-[11px] font-medium text-[#6E655D] leading-snug mt-0.5">
                                                    {showNameField
                                                        ? 'Solo toma unos segundos crear tu cuenta.'
                                                        : 'Te enviaremos tus pedidos y novedades.'}
                                                </p>
                                            </div>
                                        </div>

                                        <div className="space-y-3.5">
                                            <div>
                                                <label
                                                    htmlFor="user-sidebar-phone"
                                                    className="block text-[11px] font-bold uppercase tracking-wider text-[#6E655D] mb-1.5"
                                                >
                                                    Número de WhatsApp
                                                </label>
                                                <div className="relative">
                                                    <input
                                                        ref={phoneInputRef}
                                                        id="user-sidebar-phone"
                                                        type="tel"
                                                        inputMode="tel"
                                                        autoComplete="tel"
                                                        maxLength={16}
                                                        value={customerData.phone}
                                                        onChange={(e) => handlePhoneChange(e.target.value)}
                                                        placeholder="0912345678"
                                                        className="w-full px-4 py-3 pr-10 bg-[#F9F5E9]/70 border border-[#E8E1D3] rounded-2xl text-sm font-bold text-[#1F1A17] placeholder:text-[#6E655D]/60 tabular-nums focus:bg-white focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/20 transition-all outline-none"
                                                    />
                                                    {customerData.phone && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                handlePhoneChange('')
                                                                phoneInputRef.current?.focus()
                                                            }}
                                                            aria-label="Limpiar número"
                                                            className="absolute right-2.5 top-1/2 -translate-y-1/2 w-7 h-7 !min-h-[28px] rounded-full bg-[#F2ECE0] text-[#6E655D] hover:text-[#1F1A17] flex items-center justify-center transition-colors"
                                                        >
                                                            <X size={13} />
                                                        </button>
                                                    )}
                                                </div>
                                                {phoneError && (
                                                    <p className="text-[#C11640] text-xs font-semibold mt-2 flex items-start gap-1.5 leading-snug">
                                                        <AlertCircle size={14} className="flex-shrink-0 mt-0.5" />
                                                        <span>{phoneError}</span>
                                                    </p>
                                                )}
                                            </div>

                                            {!clientFound && showNameField && (
                                                <div className="space-y-3.5 animate-in fade-in duration-200">
                                                    {whatsappNotFound && (
                                                        <div className="rounded-2xl bg-[#D57713]/10 border border-[#D57713]/25 px-3.5 py-3 text-xs font-medium text-[#1F1A17] leading-relaxed">
                                                            No encontramos WhatsApp activo en{' '}
                                                            <span className="font-extrabold tabular-nums">
                                                                {formatEcuadorianPhone(normalizeEcuadorianPhone(customerData.phone))}
                                                            </span>
                                                            . Revisa si hay un dígito equivocado o escríbelo de nuevo para confirmar.
                                                        </div>
                                                    )}

                                                    {whatsappNotFound && (
                                                        <div>
                                                            <label
                                                                htmlFor="user-sidebar-phone-confirm"
                                                                className="block text-[11px] font-bold uppercase tracking-wider text-[#6E655D] mb-1.5"
                                                            >
                                                                Confirmar número
                                                            </label>
                                                            <input
                                                                ref={phoneConfirmInputRef}
                                                                id="user-sidebar-phone-confirm"
                                                                type="tel"
                                                                inputMode="tel"
                                                                autoComplete="off"
                                                                maxLength={16}
                                                                value={phoneConfirmation}
                                                                onPaste={(e) => e.preventDefault()}
                                                                onChange={(e) => {
                                                                    setPhoneConfirmation(e.target.value)
                                                                    setPhoneError('')
                                                                }}
                                                                placeholder="0912345678"
                                                                className="w-full px-4 py-3 bg-[#F9F5E9]/70 border border-[#E8E1D3] rounded-2xl text-sm font-bold text-[#1F1A17] placeholder:text-[#6E655D]/60 tabular-nums focus:bg-white focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/20 transition-all outline-none"
                                                            />
                                                        </div>
                                                    )}

                                                    <div>
                                                        <label
                                                            htmlFor="user-sidebar-name"
                                                            className="block text-[11px] font-bold uppercase tracking-wider text-[#6E655D] mb-1.5"
                                                        >
                                                            Tu nombre
                                                        </label>
                                                        <input
                                                            ref={nameInputRef}
                                                            id="user-sidebar-name"
                                                            type="text"
                                                            autoComplete="name"
                                                            value={customerData.name}
                                                            onChange={(e) => {
                                                                setCustomerData(prev => ({ ...prev, name: e.target.value }))
                                                                setNameError('')
                                                            }}
                                                            placeholder="Ej. María López"
                                                            className="w-full px-4 py-3 bg-[#F9F5E9]/70 border border-[#E8E1D3] rounded-2xl text-sm font-bold text-[#1F1A17] placeholder:text-[#6E655D]/60 focus:bg-white focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/20 transition-all outline-none"
                                                        />
                                                        {nameError && (
                                                            <p className="text-[#C11640] text-xs font-semibold mt-2 flex items-start gap-1.5 leading-snug">
                                                                <AlertCircle size={14} className="flex-shrink-0 mt-0.5" />
                                                                <span>{nameError}</span>
                                                            </p>
                                                        )}
                                                    </div>
                                                </div>
                                            )}

                                            {!clientFound && showNameField ? (
                                                <button
                                                    type="submit"
                                                    disabled={
                                                        registerLoading ||
                                                        !customerData.name.trim() ||
                                                        (whatsappNotFound &&
                                                            (!phoneConfirmation.trim() ||
                                                                normalizeEcuadorianPhone(phoneConfirmation) !==
                                                                    normalizeEcuadorianPhone(customerData.phone)))
                                                    }
                                                    className="w-full py-3.5 px-6 bg-[#C11640] hover:bg-[#A31135] text-white rounded-full font-extrabold text-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.98] shadow-[0_8px_20px_rgba(193,22,64,0.22)] flex items-center justify-center gap-2"
                                                >
                                                    {registerLoading ? (
                                                        <>
                                                            <Loader2 size={16} className="animate-spin" />
                                                            <span>Creando cuenta...</span>
                                                        </>
                                                    ) : (
                                                        <span>Crear cuenta</span>
                                                    )}
                                                </button>
                                            ) : (
                                                <button
                                                    type="submit"
                                                    disabled={clientSearching || !customerData.phone.trim()}
                                                    className="w-full py-3.5 px-6 bg-[#C11640] hover:bg-[#A31135] text-white rounded-full font-extrabold text-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.98] shadow-[0_8px_20px_rgba(193,22,64,0.22)] flex items-center justify-center gap-2"
                                                >
                                                    {clientSearching ? (
                                                        <>
                                                            <Loader2 size={16} className="animate-spin" />
                                                            <span>Verificando...</span>
                                                        </>
                                                    ) : (
                                                        <span>Continuar</span>
                                                    )}
                                                </button>
                                            )}
                                        </div>
                                    </form>
                                )}

                                {/* Banner "Gana dinero con Fuddi" estilo Fuddiverso */}
                                <div className="space-y-3 pt-2">
                                    <button
                                        type="button"
                                        onClick={() => setShowAuthForm(true)}
                                        className="w-full text-left bg-white hover:bg-[#F9F5E9]/40 border border-[#E8E1D3] rounded-3xl p-4 flex items-center justify-between cursor-pointer transition-all group shadow-[0_4px_20px_rgba(38,30,22,0.05)]"
                                    >
                                        <div className="flex items-center gap-3 min-w-0">
                                            <div className="w-10 h-10 bg-[#D57713]/12 border border-[#D57713]/20 rounded-2xl flex items-center justify-center text-[#D57713] group-hover:scale-105 transition-transform flex-shrink-0">
                                                <Flame size={19} className="fill-[#D57713]/20" />
                                            </div>
                                            <div className="min-w-0">
                                                <p className="text-[#D57713] text-[10px] font-bold uppercase tracking-wider leading-none mb-1">
                                                    Gana dinero con Fuddi
                                                </p>
                                                <p className="text-[#1F1A17] font-extrabold text-sm leading-tight truncate">
                                                    Recomienda platos y gana saldo
                                                </p>
                                            </div>
                                        </div>
                                        <ChevronRight size={16} className="text-[#6E655D] flex-shrink-0 group-hover:text-[#1F1A17] group-hover:translate-x-0.5 transition-all" />
                                    </button>

                                    {/* How to earn option */}
                                    <button
                                        type="button"
                                        onClick={() => setShowHowToEarn(!showHowToEarn)}
                                        className="!min-h-[32px] w-full flex items-center justify-between px-1 text-xs font-semibold text-[#6E655D] hover:text-[#1F1A17] transition-colors group"
                                    >
                                        <span className="flex items-center gap-2">
                                            <span className="w-6 h-6 rounded-full bg-[#465945]/10 flex items-center justify-center text-[#465945] group-hover:bg-[#465945] group-hover:text-white transition-all">
                                                <CircleDollarSign size={13} />
                                            </span>
                                            ¿Cómo ganar créditos?
                                        </span>
                                        <ChevronDown size={14} className={`transition-transform duration-300 ${showHowToEarn ? 'rotate-180 text-[#1F1A17]' : ''}`} />
                                    </button>

                                    {showHowToEarn && (
                                        <div className="p-4 bg-white rounded-3xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] animate-in fade-in slide-in-from-top-2 duration-200">
                                            <div className="space-y-3">
                                                <div className="flex gap-3 items-start">
                                                    <div className="w-6 h-6 rounded-full bg-[#465945] flex items-center justify-center text-white font-black text-[11px] flex-shrink-0">1</div>
                                                    <p className="text-xs font-medium text-[#6E655D] leading-relaxed">Busca tu plato favorito en cualquier tienda de Fuddi.</p>
                                                </div>
                                                <div className="flex gap-3 items-start">
                                                    <div className="w-6 h-6 rounded-full bg-[#465945] flex items-center justify-center text-white font-black text-[11px] flex-shrink-0">2</div>
                                                    <p className="text-xs font-medium text-[#6E655D] leading-relaxed">Toca el ícono <span className="text-[#D57713] font-bold inline-flex items-center gap-1"><Flame size={13} /> Recomendar</span> del producto.</p>
                                                </div>
                                                <div className="flex gap-3 items-start">
                                                    <div className="w-6 h-6 rounded-full bg-[#465945] flex items-center justify-center text-white font-black text-[11px] flex-shrink-0">3</div>
                                                    <p className="text-xs font-medium text-[#6E655D] leading-relaxed">Comparte el enlace con tus amigos. Si compran, tú ganas.</p>
                                                </div>
                                                <div className="pt-3 border-t border-[#E8E1D3] flex items-center justify-between">
                                                    <span className="text-[11px] font-bold text-[#6E655D] uppercase tracking-wider">Recompensa</span>
                                                    <span className="text-sm font-black text-[#465945] tabular-nums">$0.25 por venta</span>
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>
                        ) : (
                            <>
                                {/* Pedidos en Curso */}
                                {activeOrders.length > 0 && (
                                    <div className="space-y-3 pb-1">
                                        <div className="flex items-center justify-between px-1">
                                            <div className="flex items-center gap-2">
                                                <p className="text-[11px] font-bold uppercase tracking-wider text-[#6E655D]">Pedidos en curso</p>
                                                <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-[#465945] text-white tabular-nums">
                                                    {activeOrders.length}
                                                </span>
                                            </div>
                                            <span className="flex h-2 w-2 rounded-full bg-[#C11640] animate-pulse"></span>
                                        </div>
                                        <div className="space-y-3">
                                            {activeOrders.map((order) => {
                                                const itemsSummary = Array.isArray(order.items) && order.items.length > 0
                                                    ? order.items.map((i: any) => `${i.quantity || 1}x ${i.name || i.producto || 'Producto'}`).join(', ')
                                                    : 'Detalle del pedido no disponible'

                                                return (
                                                    <div
                                                        key={order.id}
                                                        onClick={() => {
                                                            setSelectedOrderId(order.id)
                                                            setOrderSidebarOpen(true)
                                                        }}
                                                        className="w-full bg-white p-4 rounded-3xl border border-[#E8E1D3] hover:border-[#C11640]/40 shadow-[0_4px_20px_rgba(38,30,22,0.05)] transition-all group cursor-pointer text-left space-y-3"
                                                    >
                                                        {/* Header: Logo + Flow (Tienda -> Dirección) + Valor a Pagar */}
                                                        <div className="flex items-center justify-between gap-3">
                                                            <div className="flex items-center gap-3 min-w-0 flex-1">
                                                                <div className="w-11 h-11 rounded-2xl overflow-hidden bg-[#F9F5E9] border border-[#E8E1D3] flex-shrink-0 group-hover:scale-105 transition-transform">
                                                                    <img
                                                                        src={order.businessImage || '/default-restaurant-og.svg'}
                                                                        alt={order.businessName || 'Tienda'}
                                                                        className="w-full h-full object-cover"
                                                                    />
                                                                </div>
                                                                <div className="min-w-0 flex-1">
                                                                    <h4 className="font-black text-[#1F1A17] text-sm tracking-tight leading-tight truncate">
                                                                        {order.businessName || 'Tienda'}
                                                                    </h4>
                                                                    <div className="flex items-center gap-1.5 mt-1 min-w-0">
                                                                        <ArrowRight size={12} className="text-[#465945] flex-shrink-0" />
                                                                        <span
                                                                            className="text-xs font-medium text-[#6E655D] truncate"
                                                                            title={order.delivery?.type === 'pickup' ? 'Retiro en local' : (order.delivery?.references || (order.delivery as any)?.reference || 'Entrega a domicilio')}
                                                                        >
                                                                            {order.delivery?.type === 'pickup'
                                                                                ? 'Retiro en local'
                                                                                : (order.delivery?.references || (order.delivery as any)?.reference || order.delivery?.sector || 'Entrega a domicilio')}
                                                                        </span>
                                                                    </div>
                                                                </div>
                                                            </div>
                                                            <div className="text-right flex-shrink-0">
                                                                {order.payment?.paymentStatus === 'paid' ? (
                                                                    <span className="inline-flex px-2.5 py-1 rounded-full bg-[#465945]/10 text-[#465945] text-[10px] font-bold">
                                                                        Pagado
                                                                    </span>
                                                                ) : (
                                                                    <div>
                                                                        <p className="text-sm font-black text-[#1F1A17] leading-tight tabular-nums">${(order.total || 0).toFixed(2)}</p>
                                                                        <p className="text-[10px] font-bold text-[#6E655D] uppercase tracking-wider mt-0.5">A pagar</p>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>

                                                        {/* Línea de Tiempo del Pedido */}
                                                        {getDynamicTimelineStepsForOrder(order).length > 0 && (
                                                            <div className="bg-[#F9F5E9] rounded-2xl p-3.5 border border-[#E8E1D3]">
                                                                <div className="relative pl-6 space-y-3.5">
                                                                    <div className="absolute left-[9px] top-1.5 bottom-1.5 w-0.5 bg-[#E8E1D3]"></div>

                                                                    {getDynamicTimelineStepsForOrder(order).map((step) => {
                                                                        return (
                                                                            <div key={step.status} className="relative flex gap-3 items-start">
                                                                                <div
                                                                                    className={`absolute left-[-23px] top-0.5 w-5 h-5 rounded-full border-4 transition-all flex items-center justify-center z-10 ${
                                                                                        step.isCurrent
                                                                                            ? 'bg-[#C11640] border-white ring-4 ring-[#C11640]/15'
                                                                                            : step.isDone
                                                                                            ? 'bg-[#465945] border-white'
                                                                                            : 'bg-white border-[#E8E1D3]'
                                                                                    }`}
                                                                                >
                                                                                    {step.isCurrent && (
                                                                                        <span className="w-1.5 h-1.5 rounded-full bg-white animate-ping"></span>
                                                                                    )}
                                                                                </div>

                                                                                <div className="flex-1 min-w-0">
                                                                                    <div className="flex justify-between items-start gap-1">
                                                                                        <h6
                                                                                            className={`text-[11px] font-extrabold uppercase tracking-wide truncate ${
                                                                                                step.isCurrent
                                                                                                    ? 'text-[#1F1A17] font-black'
                                                                                                    : step.isDone
                                                                                                    ? 'text-[#465945]'
                                                                                                    : 'text-[#6E655D]'
                                                                                            }`}
                                                                                        >
                                                                                            {step.label}
                                                                                        </h6>
                                                                                        {step.timestamp && (
                                                                                            <span className="text-[9px] text-[#6E655D] font-bold bg-white border border-[#E8E1D3] px-1.5 py-0.5 rounded-md flex-shrink-0 tabular-nums">
                                                                                                {formatTimelineStepTime(step.timestamp)}
                                                                                            </span>
                                                                                        )}
                                                                                    </div>
                                                                                    <p className={`text-[10px] mt-0.5 leading-tight ${step.isCurrent ? 'text-[#6E655D] font-medium' : 'text-[#6E655D]/75'}`}>
                                                                                        {step.desc}
                                                                                    </p>
                                                                                </div>
                                                                                <i className={`bi ${step.icon} text-xs ${step.isCurrent ? 'text-[#C11640]' : step.isDone ? 'text-[#465945]' : 'text-[#6E655D]/50'} flex-shrink-0 mt-0.5`}></i>
                                                                            </div>
                                                                        )
                                                                    })}
                                                                </div>
                                                            </div>
                                                        )}

                                                        {/* Detalle del pedido */}
                                                        <p className="text-[11px] font-medium text-[#6E655D] leading-snug line-clamp-2 px-0.5">
                                                            {itemsSummary}
                                                        </p>

                                                        {/* Botón de Recibido cuando el pedido está Listo o En camino */}
                                                        {['ready', 'on_way'].includes(order.status) && (
                                                            <button
                                                                type="button"
                                                                onClick={(e) => handleMarkAsDelivered(e, order.id)}
                                                                disabled={updatingOrderId === order.id}
                                                                className="w-full py-2.5 px-4 bg-[#465945] hover:bg-[#374736] text-white font-extrabold text-xs rounded-full shadow-sm transition-all flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-60"
                                                            >
                                                                {updatingOrderId === order.id ? (
                                                                    <>
                                                                        <Loader2 size={14} className="animate-spin" />
                                                                        <span>Actualizando...</span>
                                                                    </>
                                                                ) : (
                                                                    <>
                                                                        <CheckCircle2 size={15} />
                                                                        <span>Recibido</span>
                                                                    </>
                                                                )}
                                                            </button>
                                                        )}
                                                    </div>
                                                )
                                            })}
                                        </div>
                                    </div>
                                )}

                                {/* Icon Navigation Grid */}
                                <div className="grid grid-cols-3 gap-2.5">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setPersonalInfoMessage(null)
                                            setShowPersonalInfo(true)
                                        }}
                                        className="flex flex-col items-center justify-center p-3 bg-white rounded-2xl border border-[#E8E1D3] hover:bg-[#F2ECE0]/60 shadow-[0_4px_20px_rgba(38,30,22,0.04)] transition-all group"
                                    >
                                        <div className="w-9 h-9 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] flex items-center justify-center text-[#1F1A17] group-hover:bg-[#465945] group-hover:border-[#465945] group-hover:text-white transition-all mb-2">
                                            <User size={16} />
                                        </div>
                                        <span className="text-[11px] font-bold text-[#1F1A17] text-center leading-tight">Información personal</span>
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => setShowCoupons(true)}
                                        className="flex flex-col items-center justify-center p-3 bg-white rounded-2xl border border-[#E8E1D3] hover:bg-[#F2ECE0]/60 shadow-[0_4px_20px_rgba(38,30,22,0.04)] transition-all group"
                                    >
                                        <div className="w-9 h-9 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] flex items-center justify-center text-[#1F1A17] group-hover:bg-[#465945] group-hover:border-[#465945] group-hover:text-white transition-all mb-2">
                                            <Ticket size={16} />
                                        </div>
                                        <span className="text-[11px] font-bold text-[#1F1A17] text-center leading-tight">Cupones</span>
                                    </button>

                                    <button
                                        type="button"
                                        className="flex flex-col items-center justify-center p-3 bg-white rounded-2xl border border-[#E8E1D3] hover:bg-[#F2ECE0]/60 shadow-[0_4px_20px_rgba(38,30,22,0.04)] transition-all group"
                                    >
                                        <div className="w-9 h-9 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] flex items-center justify-center text-[#1F1A17] group-hover:bg-[#465945] group-hover:border-[#465945] group-hover:text-white transition-all mb-2">
                                            <Headphones size={16} />
                                        </div>
                                        <span className="text-[11px] font-bold text-[#1F1A17] text-center leading-tight">Ayuda</span>
                                    </button>
                                </div>

                                {/* Profile Section */}
                                <div className="space-y-2.5">
                                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#6E655D] px-1">Mi actividad</p>
                                    <div className="bg-white rounded-3xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] overflow-hidden">
                                        <button type="button" onClick={() => setShowFavorites(true)} className="w-full flex items-center gap-3.5 p-4 hover:bg-[#F9F5E9]/70 border-b border-[#E8E1D3] transition-all group text-left">
                                            <div className="w-9 h-9 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] flex items-center justify-center text-[#C11640] group-hover:bg-[#C11640] group-hover:border-[#C11640] group-hover:text-white transition-all">
                                                <Heart size={16} />
                                            </div>
                                            <span className="font-bold text-[#1F1A17] text-sm flex-1">Favoritos</span>
                                            <ChevronRight size={16} className="text-[#6E655D]" />
                                        </button>
                                        <button type="button" onClick={() => setShowReviews(true)} className="w-full flex items-center gap-3.5 p-4 hover:bg-[#F9F5E9]/70 border-b border-[#E8E1D3] transition-all group text-left">
                                            <div className="w-9 h-9 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] flex items-center justify-center text-[#D57713] group-hover:bg-[#D57713] group-hover:border-[#D57713] group-hover:text-white transition-all">
                                                <Star size={16} />
                                            </div>
                                            <span className="font-bold text-[#1F1A17] text-sm flex-1">Reseñas</span>
                                            <ChevronRight size={16} className="text-[#6E655D]" />
                                        </button>
                                        <button type="button" onClick={() => setShowRecommendations(true)} className="w-full flex items-center gap-3.5 p-4 hover:bg-[#F9F5E9]/70 transition-all group text-left">
                                            <div className="w-9 h-9 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] flex items-center justify-center text-[#465945] group-hover:bg-[#465945] group-hover:border-[#465945] group-hover:text-white transition-all">
                                                <Flame size={16} strokeWidth={1.8} />
                                            </div>
                                            <span className="font-bold text-[#1F1A17] text-sm flex-1">Recomendaciones</span>
                                            <ChevronRight size={16} className="text-[#6E655D]" />
                                        </button>
                                    </div>
                                </div>

                                {/* Configuration Section */}
                                <div className="space-y-2.5">
                                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#6E655D] px-1">Configuración</p>
                                    <div className="bg-white rounded-3xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] overflow-hidden">
                                        <Link href="/business/dashboard" onClick={onClose} className="flex items-center gap-3.5 p-4 hover:bg-[#F9F5E9]/70 transition-all group">
                                            <div className="w-9 h-9 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] flex items-center justify-center text-[#1F1A17] group-hover:bg-[#465945] group-hover:border-[#465945] group-hover:text-white transition-all">
                                                <Store size={16} />
                                            </div>
                                            <span className="font-bold text-[#1F1A17] text-sm flex-1">
                                                {hasGoogleBusinessSession && hasOwnedBusiness ? 'Administrar mi negocio' : 'Registrar mi negocio'}
                                            </span>
                                            {hasGoogleBusinessSession && hasOwnedBusiness && businessLogoStack.length > 0 && (
                                                <div className="flex items-center -space-x-2 flex-shrink-0">
                                                    {businessLogoStack.map((business, index) => (
                                                        <div
                                                            key={business.id || index}
                                                            className="w-8 h-8 rounded-full bg-white border-2 border-white shadow-sm overflow-hidden flex items-center justify-center text-[#6E655D]"
                                                            title={business.name || 'Negocio'}
                                                        >
                                                            {business.image ? (
                                                                <img src={business.image} alt={business.name || 'Negocio'} className="w-full h-full object-cover" />
                                                            ) : (
                                                                <Store size={13} />
                                                            )}
                                                        </div>
                                                    ))}
                                                    {ownedBusinessCount > businessLogoStack.length && (
                                                        <div className="w-8 h-8 rounded-full bg-[#465945] border-2 border-white shadow-sm text-white text-[10px] font-black flex items-center justify-center tabular-nums">
                                                            +{ownedBusinessCount - businessLogoStack.length}
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                            <ChevronRight size={16} className="text-[#6E655D]" />
                                        </Link>
                                    </div>
                                </div>
                            </>
                        )}
                    </div>

                    {/* Logout Footer */}
                    {user && (
                        <div className="px-5 py-4 bg-[#F9F5E9] border-t border-[#E8E1D3] mt-auto">
                            <button
                                type="button"
                                onClick={handleLogout}
                                className="w-full py-3 flex items-center justify-center gap-2 bg-white border border-[#E8E1D3] text-[#C11640] font-extrabold text-sm rounded-full hover:bg-[#C11640]/5 hover:border-[#C11640]/30 transition-all active:scale-[0.98]"
                            >
                                <LogOut size={18} />
                                Cerrar sesión
                            </button>
                        </div>
                    )}
                </div>
            </div>

            <LocationSelectionModal
                isOpen={isLocationModalOpen}
                onClose={() => setIsLocationModalOpen(false)}
                clientLocations={userLocations}
                onSelect={(loc) => handleSelectLocation(loc)}
                onLocationCreated={handleLocationCreated}
                clientId={user?.id || ''}
                initialAddingState={isAddingNewLocation}
                onLocationDeleted={(id) => {
                    const savedId = localStorage.getItem('userSelectedLocationId');
                    if (savedId === id) {
                        localStorage.removeItem('userSelectedLocationId');
                        localStorage.removeItem('userSelectedLocation');
                    }
                    setUserLocations(prev => {
                        const deleting = prev.find(l => l.id === id);
                        if (deleting && savedLocation?.referencia === deleting.referencia) {
                            setSavedLocation(null);
                        }
                        return prev.filter(l => l.id !== id);
                    });
                }}
                onLocationUpdated={(updatedLoc) => {
                    if (isValidLatLong(updatedLoc.latlong)) {
                        setUserLocations(prev => prev.map(l => l.id === updatedLoc.id ? updatedLoc : (updatedLoc.isFavorite ? { ...l, isFavorite: false } : l)));
                        if (updatedLoc.isFavorite || savedLocation?.referencia === updatedLoc.referencia || (typeof window !== 'undefined' && localStorage.getItem('userSelectedLocationId') === updatedLoc.id)) {
                            handleSelectLocation(updatedLoc);
                        }
                    } else {
                        setUserLocations(prev => prev.filter(l => l.id !== updatedLoc.id));
                        if (savedLocation?.referencia === updatedLoc.referencia || (typeof window !== 'undefined' && localStorage.getItem('userSelectedLocationId') === updatedLoc.id)) {
                            setSavedLocation(null);
                        }
                    }
                }}
            />

            <OrderSidebar
                isOpen={orderSidebarOpen}
                onClose={() => setOrderSidebarOpen(false)}
                orderId={selectedOrderId}
            />

            {/* Modal de Confirmación de Identidad */}
            {showConfirmModal && pendingClient && (
                <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 overflow-hidden">
                    <div
                        className="absolute inset-0 bg-[#1F1A17]/50 backdrop-blur-[3px] transition-opacity duration-300 animate-in fade-in"
                        onClick={() => {
                            if (confirmingLogin) return
                            setShowConfirmModal(false)
                            setPendingClient(null)
                            setTimeout(() => phoneInputRef.current?.focus(), 120)
                        }}
                    />

                    <div className="relative bg-white rounded-3xl p-6 w-full max-w-sm shadow-2xl border border-[#E8E1D3] animate-in zoom-in-95 slide-in-from-bottom-6 duration-200">
                        <div className="text-center space-y-4">
                            <div
                                className="w-16 h-16 rounded-full flex items-center justify-center mx-auto overflow-hidden ring-2 ring-[#E8E1D3] shadow-xs"
                                style={
                                    pendingClient.photoURL
                                        ? undefined
                                        : { backgroundColor: getGoogleAvatarColor(pendingClient.id || pendingClient.celular || pendingClient.nombres) }
                                }
                            >
                                {pendingClient.photoURL ? (
                                    <img
                                        src={pendingClient.photoURL}
                                        alt={pendingClient.nombres || 'Cliente'}
                                        className="w-full h-full object-cover"
                                    />
                                ) : (
                                    <span className="text-white text-xl font-black tracking-tight select-none">
                                        {getClientInitials(pendingClient.nombres)}
                                    </span>
                                )}
                            </div>

                            <div className="space-y-1">
                                <h3 className="text-lg font-black tracking-tight text-[#1F1A17]">¿Eres tú?</h3>
                                <p className="text-xs font-medium text-[#6E655D]">
                                    Confirma tus datos para ingresar a tu cuenta.
                                </p>
                            </div>

                            <div className="bg-[#F9F5E9] rounded-2xl p-4 border border-[#E8E1D3] space-y-1">
                                <p className="text-base font-black text-[#1F1A17] leading-tight">
                                    {pendingClient.nombres || 'Cliente'}
                                </p>
                                <p className="text-xs font-bold text-[#6E655D] tabular-nums tracking-wide">
                                    {pendingClient.celular ? formatEcuadorianPhone(pendingClient.celular) : ''}
                                </p>
                            </div>

                            <div className="grid grid-cols-2 gap-2.5 pt-1">
                                <button
                                    type="button"
                                    disabled={confirmingLogin}
                                    onClick={() => {
                                        setShowConfirmModal(false)
                                        setPendingClient(null)
                                        setTimeout(() => phoneInputRef.current?.focus(), 120)
                                    }}
                                    className="w-full py-3 bg-[#F2ECE0] hover:bg-[#E8E1D3] text-[#1F1A17] font-bold rounded-full transition-all active:scale-[0.98] text-sm disabled:opacity-50"
                                >
                                    No, corregir
                                </button>
                                <button
                                    type="button"
                                    disabled={confirmingLogin}
                                    onClick={() => void handleConfirmExistingClient()}
                                    className="w-full py-3 bg-[#C11640] hover:bg-[#A31135] text-white font-extrabold rounded-full transition-all active:scale-[0.98] text-sm shadow-[0_8px_20px_rgba(193,22,64,0.22)] flex items-center justify-center gap-1.5 disabled:opacity-60"
                                >
                                    {confirmingLogin ? (
                                        <>
                                            <Loader2 size={15} className="animate-spin" />
                                            <span>Entrando...</span>
                                        </>
                                    ) : (
                                        <span>Sí, continuar</span>
                                    )}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}



            <ClientReviewsSidebar
                isOpen={showReviews}
                onClose={() => setShowReviews(false)}
                reviews={clientReviews}
                loading={loadingReviews}
                savingReviewId={savingReviewId}
                onSaveReview={handleSaveReview}
                formatDate={formatNotificationDate}
            />

            <ClientRecommendationsSidebar
                isOpen={showRecommendations}
                onClose={() => setShowRecommendations(false)}
                referrals={clientReferrals}
                referralStats={referralStats}
                walletBalance={walletBalance}
                loading={loadingRecommendations}
                formatDate={formatNotificationDate}
                onReferralClick={handleReferralClick}
                onRefresh={refreshRecommendations}
                isRefreshing={isRefreshingRecommendations}
            />

            <ReferralModal
                isOpen={referralModalOpen}
                onClose={() => setReferralModalOpen(false)}
                product={selectedReferralProduct}
                referralLink={selectedReferralLink}
                businessName={selectedReferralBusinessName}
            />

            <ClientFavoritesSidebar
                isOpen={showFavorites}
                onClose={() => setShowFavorites(false)}
                favorites={favoriteBusinesses}
                loading={loadingFavorites}
                onOpenBusiness={handleOpenFavoriteBusiness}
                onRemoveFavorite={handleRemoveFavoriteBusiness}
            />

            <ClientCouponsSidebar
                isOpen={showCoupons}
                onClose={() => setShowCoupons(false)}
                cards={couponCards}
                loading={loadingCoupons}
                formatDate={formatNotificationDate}
            />

            <ClientPersonalInfoSidebar
                isOpen={showPersonalInfo}
                onClose={() => setShowPersonalInfo(false)}
                user={user}
                saving={savingPersonalInfo}
                message={personalInfoMessage}
                onSave={handleSavePersonalInfo}
            />
        </div>
    )
}

'use client'

import React, { useState, useEffect, useRef, memo } from 'react'
import { Order, Delivery } from '@/types'
import { getNextStatus } from '@/components/WhatsAppUtils'
import { GOOGLE_MAPS_API_KEY } from '@/components/GoogleMap'
import {
    toSafeDate,
    getOrderDisplayTime,
    getStatusText,
    getActionIcon,
    getActionText,
    getDeliveryCoordinates,
    getDeliveryZone,
} from './dashboard-utils'

interface OrderCardProps {
    order: Order
    availableDeliveries: Delivery[]
    onStatusChange: (id: string, status: Order['status'], reason?: string) => void
    onDeliveryAssign: (id: string, deliveryId: string) => void
    onPaymentEdit: (order: Order) => void
    onWhatsAppDelivery: (order: Order) => void
    onPrint: (order: Order, silent?: boolean) => void
    onDeliveryStatusClick: (order: Order) => void
    onEdit: (order: Order) => void
    onDelete: (orderId: string) => void
    onCustomerClick: (order: Order) => void
    onPreparationTimeChange?: (id: string, minutes: number) => void
    sectionKey?: string
    currentBusinessId?: string
    businessPhone?: string
    canChangeDelivery?: boolean
    canDeleteOrders?: boolean
    deliveryTimeMinutes?: number
    autoPrintOnConfirm?: boolean
    customerNote?: string
}

export const OrderCard = memo(function OrderCard({
    order,
    availableDeliveries,
    onStatusChange,
    onDeliveryAssign,
    onPaymentEdit,
    onWhatsAppDelivery,
    onPrint,
    onDeliveryStatusClick,
    onEdit,
    onDelete,
    onCustomerClick,
    onPreparationTimeChange,
    sectionKey,
    currentBusinessId,
    businessPhone,
    canChangeDelivery,
    canDeleteOrders,
    deliveryTimeMinutes,
    autoPrintOnConfirm,
    customerNote
}: OrderCardProps) {
    const nextStatus = getNextStatus(order.status)
    const getOrderTargetDate = () => {
        const date = order.timing?.scheduledDate
            ? toSafeDate(order.timing.scheduledDate)
            : toSafeDate(order.createdAt)

        if (order.timing?.scheduledTime) {
            const [hours, minutes] = order.timing.scheduledTime.split(':').map(Number)
            if (!Number.isNaN(hours) && !Number.isNaN(minutes)) {
                date.setHours(hours, minutes, 0, 0)
            }
        }

        return date
    }
    const defaultPrepTime = deliveryTimeMinutes ?? 30
    const [localPrepTime, setLocalPrepTime] = useState<number>(order.preparationTime ?? defaultPrepTime)

    useEffect(() => {
        setLocalPrepTime(order.preparationTime ?? defaultPrepTime)
    }, [order.preparationTime, defaultPrepTime])

    const handleStepPrepTime = (delta: number, e: React.MouseEvent) => {
        e.stopPropagation()
        const nextTime = Math.max(5, (localPrepTime ?? defaultPrepTime) + delta)
        if (nextTime === localPrepTime) return
        setLocalPrepTime(nextTime)
        onPreparationTimeChange?.(order.id, nextTime)
    }

    const isWithinDeliveryTimeWindow = () => {
        if (!['confirmed', 'preparing'].includes(order.status)) return false
        const windowMinutes = order.preparationTime ?? deliveryTimeMinutes ?? 30
        const diffMinutes = (getOrderTargetDate().getTime() - Date.now()) / 60000
        return diffMinutes <= windowMinutes
    }
    const showReadyAction = ['confirmed', 'preparing'].includes(order.status)
    const primaryActionStatus = showReadyAction ? 'ready' : (order.status === 'confirmed' ? null : nextStatus)
    const primaryActionLabel = showReadyAction ? '¿Listo?' : (primaryActionStatus ? getActionText(primaryActionStatus) : '')
    const isDelivery = order.delivery?.type === 'delivery'
    const isPickup = order.delivery?.type === 'pickup'

    // Detectar si el pedido es compartido multi-tienda y separar ítems propios vs de otra tienda
    const effectiveBizId = currentBusinessId || ''
    const primaryOrderBizId = order.businessId || ''
    const orderInvolvedBizIds = Array.from(
        new Set(
            [
                primaryOrderBizId,
                ...(Array.isArray((order as any).businessIds) ? (order as any).businessIds : []),
                ...(order.items || []).map((it: any) => it?.originalBusinessId || primaryOrderBizId)
            ].filter(Boolean)
        )
    )
    const isSharedOrder = orderInvolvedBizIds.length > 1 || (Boolean(effectiveBizId) && Boolean(primaryOrderBizId) && effectiveBizId !== primaryOrderBizId)
    const isOwnOrderItem = (item: any) => {
        if (!isSharedOrder || !effectiveBizId) return true
        const itemBizId = item?.originalBusinessId || primaryOrderBizId
        return itemBizId === effectiveBizId
    }
    const getItemOtherStoreLabel = (item: any) => {
        if (item?.originalBusinessName) return item.originalBusinessName
        if (order.businessSnapshot?.name && (item?.originalBusinessId || primaryOrderBizId) === primaryOrderBizId) {
            return order.businessSnapshot.name
        }
        return 'Otra tienda'
    }
    const getItemStoreAmount = (item: any) =>
        (item.storeReceives ?? (item.price && item.commission ? item.price - item.commission : (item.product?.basePrice || item.product?.price || item.price || 0))) * (item.quantity || 1)
    const ownItemsForSubtotal = isSharedOrder && effectiveBizId
        ? (order.items || []).filter(isOwnOrderItem)
        : (order.items || [])
    const ownStoreSubtotal = ownItemsForSubtotal.reduce((acc: number, item: any) => acc + getItemStoreAmount(item), 0)
    const [isExpanded, setIsExpanded] = useState(false)
    const [statusMenuOpen, setStatusMenuOpen] = useState(false)
    const [menuView, setMenuView] = useState<'main' | 'statuses' | 'whatsapp'>('main')
    const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false)
    const [discardReason, setDiscardReason] = useState('')
    const [deliveryInfoExpanded, setDeliveryInfoExpanded] = useState(false)
    const [isSubmittingStatus, setIsSubmittingStatus] = useState(false)
    const statusMenuRef = useRef<HTMLDivElement>(null)
    const assignedDelivery = (order.delivery?.assignedDeliveryData as any) || availableDeliveries.find(d => d.id === order.delivery?.assignedDelivery)
    const deliveryLabel = order.delivery?.assignedDelivery
        ? assignedDelivery?.nombres || order.delivery?.assignedDeliveryData?.nombres || 'Delivery asignado'
        : 'Buscando delivery'
    const deliveryLabelClass = !order.delivery?.assignedDelivery
        ? 'bg-gray-100 text-gray-600 border-gray-200'
        : order.delivery?.acceptanceStatus === 'accepted'
            ? 'bg-green-100 text-green-700 border-green-200'
            : 'bg-yellow-100 text-yellow-800 border-yellow-200'
    const deliveryLabelTitle = !order.delivery?.assignedDelivery
        ? 'Buscando delivery'
        : order.delivery?.acceptanceStatus === 'accepted'
            ? 'Delivery confirmado'
            : 'Esperando confirmacion del delivery'
    const fulfillmentLabel = isPickup ? 'Retiro en tienda' : deliveryLabel
    const fulfillmentLabelClass = isPickup ? 'bg-blue-100 text-blue-700 border-blue-200' : deliveryLabelClass
    const fulfillmentLabelTitle = isPickup ? 'Retiro en tienda' : deliveryLabelTitle
    const showInlineStatusTag = sectionKey === 'delivered-group'
    const inlineStatusClass = order.status === 'ready'
        ? 'bg-green-50 text-green-700 border-green-200'
        : order.status === 'on_way'
            ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
            : 'bg-gray-100 text-gray-700 border-gray-200'

    // Only compute map data when expanded
    const deliveryCoordinates = isExpanded ? getDeliveryCoordinates(order) : null
    const deliveryZone = isExpanded ? getDeliveryZone(order) : ''
    const deliveryCost = order.delivery?.deliveryCost !== undefined
        ? order.delivery.deliveryCost
        : (parseFloat(order.delivery?.tarifa || (order.delivery as any)?.selectedLocation?.tarifa || '0') || 0)
    const deliveryMapsUrl = deliveryCoordinates
        ? `https://www.google.com/maps/search/?api=1&query=${deliveryCoordinates.lat},${deliveryCoordinates.lng}`
        : undefined
    const deliveryMapImageUrl = deliveryCoordinates
        ? `https://maps.googleapis.com/maps/api/staticmap?center=${deliveryCoordinates.lat},${deliveryCoordinates.lng}&zoom=16&size=600x180&scale=2&maptype=roadmap&markers=color:red%7C${deliveryCoordinates.lat},${deliveryCoordinates.lng}&key=${GOOGLE_MAPS_API_KEY}`
        : undefined

    // Prevent scroll when modal is open
    useEffect(() => {
        if (confirmDiscardOpen) {
            document.body.style.overflow = 'hidden'
        } else {
            document.body.style.overflow = ''
        }
        return () => {
            document.body.style.overflow = ''
        }
    }, [confirmDiscardOpen])

    useEffect(() => {
        if (!statusMenuOpen) {
            setMenuView('main')
            return
        }

        const handleClickOutside = (event: MouseEvent) => {
            if (!statusMenuRef.current?.contains(event.target as Node)) {
                setStatusMenuOpen(false)
                setMenuView('main')
            }
        }

        document.addEventListener('mousedown', handleClickOutside)
        return () => document.removeEventListener('mousedown', handleClickOutside)
    }, [statusMenuOpen])

    // Urgency check
    const isUrgent = () => {
        // Only for active orders that are not ready or delivered
        if (['ready', 'delivered', 'completed', 'cancelled'].includes(order.status)) return false;

        const now = new Date();
        let targetDate = new Date();

        if (order.timing?.scheduledTime) {
            const [hours, minutes] = order.timing.scheduledTime.split(':').map(Number);
            targetDate.setHours(hours, minutes, 0, 0);
        } else {
            return false;
        }

        const diffInMinutes = (targetDate.getTime() - now.getTime()) / 60000;
        return diffInMinutes <= 5;
    }

    const urgent = isUrgent();

    // Sort items: non-zero price first, then zero price
    const sortedItems = [...(order.items || [])].sort((a: any, b: any) => {
        const priceA = (a.price || a.product?.price || 0) * a.quantity;
        const priceB = (b.price || b.product?.price || 0) * b.quantity;

        if (priceA === 0 && priceB !== 0) return 1;
        if (priceA !== 0 && priceB === 0) return -1;
        return 0; // Keep original order if both are zero or both are non-zero
    });
    const isOptimistic = Boolean((order as any)._isOptimistic)
    const isPrinted = Boolean(order.isPrinted || (order as any).printed || order.printedAt)

    const handlePrintClick = (e: React.MouseEvent) => {
        e.stopPropagation()
        if (isPrinted) {
            if (!window.confirm('¿Desea volver a imprimir esta orden?')) {
                return
            }
        }
        onPrint(order)
    }

    return (
        <div className={`bg-white rounded-xl shadow-sm border transition-all ${isOptimistic ? 'border-dashed border-amber-300 opacity-75' : 'border-gray-100'} ${statusMenuOpen ? 'relative z-30' : ''} ${urgent && !isOptimistic ? 'animate-pulse border-red-300 ring-2 ring-red-100' : ''}`}>
            {/* Confirmation Modal for Discard */}
            {confirmDiscardOpen && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center p-4" onClick={(e) => e.stopPropagation()}>
                    <div
                        className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-in fade-in duration-300"
                        onClick={() => {
                            setConfirmDiscardOpen(false)
                            setDiscardReason('')
                        }}
                    />

                    <div className="relative bg-white w-full max-w-sm rounded-2xl shadow-2xl p-6 flex flex-col items-center text-center animate-in zoom-in-95 duration-200">
                        <div className="w-16 h-16 bg-red-50 text-red-600 rounded-full flex items-center justify-center mb-4">
                            <i className="bi bi-trash3 text-2xl"></i>
                        </div>

                        <h4 className="text-xl font-bold text-gray-900 mb-2">
                            {order.createdByAdmin ? '¿Descartar pedido?' : '¿Cancelar pedido?'}
                        </h4>
                        <p className="text-sm text-gray-500 mb-6 px-2">
                            {order.createdByAdmin
                                ? 'Se marcará como descartado y desaparecerá de la lista activa. Por favor selecciona el motivo.'
                                : 'Se marcará como cancelado y se actualizará el estado del pedido. Por favor selecciona el motivo.'}
                        </p>

                        {/* Reason Selector */}
                        <div className="w-full mb-6">
                            <label className="block text-xs uppercase tracking-wider text-gray-400 font-bold mb-2 text-left ml-1">
                                {order.createdByAdmin ? 'Motivo del descarte' : 'Motivo de la cancelación'}
                            </label>
                            <select
                                value={discardReason}
                                onChange={(e) => setDiscardReason(e.target.value)}
                                className="w-full bg-gray-50 border border-gray-200 rounded-xl py-3 px-4 text-sm outline-none focus:ring-2 focus:ring-red-100 focus:border-red-300 transition-all font-medium"
                            >
                                <option value="">Selecciona un motivo...</option>
                                <option value="Cliente no responde">Cliente no responde</option>
                                <option value="Sin stock de productos">Sin stock de productos</option>
                                <option value="Fuera de zona de cobertura">Fuera de zona de cobertura</option>
                                <option value="Pedido duplicado">Pedido duplicado</option>
                                <option value="Fallo en el pago">Fallo en el pago</option>
                                <option value="Otro">Otro motivo</option>
                            </select>
                        </div>

                        <div className="flex gap-3 w-full">
                            <button
                                onClick={() => {
                                    setConfirmDiscardOpen(false)
                                    setDiscardReason('')
                                }}
                                className="flex-1 py-3 text-sm font-bold text-gray-600 bg-gray-100 rounded-xl hover:bg-gray-200 transition-colors"
                            >
                                Cancelar
                            </button>
                            <button
                                onClick={() => {
                                    onStatusChange(order.id, 'cancelled', discardReason || 'Sin motivo especificado')
                                    setConfirmDiscardOpen(false)
                                    setDiscardReason('')
                                    setStatusMenuOpen(false)
                                }}
                                className="flex-1 py-3 text-sm font-bold text-white bg-red-600 rounded-xl hover:bg-red-700 transition-colors shadow-lg shadow-red-100 disabled:opacity-50 disabled:cursor-not-allowed disabled:shadow-none"
                                disabled={!discardReason}
                            >
                                Confirmar
                            </button>
                        </div>
                    </div>
                </div>
            )}
            {/* Card Header: Time & Status */}
            <div
                className={`px-4 py-3 border-b cursor-pointer transition-colors ${isExpanded ? 'border-gray-200 bg-gray-200 hover:bg-gray-200' : 'border-gray-50 bg-gray-50/50 hover:bg-gray-100'}`}
                onClick={() => setIsExpanded(!isExpanded)}
            >
                {/* First Row: Customer, Time & Buttons */}
                <div className="flex justify-between items-center mb-2">
                    <div className="flex items-center gap-3">
                        {/* Column for expand/collapse chevron + mobile icon */}
                        <div className="flex flex-col items-center shrink-0 mt-1 mr-1">
                            <i className={`bi bi-chevron-${isExpanded ? 'up' : 'down'} text-gray-400 text-xs transform transition-transform duration-200`}></i>
                            {!order.createdByAdmin && (
                                <i className="bi bi-phone text-blue-500 text-[10px] mt-0.5" title="Pedido del cliente (Checkout)"></i>
                            )}
                        </div>

                        <div className="flex flex-col">
                            <span className="text-sm sm:text-base font-bold text-gray-900 flex items-center gap-2">
                                {order.customer?.name || "Cliente"}
                                {Boolean(order.customer?.telegramChatId || (order as any).telegramChatId) && (
                                    <i 
                                        className="bi bi-patch-check-fill text-[#229ED9] text-sm shrink-0" 
                                        title="Cliente con Telegram vinculado"
                                    ></i>
                                )}
                                {customerNote && (
                                    <i 
                                        className="bi bi-exclamation-circle-fill text-amber-500 animate-pulse cursor-help" 
                                        title={`Nota de cliente: ${customerNote}`}
                                    ></i>
                                )}
                            </span>

                            <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                                <i className={`bi ${order.timing?.type === 'scheduled' ? 'bi-clock' : 'bi-lightning-fill'} ${order.timing?.type === 'scheduled' ? 'text-blue-600' : 'text-yellow-500'}`}></i>
                                <span className="font-mono text-sm sm:font-medium text-gray-600">
                                    {getOrderDisplayTime(order)}
                                </span>
                                {isSharedOrder && (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/80 text-[10px] font-bold leading-none">
                                        <i className="bi bi-arrow-left-right text-[9px]" />
                                        Compartido
                                    </span>
                                )}
                            </div>
                        </div>
                    </div>

                    <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <div className={`flex items-center gap-1 ${isOptimistic ? 'pointer-events-none opacity-40' : ''}`}>
                        {/* Advance Status */}
                        {primaryActionStatus && (
                            <button
                                disabled={isSubmittingStatus}
                                onClick={() => {
                                    if (isSubmittingStatus) return;
                                    setIsSubmittingStatus(true);
                                    try {
                                        // Si el siguiente estado es 'confirmed', verificar el tipo de timing
                                        if (primaryActionStatus === 'confirmed') {
                                            onStatusChange(order.id, 'confirmed');
                                            
                                            // Imprimir automáticamente (silenciosamente) solo si no fue impresa previamente
                                            if (autoPrintOnConfirm && !isPrinted) {
                                                setTimeout(() => {
                                                    onPrint(order, true);
                                                }, 500);
                                            }
                                        } else {
                                            onStatusChange(order.id, primaryActionStatus);
                                        }
                                    } finally {
                                        setTimeout(() => setIsSubmittingStatus(false), 1200);
                                    }
                                }}
                                className={`flex items-center gap-1 rounded-lg transition-colors ${isSubmittingStatus ? 'opacity-50 pointer-events-none' : ''} ${showReadyAction
                                    ? 'px-2 py-1.5 text-xs font-bold text-purple-600 hover:text-purple-700 hover:bg-purple-50'
                                    : primaryActionStatus === 'confirmed'
                                        ? 'px-3 py-1.5 text-xs font-bold bg-green-600 text-white hover:bg-green-700 shadow-sm'
                                        : 'p-1.5 text-lg hover:bg-white hover:shadow-md'
                                    }`}
                                title={primaryActionLabel}
                            >
                                {(primaryActionStatus === 'confirmed' || showReadyAction) ? (
                                    <>
                                        <span>{primaryActionLabel}</span>
                                        {!showReadyAction && <i className="bi bi-check2-circle"></i>}
                                    </>
                                ) : (
                                    <i className={`bi ${getActionIcon(primaryActionStatus)}`}></i>
                                )}
                            </button>
                        )}

                        {/* Preparing Button for Confirmed Scheduled Orders (within 30 minutes) */}
                        {false && (
                            <button
                                onClick={() => onStatusChange(order.id, 'preparing')}
                                className="flex items-center gap-1 px-3 py-1.5 text-xs font-bold bg-purple-600 text-white rounded-lg transition-colors shadow-sm hover:bg-purple-700"
                                title="Iniciar preparación"
                            >
                                <span>En preparación</span>
                                <i className="bi bi-fire"></i>
                            </button>
                        )}

                        {/* Discard Button for Pending Orders */}
                        {order.status === 'pending' && (
                            <button
                                onClick={() => setConfirmDiscardOpen(true)}
                                className="p-1.5 text-lg text-gray-400 bg-gray-50 border border-gray-100 rounded-lg hover:bg-gray-100 transition-colors shadow-sm"
                                title="Descartar pedido"
                            >
                                <i className="bi bi-x-lg"></i>
                            </button>
                        )}

                        {/* Print Button */}
                        {order.status !== 'pending' && order.status !== 'cancelled' && order.status !== 'borrador' && (
                            <button
                                type="button"
                                onClick={handlePrintClick}
                                className={`p-1.5 text-lg rounded-lg transition-all ${
                                    isPrinted
                                        ? 'text-gray-300 hover:text-gray-500 hover:bg-gray-100'
                                        : 'text-gray-500 hover:text-gray-800 hover:bg-gray-200/60'
                                }`}
                                title={isPrinted ? '¿Desea volver a imprimir esta orden?' : 'Imprimir ticket'}
                            >
                                <i className="bi bi-printer"></i>
                            </button>
                        )}

                        {/* Status Select Menu */}
                        {showInlineStatusTag && (
                            <span
                                className={`inline-flex h-7 items-center rounded-lg border px-2 text-[11px] font-bold leading-none ${inlineStatusClass}`}
                                title={getStatusText(order.status)}
                            >
                                {getStatusText(order.status)}
                            </span>
                        )}

                        <div className="relative" ref={statusMenuRef}>
                            <button
                                onClick={() => setStatusMenuOpen(!statusMenuOpen)}
                                className={`p-1.5 text-lg rounded-lg transition-all hover:bg-gray-100 ${statusMenuOpen ? 'bg-gray-100' : ''}`}
                                title="Opciones del pedido"
                            >
                                <i className="bi bi-three-dots-vertical"></i>
                            </button>

                            {statusMenuOpen && (
                                <div className="absolute right-0 top-full mt-1 w-56 bg-white rounded-xl shadow-xl border border-gray-100 z-30 py-1.5 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
                                    {menuView === 'main' && (
                                        <div className="animate-in slide-in-from-left-2 duration-150">
                                            <button
                                                onClick={() => {
                                                    onEdit(order)
                                                    setStatusMenuOpen(false)
                                                }}
                                                className="w-full text-left px-3.5 py-2 text-sm text-gray-700 hover:bg-gray-50 transition-colors flex items-center gap-2.5 font-medium"
                                            >
                                                <i className="bi bi-pencil text-blue-500 text-base"></i>
                                                Editar
                                            </button>

                                            <button
                                                onClick={() => setMenuView('whatsapp')}
                                                className="w-full text-left px-3.5 py-2 text-sm text-gray-700 hover:bg-gray-50 transition-colors flex items-center justify-between font-medium group"
                                            >
                                                <div className="flex items-center gap-2.5">
                                                    <i className="bi bi-whatsapp text-green-500 text-base"></i>
                                                    <span>WhatsApp</span>
                                                </div>
                                                <i className="bi bi-chevron-right text-xs text-gray-400 group-hover:translate-x-0.5 transition-transform"></i>
                                            </button>

                                            <button
                                                onClick={() => {
                                                    if (order.createdByAdmin) {
                                                        onDelete(order.id)
                                                    } else {
                                                        setConfirmDiscardOpen(true)
                                                    }
                                                    setStatusMenuOpen(false)
                                                }}
                                                className="w-full text-left px-3.5 py-2 text-sm text-red-600 hover:bg-red-50 transition-colors flex items-center gap-2.5 font-medium"
                                            >
                                                <i className={`bi ${order.createdByAdmin ? 'bi-trash text-red-500' : 'bi-x-circle text-red-500'} text-base`}></i>
                                                {order.createdByAdmin ? 'Eliminar' : 'Cancelar'}
                                            </button>

                                            <div className="my-1 border-t border-gray-100"></div>

                                            <button
                                                onClick={() => setMenuView('statuses')}
                                                className="w-full text-left px-3.5 py-2 text-sm text-gray-700 hover:bg-gray-50 transition-colors flex items-center justify-between font-medium group"
                                            >
                                                <div className="flex items-center gap-2.5">
                                                    <i className="bi bi-arrow-repeat text-purple-500 text-base"></i>
                                                    <span>Estados</span>
                                                </div>
                                                <i className="bi bi-chevron-right text-xs text-gray-400 group-hover:translate-x-0.5 transition-transform"></i>
                                            </button>
                                        </div>
                                    )}

                                    {menuView === 'whatsapp' && (
                                        <div className="animate-in slide-in-from-right-2 duration-150">
                                            <button
                                                onClick={() => setMenuView('main')}
                                                className="w-full text-left px-3 py-1.5 text-xs text-gray-500 hover:text-gray-900 hover:bg-gray-50 transition-colors flex items-center gap-1.5 font-semibold border-b border-gray-100 mb-1"
                                            >
                                                <i className="bi bi-arrow-left text-sm"></i>
                                                <span>Volver</span>
                                            </button>

                                            <button
                                                onClick={() => {
                                                    onCustomerClick(order)
                                                    setStatusMenuOpen(false)
                                                }}
                                                className="w-full text-left px-3.5 py-2 text-sm text-gray-700 hover:bg-green-50 hover:text-green-700 transition-colors flex items-center gap-2.5 font-medium"
                                            >
                                                <i className="bi bi-person-check text-green-600 text-base"></i>
                                                Cliente (Comprobante)
                                            </button>

                                            <button
                                                onClick={() => {
                                                    onWhatsAppDelivery(order)
                                                    setStatusMenuOpen(false)
                                                }}
                                                className="w-full text-left px-3.5 py-2 text-sm text-gray-700 hover:bg-indigo-50 hover:text-indigo-700 transition-colors flex items-center gap-2.5 font-medium"
                                            >
                                                <i className="bi bi-bicycle text-indigo-500 text-base"></i>
                                                Delivery
                                            </button>
                                        </div>
                                    )}

                                    {menuView === 'statuses' && (
                                        <div className="animate-in slide-in-from-right-2 duration-150">
                                            <button
                                                onClick={() => setMenuView('main')}
                                                className="w-full text-left px-3 py-1.5 text-xs text-gray-500 hover:text-gray-900 hover:bg-gray-50 transition-colors flex items-center gap-1.5 font-semibold border-b border-gray-100 mb-1"
                                            >
                                                <i className="bi bi-arrow-left text-sm"></i>
                                                <span>Volver</span>
                                            </button>

                                            <button
                                                onClick={() => {
                                                    onStatusChange(order.id, 'preparing')
                                                    setStatusMenuOpen(false)
                                                }}
                                                className="w-full text-left px-3.5 py-2 text-sm text-gray-700 hover:bg-purple-50 hover:text-purple-700 transition-colors flex items-center gap-2.5 font-medium"
                                            >
                                                <i className="bi bi-fire text-purple-500 text-base"></i>
                                                Preparando
                                            </button>

                                            <button
                                                onClick={() => {
                                                    onStatusChange(order.id, 'ready')
                                                    setStatusMenuOpen(false)
                                                }}
                                                className="w-full text-left px-3.5 py-2 text-sm text-gray-700 hover:bg-green-50 hover:text-green-700 transition-colors flex items-center gap-2.5 font-medium"
                                            >
                                                <i className="bi bi-box-seam text-green-500 text-base"></i>
                                                Listo para entrega
                                            </button>

                                            <button
                                                onClick={() => {
                                                    onStatusChange(order.id, 'delivered')
                                                    setStatusMenuOpen(false)
                                                }}
                                                className="w-full text-left px-3.5 py-2 text-sm text-gray-700 hover:bg-gray-100 hover:text-gray-900 transition-colors flex items-center gap-2.5 font-medium"
                                            >
                                                <i className="bi bi-check-all text-gray-500 text-base"></i>
                                                Entregado
                                            </button>

                                            <button
                                                onClick={() => {
                                                    setConfirmDiscardOpen(true)
                                                    setStatusMenuOpen(false)
                                                }}
                                                className="w-full text-left px-3.5 py-2 text-sm text-red-600 hover:bg-red-50 transition-colors flex items-center gap-2.5 font-medium border-t border-gray-50 mt-1"
                                            >
                                                <i className="bi bi-x-circle text-red-500 text-base"></i>
                                                Descartado
                                            </button>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                        </div>

                        {/* Spinner de carga cuando la orden se está guardando o actualizando */}
                        {(isOptimistic || (order as any)._hasPendingWrites) && (
                            <div 
                                className="flex items-center justify-center p-1 text-blue-600 animate-spin shrink-0" 
                                title="Guardando o actualizando pedido…"
                            >
                                <svg className="h-4 w-4" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3.5"></circle>
                                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                </svg>
                            </div>
                        )}
                    </div>
                </div>

                {!isExpanded && (
                    <div className="flex flex-col gap-0.5">
                        {sortedItems.map((item: any, idx) => {
                            const own = isOwnOrderItem(item)
                            return (
                                <div key={idx} className={`text-lg sm:text-sm leading-tight flex items-center gap-1.5 flex-wrap ${own ? 'text-gray-700 font-medium' : 'text-gray-400'}`}>
                                    <span>{item.quantity}x {item.variant || item.product?.name || item.name}</span>
                                    {isSharedOrder && !own && (
                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 font-semibold leading-none">
                                            De: {getItemOtherStoreLabel(item)}
                                        </span>
                                    )}
                                </div>
                            )
                        })}
                    </div>
                )}

                <div className="mt-2 flex items-center justify-between gap-2" onClick={(e) => e.stopPropagation()}>
                    {/* Indicador de tiempo de preparación con + y - */}
                    <div 
                        className="flex h-[20px] min-h-[20px] max-h-[20px] items-center gap-1 rounded-[3px] border border-gray-200 bg-white px-1.5 text-[11px] font-semibold text-gray-700 shadow-sm select-none"
                        title="Tiempo de preparación: el pedido estará listo en estos minutos"
                    >
                        <i className="bi bi-clock text-gray-400 text-[10px] shrink-0"></i>
                        <button
                            type="button"
                            onClick={(e) => handleStepPrepTime(-5, e)}
                            disabled={localPrepTime <= 5}
                            className="flex h-3.5 w-3.5 items-center justify-center rounded text-gray-500 hover:bg-gray-100 hover:text-gray-900 active:scale-90 font-bold transition-all disabled:opacity-25 disabled:pointer-events-none"
                            title="Restar 5 minutos"
                        >
                            −
                        </button>
                        <span className="font-mono font-bold text-gray-900 text-[11px] min-w-[24px] text-center">
                            {localPrepTime}m
                        </span>
                        <button
                            type="button"
                            onClick={(e) => handleStepPrepTime(5, e)}
                            className="flex h-3.5 w-3.5 items-center justify-center rounded text-gray-500 hover:bg-gray-100 hover:text-gray-900 active:scale-90 font-bold transition-all"
                            title="Sumar 5 minutos"
                        >
                            +
                        </button>
                    </div>

                    {(isDelivery || isPickup) && (
                        <button
                            type="button"
                            onClick={() => {
                                if (isDelivery) {
                                    onDeliveryStatusClick(order)
                                }
                            }}
                            className={`flex h-[20px] min-h-[20px] max-h-[20px] w-36 items-center justify-center truncate rounded-[3px] border px-2 py-0 text-[11px] font-semibold leading-none shadow-[inset_0_0_0_1px_rgba(255,255,255,0.35)] transition-colors ${fulfillmentLabelClass} ${isDelivery ? 'cursor-pointer hover:brightness-95' : 'cursor-default'}`}
                            title={fulfillmentLabelTitle}
                        >
                            {fulfillmentLabel}
                        </button>
                    )}
                </div>
            </div>

            {/* Card Body */}
            {isExpanded && (
                <div className="p-4 bg-white animate-in slide-in-from-top-2 duration-200">
                    {/* Customer Info */}
                    <div className="flex justify-between items-start mb-4">
                        <div className="flex-1 pr-2">
                            {isDelivery && (
                                <div className="space-y-2">
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation()
                                            setDeliveryInfoExpanded(prev => !prev)
                                        }}
                                        className="group flex w-full max-w-full items-start gap-1.5 rounded-lg px-2 py-1.5 text-left text-sm text-gray-600 transition-colors hover:bg-red-50 hover:text-red-700"
                                        title={deliveryInfoExpanded ? 'Ocultar datos de entrega' : 'Ver datos de entrega'}
                                        aria-expanded={deliveryInfoExpanded}
                                    >
                                        <i className="bi bi-geo-alt-fill mt-0.5 flex-shrink-0 text-gray-400 group-hover:text-red-500"></i>
                                        <span className="line-clamp-2">{order.delivery?.references || (order.delivery as any)?.selectedLocation?.referencia || (order.delivery as any)?.reference || "Ubicación"}</span>
                                        <i className={`bi bi-chevron-${deliveryInfoExpanded ? 'up' : 'down'} mt-0.5 flex-shrink-0 text-[11px] text-gray-300 group-hover:text-red-500`}></i>
                                    </button>
                                    {deliveryInfoExpanded && (
                                        <div className="ml-2 overflow-hidden rounded-xl border border-red-100 bg-red-50/50 animate-in slide-in-from-top-1 duration-150">
                                            {deliveryMapImageUrl && deliveryMapsUrl ? (
                                                <a
                                                    href={deliveryMapsUrl}
                                                    target="_blank"
                                                    rel="noreferrer"
                                                    onClick={(e) => e.stopPropagation()}
                                                    className="block"
                                                    title="Abrir ubicacion en Maps"
                                                >
                                                    <img
                                                        src={deliveryMapImageUrl}
                                                        alt="Mapa de entrega"
                                                        className="h-36 w-full object-cover"
                                                        loading="lazy"
                                                    />
                                                </a>
                                            ) : (
                                                <div className="flex h-24 items-center justify-center gap-2 text-sm font-medium text-gray-500">
                                                    <i className="bi bi-map text-gray-300"></i>
                                                    Sin coordenadas
                                                </div>
                                            )}

                                            <div className="flex flex-col items-end p-3 text-right text-sm">
                                                <p className="font-semibold text-gray-900">{deliveryZone}</p>
                                                <p className="font-semibold text-gray-900">${deliveryCost.toFixed(2)}</p>
                                            </div>

                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Notes - Show only if exists */}
                    {order.notas && order.notas.trim() && (
                        <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                            <div className="flex items-start gap-2">
                                <i className="bi bi-sticky text-amber-600 mt-0.5 flex-shrink-0"></i>
                                <div className="flex-1">
                                    <p className="text-sm font-medium text-amber-800 mb-1">Notas</p>
                                    <p className="text-sm text-amber-700 whitespace-pre-wrap">{order.notas}</p>
                                </div>
                            </div>
                        </div>
                    )}

                    {order.notaImageUrl && (
                        <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                            <div className="flex items-start gap-2">
                                <i className="bi bi-image text-amber-600 mt-0.5 flex-shrink-0"></i>
                                <div className="flex-1">
                                    <p className="text-sm font-medium text-amber-800 mb-2">Imagen de nota</p>
                                    <img src={order.notaImageUrl} alt="Imagen de nota" className="max-h-48 w-full object-contain rounded-md border border-amber-200 bg-white" />
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Items */}
                    <div className="space-y-2 mb-4">
                        {isSharedOrder && (
                            <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                                Tus productos a preparar
                            </p>
                        )}
                        {order.items?.filter(isOwnOrderItem).map((item: any, idx: number) => (
                            <div key={`own-${idx}`} className="flex justify-between text-base">
                                <span className="text-gray-700">
                                    <span className="font-medium text-gray-900">{item.quantity}x</span> {item.variant || item.product?.name || item.name}
                                </span>
                                <div className="flex flex-col items-end">
                                    <span className="text-emerald-600 font-bold text-sm">
                                        ${getItemStoreAmount(item).toFixed(2)}
                                    </span>
                                    {((item.price || item.product?.price || 0) * (item.quantity || 1) > getItemStoreAmount(item)) && (
                                        <span className="text-[9px] text-gray-400 font-medium">Público: ${((item.price || item.product?.price || 0) * item.quantity).toFixed(2)}</span>
                                    )}
                                </div>
                            </div>
                        ))}

                        {isSharedOrder && order.items?.some((it: any) => !isOwnOrderItem(it)) && (
                            <div className="pt-2 mt-2 border-t border-dashed border-gray-200 space-y-1.5">
                                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                                    De otra tienda (no preparar aquí)
                                </p>
                                {order.items?.filter((it: any) => !isOwnOrderItem(it)).map((item: any, idx: number) => (
                                    <div key={`other-${idx}`} className="flex justify-between items-center text-sm text-gray-400">
                                        <span>
                                            <span className="font-medium">{item.quantity}x</span> {item.variant || item.product?.name || item.name}
                                        </span>
                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 font-semibold shrink-0 ml-2">
                                            {getItemOtherStoreLabel(item)}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    <div className="border-t border-dashed border-gray-200 my-3"></div>

                    {/* Total & Payment */}
                    <div className="flex justify-between items-center mb-4">
                        <div className="flex items-center gap-2">
                            <button
                                onClick={() => onPaymentEdit(order)}
                                className={`flex items-center gap-1.5 px-2 py-1 rounded text-sm font-medium transition-colors ${order.payment?.paymentStatus === 'paid'
                                    ? 'bg-green-100 text-green-700'
                                    : order.payment?.paymentStatus === 'pre_validated'
                                        ? 'bg-violet-100 text-violet-700'
                                        : order.payment?.paymentStatus === 'rejected'
                                            ? 'bg-red-100 text-red-700'
                                            : 'bg-yellow-100 text-yellow-700'
                                    }`}
                            >
                                <i className={`bi ${order.payment?.method === 'transfer' ? 'bi-bank' :
                                    order.payment?.method === 'mixed' ? 'bi-cash-coin' : 'bi-cash'
                                    }`}></i>
                                <div className="flex flex-col items-start leading-tight">
                                    <span className="text-emerald-600 font-black">${(ownStoreSubtotal || order.total || 0).toFixed(2)}</span>
                                    {((order.total || 0) > (ownStoreSubtotal || order.total || 0)) && (
                                        <span className="text-[9px] text-gray-400 font-bold uppercase tracking-tighter">
                                            {isSharedOrder ? `Total pedido: $${(order.total || 0).toFixed(2)}` : `Público: $${(order.total || 0).toFixed(2)}`}
                                        </span>
                                    )}
                                </div>
                                <i className="bi bi-pencil-square text-xs opacity-50 ml-1"></i>
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
})

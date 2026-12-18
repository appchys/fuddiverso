'use client'

import React, { useEffect, useState } from 'react'
import { updateOrderStatus } from '@/lib/database'

export interface WhatsAppOrderNoticeCardProps {
  order: any
  timeLabel?: string
  defaultExpanded?: boolean
  expandTrigger?: number
  collapsible?: boolean
  showCustomerHeader?: boolean
  className?: string
  onAssignDelivery?: (order: any) => void
  onPrintOrder?: (order: any) => void
  onEditOrder?: (order: any) => void
  onUpdateOrderStatus?: (order: any, nextStatus: 'confirmed' | 'ready' | 'delivered') => void | Promise<void>
}

interface NoticeStatusAction {
  label: string
  nextStatus: 'confirmed' | 'ready' | 'delivered'
  btnClass: string
}

function resolveNoticeNextStatusAction(status?: string): NoticeStatusAction | null {
  switch (String(status || '').toLowerCase().trim()) {
    case 'borrador':
    case 'pending':
    case 'pendiente':
      return {
        label: '¿Confirmado?',
        nextStatus: 'confirmed',
        btnClass: 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700',
      }
    case 'confirmed':
    case 'confirmado':
    case 'preparing':
    case 'preparando':
    case 'en_preparacion':
      return {
        label: '¿Listo?',
        nextStatus: 'ready',
        btnClass: 'bg-violet-600 hover:bg-violet-700 text-white border-violet-700',
      }
    case 'ready':
    case 'listo':
    case 'on_way':
    case 'on_the_way':
    case 'en_camino':
      return {
        label: '¿Entregado?',
        nextStatus: 'delivered',
        btnClass: 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700',
      }
    default:
      return null
  }
}

function getOrderStatusLabel(status?: string): string {
  switch (String(status || '').toLowerCase()) {
    case 'borrador': return 'Borrador'
    case 'pending': return 'Pendiente'
    case 'confirmed': return 'Confirmado'
    case 'preparing': return 'Preparando'
    case 'ready': return 'Listo'
    case 'on_way': return 'En camino'
    case 'delivered': return 'Entregado'
    default: return 'Pedido creado'
  }
}

function resolveOrderTimeLabel(order: any): string {
  const raw = order?.createdAt ?? order?.timestamp
  if (!raw) return ''
  let date: Date | null = null
  if (raw instanceof Date) {
    date = raw
  } else if (typeof raw?.toDate === 'function') {
    date = raw.toDate()
  } else if (typeof raw?.seconds === 'number') {
    date = new Date(raw.seconds * 1000)
  } else if (typeof raw === 'number' || typeof raw === 'string') {
    date = new Date(raw)
  }
  if (!date || Number.isNaN(date.getTime())) return ''
  let hours = date.getHours()
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const period = hours >= 12 ? 'pm' : 'am'
  hours = hours % 12 || 12
  return `${hours}:${minutes} ${period}`
}

export function WhatsAppOrderNoticeCard({
  order,
  timeLabel,
  defaultExpanded = false,
  expandTrigger = 0,
  collapsible = true,
  showCustomerHeader = false,
  className = '',
  onAssignDelivery,
  onPrintOrder,
  onEditOrder,
  onUpdateOrderStatus,
}: WhatsAppOrderNoticeCardProps) {
  const [isExpanded, setIsExpanded] = useState(defaultExpanded)
  const [optimisticStatus, setOptimisticStatus] = useState<string | null>(null)
  const [updatingStatus, setUpdatingStatus] = useState(false)

  useEffect(() => {
    if (expandTrigger > 0) {
      setIsExpanded(true)
    }
  }, [expandTrigger])

  useEffect(() => {
    setOptimisticStatus(null)
  }, [order?.id, order?.status])

  if (!order) return null

  const effectiveStatus = optimisticStatus ?? order.status
  const nextStatusAction = resolveNoticeNextStatusAction(effectiveStatus)
  const canQuickUpdateStatus = Boolean(!order._fallbackSummary && order.id && nextStatusAction)

  const handleQuickStatusUpdate = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!nextStatusAction || updatingStatus || !order?.id) return
    const targetStatus = nextStatusAction.nextStatus
    setOptimisticStatus(targetStatus)
    setUpdatingStatus(true)
    try {
      if (onUpdateOrderStatus) {
        await onUpdateOrderStatus(order, targetStatus)
      } else {
        await updateOrderStatus(String(order.id), targetStatus)
      }
    } catch (err) {
      console.error('[WhatsAppOrderNoticeCard] Error actualizando estado:', err)
      setOptimisticStatus(null)
    } finally {
      setUpdatingStatus(false)
    }
  }

  const items = Array.isArray(order.items) ? order.items : []
  const isPickupOrder = order.delivery?.type === 'pickup'
  const hasDeliveryAssigned = Boolean(order.delivery?.assignedDelivery)
  const displayTime = timeLabel ?? resolveOrderTimeLabel(order)
  const isCreatedByAgent = Boolean(
    order?.createdByAgent ||
      order?.orderSource === 'ai_agent' ||
      order?.source === 'whatsapp_ai_agent' ||
      order?.source === 'instagram_ai_agent' ||
      order?.aiAgent?.created
  )
  const authorLabel = isCreatedByAgent
    ? 'Iris'
    : order?.createdByAdmin
      ? (order?.businessSnapshot?.name?.trim() || order?.businessName?.trim() || 'Tienda')
      : (order?.customer?.name?.trim() || order?.customerName?.trim() || order?.clientName?.trim() || 'Cliente')
  const canManageOrder = Boolean(
    !order._fallbackSummary && (onEditOrder || onAssignDelivery || onPrintOrder)
  )
  const showActions = canManageOrder && (collapsible ? isExpanded : true)

  return (
    <div
      onClick={
        collapsible && canManageOrder
          ? () => setIsExpanded((prev) => !prev)
          : undefined
      }
      title={
        collapsible && canManageOrder
          ? (isExpanded ? 'Clic para contraer opciones' : 'Clic para ver opciones del pedido')
          : undefined
      }
      className={`w-full bg-[#FFF4D2] border border-[#EFE0B0] rounded-xl px-3.5 py-2 text-xs text-amber-950 shadow-2xs space-y-1.5 ${
        collapsible && canManageOrder ? 'cursor-pointer hover:bg-[#FDECC0] transition-colors' : ''
      } ${className}`}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="font-black text-amber-950 inline-flex items-center gap-1.5">
          {order.timing?.type === 'scheduled' ? (
            <>
              <i className="bi bi-clock text-amber-700"></i>
              <span>
                {(() => {
                  const rawDate = order.timing?.scheduledDate
                  let dateObj: Date | null = null
                  if (rawDate instanceof Date) dateObj = rawDate
                  else if (typeof rawDate?.toDate === 'function') dateObj = rawDate.toDate()
                  else if (typeof rawDate?.seconds === 'number') dateObj = new Date(rawDate.seconds * 1000)
                  else if (typeof rawDate === 'string' && rawDate.trim()) {
                    const m = rawDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})/)
                    dateObj = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(rawDate)
                  }
                  let dateSuffix = ''
                  if (dateObj && !Number.isNaN(dateObj.getTime())) {
                    const now = new Date()
                    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
                    const targetStart = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate()).getTime()
                    const diffDays = Math.round((targetStart - todayStart) / (24 * 60 * 60 * 1000))
                    if (diffDays === 1) dateSuffix = 'mañana'
                    else if (diffDays > 1 || diffDays < 0) {
                      dateSuffix = new Intl.DateTimeFormat('es-EC', { day: 'numeric', month: 'short' }).format(dateObj)
                    }
                  }
                  const timeStr = order.timing?.scheduledTime ? String(order.timing.scheduledTime).trim() : ''
                  if (dateSuffix && timeStr) return `Programado · ${dateSuffix} ${timeStr}`
                  if (dateSuffix) return `Programado · ${dateSuffix}`
                  if (timeStr) return `Programado para ${timeStr}`
                  return 'Programado'
                })()}
              </span>
            </>
          ) : order._fallbackSummary && !order.timing?.type ? (
            <>
              <i className="bi bi-bag-check-fill text-amber-700"></i>
              <span>Pedido creado</span>
            </>
          ) : (
            <>
              <i className="bi bi-lightning-fill text-amber-600"></i>
              <span>Inmediato</span>
            </>
          )}
        </span>
        <div className="inline-flex items-center gap-1.5">
          {canQuickUpdateStatus && nextStatusAction ? (
            <button
              type="button"
              disabled={updatingStatus}
              onClick={handleQuickStatusUpdate}
              title={`Marcar pedido como ${getOrderStatusLabel(nextStatusAction.nextStatus)}`}
              className={`text-[10px] font-extrabold px-2.5 py-0.5 rounded-full border shadow-2xs transition-colors cursor-pointer disabled:opacity-60 ${nextStatusAction.btnClass}`}
            >
              {nextStatusAction.label}
            </button>
          ) : (
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white/80 text-amber-900 border border-[#E8D59C]">
              {getOrderStatusLabel(effectiveStatus)}
            </span>
          )}
          {onPrintOrder && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onPrintOrder(order)
              }}
              title="Imprimir pedido"
              className="inline-flex items-center justify-center p-1 text-amber-900/80 hover:text-amber-950 transition-colors cursor-pointer"
            >
              <i className="bi bi-printer text-base leading-none"></i>
            </button>
          )}
        </div>
      </div>

      {showCustomerHeader && (order.customer?.name || order.customerName) && (
        <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-amber-950 bg-white/55 border border-[#EFE0B0] rounded-lg px-2 py-1">
          <span className="inline-flex items-center gap-1.5 min-w-0">
            <i className="bi bi-person-fill text-amber-700 shrink-0"></i>
            <span className="truncate">{order.customer?.name || order.customerName}</span>
          </span>
          {order.customer?.phone && (
            <span className="text-[10px] font-semibold text-amber-900/75 shrink-0">
              {order.customer.phone}
            </span>
          )}
        </div>
      )}

      {items.length > 0 ? (
        <div className="space-y-0.5 text-[11px] text-amber-950/90">
          {items.map((it: any, i: number) => (
            <p key={i} className="leading-snug">
              <span className="font-bold">{it.quantity || 1}x</span>{' '}
              {it.productName || it.name || 'Producto'}
              {(it.variant || it.variantName) ? ` (${it.variant || it.variantName})` : ''}
            </p>
          ))}
        </div>
      ) : order._fallbackSummary ? (
        <p className="text-[11px] text-amber-950/90 leading-snug">{order._fallbackSummary}</p>
      ) : null}

      {order.recipient?.name && (
        <p className="text-[11px] text-amber-950 font-semibold flex items-center gap-1.5">
          <i className={`bi ${order.recipient.type === 'gift' ? 'bi-gift-fill text-pink-600' : 'bi-person-check-fill text-violet-700'} shrink-0`}></i>
          <span className="truncate">
            {order.recipient.type === 'gift' ? 'Regalo para:' : 'Recibe:'} {order.recipient.name}
            {order.recipient.phone ? ` · ${order.recipient.phone}` : ''}
          </span>
        </p>
      )}

      {order.delivery && (
        <p className="text-[11px] text-amber-900/80 flex items-center gap-1">
          <i className={`bi ${isPickupOrder ? 'bi-shop' : 'bi-geo-alt-fill'} shrink-0 text-amber-700`}></i>
          <span className="truncate">
            {isPickupOrder
              ? 'Recoger en tienda'
              : (order.delivery.references || order.delivery.address || 'Delivery')}
          </span>
        </p>
      )}

      <div className="flex items-center justify-between gap-3 pt-0.5">
        {typeof order.total === 'number' ? (
          <span className="font-black text-amber-950 text-xs">
            Total: ${order.total.toFixed(2)}
          </span>
        ) : (
          <span></span>
        )}
        <div className="text-[10px] text-amber-900/70 inline-flex items-center gap-1 ml-auto">
          {authorLabel && (
            <span
              title={isCreatedByAgent ? 'Pedido creado automáticamente por Iris' : undefined}
              className={`max-w-[120px] truncate inline-flex items-center gap-0.5 ${
                isCreatedByAgent ? 'font-semibold text-violet-700' : ''
              }`}
            >
              {isCreatedByAgent && <i className="bi bi-stars text-[10px]"></i>}
              <span>{authorLabel}</span>
            </span>
          )}
          {authorLabel && displayTime && <span>·</span>}
          {displayTime && <span>{displayTime}</span>}
        </div>
      </div>

      {showActions && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="pt-2 border-t border-[#EAD9A4] flex flex-wrap items-center gap-1.5 animate-in fade-in slide-in-from-top-1 duration-150"
        >
          {!isPickupOrder && onAssignDelivery && (
            <button
              type="button"
              onClick={() => onAssignDelivery(order)}
              className="flex-1 min-w-[110px] inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/90 hover:bg-white border border-[#E5D095] text-amber-950 text-[11px] font-bold shadow-2xs transition-colors cursor-pointer"
            >
              <i className={`bi bi-scooter ${hasDeliveryAssigned ? 'text-emerald-600' : 'text-amber-700'}`}></i>
              <span className="truncate">
                {hasDeliveryAssigned
                  ? (String(order.delivery?.assignedDeliveryData?.nombres || '').trim() || 'Delivery asignado')
                  : 'Asignar delivery'}
              </span>
            </button>
          )}
          {onEditOrder && (
            <button
              type="button"
              onClick={() => onEditOrder(order)}
              className="flex-1 min-w-[90px] inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/90 hover:bg-white border border-[#E5D095] text-amber-950 text-[11px] font-bold shadow-2xs transition-colors cursor-pointer"
            >
              <i className="bi bi-pencil-square text-amber-700"></i>
              <span>Editar</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}

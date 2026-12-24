'use client'

import React, { useState, useMemo, useEffect, useRef, memo } from 'react'
import { Order, Delivery } from '@/types'
import { getNextStatus } from '@/components/WhatsAppUtils'

// Helper functions
const getActionIcon = (status: string) => {
  switch (status) {
    case 'preparing': return 'bi-fire text-purple-500'
    case 'ready': return 'bi-check2 text-green-600'
    case 'on_way': return 'bi-bicycle text-indigo-500'
    case 'delivered': return 'bi-stars text-purple-500'
    default: return 'bi-arrow-right'
  }
}

const getActionText = (status: string, getStatusTextFn?: (status: string) => string) => {
  switch (status) {
    case 'confirmed': return 'Confirmar'
    case 'preparing': return 'Preparando'
    case 'ready': return 'Listo para la entrega'
    case 'on_way': return 'En camino'
    case 'delivered': return 'Entregado'
    default: return getStatusTextFn ? getStatusTextFn(status) : status
  }
}

// Helper to convert Firestore timestamp to Date
const toSafeDate = (val: any): Date => {
  if (!val) return new Date()
  if (val.seconds) return new Date(val.seconds * 1000)
  if (typeof val === 'string') return new Date(val)
  if (val instanceof Date) return val
  return new Date()
}

// Helper to get the display time for an order
const getOrderDisplayTime = (order: Order) => {
  try {
    if (order.timing?.scheduledTime) {
      const time = order.timing.scheduledTime;
      if (order.timing.scheduledDate) {
        const date = toSafeDate(order.timing.scheduledDate);
        const now = new Date();
        const isToday = date.getDate() === now.getDate() && 
                        date.getMonth() === now.getMonth() && 
                        date.getFullYear() === now.getFullYear();
        
        if (isToday) return time;
        
        // Formato: "15 may - 14:30"
        const dateStr = date.toLocaleDateString('es-EC', { day: 'numeric', month: 'short' });
        return `${dateStr} - ${time}`;
      }
      return time;
    }
    const date = toSafeDate(order.createdAt);
    return date.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch (e) {
    return '--:--';
  }
}

interface OrderCardProps {
  order: Order
  availableDeliveries: Delivery[]
  onStatusChange: (id: string, status: Order['status'], reason?: string) => void
  onDeliveryAssign: (id: string, deliveryId: string) => void
  onPaymentEdit: () => void
  onWhatsAppDelivery: () => void
  onPrint: (silent?: boolean) => void
  onDeliveryStatusClick: (order: Order) => void
  onEdit: () => void
  onDelete: () => void
  onCustomerClick: () => void
  businessPhone?: string
  canDeleteOrders?: boolean
  autoPrintOnConfirm?: boolean
  getStatusText?: (status: string) => string
}

// Componente OrderCard desacoplado para conservar el estado de apertura y evitar desmontajes cíclicos
const OrderCard = memo(function OrderCard({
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
  businessPhone,
  canDeleteOrders,
  autoPrintOnConfirm = true,
  getStatusText
}: OrderCardProps) {
  const nextStatus = getNextStatus(order.status)
  const isDelivery = order.delivery?.type === 'delivery'
  const isPickup = order.delivery?.type === 'pickup'
  const [isExpanded, setIsExpanded] = useState(false)
  const [statusMenuOpen, setStatusMenuOpen] = useState(false)
  const [menuView, setMenuView] = useState<'main' | 'statuses' | 'whatsapp'>('main')
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false)
  const [discardReason, setDiscardReason] = useState('')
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

  return (
    <div className={`bg-white rounded-xl shadow-sm border border-gray-100 transition-colors ${statusMenuOpen ? 'relative z-30' : ''} ${urgent ? 'animate-pulse border-red-300 ring-2 ring-red-100' : ''}`}>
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

                      <h4 className="text-xl font-bold text-gray-900 mb-2">¿Descartar pedido?</h4>
                      <p className="text-sm text-gray-500 mb-6 px-2">
                          Se marcará como descartado y desaparecerá de la lista activa. Por favor selecciona el motivo.
                      </p>

                      {/* Reason Selector */}
                      <div className="w-full mb-6">
                          <label className="block text-xs uppercase tracking-wider text-gray-400 font-bold mb-2 text-left ml-1">
                              Motivo del descarte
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
              className={`px-4 py-3 border-b flex justify-between items-start cursor-pointer transition-colors ${isExpanded ? 'border-gray-200 bg-gray-200 hover:bg-gray-200' : 'border-gray-50 bg-gray-50/50 hover:bg-gray-100'}`}
              onClick={() => setIsExpanded(!isExpanded)}
          >
              <div className="flex flex-col">
                  <div className="flex items-start gap-2">
                      {/* Column for expand/collapse chevron + mobile icon */}
                      <div className="flex flex-col items-center shrink-0 mt-1 mr-1">
                          <i className={`bi bi-chevron-${isExpanded ? 'up' : 'down'} text-gray-400 text-xs transform transition-transform duration-200`}></i>
                          {!order.createdByAdmin && (
                              <i className="bi bi-phone text-blue-500 text-[10px] mt-0.5" title="Pedido del cliente (Checkout)"></i>
                          )}
                      </div>

                      <span className="text-sm sm:text-base font-bold text-gray-900 flex items-center gap-2">
                          {order.customer?.name || "Cliente"}
                          {Boolean(order.customer?.telegramChatId || (order as any).telegramChatId) && (
                              <i 
                                  className="bi bi-patch-check-fill text-[#229ED9] text-sm shrink-0" 
                                  title="Cliente con Telegram vinculado"
                              ></i>
                          )}
                      </span>
                  </div>

                  <div className="flex items-center gap-2 mt-1 ml-5">
                      <i className={`bi ${order.timing?.type === 'scheduled' ? 'bi-clock' : 'bi-lightning-fill'} ${order.timing?.type === 'scheduled' ? 'text-blue-600' : 'text-yellow-500'}`}></i>
                      <span className="font-mono text-sm sm:font-medium text-gray-600">
                          {getOrderDisplayTime(order)}
                      </span>
                  </div>

                  {!isExpanded && (
                      <div className="flex flex-col gap-0.5 mt-1 ml-5 min-w-0">
                          {sortedItems.map((item: any, idx) => {
                              return (
                                  <div key={idx} className="text-xs sm:text-[10px] leading-tight text-gray-600">
                                      {item.quantity}x {item.variant || item.product?.name || item.name}
                                  </div>
                              )
                          })}
                      </div>
                  )}
              </div>

              <div className="flex flex-col items-end gap-2">
                  <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>
                      {/* Advance Status */}
                      {nextStatus && (
                          <button
                              onClick={() => {
                                  onStatusChange(order.id, nextStatus);
                                  if (nextStatus === 'confirmed' && autoPrintOnConfirm) {
                                      setTimeout(() => {
                                          onPrint(true);
                                      }, 500);
                                  }
                              }}
                              className={`flex items-center gap-1 rounded-lg transition-colors shadow-sm ${nextStatus === 'confirmed'
                                  ? 'px-3 py-1.5 text-xs font-bold bg-green-600 text-white hover:bg-green-700'
                                  : 'p-1.5 text-lg hover:bg-white hover:shadow-md'
                                  }`}
                              title={getActionText(nextStatus, getStatusText)}
                          >
                              {nextStatus === 'confirmed' ? (
                                  <>
                                      <span>{getActionText(nextStatus, getStatusText)}</span>
                                      <i className="bi bi-check2-circle"></i>
                                  </>
                              ) : (
                                  <i className={`bi ${getActionIcon(nextStatus)}`}></i>
                              )}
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
                      <button
                          onClick={() => onPrint(false)}
                          className="p-1.5 text-lg text-gray-500 rounded-lg transition-all hover:bg-gray-200/60 hover:text-gray-800"
                          title="Imprimir ticket"
                      >
                          <i className="bi bi-printer"></i>
                      </button>

                      {/* Status Select Menu */}
                      <div className="relative">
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
                                                  onEdit()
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
                                                      onDelete()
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
                                                  onCustomerClick()
                                                  setStatusMenuOpen(false)
                                              }}
                                              className="w-full text-left px-3.5 py-2 text-sm text-gray-700 hover:bg-green-50 hover:text-green-700 transition-colors flex items-center gap-2.5 font-medium"
                                          >
                                              <i className="bi bi-person-check text-green-600 text-base"></i>
                                              Cliente (Comprobante)
                                          </button>

                                          <button
                                              onClick={() => {
                                                  onWhatsAppDelivery()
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

                  {(isDelivery || isPickup) && (
                      <div className="flex justify-end" onClick={(e) => e.stopPropagation()}>
                          <button
                              type="button"
                              onClick={() => {
                                  if (isDelivery && order.delivery?.assignedDelivery) {
                                      onDeliveryStatusClick(order)
                                  }
                              }}
                              className={`flex h-[20px] min-h-[20px] max-h-[20px] w-36 items-center justify-center truncate rounded-[3px] border px-2 py-0 text-[11px] font-semibold leading-none shadow-[inset_0_0_0_1px_rgba(255,255,255,0.35)] transition-colors ${fulfillmentLabelClass} ${isDelivery && order.delivery?.assignedDelivery ? 'cursor-pointer hover:brightness-95' : 'cursor-default'}`}
                              title={fulfillmentLabelTitle}
                          >
                              {fulfillmentLabel}
                          </button>
                      </div>
                  )}
              </div>
          </div>

          {/* Card Body */}
          {isExpanded && (
            <div className="p-4 bg-white transition-opacity duration-200">
                  {/* Customer Info */}
                  <div className="flex justify-between items-start mb-4">
                      <div className="flex-1 pr-2">
                          {isDelivery && (
                              <p className="flex items-start gap-1.5 text-sm text-gray-500 line-clamp-2">
                                  <i className="bi bi-geo-alt-fill mt-0.5 flex-shrink-0 text-gray-400"></i>
                                  <span>{order.delivery?.references || (order.delivery as any)?.selectedLocation?.referencia || (order.delivery as any)?.reference || "Ubicación"}</span>
                              </p>
                          )}
                      </div>
                  </div>

                  {/* Items */}
                  <div className="space-y-2 mb-4">
                      {order.items?.map((item: any, idx: number) => (
                          <div key={idx} className="flex justify-between text-sm">
                              <span className="text-gray-700">
                                  <span className="font-medium text-gray-900">{item.quantity}x</span> {item.variant || item.product?.name || item.name}
                              </span>
                              <div className="flex flex-col items-end">
                                  <span className="text-emerald-600 font-bold text-sm">
                                      ${((item.storeReceives || (item.price && item.commission ? item.price - item.commission : (item.product?.basePrice || item.product?.price || item.price || 0))) * item.quantity).toFixed(2)}
                                  </span>
                                  {((item.price || item.product?.price || 0) > (item.storeReceives || (item.price && item.commission ? item.price - item.commission : (item.product?.basePrice || item.product?.price || item.price || 0)))) && (
                                      <span className="text-[9px] text-gray-400 font-medium">Público: ${((item.price || item.product?.price || 0) * item.quantity).toFixed(2)}</span>
                                  )}
                              </div>
                          </div>
                      ))}
                  </div>

                  <div className="border-t border-dashed border-gray-200 my-3"></div>

                  {/* Total & Payment */}
                  <div className="flex justify-between items-center mb-4">
                      <div className="flex items-center gap-2">
                          <button
                              onClick={onPaymentEdit}
                              className={`flex items-center gap-1.5 px-2 py-1 rounded text-sm font-medium transition-colors ${order.payment?.paymentStatus === 'paid'
                                  ? 'bg-green-100 text-green-700'
                                  : order.payment?.paymentStatus === 'validating'
                                      ? 'bg-yellow-100 text-yellow-700'
                                      : 'bg-red-100 text-red-700'
                                  }`}
                          >
                              <i className={`bi ${order.payment?.method === 'transfer' ? 'bi-bank' :
                                  order.payment?.method === 'mixed' ? 'bi-cash-coin' : 'bi-cash'
                                  }`}></i>
                              <div className="flex flex-col items-start leading-tight">
                                  <span className="text-emerald-600 font-black">${(order.items?.reduce((acc, item) => acc + ((item.storeReceives || (item.price && item.commission ? item.price - item.commission : (item.product?.basePrice || item.product?.price || item.price || 0))) * item.quantity), 0) || order.total || 0).toFixed(2)}</span>
                                  {((order.total || 0) > (order.items?.reduce((acc, item) => acc + ((item.storeReceives || (item.price && item.commission ? item.price - item.commission : (item.product?.basePrice || item.product?.price || item.price || 0))) * item.quantity), 0) || order.total || 0)) && (
                                      <span className="text-[9px] text-gray-400 font-bold uppercase tracking-tighter">Público: ${(order.total || 0).toFixed(2)}</span>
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

interface OrderHistoryProps {
  orders: Order[]
  onOrderEdit?: (order: Order) => void
  onOrderDelete?: (orderId: string) => void
  onOrderStatusChange?: (orderId: string, status: Order['status']) => void
  getStatusColor?: (status: string) => string
  getStatusText?: (status: string) => string
  formatDate?: (date: string | Date) => string
  formatTime?: (date: string | Date) => string
  getOrderDateTime?: (order: Order) => Date
  OrderRow?: React.ComponentType<{ order: Order; isToday: boolean }>
  availableDeliveries?: Delivery[]
  onDeliveryAssign?: (orderId: string, deliveryId: string) => void
  onPaymentEdit?: (order: Order) => void
  onWhatsAppDelivery?: (order: Order) => void
  onPrint?: (order: Order, silent?: boolean) => void
  onDeliveryStatusClick?: (order: Order) => void
  onCustomerClick?: (order: Order) => void
  businessPhone?: string
  onLoadMore?: () => void
  hasMore?: boolean
  loadingMore?: boolean
  autoPrintOnConfirm?: boolean
  canDeleteOrders?: boolean
  selectedDate?: string
  onDateChange?: (dateStr: string) => void
  dateFilterLoading?: boolean
}

export default function OrderHistory({
  orders,
  onOrderEdit,
  onOrderDelete,
  onOrderStatusChange,
  getStatusColor = (status: string) => 'bg-gray-100 text-gray-800',
  getStatusText = (status: string) => status,
  formatDate = (date) => new Date(date).toLocaleDateString('es-EC'),
  formatTime = (date) => new Date(date).toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit', hour12: false }),
  getOrderDateTime = (order) => {
    if (order.timing?.type === 'scheduled' && order.timing.scheduledDate) {
      const date = new Date(order.timing.scheduledDate as any);
      if (order.timing.scheduledTime) {
        const [h, m] = order.timing.scheduledTime.split(':').map(Number);
        date.setHours(h, m, 0, 0);
      }
      return date;
    }
    return new Date(order.createdAt);
  },
  OrderRow,
  availableDeliveries = [],
  onDeliveryAssign,
  onPaymentEdit,
  onWhatsAppDelivery,
  onPrint,
  onDeliveryStatusClick,
  onCustomerClick,
  businessPhone,
  onLoadMore,
  hasMore = false,
  loadingMore = false,
  autoPrintOnConfirm = true,
  canDeleteOrders = false,
  selectedDate = '',
  onDateChange,
  dateFilterLoading = false
}: OrderHistoryProps) {
  const [expandedDates, setExpandedDates] = useState<Set<string>>(new Set())
  const observerTarget = useRef<HTMLDivElement>(null)
  const lastLoadTimeRef = useRef<number>(0)
  const isDateFilterActive = Boolean(selectedDate && onDateChange)

  const formattedSelectedDate = useMemo(() => {
    if (!selectedDate) return ''
    const parts = selectedDate.split('-').map(Number)
    if (parts.length !== 3 || parts.some(isNaN)) return selectedDate
    const localDate = new Date(parts[0], parts[1] - 1, parts[2])
    return localDate.toLocaleDateString('es-EC', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    })
  }, [selectedDate])

  useEffect(() => {
    if (isDateFilterActive || !hasMore || loadingMore || !onLoadMore) return

    const observer = new IntersectionObserver(
      entries => {
        const entry = entries[0]
        if (entry && entry.isIntersecting) {
          const now = Date.now()
          // Evitar bucles de llamadas continuas si el sentinel está visible (mínimo 1.2s entre cargas)
          if (now - lastLoadTimeRef.current < 1200) return

          // Solo auto-cargar si el usuario ha realizado scroll hacia abajo
          const hasScrolledDown = window.scrollY > 150
          if (hasScrolledDown) {
            lastLoadTimeRef.current = now
            onLoadMore()
          }
        }
      },
      { threshold: 0.1, rootMargin: '50px' }
    )

    const currentTarget = observerTarget.current
    if (currentTarget) {
      observer.observe(currentTarget)
    }

    return () => {
      if (currentTarget) {
        observer.unobserve(currentTarget)
      }
    }
  }, [isDateFilterActive, hasMore, loadingMore, onLoadMore])

  // Categorizar órdenes
  const categorizedOrders = useMemo(() => {
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const tomorrow = new Date(today)
    tomorrow.setDate(tomorrow.getDate() + 1)

    const upcomingOrders = orders.filter(order => {
      const orderDate = getOrderDateTime(order)
      return orderDate >= tomorrow
    }).sort((a, b) => {
      const timeA = getOrderDateTime(a).getTime()
      const timeB = getOrderDateTime(b).getTime()
      return timeA - timeB
    })

    // Past orders incluye hoy y anteriores
    const pastOrders = orders.filter(order => {
      const orderDate = getOrderDateTime(order)
      return orderDate < tomorrow
    }).sort((a, b) => {
      const timeA = getOrderDateTime(a).getTime()
      const timeB = getOrderDateTime(b).getTime()
      return timeB - timeA
    })

    return { upcomingOrders, pastOrders }
  }, [orders, getOrderDateTime])

  // Agrupar pedidos por fecha
  const groupOrdersByDate = (ordersList: Order[]) => {
    const grouped = ordersList.reduce((acc, order) => {
      const orderDate = getOrderDateTime(order)
      const dateKey = orderDate.toLocaleDateString('es-EC', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      })

      if (!acc[dateKey]) {
        acc[dateKey] = []
      }
      acc[dateKey].push(order)
      return acc
    }, {} as Record<string, Order[]>)

    return Object.entries(grouped)
      .sort(([dateA], [dateB]) => {
        const orderA = grouped[dateA][0]
        const orderB = grouped[dateB][0]
        return getOrderDateTime(orderB).getTime() - getOrderDateTime(orderA).getTime()
      })
      .map(([date, orders]) => ({
        date,
        orders: orders.sort((a, b) => {
          const timeA = getOrderDateTime(a).getTime();
          const timeB = getOrderDateTime(b).getTime();
          return timeB - timeA; // Descendente para historial (más recientes arriba)
        })
      }))
  }

  const toggleDateExpansion = (dateKey: string) => {
    const newExpanded = new Set(expandedDates)
    if (newExpanded.has(dateKey)) {
      newExpanded.delete(dateKey)
    } else {
      newExpanded.add(dateKey)
    }
    setExpandedDates(newExpanded)
  }

  const { upcomingOrders, pastOrders } = categorizedOrders
  const groupedPastOrders = useMemo(() => groupOrdersByDate(pastOrders), [pastOrders, getOrderDateTime])
  const groupedUpcomingOrders = useMemo(() => {
    const grouped = groupOrdersByDate(upcomingOrders)
    return grouped.sort((a, b) => {
      const orderA = a.orders[0]
      const orderB = b.orders[0]
      return getOrderDateTime(orderA).getTime() - getOrderDateTime(orderB).getTime()
    }).map(g => ({
      ...g,
      orders: g.orders.sort((a, b) => getOrderDateTime(a).getTime() - getOrderDateTime(b).getTime())
    }))
  }, [upcomingOrders, getOrderDateTime])

  const sortedFilteredOrders = useMemo(() => {
    if (!isDateFilterActive) return []
    return [...orders].sort((a, b) => getOrderDateTime(b).getTime() - getOrderDateTime(a).getTime())
  }, [isDateFilterActive, orders, getOrderDateTime])

  const filteredStoreTotal = useMemo(() => {
    return sortedFilteredOrders.reduce(
      (sum, order) =>
        sum +
        (order.items?.reduce(
          (acc, item: any) =>
            acc +
            (item.storeReceives ||
              (item.price && item.commission
                ? item.price - item.commission
                : item.product?.basePrice || item.product?.price || item.price || 0)) *
              item.quantity,
          0
        ) ||
          order.total ||
          0),
      0
    )
  }, [sortedFilteredOrders])

  const filteredPublicTotal = useMemo(() => {
    return sortedFilteredOrders.reduce((sum, order) => sum + (order.total || 0), 0)
  }, [sortedFilteredOrders])

  return (
    <div>
      <div className="space-y-6">
        {/* Buscador rápido por fecha */}
        {onDateChange && (
          <div className="bg-white rounded-2xl border border-[#E8E1D3] p-4 shadow-[0_4px_20px_rgba(38,30,22,0.04)]">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#F2ECE0] text-[#1F1A17] flex items-center justify-center shrink-0">
                  <i className="bi bi-calendar3 text-base"></i>
                </div>
                <div>
                  <label htmlFor="history-date-picker" className="block text-sm font-bold text-[#1F1A17] leading-tight">
                    Buscar pedidos por fecha
                  </label>
                  <p className="text-xs text-[#6E655D]">
                    Selecciona cualquier día del calendario para consultar al instante
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  id="history-date-picker"
                  type="date"
                  value={selectedDate}
                  onChange={(e) => onDateChange(e.target.value)}
                  className="flex-1 sm:flex-none rounded-xl border border-[#E8E1D3] bg-[#F9F5E9] px-3.5 py-2 text-sm font-semibold text-[#1F1A17] outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640] transition-all cursor-pointer"
                />
                {selectedDate && (
                  <button
                    type="button"
                    onClick={() => onDateChange('')}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#E8E1D3] bg-white px-3.5 py-2 text-xs font-bold text-[#6E655D] hover:bg-[#F2ECE0] hover:text-[#1F1A17] transition-colors shrink-0"
                    title="Limpiar filtro y volver al historial completo"
                  >
                    <i className="bi bi-x-lg text-[11px]"></i>
                    <span>Limpiar</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Vista filtrada por fecha específica */}
        {isDateFilterActive ? (
          dateFilterLoading ? (
            <div className="bg-white rounded-2xl border border-[#E8E1D3] p-10 flex flex-col items-center justify-center gap-3 text-center">
              <div className="animate-spin rounded-full h-7 w-7 border-2 border-[#E8E1D3] border-t-[#C11640]"></div>
              <p className="text-sm font-semibold text-[#1F1A17] capitalize">
                Buscando pedidos del {formattedSelectedDate}...
              </p>
            </div>
          ) : sortedFilteredOrders.length > 0 ? (
            <div className="bg-white rounded-2xl shadow-sm border border-[#E8E1D3] overflow-hidden">
              <div className="px-4 py-3.5 bg-[#F9F5E9] border-b border-[#E8E1D3] flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <i className="bi bi-calendar-check text-[#465945] text-base shrink-0"></i>
                  <h3 className="text-base sm:text-lg font-extrabold text-[#1F1A17] capitalize truncate">
                    {formattedSelectedDate}
                  </h3>
                  <span className="bg-[#465945] text-white px-2.5 py-0.5 rounded-full text-xs font-bold shrink-0">
                    {sortedFilteredOrders.length}
                  </span>
                </div>
                <div className="flex flex-col items-end leading-none shrink-0">
                  <span className="text-sm font-black text-emerald-600 tabular-nums">
                    ${filteredStoreTotal.toFixed(2)}
                  </span>
                  {filteredPublicTotal > filteredStoreTotal && (
                    <span className="text-[9px] text-[#6E655D] font-bold uppercase tracking-widest mt-0.5 tabular-nums">
                      Público: ${filteredPublicTotal.toFixed(2)}
                    </span>
                  )}
                </div>
              </div>
              <div className="p-4 space-y-3">
                {sortedFilteredOrders.map((order) =>
                  OrderRow ? (
                    <OrderRow key={order.id} order={order} isToday={false} />
                  ) : (
                    <OrderCard
                      key={order.id}
                      order={order}
                      availableDeliveries={availableDeliveries}
                      onStatusChange={(id, status, reason) => onOrderStatusChange?.(id, status)}
                      onDeliveryAssign={(id, deliveryId) => onDeliveryAssign?.(id, deliveryId)}
                      onPaymentEdit={() => onPaymentEdit?.(order)}
                      onWhatsAppDelivery={() => onWhatsAppDelivery?.(order)}
                      onPrint={(silent) => onPrint?.(order, silent)}
                      onDeliveryStatusClick={() => onDeliveryStatusClick?.(order)}
                      onEdit={() => onOrderEdit?.(order)}
                      onDelete={() => onOrderDelete?.(order.id)}
                      onCustomerClick={() => onCustomerClick?.(order)}
                      businessPhone={businessPhone}
                      autoPrintOnConfirm={autoPrintOnConfirm}
                      canDeleteOrders={canDeleteOrders}
                      getStatusText={getStatusText}
                    />
                  )
                )}
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-2xl p-8 text-center border border-[#E8E1D3]">
              <div className="text-5xl mb-3 text-[#6E655D]/40">
                <i className="bi bi-calendar-x"></i>
              </div>
              <h3 className="text-base font-bold text-[#1F1A17] mb-1 capitalize">
                Sin pedidos el {formattedSelectedDate}
              </h3>
              <p className="text-[#6E655D] text-sm mb-4">
                No se registraron pedidos para la fecha seleccionada.
              </p>
              <button
                type="button"
                onClick={() => onDateChange?.('')}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white px-5 py-2 text-xs font-bold transition-colors"
              >
                <i className="bi bi-arrow-left"></i>
                <span>Volver al historial completo</span>
              </button>
            </div>
          )
        ) : (
        <>
        {/* Pedidos Próximos */}
        {upcomingOrders.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-xl font-bold text-gray-900">
                <i className="bi bi-clock me-2"></i>
                Pedidos Próximos ({upcomingOrders.length})
              </h2>
            </div>
            <div className="space-y-4">
              {groupedUpcomingOrders.map(({ date, orders: groupOrders }) => {
                const isExpanded = !expandedDates.has(`upcoming-${date}`)
                return (
                  <div key={date} className="bg-white rounded-xl shadow-xs border border-gray-200 overflow-hidden">
                    <button
                      onClick={() => toggleDateExpansion(`upcoming-${date}`)}
                      className="w-full px-4 py-3 bg-blue-50/50 border-b border-gray-200 text-left hover:bg-blue-50/80 transition-colors"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <i className="bi bi-calendar-event text-blue-600 text-sm"></i>
                          <h3 className="text-base font-bold text-gray-900 capitalize">
                            {date}
                          </h3>
                          <span className="bg-blue-100 text-blue-800 text-xs font-bold px-2 py-0.5 rounded-full">
                            {groupOrders.length}
                          </span>
                        </div>
                        <i className={`bi ${isExpanded ? 'bi-chevron-up' : 'bi-chevron-down'} text-gray-400`}></i>
                      </div>
                    </button>
                    {isExpanded && (
                      <div className="p-4 space-y-3">
                        {groupOrders.map((order) =>
                          OrderRow ? (
                            <OrderRow key={order.id} order={order} isToday={false} />
                          ) : (
                            <OrderCard
                              key={order.id}
                              order={order}
                              availableDeliveries={availableDeliveries}
                              onStatusChange={(id, status, reason) => onOrderStatusChange?.(id, status)}
                              onDeliveryAssign={(id, deliveryId) => onDeliveryAssign?.(id, deliveryId)}
                              onPaymentEdit={() => onPaymentEdit?.(order)}
                              onWhatsAppDelivery={() => onWhatsAppDelivery?.(order)}
                              onPrint={(silent) => onPrint?.(order, silent)}
                              onDeliveryStatusClick={() => onDeliveryStatusClick?.(order)}
                              onEdit={() => onOrderEdit?.(order)}
                              onDelete={() => onOrderDelete?.(order.id)}
                              onCustomerClick={() => onCustomerClick?.(order)}
                              businessPhone={businessPhone}
                              autoPrintOnConfirm={autoPrintOnConfirm}
                              canDeleteOrders={canDeleteOrders}
                              getStatusText={getStatusText}
                            />
                          )
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Historial de Pedidos Agrupado por Fecha */}
        {groupedPastOrders.length > 0 ? (
          <div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-xl font-bold text-gray-900">
                <i className="bi bi-archive me-2"></i>
                Historial de Pedidos ({orders.length})
              </h2>
            </div>

            <div className="space-y-4">
              {groupedPastOrders.map(({ date, orders }) => {
                const isExpanded = expandedDates.has(date)
                return (
                  <div key={date} className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                    {/* Header de fecha colapsable */}
                    <button
                      onClick={() => toggleDateExpansion(date)}
                      className="w-full px-4 py-3 bg-gray-50 border-b border-gray-200 text-left hover:bg-gray-100 transition-colors"
                    >
                      <div className="flex items-center justify-between">
                        <h3 className="text-lg font-semibold text-gray-900 capitalize">
                          {date}
                          <span className="ml-2 bg-gray-200 text-gray-700 px-2 py-1 rounded-full text-sm">
                            {orders.length}
                          </span>
                        </h3>
                        <div className="flex items-center">
                          <div className="flex flex-col items-end leading-none">
                            <span className="text-sm font-black text-emerald-600">
                              ${orders.reduce((sum, order) => sum + (order.items?.reduce((acc, item) => acc + ((item.storeReceives || (item.price && item.commission ? item.price - item.commission : (item.product?.basePrice || item.product?.price || item.price || 0))) * item.quantity), 0) || order.total || 0), 0).toFixed(2)}
                            </span>
                            {orders.reduce((sum, order) => sum + (order.total || 0), 0) > orders.reduce((sum, order) => sum + (order.items?.reduce((acc, item) => acc + ((item.storeReceives || (item.price && item.commission ? item.price - item.commission : (item.product?.basePrice || item.product?.price || item.price || 0))) * item.quantity), 0) || order.total || 0), 0) && (
                              <span className="text-[9px] text-gray-400 font-bold uppercase tracking-widest mt-0.5">
                                Público: ${orders.reduce((sum, order) => sum + (order.total || 0), 0).toFixed(2)}
                              </span>
                            )}
                          </div>
                          <i className={`bi ${isExpanded ? 'bi-chevron-up' : 'bi-chevron-down'} text-gray-400`}></i>
                        </div>
                      </div>
                    </button>

                    {/* Tabla de pedidos (colapsable) */}
                    {isExpanded && (
                      <div className="p-4 space-y-3">
                        {orders.map((order) =>
                          OrderRow ? (
                            <OrderRow key={order.id} order={order} isToday={false} />
                          ) : (
                            <OrderCard
                              key={order.id}
                              order={order}
                              availableDeliveries={availableDeliveries}
                              onStatusChange={(id, status, reason) => onOrderStatusChange?.(id, status)}
                              onDeliveryAssign={(id, deliveryId) => onDeliveryAssign?.(id, deliveryId)}
                              onPaymentEdit={() => onPaymentEdit?.(order)}
                              onWhatsAppDelivery={() => onWhatsAppDelivery?.(order)}
                              onPrint={(silent) => onPrint?.(order, silent)}
                              onDeliveryStatusClick={() => onDeliveryStatusClick?.(order)}
                              onEdit={() => onOrderEdit?.(order)}
                              onDelete={() => onOrderDelete?.(order.id)}
                              onCustomerClick={() => onCustomerClick?.(order)}
                              businessPhone={businessPhone}
                              autoPrintOnConfirm={autoPrintOnConfirm}
                              canDeleteOrders={canDeleteOrders}
                              getStatusText={getStatusText}
                            />
                          )
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            {/* Sentinel and Loading Indicator */}
            <div ref={observerTarget} className="py-8 flex flex-col items-center justify-center">
              {loadingMore ? (
                <div className="flex items-center gap-3 text-gray-500">
                  <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-red-600"></div>
                  <span className="text-sm font-medium">Cargando más pedidos...</span>
                </div>
              ) : hasMore && onLoadMore ? (
                <button
                  onClick={onLoadMore}
                  className="px-6 py-2.5 text-sm font-bold text-gray-700 bg-white hover:bg-gray-50 border border-gray-200 rounded-xl transition-all shadow-sm active:scale-95 mb-4"
                >
                  Cargar más pedidos
                </button>
              ) : null}
              {!hasMore && orders.length > 0 && (
                <div className="text-gray-400 text-sm italic">
                  No hay más pedidos para mostrar
                </div>
              )}
            </div>
          </div>
        ) : upcomingOrders.length === 0 && (
          <div className="bg-white rounded-xl p-8 text-center border border-gray-200">
            <div className="text-6xl mb-4 text-gray-300">
              <i className="bi bi-clipboard-check"></i>
            </div>
            <h3 className="text-lg font-medium text-gray-900 mb-2">No hay pedidos en el historial</h3>
            <p className="text-gray-500 text-sm">Los pedidos completados aparecerán aquí</p>
          </div>
        )}
        </>
        )}
      </div>
    </div>
  )
}

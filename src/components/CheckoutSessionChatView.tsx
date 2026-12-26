'use client'

import React, { useEffect, useMemo, useRef, useState } from 'react'
import { doc, onSnapshot } from 'firebase/firestore'
import { formatDistanceToNow } from 'date-fns'
import { es } from 'date-fns/locale'
import { db } from '@/lib/firebase'
import { ChatAvatar } from '@/components/ChatAvatar'
import { GOOGLE_MAPS_API_KEY } from '@/components/GoogleMap'
import type { CheckoutSession } from '@/components/LiveCheckoutsPanel'

interface CheckoutSessionChatViewProps {
  session: CheckoutSession
  embedded?: boolean
  flushEmbedded?: boolean
  onBack: () => void
  onOpenManualOrder?: (session: CheckoutSession) => void
  onCloseCheckout?: (session: CheckoutSession) => void
}

function getSessionUpdatedDate(session: CheckoutSession): Date {
  if (session.updatedAt?.toDate) return session.updatedAt.toDate()
  if (session.updatedAt?.seconds) return new Date(session.updatedAt.seconds * 1000)
  if (session.updatedAtMillis) return new Date(session.updatedAtMillis)
  if (session.lastActivityAt?.toDate) return session.lastActivityAt.toDate()
  if (session.lastActivityAt?.seconds) return new Date(session.lastActivityAt.seconds * 1000)
  return new Date()
}

function getDeliveryCoordinates(latlong?: string): { lat: number; lng: number } | null {
  if (!latlong || latlong.startsWith('pluscode:')) return null
  const parts = latlong.split(',')
  if (parts.length < 2) return null
  const lat = Number(parts[0]?.trim())
  const lng = Number(parts[1]?.trim())
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return { lat, lng }
}

function cleanDeliveryReferences(references?: string): string | null {
  const trimmed = (references || '').trim()
  if (!trimmed) return null
  if (/ubicaci[oó]n\s+actual\s*(--|-|–)?\s*coordenadas?/i.test(trimmed)) return null
  if (/^ubicaci[oó]n\s+actual$/i.test(trimmed)) return null
  return trimmed
}

function buildWhatsAppUrl(rawPhone?: string): string | null {
  const digits = (rawPhone || '').replace(/\D/g, '')
  if (!digits) return null
  const intl = digits.startsWith('593')
    ? digits
    : digits.startsWith('0') && digits.length === 10
      ? `593${digits.slice(1)}`
      : digits
  return `https://wa.me/${intl}`
}

export function CheckoutSessionChatView({
  session,
  embedded = false,
  flushEmbedded = false,
  onBack,
  onOpenManualOrder,
  onCloseCheckout,
}: CheckoutSessionChatViewProps) {
  const [liveSession, setLiveSession] = useState<CheckoutSession>(session)
  const [mapExpanded, setMapExpanded] = useState(true)
  const [nowTick, setNowTick] = useState(() => Date.now())
  const touchStartRef = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    setLiveSession(session)
  }, [session])

  useEffect(() => {
    if (!session.id) return
    const unsub = onSnapshot(
      doc(db, 'checkoutProgress', session.id),
      (snap) => {
        if (!snap.exists()) return
        const data = snap.data({ serverTimestamps: 'estimate' }) as Omit<CheckoutSession, 'id'>
        setLiveSession({ id: snap.id, ...data })
      },
      () => {}
    )
    return () => unsub()
  }, [session.id])

  useEffect(() => {
    const interval = setInterval(() => setNowTick(Date.now()), 30_000)
    return () => clearInterval(interval)
  }, [])

  const displayName = liveSession.customerData?.name?.trim() || 'Cliente anónimo'
  const customerPhone = liveSession.customerData?.phone?.trim() || ''
  const whatsAppUrl = useMemo(() => buildWhatsAppUrl(customerPhone), [customerPhone])
  const avatarSrc =
    (liveSession.customerData as any)?.photoURL ||
    (liveSession.customerData as any)?.image ||
    null

  const timeAgoLabel = useMemo(() => {
    void nowTick
    try {
      return formatDistanceToNow(getSessionUpdatedDate(liveSession), {
        addSuffix: true,
        locale: es,
      })
    } catch {
      return 'Ahora'
    }
  }, [liveSession, nowTick])

  const isPickup = liveSession.deliveryData?.type === 'pickup'
  const deliveryFee = isPickup ? 0 : parseFloat(liveSession.deliveryData?.tarifa || '0') || 0
  const itemsSubtotal = useMemo(
    () =>
      (liveSession.cartItems || []).reduce(
        (acc, item) => acc + (Number(item.price || item.product?.price || 0) * Number(item.quantity || 1)),
        0
      ),
    [liveSession.cartItems]
  )
  const totalEst = itemsSubtotal + deliveryFee

  const isProductsComplete = Boolean(liveSession.cartItems && liveSession.cartItems.length > 0)
  const isTimingComplete =
    liveSession.timingData?.type === 'immediate' ||
    (liveSession.timingData?.type === 'scheduled' &&
      Boolean(liveSession.timingData?.scheduledDate && liveSession.timingData?.scheduledTime))
  const isDeliveryComplete =
    isPickup ||
    (liveSession.deliveryData?.type === 'delivery' &&
      Boolean(liveSession.deliveryData?.address?.trim() || liveSession.deliveryData?.latlong))
  const isPaymentComplete =
    liveSession.paymentData?.method === 'cash' ||
    liveSession.paymentData?.method === 'mixed' ||
    (liveSession.paymentData?.method === 'transfer' && Boolean(liveSession.paymentData?.receiptImageUrl))

  const completedStepsCount = [
    isProductsComplete,
    isTimingComplete,
    isDeliveryComplete,
    isPaymentComplete,
  ].filter(Boolean).length

  const deliveryCoordinates = useMemo(
    () => getDeliveryCoordinates(liveSession.deliveryData?.latlong),
    [liveSession.deliveryData?.latlong]
  )
  const displayReferences = useMemo(
    () => cleanDeliveryReferences(liveSession.deliveryData?.references),
    [liveSession.deliveryData?.references]
  )
  const deliveryMapsUrl = deliveryCoordinates
    ? `https://www.google.com/maps/search/?api=1&query=${deliveryCoordinates.lat},${deliveryCoordinates.lng}`
    : undefined
  const deliveryMapImageUrl = deliveryCoordinates
    ? `https://maps.googleapis.com/maps/api/staticmap?center=${deliveryCoordinates.lat},${deliveryCoordinates.lng}&zoom=16&size=600x200&scale=2&maptype=roadmap&markers=color:red%7C${deliveryCoordinates.lat},${deliveryCoordinates.lng}&key=${GOOGLE_MAPS_API_KEY}`
    : undefined

  const paymentLabel = liveSession.paymentData?.method
    ? liveSession.paymentData.method === 'cash'
      ? 'Efectivo'
      : liveSession.paymentData.method === 'transfer'
        ? 'Transferencia'
        : liveSession.paymentData.method === 'mixed'
          ? 'Pago Mixto'
          : liveSession.paymentData.method
    : 'Método de pago pendiente'

  const timingLabel =
    liveSession.timingData?.type === 'immediate'
      ? 'Entrega inmediata'
      : liveSession.timingData?.type === 'scheduled'
        ? `Programado${
            liveSession.timingData?.scheduledDate || liveSession.timingData?.scheduledTime
              ? `: ${[liveSession.timingData?.scheduledDate, liveSession.timingData?.scheduledTime]
                  .filter(Boolean)
                  .join(' · ')}`
              : ''
          }`
        : 'Horario pendiente'

  const radius = 14
  const circumference = 2 * Math.PI * radius
  const strokeDashoffset = circumference * (1 - completedStepsCount / 4)

  return (
    <div
      onTouchStart={(e) => {
        if (embedded) return
        const t = e.touches[0]
        if (t) touchStartRef.current = { x: t.clientX, y: t.clientY }
      }}
      onTouchEnd={(e) => {
        if (embedded) return
        const start = touchStartRef.current
        touchStartRef.current = null
        if (!start) return
        const t = e.changedTouches[0]
        if (!t) return
        const dx = t.clientX - start.x
        const dy = t.clientY - start.y
        if (dx > 70 && Math.abs(dy) < 55) {
          onBack()
        }
      }}
      className={
        embedded
          ? `relative h-full w-full flex flex-col bg-slate-50 overflow-hidden animate-in fade-in duration-150 ${
              flushEmbedded ? '' : 'rounded-xl border border-blue-100/80 shadow-sm'
            }`
          : 'fixed inset-0 z-50 h-[100dvh] w-full flex flex-col bg-slate-50 overflow-hidden animate-in fade-in slide-in-from-right-3 duration-150'
      }
    >
      {/* Header estilo chat */}
      <div className={`bg-white border-b border-slate-200 ${embedded ? 'px-3' : 'px-3 sm:px-6'} py-2.5 shrink-0`}>
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              style={{ minHeight: 0 }}
              onClick={onBack}
              className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors shrink-0 cursor-pointer"
              title="Volver a mensajes"
              aria-label="Volver a mensajes"
            >
              <i className="bi bi-chevron-left text-base"></i>
            </button>

            <ChatAvatar
              src={avatarSrc}
              name={displayName}
              channel="checkout"
              size="sm"
            />

            <div className="flex flex-col min-w-0 flex-1">
              <h2 className="text-sm sm:text-base font-black text-gray-900 tracking-tight leading-tight truncate">
                {displayName}
              </h2>
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 leading-tight truncate">
                <span className="w-1.5 h-1.5 rounded-full bg-[#C11640] shrink-0"></span>
                <span className="truncate">En Checkout · {timeAgoLabel}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onOpenManualOrder && (
              <button
                type="button"
                style={{ minHeight: 0, minWidth: 0 }}
                onClick={() => onOpenManualOrder(liveSession)}
                title={`Completar pedido (${completedStepsCount}/4 pasos completados)`}
                className="relative w-9 h-9 rounded-full inline-flex items-center justify-center hover:bg-rose-50 transition-colors cursor-pointer"
              >
                <svg className="w-9 h-9 -rotate-90" viewBox="0 0 36 36">
                  <circle
                    cx="18"
                    cy="18"
                    r={radius}
                    fill="none"
                    stroke="#E2E8F0"
                    strokeWidth="2.5"
                  />
                  <circle
                    cx="18"
                    cy="18"
                    r={radius}
                    fill="none"
                    stroke={completedStepsCount === 4 ? '#16A34A' : '#2563EB'}
                    strokeWidth="2.5"
                    strokeDasharray={circumference}
                    strokeDashoffset={strokeDashoffset}
                    strokeLinecap="round"
                  />
                </svg>
                <i className="bi bi-cart3 text-xs text-slate-700 absolute"></i>
              </button>
            )}

            {onCloseCheckout && (
              <button
                type="button"
                style={{ minHeight: 0 }}
                onClick={() => {
                  onCloseCheckout(liveSession)
                  onBack()
                }}
                className="h-8 min-h-0 inline-flex items-center justify-center gap-1 bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 text-xs font-bold px-2.5 rounded-full transition-colors cursor-pointer"
                title="Archivar sesión de checkout"
              >
                <i className="bi bi-archive text-xs"></i>
                <span className="hidden sm:inline">Archivar</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Cuerpo estilo conversación */}
      <div className="flex-1 overflow-y-auto px-3 sm:px-5 py-4">
        <div className="max-w-2xl mx-auto space-y-3">
          {/* Pill de estado centrado */}
          <div className="flex justify-center">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-slate-200/80 text-[11px] font-bold text-slate-600 shadow-2xs">
              <i className="bi bi-cart-check text-[#C11640]"></i>
              Checkout en vivo · {completedStepsCount}/4 pasos completados
            </span>
          </div>

          {/* Datos del cliente */}
          {customerPhone && (
            <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-2xs flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">
                  Cliente
                </p>
                <p className="text-sm font-black text-gray-900 tracking-tight truncate">
                  {displayName}
                </p>
                <p className="text-xs font-medium text-slate-500 mt-0.5 flex items-center gap-1.5">
                  <i className="bi bi-telephone text-slate-400"></i>
                  <span>{customerPhone}</span>
                </p>
              </div>
              {whatsAppUrl && (
                <a
                  href={whatsAppUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-bold transition-colors shrink-0"
                >
                  <i className="bi bi-whatsapp"></i>
                  <span>WhatsApp</span>
                </a>
              )}
            </div>
          )}

          {/* Productos en carrito */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-2xs space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                Productos en carrito
              </p>
              <span className="text-[11px] font-bold text-[#C11640] bg-[#C11640]/10 px-2 py-0.5 rounded-full">
                {liveSession.cartItems?.reduce((acc, i) => acc + Number(i.quantity || 1), 0) || 0} ítems
              </span>
            </div>

            {liveSession.cartItems && liveSession.cartItems.length > 0 ? (
              <div className="divide-y divide-slate-100">
                {liveSession.cartItems.map((item: any, idx: number) => {
                  const variant = item.variant || item.variantName
                  const unitPrice = Number(item.price || item.product?.price || 0)
                  const qty = Number(item.quantity || 1)
                  const lineTotal = unitPrice * qty
                  return (
                    <div key={idx} className="py-2 flex justify-between items-start gap-2.5">
                      <div className="min-w-0">
                        <div className="text-[13px] text-slate-800 font-medium leading-snug">
                          <span className="font-black text-gray-900">{qty}x</span> {item.name}
                        </div>
                        {variant && (
                          <div className="text-[11px] text-slate-500 mt-0.5">{variant}</div>
                        )}
                      </div>
                      <span className="text-[13px] font-bold text-gray-900 shrink-0 tabular-nums">
                        ${lineTotal.toFixed(2)}
                      </span>
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="text-xs text-slate-400 italic py-1">Sin productos en carrito todavía</p>
            )}

            <div className="border-t border-slate-200 pt-2.5 flex justify-between items-center">
              <span className="text-xs font-medium text-slate-500">
                {isPickup ? 'Retiro en local' : `Envío: $${deliveryFee.toFixed(2)}`}
              </span>
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-bold uppercase text-slate-500">Total Est.:</span>
                <span className="text-base font-black text-gray-900 tabular-nums">
                  ${totalEst.toFixed(2)}
                </span>
              </div>
            </div>
          </div>

          {/* Entrega y Pago */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-3.5 shadow-2xs space-y-3">
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
              Entrega y pago
            </p>

            {/* Horario */}
            <div className="flex items-center gap-2 text-xs text-slate-700">
              <i className="bi bi-clock text-slate-400 shrink-0"></i>
              <span className="font-medium">{timingLabel}</span>
            </div>

            {/* Dirección / Mapa */}
            <div className="pt-2 border-t border-slate-100 space-y-2">
              {!isPickup && deliveryCoordinates && deliveryMapImageUrl && deliveryMapsUrl ? (
                <>
                  <button
                    type="button"
                    style={{ minHeight: 0 }}
                    onClick={() => setMapExpanded((prev) => !prev)}
                    className="group flex w-full items-start justify-between gap-2 rounded-lg p-1.5 -m-1.5 text-left text-xs text-slate-700 hover:bg-red-50/60 transition-colors cursor-pointer"
                  >
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      <i className="bi bi-geo-alt-fill text-red-500 mt-0.5 shrink-0"></i>
                      <div className="min-w-0 flex-1">
                        <span className="font-medium leading-snug block">
                          {liveSession.deliveryData?.address || 'Ubicación seleccionada'}
                        </span>
                        {displayReferences && (
                          <span className="block text-[11px] text-slate-500 italic mt-0.5">
                            Ref: {displayReferences}
                          </span>
                        )}
                      </div>
                    </div>
                    <i
                      className={`bi bi-chevron-${mapExpanded ? 'up' : 'down'} text-[11px] text-slate-400 mt-0.5 shrink-0`}
                    ></i>
                  </button>

                  {mapExpanded && (
                    <div className="overflow-hidden rounded-xl border border-red-100 bg-red-50/40">
                      <a
                        href={deliveryMapsUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="block relative group/map"
                        title="Abrir ubicación en Google Maps"
                      >
                        <img
                          src={deliveryMapImageUrl}
                          alt="Mapa de entrega"
                          className="h-36 w-full object-cover"
                          loading="lazy"
                        />
                        <span className="absolute bottom-2 right-2 bg-white/95 text-slate-800 text-[11px] font-bold px-2.5 py-1 rounded-lg shadow-xs">
                          Abrir en Maps ↗
                        </span>
                      </a>
                    </div>
                  )}
                </>
              ) : (
                <div className="flex items-start gap-2 text-xs text-slate-700">
                  <i
                    className={`bi ${
                      isPickup ? 'bi-shop text-amber-600' : 'bi-geo-alt-fill text-red-500'
                    } mt-0.5 shrink-0`}
                  ></i>
                  <div className="min-w-0">
                    <span className="font-medium leading-snug block">
                      {liveSession.deliveryData?.address ||
                        (isPickup ? 'Retiro en local' : 'Sin dirección todavía')}
                    </span>
                    {displayReferences && (
                      <span className="block text-[11px] text-slate-500 italic mt-0.5">
                        Ref: {displayReferences}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Método de pago */}
            <div className="pt-2 border-t border-slate-100 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-700">
                <div className="flex items-center gap-2 min-w-0">
                  <i className="bi bi-credit-card-2-front text-slate-400 shrink-0"></i>
                  <span className="font-medium capitalize truncate">
                    {paymentLabel}
                    {liveSession.paymentData?.selectedBank
                      ? ` · ${liveSession.paymentData.selectedBank}`
                      : ''}
                  </span>
                </div>
                {liveSession.paymentData?.method === 'mixed' && (
                  <span className="text-[11px] text-slate-500 shrink-0">
                    Ef: ${Number(liveSession.paymentData.cashAmount || 0).toFixed(2)} · Tr: $
                    {Number(liveSession.paymentData.transferAmount || 0).toFixed(2)}
                  </span>
                )}
              </div>

              {liveSession.paymentData?.receiptImageUrl && (
                <a
                  href={liveSession.paymentData.receiptImageUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="block overflow-hidden rounded-xl border border-slate-200 max-w-xs"
                >
                  <img
                    src={liveSession.paymentData.receiptImageUrl}
                    alt="Comprobante de pago"
                    className="max-h-48 w-full object-cover"
                    loading="lazy"
                  />
                </a>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Footer de acciones rápidas */}
      {(onOpenManualOrder || whatsAppUrl) && (
        <div className="bg-white border-t border-slate-200 px-3 sm:px-5 py-3 shrink-0">
          <div className="max-w-2xl mx-auto flex items-center gap-2">
            {whatsAppUrl && (
              <a
                href={whatsAppUrl}
                target="_blank"
                rel="noreferrer"
                className="h-10 inline-flex items-center justify-center gap-1.5 px-4 rounded-full bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-bold transition-colors shrink-0"
              >
                <i className="bi bi-whatsapp text-sm"></i>
                <span>WhatsApp</span>
              </a>
            )}
            {onOpenManualOrder && (
              <button
                type="button"
                onClick={() => onOpenManualOrder(liveSession)}
                className="flex-1 h-10 inline-flex items-center justify-center gap-2 px-5 rounded-full bg-[#C11640] hover:bg-[#A31135] active:scale-[0.99] text-white text-xs sm:text-sm font-bold shadow-xs transition-all cursor-pointer"
              >
                <i className="bi bi-bag-check-fill"></i>
                <span>Completar pedido</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

'use client'

import React, { useEffect, useMemo, useState } from 'react'
import { collection, doc, limit, onSnapshot, orderBy, query, updateDoc, where } from 'firebase/firestore'
import { db } from '@/lib/firebase'
import { formatWhatsAppMessageText } from '@/lib/whatsapp-format'
import type { CheckoutSession } from '@/components/LiveCheckoutsPanel'

export type WhatsAppConversationStatus = 'pending' | 'confirmed' | 'closed'

export interface ExcludedWhatsAppContact {
  docId: string
  id: string
  phone: string
  displayName?: string
  excludedAtMillis: number
}

export interface PendingWhatsAppConversation {
  docId: string
  id: string
  channel?: 'whatsapp' | 'instagram'
  sourcePackage?: string
  instagramSenderId?: string
  instagramUsername?: string | null
  phone: string
  rawPhone?: string
  displayName?: string
  effectiveName?: string
  fuddiClientName?: string
  fuddiClientId?: string
  fuddiClientEmail?: string
  fuddiClientNotes?: string
  isRegisteredClient?: boolean
  lastMessage?: string
  recentMessages?: string[]
  sentReplies?: Array<{
    id: string
    text: string
    timestampMillis: number
    source?: string
  }>
  chatHistory?: Array<{
    id: string
    waMsgId?: string
    text: string
    timestampMillis: number
    fromMe: boolean
    source?: string
    mediaUrl?: string
    mediaType?: 'image' | 'document' | 'audio' | 'sticker' | 'order' | 'contact' | 'location'
    fileName?: string
    imageClassification?: import('@/types').ChatImageClassification
    audioTranscription?: import('@/types').ChatAudioTranscription
    receiptValidation?: import('@/types').PaymentAiValidation
    linkedOrderId?: string | null
    reactions?: Array<{
      emoji: string
      fromMe: boolean
    }>
    linkPreview?: {
      url: string
      matchedText?: string
      title?: string
      description?: string
      image?: string | null
      siteName?: string
    } | null
  }>
  canReplyDirectly?: boolean
  aiPaused?: boolean
  aiLastRepliedAtMillis?: number
  receiptAttachment?: {
    imageUrl: string
    validation?: import('@/types').PaymentAiValidation
    receipts?: Array<{
      imageUrl: string
      amount: number | null
      bankName?: string | null
      referenceNumber?: string | null
      dateStr?: string | null
      status: 'pre_validated' | 'validating' | 'rejected'
      validatedAtMillis: number
    }>
    totalTransferred?: number
    linkedOrderId?: string | null
    receivedAtMillis?: number
  }
  pendingReply?: {
    id: string
    text: string
    status: 'pending' | 'failed'
    requestedAtMillis?: number
    failedAtMillis?: number
  } | null
  detectedLocationLink?: string | null
  timestampMillis: number
  unreadCount?: number
  status?: WhatsAppConversationStatus
  confirmedOrderId?: string
  confirmedOrderSource?: 'manual' | 'checkout' | string
  confirmedOrderTotal?: number | null
  confirmedOrderSummary?: string
  confirmedAtMillis?: number | null
  closedAtMillis?: number | null
  resolvedAtMillis?: number | null
  reopenedAtMillis?: number | null
  /** Preorden en curso (íconos completados) persistida hasta confirmar o archivar */
  preorderState?: Partial<import('@/hooks/usePersistedPreorderState').PersistedPreorderState> | null
  labels?: string[]
}

interface WhatsAppPendingModalProps {
  isOpen: boolean
  asPage?: boolean
  embedded?: boolean
  showActiveTab?: boolean
  businessId?: string
  conversations: PendingWhatsAppConversation[]
  excludedContacts?: ExcludedWhatsAppContact[]
  orders?: any[]
  onClose: () => void
  onSelectConversation: (conversation: PendingWhatsAppConversation) => void
  onOpenChatView?: (
    conversation: PendingWhatsAppConversation,
    initialTab?: any,
    resolvedProfile?: any,
    activeOrder?: any
  ) => void
  renderOrderCard?: (order: any) => React.ReactNode
  onCompleteCheckout?: (session: any) => void
  onCloseConversation?: (docId: string) => void
  onExcludeConversation?: (conversation: PendingWhatsAppConversation) => void
  onUnexcludeContact?: (docId: string) => void
  onReopenConversation?: (docId: string) => void
  onRemoveConversation: (docId: string) => void
  onClearAll: () => void
  onInspectOrder?: (orderId: string, orderObj?: any) => void
}

const PRESET_HISTORY_LABELS = ['Delivery', 'Proveedor', 'Personal', 'VIP', 'Pendiente'] as const

function getHistoryLabelBadgeClass(label: string): string {
  const key = label.trim().toLowerCase()
  if (key === 'delivery') return 'bg-sky-50 text-sky-700 border-sky-200'
  if (key === 'proveedor') return 'bg-violet-50 text-violet-700 border-violet-200'
  if (key === 'personal') return 'bg-slate-100 text-slate-700 border-slate-200'
  if (key === 'vip') return 'bg-amber-50 text-amber-800 border-amber-200'
  if (key === 'pendiente') return 'bg-rose-50 text-rose-700 border-rose-200'
  return 'bg-indigo-50 text-indigo-700 border-indigo-200'
}

function formatEcuadorPhoneDisplay(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || !/^[\d\s+\-().]+$/.test(trimmed)) return trimmed
  const digits = trimmed.replace(/\D/g, '')
  let local = ''
  if (digits.length === 10 && digits.startsWith('09')) {
    local = digits.slice(1)
  } else if (digits.length === 12 && digits.startsWith('5939')) {
    local = digits.slice(3)
  } else if (digits.length === 9 && digits.startsWith('9')) {
    local = digits
  }
  if (local.length === 9) {
    return `+593 ${local.slice(0, 2)} ${local.slice(2, 5)} ${local.slice(5)}`
  }
  return trimmed
}

function normalizePhoneKey(raw?: string | null): string {
  const digits = String(raw || '').replace(/\D/g, '')
  if (!digits) return ''
  return digits.length >= 9 ? digits.slice(-9) : digits
}

function cleanConversationTitle(conv: PendingWhatsAppConversation): string {
  const candidates = [conv.effectiveName, conv.fuddiClientName, conv.displayName]
  for (const raw of candidates) {
    const trimmed = (raw || '').trim()
    if (!trimmed) continue
    const match = trimmed.match(/^cliente\s*\(([^)]+)\)$/i)
    if (match?.[1]) return formatEcuadorPhoneDisplay(match[1].trim())
    return formatEcuadorPhoneDisplay(trimmed)
  }
  return formatEcuadorPhoneDisplay((conv.phone || conv.rawPhone || '').trim()) || 'WhatsApp'
}

function formatWhatsAppTime(timestampMillis?: number | null): string {
  if (!timestampMillis) return ''
  const d = new Date(timestampMillis)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diffDays = Math.round((startOfToday - startOfTarget) / (24 * 60 * 60 * 1000))
  if (diffDays <= 0) {
    let hours = d.getHours()
    const minutes = String(d.getMinutes()).padStart(2, '0')
    const period = hours >= 12 ? 'pm' : 'am'
    hours = hours % 12 || 12
    return `${hours}:${minutes} ${period}`
  }
  if (diffDays === 1) return 'Ayer'
  if (diffDays < 7) {
    const days = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']
    return days[d.getDay()]
  }
  const dd = String(d.getDate()).padStart(2, '0')
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const yy = String(d.getFullYear()).slice(-2)
  return `${dd}/${mm}/${yy}`
}

function getPreviewMessages(conv: PendingWhatsAppConversation): Array<{ text: string; fromMe: boolean }> {
  const hist = Array.isArray(conv.chatHistory) ? conv.chatHistory : []
  if (hist.length > 0) {
    return hist
      .filter((m) => Boolean(m?.text && m.text.trim()))
      .slice(-3)
      .map((m) => ({ text: m.text.trim(), fromMe: Boolean(m.fromMe) }))
  }
  if (Array.isArray(conv.recentMessages) && conv.recentMessages.length > 0) {
    return conv.recentMessages
      .filter((t) => Boolean(t && t.trim()))
      .slice(-3)
      .map((t) => ({ text: t.trim(), fromMe: false }))
  }
  if (conv.lastMessage && conv.lastMessage.trim()) {
    return [{ text: conv.lastMessage.trim(), fromMe: false }]
  }
  return []
}

export default function WhatsAppPendingModal({
  isOpen,
  embedded = false,
  showActiveTab = false,
  businessId,
  conversations,
  excludedContacts = [],
  orders = [],
  onClose,
  onSelectConversation,
  onOpenChatView,
  renderOrderCard,
  onCompleteCheckout,
  onCloseConversation,
  onExcludeConversation,
  onUnexcludeContact,
  onReopenConversation,
  onRemoveConversation,
  onInspectOrder,
}: WhatsAppPendingModalProps) {
  const [activeSection, setActiveSection] = useState<'active' | 'archived' | 'excluded'>(
    showActiveTab ? 'active' : 'archived'
  )
  const [searchQuery, setSearchQuery] = useState('')
  const [openMenuDocId, setOpenMenuDocId] = useState<string | null>(null)
  const [labelPickerDocId, setLabelPickerDocId] = useState<string | null>(null)
  const [customLabelByDocId, setCustomLabelByDocId] = useState<Record<string, string>>({})
  const [localLabelsByDocId, setLocalLabelsByDocId] = useState<Record<string, string[]>>({})

  const handleToggleHistoryLabel = async (conv: PendingWhatsAppConversation, rawLabel: string) => {
    const clean = rawLabel.trim().slice(0, 40)
    if (!clean) return
    const docKey = conv.docId || conv.id
    const current = localLabelsByDocId[docKey] ?? (Array.isArray(conv.labels) ? conv.labels : [])
    const exists = current.some((l) => l.toLowerCase() === clean.toLowerCase())
    const nextLabels = exists
      ? current.filter((l) => l.toLowerCase() !== clean.toLowerCase())
      : [...current, clean]
    setLocalLabelsByDocId((prev) => ({ ...prev, [docKey]: nextLabels }))
    if (businessId && conv.docId) {
      try {
        await updateDoc(doc(db, 'businesses', businessId, 'whatsappPending', conv.docId), {
          labels: nextLabels,
        })
      } catch (err) {
        console.error('[WhatsAppPendingModal] Error guardando etiquetas:', err)
      }
    }
  }
  const [expandedOrderDocIds, setExpandedOrderDocIds] = useState<Record<string, boolean>>({})
  const [historyCheckouts, setHistoryCheckouts] = useState<CheckoutSession[]>([])

  useEffect(() => {
    if (!isOpen || !businessId) {
      setHistoryCheckouts([])
      return
    }
    const q = query(
      collection(db, 'checkoutProgress'),
      where('businessId', '==', businessId),
      orderBy('updatedAt', 'desc'),
      limit(50)
    )
    const unsub = onSnapshot(
      q,
      (snapshot) => {
        const list = snapshot.docs.map((d) => ({
          id: d.id,
          ...d.data({ serverTimestamps: 'estimate' }),
        })) as CheckoutSession[]
        setHistoryCheckouts(
          list.filter(
            (c) =>
              c.currentStep >= 1 &&
              (c.status === 'closed' || c.status === 'abandoned' || c.status === 'completed')
          )
        )
      },
      (err) => {
        console.error('[WhatsAppPendingModal] Error loading checkout history:', err)
      }
    )
    return () => unsub()
  }, [isOpen, businessId])

  const ordersById = useMemo(() => {
    const map = new Map<string, any>()
    for (const o of orders) {
      if (o?.id) map.set(String(o.id), o)
    }
    return map
  }, [orders])

  const ordersByClientOrPhone = useMemo(() => {
    const byClientId = new Map<string, any>()
    const byPhone = new Map<string, any>()
    for (const o of orders) {
      if (!o || o.status === 'cancelled') continue
      const cid = String(o.customer?.id || '').trim()
      if (cid && !byClientId.has(cid)) byClientId.set(cid, o)
      const pKey = normalizePhoneKey(o.customer?.phone)
      if (pKey && !byPhone.has(pKey)) byPhone.set(pKey, o)
    }
    return { byClientId, byPhone }
  }, [orders])

  const findOrderForConv = (conv: PendingWhatsAppConversation) => {
    if (conv.confirmedOrderId && ordersById.has(String(conv.confirmedOrderId))) {
      return ordersById.get(String(conv.confirmedOrderId))
    }
    const cid = String(conv.fuddiClientId || '').trim()
    if (cid && ordersByClientOrPhone.byClientId.has(cid)) {
      return ordersByClientOrPhone.byClientId.get(cid)
    }
    const pKey = normalizePhoneKey(conv.phone || conv.rawPhone)
    if (pKey && ordersByClientOrPhone.byPhone.has(pKey)) {
      return ordersByClientOrPhone.byPhone.get(pKey)
    }
    return null
  }

  const findOrderForCheckout = (session: CheckoutSession) => {
    const cid = String(session.clientId || '').trim()
    if (cid && ordersByClientOrPhone.byClientId.has(cid)) {
      return ordersByClientOrPhone.byClientId.get(cid)
    }
    const pKey = normalizePhoneKey(session.customerData?.phone)
    if (pKey && ordersByClientOrPhone.byPhone.has(pKey)) {
      return ordersByClientOrPhone.byPhone.get(pKey)
    }
    return null
  }

  const getCheckoutActivityMillis = (session: CheckoutSession): number => {
    if (typeof session.closedAtMillis === 'number' && session.closedAtMillis > 0) {
      return session.closedAtMillis
    }
    if (typeof session.updatedAtMillis === 'number' && session.updatedAtMillis > 0) {
      return session.updatedAtMillis
    }
    const raw = session.updatedAt || session.lastActivityAt
    if (raw && typeof raw.toDate === 'function') {
      return raw.toDate().getTime()
    }
    return 0
  }

  const unifiedHistoryItems = useMemo(() => {
    type HistoryItem =
      | { kind: 'whatsapp'; key: string; sortAt: number; conv: PendingWhatsAppConversation }
      | { kind: 'checkout'; key: string; sortAt: number; session: CheckoutSession }

    const q = searchQuery.trim().toLowerCase()
    const items: HistoryItem[] = []

    for (const c of conversations) {
      if (activeSection === 'active') {
        if (c.status === 'closed' || c.status === 'confirmed') continue
      } else {
        if (c.status !== 'closed' && c.status !== 'confirmed') continue
      }
      if (q) {
        const title = cleanConversationTitle(c).toLowerCase()
        const phone = String(c.phone || c.rawPhone || '').toLowerCase()
        const preview = getPreviewMessages(c)
          .map((m) => m.text.toLowerCase())
          .join(' ')
        if (!title.includes(q) && !phone.includes(q) && !preview.includes(q)) continue
      }
      items.push({
        kind: 'whatsapp',
        key: `wa:${c.docId || c.id}`,
        sortAt:
          activeSection === 'active'
            ? c.timestampMillis || 0
            : c.closedAtMillis || c.resolvedAtMillis || c.timestampMillis || 0,
        conv: c,
      })
    }

    if (activeSection !== 'active') {
      for (const session of historyCheckouts) {
        if (q) {
          const name = String(session.customerData?.name || '').toLowerCase()
          const phone = String(session.customerData?.phone || '').toLowerCase()
          const prodNames = Array.isArray(session.cartItems)
            ? session.cartItems.map((i: any) => String(i.name || i.productName || '').toLowerCase()).join(' ')
            : ''
          if (!name.includes(q) && !phone.includes(q) && !prodNames.includes(q)) continue
        }
        items.push({
          kind: 'checkout',
          key: `co:${session.id}`,
          sortAt: getCheckoutActivityMillis(session),
          session,
        })
      }
    }

    items.sort((a, b) => b.sortAt - a.sortAt)
    return items
  }, [conversations, historyCheckouts, searchQuery, activeSection])

  const filteredExcluded = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return excludedContacts
      .filter((c) => {
        if (!q) return true
        return (
          String(c.displayName || '').toLowerCase().includes(q) ||
          String(c.phone || '').toLowerCase().includes(q)
        )
      })
      .sort((a, b) => (b.excludedAtMillis || 0) - (a.excludedAtMillis || 0))
  }, [excludedContacts, searchQuery])

  if (!isOpen) return null

  return (
    <div
      className={
        embedded
          ? 'h-full w-full flex flex-col bg-slate-50 overflow-hidden'
          : 'fixed inset-0 z-50 h-[100dvh] w-full flex flex-col bg-slate-50 overflow-hidden animate-in fade-in slide-in-from-right-3 duration-150'
      }
      onClick={() => {
        if (openMenuDocId) setOpenMenuDocId(null)
      }}
    >
      {/* Top Header */}
      <div className="bg-white border-b border-slate-200 px-3 sm:px-6 py-2.5 shrink-0">
        <div className={`${embedded ? 'w-full' : 'max-w-3xl mx-auto'} flex items-center justify-between gap-2`}>
          <div className="flex items-center gap-2.5 min-w-0">
            {!embedded && (
              <button
                type="button"
                style={{ minHeight: 0 }}
                onClick={onClose}
                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-bold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors shrink-0 cursor-pointer"
                title="Volver"
              >
                <i className="bi bi-arrow-left text-base"></i>
              </button>
            )}
            <i className={`bi ${showActiveTab ? 'bi-chat-dots' : 'bi-clock-history'} text-slate-700 text-base shrink-0`}></i>
            <h2 className="text-sm sm:text-base font-black text-gray-900 tracking-tight truncate">
              {showActiveTab ? 'Conversaciones' : 'Historial de mensajes'}
            </h2>
            {unifiedHistoryItems.length > 0 && activeSection !== 'excluded' && (
              <span className="shrink-0 bg-slate-200 text-slate-700 text-xs font-black px-2 py-0.5 rounded-full">
                {unifiedHistoryItems.length}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl shrink-0">
            {showActiveTab && (
              <button
                type="button"
                style={{ minHeight: 0 }}
                onClick={() => setActiveSection('active')}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  activeSection === 'active'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Activos
              </button>
            )}
            <button
              type="button"
              style={{ minHeight: 0 }}
              onClick={() => setActiveSection('archived')}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                activeSection === 'archived'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Archivados
            </button>
            {showActiveTab && (
              <button
                type="button"
                style={{ minHeight: 0 }}
                onClick={() => setActiveSection('excluded')}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  activeSection === 'excluded'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Excluidos
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Search Bar */}
      <div className="bg-white/80 border-b border-slate-200/70 px-3 sm:px-6 py-2 shrink-0">
        <div className={`${embedded ? 'w-full' : 'max-w-3xl mx-auto'} relative`}>
          <i className="bi bi-search absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs"></i>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              activeSection !== 'excluded'
                ? 'Buscar por cliente, teléfono o mensaje...'
                : 'Buscar número excluido...'
            }
            className="w-full h-9 pl-8 pr-8 bg-slate-100/80 hover:bg-slate-100 focus:bg-white border border-transparent focus:border-slate-300 rounded-xl text-xs font-medium text-slate-800 placeholder:text-slate-400 outline-none transition-all"
          />
          {searchQuery && (
            <button
              type="button"
              style={{ minHeight: 0, minWidth: 0 }}
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5"
              title="Limpiar búsqueda"
            >
              <i className="bi bi-x-circle-fill text-xs"></i>
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Content */}
      <div className="flex-1 overflow-y-auto">
        <div className={`${embedded ? 'w-full' : 'max-w-3xl mx-auto w-full'} p-3 sm:p-5 space-y-3 pb-24`}>
          {activeSection !== 'excluded' ? (
            unifiedHistoryItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 px-4 text-center bg-white rounded-2xl border border-slate-200/80 shadow-2xs">
                <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center mb-3">
                  <i className={`bi ${activeSection === 'active' ? 'bi-chat-dots' : 'bi-archive'} text-xl`}></i>
                </div>
                <p className="text-sm font-black text-gray-900 tracking-tight mb-1">
                  {searchQuery
                    ? 'Sin resultados'
                    : activeSection === 'active'
                      ? 'No hay conversaciones activas'
                      : 'No hay conversaciones archivadas'}
                </p>
                <p className="text-xs font-medium text-gray-500 max-w-xs leading-relaxed">
                  {searchQuery
                    ? 'Intenta con otro nombre, número o palabra clave.'
                    : activeSection === 'active'
                      ? 'Cuando lleguen mensajes al WhatsApp Administrador aparecerán aquí.'
                      : 'Cuando archives un chat, entregues un pedido o cierre un checkout, aparecerá aquí.'}
                </p>
              </div>
            ) : (
              unifiedHistoryItems.map((item) => {
                if (item.kind === 'checkout') {
                  const session = item.session
                  const docKey = item.key
                  const displayName =
                    (session.customerData?.name || '').trim() ||
                    formatEcuadorPhoneDisplay(session.customerData?.phone || '') ||
                    'Cliente en checkout'
                  const cartItems = Array.isArray(session.cartItems)
                    ? session.cartItems
                    : []
                  const total = cartItems.reduce(
                    (sum: number, it: any) => sum + Number(it.price || 0) * Number(it.quantity || 1),
                    0
                  )
                  const timeLabel = formatWhatsAppTime(item.sortAt)
                  const activeOrder = findOrderForCheckout(session)
                  const isOrderExpanded = Boolean(expandedOrderDocIds[docKey])

                  return (
                    <div
                      key={docKey}
                      className="bg-white rounded-xl shadow-xs border border-gray-200/90 transition-all hover:border-blue-300"
                    >
                      <div className="p-3 sm:p-3.5 bg-white rounded-xl space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0 flex-1">
                            <i className="bi bi-cart-check-fill text-blue-600 text-sm shrink-0"></i>
                            <span className="font-bold text-sm text-gray-900 truncate">
                              {displayName}
                            </span>
                            {session.status === 'completed' ? (
                              <span className="shrink-0 inline-flex items-center text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                                Completado
                              </span>
                            ) : session.status === 'abandoned' ? (
                              <span className="shrink-0 inline-flex items-center text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                                Abandonado
                              </span>
                            ) : (
                              <span className="shrink-0 inline-flex items-center text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200">
                                Checkout
                              </span>
                            )}
                          </div>
                          {timeLabel && (
                            <span className="text-[11px] font-medium text-gray-400 shrink-0">
                              {timeLabel}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-2.5">
                          <div className="flex-1 min-w-0 space-y-0.5">
                            {cartItems.length > 0 ? (
                              <p className="text-xs text-gray-600 line-clamp-2 leading-snug">
                                {cartItems
                                  .map((it: any) => `${it.quantity || 1}× ${it.name || it.productName || 'Producto'}`)
                                  .join(', ')}
                                {total > 0 ? ` · $${total.toFixed(2)}` : ''}
                              </p>
                            ) : (
                              <p className="text-xs text-gray-400 italic">
                                Paso {session.currentStep} del checkout
                              </p>
                            )}
                          </div>

                          <div className="shrink-0 flex items-center gap-1.5">
                            {activeOrder ? (
                              <button
                                type="button"
                                style={{ minHeight: 0, minWidth: 0 }}
                                onClick={() => {
                                  if (renderOrderCard) {
                                    setExpandedOrderDocIds((prev) => ({
                                      ...prev,
                                      [docKey]: !prev[docKey],
                                    }))
                                  } else {
                                    onInspectOrder?.(activeOrder.id, activeOrder)
                                  }
                                }}
                                title={isOrderExpanded ? 'Ocultar pedido' : 'Ver pedido asociado'}
                                className="w-9 h-9 min-h-0 min-w-0 p-0 inline-flex items-center justify-center rounded-full shrink-0 cursor-pointer active:scale-95 transition-transform"
                              >
                                <span
                                  className={`w-8 h-8 rounded-full inline-flex items-center justify-center text-white shadow-xs transition-colors ${
                                    isOrderExpanded
                                      ? 'bg-blue-700 ring-2 ring-blue-300'
                                      : 'bg-blue-600 hover:bg-blue-700'
                                  }`}
                                >
                                  <i className="bi bi-bag-check-fill text-xs"></i>
                                </span>
                              </button>
                            ) : onCompleteCheckout ? (
                              <button
                                type="button"
                                style={{ minHeight: 0 }}
                                onClick={() => onCompleteCheckout(session)}
                                className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold transition-colors cursor-pointer"
                                title="Completar pedido manualmente"
                              >
                                Crear pedido
                              </button>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      {activeOrder && isOrderExpanded && renderOrderCard && (
                        <div
                          className="px-2.5 pb-2.5 pt-1 bg-slate-50/80 border-t border-blue-100 rounded-b-xl"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {renderOrderCard(activeOrder)}
                        </div>
                      )}
                    </div>
                  )
                }

                const conv = item.conv
                const docKey = conv.docId || conv.id
                const displayName = cleanConversationTitle(conv)
                const previewMessages = getPreviewMessages(conv)
                const activeOrder = findOrderForConv(conv)
                const isOrderExpanded = Boolean(expandedOrderDocIds[docKey])
                const timeLabel = formatWhatsAppTime(
                  conv.closedAtMillis || conv.resolvedAtMillis || conv.timestampMillis
                )
                const isMenuOpen = openMenuDocId === docKey

                return (
                  <div
                    key={docKey}
                    className="bg-white rounded-xl shadow-xs border border-gray-200/90 transition-all hover:border-slate-300"
                  >
                    <div
                      className="p-3 sm:p-3.5 bg-white rounded-xl cursor-pointer hover:bg-slate-50/70 transition-colors space-y-2"
                      onClick={() => {
                        if (onOpenChatView) {
                          onOpenChatView(conv, undefined, undefined, activeOrder)
                        } else {
                          onSelectConversation(conv)
                        }
                      }}
                    >
                      {/* Top row: Name + labels + time + 3-dots menu */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0 flex-1 flex-wrap">
                          <i className="bi bi-whatsapp text-green-600 text-sm shrink-0"></i>
                          <span className="font-bold text-sm text-gray-900 truncate">
                            {displayName}
                          </span>
                          {(localLabelsByDocId[docKey] ?? (Array.isArray(conv.labels) ? conv.labels : [])).map((lbl) => (
                            <span
                              key={lbl}
                              className={`shrink-0 inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full border leading-none ${getHistoryLabelBadgeClass(lbl)}`}
                            >
                              <i className="bi bi-tag-fill text-[8px]"></i>
                              <span>{lbl}</span>
                            </span>
                          ))}
                        </div>
                        <div className="shrink-0 flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          {timeLabel && (
                            <span className="text-[11px] font-medium text-gray-400 shrink-0">
                              {timeLabel}
                            </span>
                          )}
                          <div className="relative">
                            <button
                              type="button"
                              style={{ minHeight: 0, minWidth: 0 }}
                              onClick={(e) => {
                                e.stopPropagation()
                                setOpenMenuDocId(isMenuOpen ? null : docKey)
                                if (isMenuOpen) setLabelPickerDocId(null)
                              }}
                              className="w-6 h-6 min-h-0 min-w-0 p-0 inline-flex items-center justify-center rounded-full text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-colors cursor-pointer"
                              title="Más opciones"
                              aria-label="Más opciones"
                            >
                              <i className="bi bi-three-dots-vertical text-xs"></i>
                            </button>

                            {isMenuOpen && (() => {
                              const convLabels =
                                localLabelsByDocId[docKey] ?? (Array.isArray(conv.labels) ? conv.labels : [])
                              const allChoices = Array.from(new Set([...PRESET_HISTORY_LABELS, ...convLabels]))
                              const isPickerOpen = labelPickerDocId === docKey
                              const customInputVal = customLabelByDocId[docKey] || ''
                              return (
                                <div
                                  className="absolute right-0 mt-1 w-52 bg-white rounded-xl shadow-xl border border-slate-200 p-1.5 z-30 text-left"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    style={{ minHeight: 0 }}
                                    onClick={() => setLabelPickerDocId(isPickerOpen ? null : docKey)}
                                    className="w-full px-2.5 py-1.5 rounded-lg text-left hover:bg-slate-50 flex items-center justify-between gap-2 text-xs font-semibold text-slate-700 transition-colors cursor-pointer"
                                  >
                                    <span className="inline-flex items-center gap-2">
                                      <i className="bi bi-tag text-slate-500 text-xs"></i>
                                      <span>Añadir etiqueta</span>
                                    </span>
                                    <i className={`bi bi-chevron-${isPickerOpen ? 'up' : 'down'} text-[10px] text-slate-400`}></i>
                                  </button>

                                  {isPickerOpen && (
                                    <div className="my-1 py-1.5 border-y border-slate-100 space-y-1.5 px-1">
                                      <div className="flex flex-wrap gap-1">
                                        {allChoices.map((lbl) => {
                                          const active = convLabels.some((x) => x.toLowerCase() === lbl.toLowerCase())
                                          return (
                                            <button
                                              key={lbl}
                                              type="button"
                                              style={{ minHeight: 0 }}
                                              onClick={() => void handleToggleHistoryLabel(conv, lbl)}
                                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold transition-all cursor-pointer ${
                                                active
                                                  ? `${getHistoryLabelBadgeClass(lbl)} ring-1 ring-current/30`
                                                  : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'
                                              }`}
                                            >
                                              {active && <i className="bi bi-check2 text-[10px]"></i>}
                                              <span>{lbl}</span>
                                            </button>
                                          )
                                        })}
                                      </div>
                                      <div className="flex items-center gap-1">
                                        <input
                                          type="text"
                                          value={customInputVal}
                                          onChange={(e) =>
                                            setCustomLabelByDocId((prev) => ({ ...prev, [docKey]: e.target.value }))
                                          }
                                          onKeyDown={(e) => {
                                            if (e.key === 'Enter' && customInputVal.trim()) {
                                              e.preventDefault()
                                              void handleToggleHistoryLabel(conv, customInputVal)
                                              setCustomLabelByDocId((prev) => ({ ...prev, [docKey]: '' }))
                                            }
                                          }}
                                          placeholder="Nueva etiqueta..."
                                          className="flex-1 min-w-0 h-7 px-2 text-[11px] text-slate-800 bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-400"
                                        />
                                        <button
                                          type="button"
                                          style={{ minHeight: 0, minWidth: 0 }}
                                          disabled={!customInputVal.trim()}
                                          onClick={() => {
                                            if (!customInputVal.trim()) return
                                            void handleToggleHistoryLabel(conv, customInputVal)
                                            setCustomLabelByDocId((prev) => ({ ...prev, [docKey]: '' }))
                                          }}
                                          className="w-7 h-7 shrink-0 rounded-md bg-slate-800 hover:bg-slate-900 disabled:opacity-40 text-white inline-flex items-center justify-center cursor-pointer"
                                          title="Agregar etiqueta"
                                        >
                                          <i className="bi bi-plus text-sm"></i>
                                        </button>
                                      </div>
                                    </div>
                                  )}

                                  <button
                                    type="button"
                                    style={{ minHeight: 0 }}
                                    onClick={() => {
                                      setOpenMenuDocId(null)
                                      setLabelPickerDocId(null)
                                      onRemoveConversation(conv.docId)
                                    }}
                                    className="w-full px-2.5 py-1.5 rounded-lg text-left hover:bg-slate-50 flex items-center gap-2 text-xs font-semibold text-slate-700 transition-colors cursor-pointer"
                                  >
                                    <i className="bi bi-trash3 text-slate-500 text-xs"></i>
                                    <span>Eliminar del historial</span>
                                  </button>
                                </div>
                              )
                            })()}
                          </div>
                        </div>
                      </div>

                      {/* Second row: Last messages + action buttons */}
                      <div className="flex items-center justify-between gap-2.5">
                        <div className="flex-1 min-w-0 space-y-0.5">
                          {previewMessages.length > 0 ? (
                            previewMessages.map((msg, idx) => (
                              <p
                                key={idx}
                                className={`text-[11px] leading-snug line-clamp-1 ${
                                  msg.fromMe ? 'text-gray-400' : 'text-gray-600'
                                }`}
                              >
                                {msg.fromMe && (
                                  (msg as any).source === 'ai_agent' ||
                                  (msg as any).source === 'auto_reply' ||
                                  String((msg as any).id || '').startsWith('ai_') ||
                                  String((msg as any).id || '').startsWith('auto_') ? (
                                    <span className="font-bold text-gray-500 mr-1" title="Agente IA">
                                      <i className="bi bi-robot" />
                                    </span>
                                  ) : (
                                    <span className="font-bold text-gray-500 mr-1">Tú:</span>
                                  )
                                )}
                                {formatWhatsAppMessageText(msg.text)}
                              </p>
                            ))
                          ) : (
                            <p className="text-[11px] text-gray-400 italic">Sin mensajes recientes</p>
                          )}
                        </div>

                        <div className="shrink-0 flex items-center gap-1.5">
                          {activeSection === 'active' ? (
                            onCloseConversation && (
                              <button
                                type="button"
                                style={{ minHeight: 0, minWidth: 0 }}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onCloseConversation(conv.docId)
                                }}
                                className="w-8 h-8 min-h-0 min-w-0 p-0 inline-flex items-center justify-center bg-gray-50 hover:bg-slate-200 text-gray-500 hover:text-slate-800 border border-gray-200/90 rounded-full transition-all shrink-0 cursor-pointer"
                                title="Archivar conversación"
                                aria-label="Archivar conversación"
                              >
                                <i className="bi bi-archive text-xs"></i>
                              </button>
                            )
                          ) : (
                            onReopenConversation && (
                              <button
                                type="button"
                                style={{ minHeight: 0, minWidth: 0 }}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onReopenConversation(conv.docId)
                                }}
                                className="w-8 h-8 min-h-0 min-w-0 p-0 inline-flex items-center justify-center bg-gray-50 hover:bg-emerald-50 text-gray-500 hover:text-emerald-700 border border-gray-200/90 hover:border-emerald-200 rounded-full transition-all shrink-0 cursor-pointer"
                                title="Mover a Clientes comprando ahora"
                                aria-label="Reabrir conversación"
                              >
                                <i className="bi bi-arrow-counterclockwise text-xs"></i>
                              </button>
                            )
                          )}

                          {activeOrder && (
                            <button
                              type="button"
                              style={{ minHeight: 0, minWidth: 0 }}
                              onClick={(e) => {
                                e.stopPropagation()
                                if (renderOrderCard) {
                                  setExpandedOrderDocIds((prev) => ({
                                    ...prev,
                                    [docKey]: !prev[docKey],
                                  }))
                                } else {
                                  onInspectOrder?.(activeOrder.id, activeOrder)
                                }
                              }}
                              title={isOrderExpanded ? 'Ocultar pedido' : 'Ver pedido asociado'}
                              aria-label={isOrderExpanded ? 'Ocultar pedido' : 'Ver pedido asociado'}
                              className="w-9 h-9 min-h-0 min-w-0 p-0 inline-flex items-center justify-center rounded-full shrink-0 cursor-pointer active:scale-95 transition-transform"
                            >
                              <span
                                className={`w-8 h-8 rounded-full inline-flex items-center justify-center text-white shadow-xs transition-colors ${
                                  isOrderExpanded
                                    ? 'bg-blue-700 ring-2 ring-blue-300'
                                    : 'bg-blue-600 hover:bg-blue-700'
                                }`}
                              >
                                <i className="bi bi-bag-check-fill text-xs"></i>
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {activeOrder && isOrderExpanded && renderOrderCard && (
                      <div
                        className="px-2.5 pb-2.5 pt-1 bg-slate-50/80 border-t border-blue-100 rounded-b-xl"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {renderOrderCard(activeOrder)}
                      </div>
                    )}
                  </div>
                )
              })
            )
          ) : filteredExcluded.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 px-4 text-center bg-white rounded-2xl border border-slate-200/80 shadow-2xs">
              <div className="w-12 h-12 rounded-2xl bg-red-50 text-red-500 flex items-center justify-center mb-3">
                <i className="bi bi-slash-circle text-xl"></i>
              </div>
              <p className="text-sm font-black text-gray-900 tracking-tight mb-1">
                {searchQuery ? 'Sin resultados' : 'No hay números excluidos'}
              </p>
              <p className="text-xs font-medium text-gray-500 max-w-xs leading-relaxed">
                Los números que excluyas desde un chat dejarán de notificar en Clientes comprando ahora.
              </p>
            </div>
          ) : (
            filteredExcluded.map((contact) => (
              <div
                key={contact.docId || contact.id}
                className="bg-white rounded-xl shadow-xs border border-gray-200/90 p-3 sm:p-3.5 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-full bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                    <i className="bi bi-slash-circle text-sm"></i>
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-gray-900 truncate">
                      {contact.displayName || formatEcuadorPhoneDisplay(contact.phone)}
                    </p>
                    <p className="text-xs font-medium text-gray-500 truncate">
                      {formatEcuadorPhoneDisplay(contact.phone)}
                    </p>
                  </div>
                </div>
                {onUnexcludeContact && (
                  <button
                    type="button"
                    style={{ minHeight: 0 }}
                    onClick={() => onUnexcludeContact(contact.docId)}
                    className="shrink-0 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-emerald-50 text-slate-700 hover:text-emerald-700 text-xs font-bold transition-colors cursor-pointer"
                  >
                    Reactivar
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

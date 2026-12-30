'use client'

import React, { useState, useMemo, useRef, useEffect, useLayoutEffect, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { collection, doc, getDoc, updateDoc, addDoc, deleteDoc, onSnapshot, query, orderBy, Timestamp } from 'firebase/firestore'
import { auth, db } from '@/lib/firebase'
import type { Business, OrderRecipient, Product } from '@/types'
import type { PendingWhatsAppConversation } from '@/components/WhatsAppPendingModal'
import { searchClientByPhone, getClientLocations, createClient, createClientLocation, createOrder, updateOrder, generateProductSlug, getDeliveryDetailsForLocation, type ClientLocation, type ClientPhoneHistoryEntry, type LinkPhoneToClientResult } from '@/lib/database'
import { ClientLocationsModal } from '@/components/ClientLocationsModal'
import { ChatClientInfoModal } from '@/components/ChatClientInfoModal'
import { LinkExistingClientPanel } from '@/components/LinkExistingClientPanel'
import { ChatAvatar } from '@/components/ChatAvatar'
import { GOOGLE_MAPS_API_KEY } from '@/components/GoogleMap'
import { getDistanceMeters, parseLatLong } from '@/lib/location-utils'
import { getManualOrderStorePrice, getPriceMetadata } from '@/lib/price-utils'
import { Motorbike } from 'lucide-react'
import type { WhatsAppPreorderDraft, WhatsAppPreorderDraftItem } from '@/components/LiveCheckoutsPanel'
import { ChatComboBuilderModal } from '@/components/ChatComboBuilderModal'
import { usePersistedPreorderState, buildBasePreorderState } from '@/hooks/usePersistedPreorderState'
import { formatWhatsAppMessageText } from '@/lib/whatsapp-format'
import { evaluateChatAiPause, isFuddiOfficialChat } from '@/lib/ai-pause-utils'
import { normalizeBankName, resolveMatchingBankAccount } from '@/lib/bank-utils'
import { buildCanonicalOrderTimingDates } from '@/lib/order-timing'
import { normalizeSearchBase, scoreProductSmartMatch } from '@/lib/product-smart-match'
import { WhatsAppOrderNoticeCard } from '@/components/WhatsAppOrderNoticeCard'

const profilePicRefreshedDocs = new Set<string>()

export type PreorderTabKey = 'client' | 'products' | 'timing' | 'delivery' | 'payment'

export interface ResolvedWhatsAppClientProfile {
  clientId?: string
  clientName?: string
  clientPhone?: string
  primaryPhone?: string
  additionalPhones?: string[]
  phoneHistory?: ClientPhoneHistoryEntry[]
  clientEmail?: string
  clientNotes?: string
  isRegistered: boolean
  locations: ClientLocation[]
}

function parseSharedContactFromMessage(
  text?: string,
  mediaType?: string
): { name: string; phone: string } | null {
  const raw = String(text || '').trim()
  if (!raw) return null
  const isContactMsg = mediaType === 'contact' || raw.startsWith('👤')
  if (!isContactMsg) return null

  const firstLine = raw.split('\n')[0].replace(/^👤\s*/, '').trim()
  const phoneMatch = raw.match(/(?:\+?593[\s\-]?\d{1,2}[\s\-]?\d{3}[\s\-]?\d{4}|09\d[\s\-]?\d{3}[\s\-]?\d{4}|\+?\d[\d\s\-().]{7,}\d)/)
  const rawPhone = phoneMatch ? phoneMatch[0].replace(/[^\d+]/g, '') : ''
  let normPhone = rawPhone.replace(/\D/g, '')
  if (normPhone.startsWith('593') && normPhone.length >= 11) {
    normPhone = '0' + normPhone.slice(3)
  } else if (normPhone.length === 9 && normPhone.startsWith('9')) {
    normPhone = '0' + normPhone
  }

  let name = firstLine
    .replace(/(?:—|-|:)\s*📞.*$/i, '')
    .replace(/📞.*$/i, '')
    .replace(/^(?:contacto\s*:?\s*)/i, '')
    .trim()
  if (rawPhone) {
    name = name.replace(phoneMatch![0], '').replace(/[—\-:,]+$/, '').trim()
  }

  if (!name && !normPhone) return null
  return { name: name || 'Destinatario', phone: normPhone }
}

function formatEcuadorPhoneDisplay(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || !/^[\d\s+\-().]+$/.test(trimmed)) return trimmed
  const digits = trimmed.replace(/\D/g, '')
  let local = ''
  if (digits.length === 10 && digits.startsWith('09')) local = digits.slice(1)
  else if (digits.length === 12 && digits.startsWith('5939')) local = digits.slice(3)
  else if (digits.length === 9 && digits.startsWith('9')) local = digits
  if (local.length === 9) {
    return `+593 ${local.slice(0, 2)} ${local.slice(2, 5)} ${local.slice(5)}`
  }
  return trimmed
}

function cleanWhatsAppDisplayName(
  candidates: Array<string | undefined | null>,
  fallbackPhone?: string
): string {
  for (const raw of candidates) {
    const trimmed = (raw || '').trim()
    if (!trimmed) continue
    const match = trimmed.match(/^cliente\s*\(([^)]+)\)$/i)
    if (match?.[1]) return formatEcuadorPhoneDisplay(match[1].trim())
    return formatEcuadorPhoneDisplay(trimmed)
  }
  return formatEcuadorPhoneDisplay((fallbackPhone || '').trim()) || 'WhatsApp'
}

const PRESET_CHAT_LABELS = ['Delivery', 'Proveedor', 'Personal', 'VIP', 'Pendiente'] as const

function getChatLabelBadgeClass(label: string): string {
  const key = label.trim().toLowerCase()
  if (key === 'delivery') return 'bg-sky-50 text-sky-700 border-sky-200'
  if (key === 'proveedor') return 'bg-violet-50 text-violet-700 border-violet-200'
  if (key === 'personal') return 'bg-slate-100 text-slate-700 border-slate-200'
  if (key === 'vip') return 'bg-amber-50 text-amber-800 border-amber-200'
  if (key === 'pendiente') return 'bg-rose-50 text-rose-700 border-rose-200'
  return 'bg-indigo-50 text-indigo-700 border-indigo-200'
}

function renderWhatsAppDeliveryTick(
  deliveryStatus?: 'pending' | 'sent' | 'delivered' | 'read' | string | null,
  onDark = false
) {
  const neutralClass = onDark ? 'text-white/85' : 'text-slate-500/90'
  const readClass = onDark ? 'text-sky-400' : 'text-sky-500'
  switch (deliveryStatus) {
    case 'pending':
      return <i className={`bi bi-clock text-[10px] ${neutralClass}`} title="Enviando" />
    case 'sent':
      return <i className={`bi bi-check2 text-xs ${neutralClass}`} title="Enviado" />
    case 'read':
      return <i className={`bi bi-check2-all text-xs ${readClass}`} title="Leído" />
    case 'delivered':
    default:
      return <i className={`bi bi-check2-all text-xs ${neutralClass}`} title="Entregado" />
  }
}

function formatWhatsAppBubbleTime(dateInput: Date | number | undefined | null): string {
  if (!dateInput) return ''
  const date = typeof dateInput === 'number' ? new Date(dateInput) : dateInput
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('es-EC', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

function formatWhatsAppTime(dateInput: Date | number | undefined | null): string {
  if (!dateInput) return ''
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput)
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

const QUICK_REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '🙏', '👌']

function autoCapitalizeSentences(prev: string, next: string): string {
  // Solo auto-capitalizar cuando se añade texto (no al borrar) y respetar atajos / y URLs
  if (next.length <= prev.length) return next
  const trimmedStart = next.trimStart()
  if (
    trimmedStart.startsWith('/') ||
    /^https?:\/\//i.test(trimmedStart) ||
    /^www\./i.test(trimmedStart)
  ) {
    return next
  }
  return next.replace(
    /(^|[.!?]\s+|\n)([¡¿"'(]*)([a-záéíóúüñ])/g,
    (match, prefix: string, opener: string, letter: string, offset: number, full: string) => {
      // Evitar capitalizar dentro de una URL (ej. "fuddi.shop")
      const before = full.slice(Math.max(0, offset - 32), offset + prefix.length)
      if (/https?:\/\/\S*$/i.test(before) || /www\.\S*$/i.test(before)) {
        return match
      }
      return `${prefix}${opener}${letter.toUpperCase()}`
    }
  )
}

function getTodayDateString(): string {
  const now = new Date()
  const yyyy = now.getFullYear()
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const dd = String(now.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

const SAVED_LOCATION_MATCH_RADIUS_METERS = 25

interface ParsedCatalogOrderItem {
  quantity: number
  name: string
  unitPrice: number | null
}

function parseWhatsAppCatalogOrderMessage(
  rawText?: string | null,
  mediaType?: string | null
): ParsedCatalogOrderItem[] {
  const text = String(rawText || '').trim()
  if (!text) return []
  const isCatalogMsg =
    mediaType === 'order' ||
    /pedido del cat[aá]logo de whatsapp/i.test(text) ||
    /producto del cat[aá]logo:/i.test(text)
  if (!isCatalogMsg) return []

  const items: ParsedCatalogOrderItem[] = []
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)

  for (const line of lines) {
    // Formato pedido: "• 2x 40 Unidades ($7.50)" o "• 1x Nombre"
    const bulletMatch = line.match(/^[•\-*]\s*(\d+)\s*x\s+(.+?)(?:\s*\(\s*\$\s*(\d+(?:[.,]\d+)?)\s*\))?$/i)
    if (bulletMatch) {
      const quantity = Math.max(1, parseInt(bulletMatch[1], 10) || 1)
      const name = bulletMatch[2].trim()
      const unitPrice = bulletMatch[3] ? parseFloat(bulletMatch[3].replace(',', '.')) : null
      if (name) {
        items.push({
          quantity,
          name,
          unitPrice: unitPrice !== null && Number.isFinite(unitPrice) ? unitPrice : null,
        })
      }
      continue
    }

    // Formato producto individual: "🏷️ Producto del catálogo: Nombre ($7.50)"
    const singleMatch = line.match(/producto del cat[aá]logo:\s*(.+?)(?:\s*\(\s*\$\s*(\d+(?:[.,]\d+)?)\s*\))?$/i)
    if (singleMatch) {
      const name = singleMatch[1].trim()
      const unitPrice = singleMatch[2] ? parseFloat(singleMatch[2].replace(',', '.')) : null
      if (name) {
        items.push({
          quantity: 1,
          name,
          unitPrice: unitPrice !== null && Number.isFinite(unitPrice) ? unitPrice : null,
        })
      }
    }
  }

  return items
}

function matchCatalogItemToStoreProduct(
  item: ParsedCatalogOrderItem,
  products: Product[]
): { product: Product; variant?: any; score: number } | null {
  if (!products.length) return null
  const queryNorm = normalizeSearchBase(item.name)
  const queryTokens = queryNorm.split(' ').filter((t) => t.length >= 2 || /^\d+$/.test(t))

  let best: { product: Product; variant?: any; score: number } | null = null

  const evaluateCandidate = (product: Product, variant?: any) => {
    const prodNameNorm = normalizeSearchBase(product.name || '')
    const varNameNorm = variant ? normalizeSearchBase(variant.name || '') : ''
    const combinedNorm = varNameNorm ? `${prodNameNorm} ${varNameNorm}`.trim() : prodNameNorm
    const candidatePrice = getManualOrderStorePrice(variant || product)

    let score = 0

    if (queryNorm) {
      if (
        (varNameNorm && varNameNorm === queryNorm) ||
        prodNameNorm === queryNorm ||
        combinedNorm === queryNorm
      ) {
        score += 140
      } else if (
        (varNameNorm && (varNameNorm.includes(queryNorm) || queryNorm.includes(varNameNorm))) ||
        (prodNameNorm && (prodNameNorm.includes(queryNorm) || queryNorm.includes(prodNameNorm))) ||
        (combinedNorm && (combinedNorm.includes(queryNorm) || queryNorm.includes(combinedNorm)))
      ) {
        score += 95
      } else if (queryTokens.length > 0) {
        const candWords = combinedNorm.split(' ').filter(Boolean)
        let matched = 0
        for (const qt of queryTokens) {
          if (candWords.some((cw) => cw === qt || cw.includes(qt) || qt.includes(cw))) {
            matched++
          }
        }
        if (matched > 0) {
          score += Math.round((matched / queryTokens.length) * 80)
        }
        const smart = scoreProductSmartMatch(product, item.name)
        if (smart >= 30) {
          score += Math.min(40, Math.round(smart * 0.35))
        }
      }
    }

    if (item.unitPrice !== null && Number.isFinite(candidatePrice) && candidatePrice > 0) {
      const diff = Math.abs(candidatePrice - item.unitPrice)
      if (diff <= 0.05) {
        score += 65
      } else if (diff <= 0.5) {
        score += 25
      }
    }

    if (product.isAvailable === false) {
      score -= 10
    }

    if (score >= 55 && (!best || score > best.score)) {
      best = { product, variant, score }
    }
  }

  for (const product of products) {
    if (Array.isArray(product.variants) && product.variants.length > 0) {
      for (const variant of product.variants) {
        evaluateCandidate(product, variant)
      }
    } else {
      evaluateCandidate(product)
    }
  }

  return best
}

function findMatchingSavedLocation(
  lat: number,
  lng: number,
  locations: ClientLocation[]
): { location: ClientLocation; distanceMeters: number } | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || locations.length === 0) return null
  let best: { location: ClientLocation; distanceMeters: number } | null = null
  for (const loc of locations) {
    const parsed = parseLatLong(loc.latlong)
    if (!parsed) continue
    const dist = getDistanceMeters(lat, lng, parsed.lat, parsed.lng)
    if (dist <= SAVED_LOCATION_MATCH_RADIUS_METERS && (!best || dist < best.distanceMeters)) {
      best = { location: loc, distanceMeters: Math.round(dist) }
    }
  }
  return best
}

interface ParsedFuddiOrderReceipt {
  totalLabel?: string
  paymentMethod?: string
  orderUrl?: string
}

function parseFuddiOrderReceiptMessage(rawText?: string | null): ParsedFuddiOrderReceipt | null {
  const text = String(rawText || '').trim()
  if (!text || text.length < 40) return null

  const normalized = text
    .replace(/\*/g, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

  const hasGreeting = /hola\b[^\n]*he realizado un pedido/i.test(normalized)
  const hasNames = /\bnombres?\s*:/i.test(normalized)
  const hasDeliverySection = /detalles?\s+de\s+la\s+entrega/i.test(normalized)
  const hasOrderSection = /detalles?\s+del\s+pedido/i.test(normalized)
  const hasPaymentMethod = /forma\s+de\s+pago\s*:/i.test(normalized)
  const hasTotal = /\btotal\b\s*:?\s*\$\s*\d+(?:[.,]\d{1,2})?/i.test(normalized)
  const hasOrderLink = /https?:\/\/[^\s]*\/o\/[a-z0-9_-]+/i.test(text)

  const structuralCount =
    Number(hasNames) +
    Number(hasDeliverySection) +
    Number(hasOrderSection) +
    Number(hasPaymentMethod) +
    Number(hasTotal)

  const isOrderReceipt =
    (hasGreeting && structuralCount >= 2) ||
    (hasOrderLink && structuralCount >= 2) ||
    structuralCount >= 4

  if (!isOrderReceipt) return null

  const plainText = text.replace(/\*/g, '')
  const totalMatch = plainText.match(/\btotal\b\s*:?\s*(\$\s*\d+(?:[.,]\d{1,2})?)/i)
  const paymentMatch = plainText.match(/forma\s+de\s+pago\s*:\s*([^\n]+)/i)
  const urlMatch = text.match(/https?:\/\/[^\s]*\/o\/[^\s]+/i)

  return {
    totalLabel: totalMatch ? totalMatch[1].replace(/\s+/g, '') : undefined,
    paymentMethod: paymentMatch ? paymentMatch[1].trim() : undefined,
    orderUrl: urlMatch ? urlMatch[0].trim() : undefined,
  }
}

function extractLocationPreviewFromMessage(rawText?: string | null): {
  lat: string
  lng: string
  mapsUrl: string
  staticMapUrl: string
  label: string
  extraText: string
} | null {
  const text = String(rawText || '').trim()
  if (!text) return null
  const urlMatch = text.match(/https?:\/\/(?:www\.)?(?:google\.com\/maps|maps\.google\.com)[^\s]+/i)
  if (!urlMatch) return null
  const matchedUrl = urlMatch[0]
  const coordMatch = matchedUrl.match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/)
  if (!coordMatch) return null
  const lat = coordMatch[1]
  const lng = coordMatch[2]
  const mapsUrl = `https://www.google.com/maps?q=${lat},${lng}`
  const staticMapUrl = `https://maps.googleapis.com/maps/api/staticmap?center=${lat},${lng}&zoom=16&size=480x240&scale=2&maptype=roadmap&markers=color:red%7C${lat},${lng}&key=${GOOGLE_MAPS_API_KEY}`

  const withoutUrl = text
    .replace(matchedUrl, '')
    .replace(/:\s*$/, '')
    .trim()

  const isLive = /tiempo real/i.test(withoutUrl)
  const label = withoutUrl
    ? withoutUrl.replace(/^📍\s*/, '').trim()
    : isLive
      ? 'Ubicación en tiempo real'
      : 'Ubicación enviada'

  return {
    lat,
    lng,
    mapsUrl,
    staticMapUrl,
    label: label || 'Ubicación enviada',
    extraText: '',
  }
}

interface ParsedStoreOrderNotification {
  customerName: string
  customerPhone: string
  timingType: 'immediate' | 'scheduled'
  scheduledTime: string
  isPickup: boolean
  deliveryRef: string
  items: Array<{ name: string; variant?: string; quantity: number }>
  subtotal: number
  deliveryCost: number
  total: number
  paymentMethod: 'cash' | 'transfer' | 'mixed'
}

function parseStoreOrderNotificationMessage(rawText?: string | null): ParsedStoreOrderNotification | null {
  const text = String(rawText || '').trim()
  if (!text) return null

  const hasOrderHeader = /tienes un nuevo pedido/i.test(text)
  const hasOrderSections =
    /\*?cliente:?/i.test(text) &&
    (/\*?detalles del pedido\*?/i.test(text) || /\*?datos de entrega\*?/i.test(text))
  if (!hasOrderHeader && !hasOrderSections) return null

  const lines = text.split(/\r?\n/).map((l) => l.trim())
  const stripMd = (s: string) => s.replace(/\*/g, '').trim()

  let customerName = ''
  let customerPhone = ''
  let timingType: 'immediate' | 'scheduled' = 'immediate'
  let scheduledTime = ''
  let isPickup = false
  let deliveryRef = ''
  let subtotal = 0
  let deliveryCost = 0
  let explicitTotal: number | null = null
  let paymentMethod: 'cash' | 'transfer' | 'mixed' = 'cash'
  const items: Array<{ name: string; variant?: string; quantity: number }> = []

  let inItemsSection = false
  let currentProductHeader = ''

  for (const rawLine of lines) {
    const clean = stripMd(rawLine)
    if (!clean) {
      if (inItemsSection) {
        inItemsSection = false
        currentProductHeader = ''
      }
      continue
    }

    if (/^detalles del pedido$/i.test(clean)) {
      inItemsSection = true
      currentProductHeader = ''
      continue
    }
    if (/^(detalles del pago|datos de entrega|pago mixto)$/i.test(clean)) {
      inItemsSection = false
      currentProductHeader = ''
      if (/^pago mixto$/i.test(clean)) paymentMethod = 'mixed'
      continue
    }

    if (inItemsSection) {
      const qtyMatch = clean.match(/^\(\s*(\d+)\s*\)\s*(.+)$/)
      if (qtyMatch) {
        const qty = Math.max(1, parseInt(qtyMatch[1], 10) || 1)
        const label = qtyMatch[2].trim()
        if (currentProductHeader) {
          items.push({ name: currentProductHeader, variant: label, quantity: qty })
        } else {
          items.push({ name: label, quantity: qty })
        }
      } else if (/^\*[^*]+\*$/.test(rawLine)) {
        currentProductHeader = clean
      }
      continue
    }

    const schedMatch = clean.match(/programado(?:\s*\(([^)]+)\))?/i)
    if (schedMatch) {
      timingType = 'scheduled'
      if (schedMatch[1]) scheduledTime = schedMatch[1].trim()
    }

    const clientMatch = clean.match(/cliente:\s*(.+)$/i)
    if (clientMatch && !customerName) {
      customerName = clientMatch[1].trim()
      continue
    }

    const phoneMatch = clean.match(/whatsapp:\s*(.+)$/i)
    if (phoneMatch && !customerPhone) {
      const rawPhone = phoneMatch[1].trim()
      customerPhone = /no registrado/i.test(rawPhone) ? '' : rawPhone
      continue
    }

    if (/retiro en tienda/i.test(clean)) {
      isPickup = true
      continue
    }

    const refMatch = clean.match(/referencia:\s*(.+)$/i)
    if (refMatch && !deliveryRef) {
      deliveryRef = refMatch[1].trim()
      continue
    }

    const pedidoAmt = clean.match(/^pedido:\s*\$?([\d.,]+)/i)
    if (pedidoAmt) {
      subtotal = parseFloat(pedidoAmt[1].replace(',', '.')) || 0
      continue
    }

    const deliveryAmt = clean.match(/^delivery:\s*\$?([\d.,]+)/i)
    if (deliveryAmt) {
      deliveryCost = parseFloat(deliveryAmt[1].replace(',', '.')) || 0
      continue
    }

    const totalAmt = clean.match(/valor a cobrar:\s*\$?([\d.,]+)/i)
    if (totalAmt) {
      explicitTotal = parseFloat(totalAmt[1].replace(',', '.')) || 0
      continue
    }

    if (/transferencia/i.test(clean)) paymentMethod = 'transfer'
    else if (/efectivo/i.test(clean)) paymentMethod = 'cash'
    else if (/mixto/i.test(clean)) paymentMethod = 'mixed'
  }

  const total = explicitTotal !== null ? explicitTotal : Math.round((subtotal + deliveryCost) * 100) / 100

  return {
    customerName: customerName || 'Cliente',
    customerPhone,
    timingType,
    scheduledTime,
    isPickup,
    deliveryRef,
    items,
    subtotal,
    deliveryCost,
    total,
    paymentMethod,
  }
}

function resolveStoreNotifiedOrder(
  parsed: ParsedStoreOrderNotification,
  msgTimestampMillis: number,
  candidateOrders: any[]
): any {
  const normDigits = (raw?: string) => {
    const d = String(raw || '').replace(/\D/g, '')
    if (d.startsWith('593') && d.length >= 11) return '0' + d.slice(3)
    if (d.startsWith('9') && d.length === 9) return '0' + d
    return d
  }
  const normName = (raw?: string) =>
    String(raw || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim()

  const getOrderTimeMs = (ord: any): number => {
    if (typeof ord?.whatsappStoreNotifiedAt === 'number' && ord.whatsappStoreNotifiedAt > 0) {
      return ord.whatsappStoreNotifiedAt
    }
    const raw = ord?.createdAt ?? ord?.timestamp
    if (!raw) return 0
    if (raw instanceof Date) return raw.getTime()
    if (typeof raw?.toMillis === 'function') return raw.toMillis()
    if (typeof raw?.toDate === 'function') return raw.toDate().getTime()
    if (typeof raw?.seconds === 'number') return raw.seconds * 1000
    if (typeof raw === 'number') return raw
    const parsedDate = new Date(raw).getTime()
    return Number.isFinite(parsedDate) ? parsedDate : 0
  }

  const targetPhone = normDigits(parsed.customerPhone)
  const targetName = normName(parsed.customerName)

  const seenIds = new Set<string>()
  const uniqueOrders: any[] = []
  for (const o of candidateOrders) {
    if (!o || !o.id) continue
    const id = String(o.id)
    if (seenIds.has(id)) continue
    seenIds.add(id)
    uniqueOrders.push(o)
  }

  let bestOrder: any = null
  let bestScore = Infinity

  for (const ord of uniqueOrders) {
    const ordPhone = normDigits(ord?.customer?.phone)
    const ordName = normName(ord?.customer?.name)
    const phoneMatch = Boolean(targetPhone.length >= 9 && ordPhone && ordPhone === targetPhone)
    const nameMatch = Boolean(
      targetName &&
        targetName !== 'cliente' &&
        targetName !== 'no especificado' &&
        ordName &&
        (ordName === targetName || ordName.includes(targetName) || targetName.includes(ordName))
    )

    if (!phoneMatch && !nameMatch) continue

    const ordMs = getOrderTimeMs(ord)
    const diffMs = msgTimestampMillis && ordMs ? Math.abs(msgTimestampMillis - ordMs) : 0

    // Ventana máxima de 20 minutos entre la creación/notificación y el mensaje recibido en WhatsApp
    if (msgTimestampMillis && ordMs && diffMs > 20 * 60 * 1000) continue

    // Priorizar match por teléfono + cercanía temporal
    const score = diffMs + (phoneMatch ? 0 : 60 * 1000)
    if (score < bestScore) {
      bestScore = score
      bestOrder = ord
    }
  }

  if (bestOrder) return bestOrder

  // Fallback estructurado con los datos parseados del mensaje si el pedido ya no está en memoria
  return {
    id: `notif_${msgTimestampMillis || Date.now()}`,
    _fallbackSummary: true,
    status: 'pending',
    createdAt: msgTimestampMillis ? new Date(msgTimestampMillis) : new Date(),
    customer: {
      name: parsed.customerName,
      phone: parsed.customerPhone,
    },
    timing: {
      type: parsed.timingType,
      ...(parsed.scheduledTime ? { scheduledTime: parsed.scheduledTime } : {}),
    },
    delivery: {
      type: parsed.isPickup ? 'pickup' : 'delivery',
      references: parsed.deliveryRef,
      deliveryCost: parsed.deliveryCost,
    },
    items: parsed.items,
    subtotal: parsed.subtotal,
    total: parsed.total,
    payment: {
      method: parsed.paymentMethod,
    },
  }
}

interface WhatsAppChatPreorderViewProps {
  businessId?: string
  conversation: PendingWhatsAppConversation
  initialTab?: PreorderTabKey
  initialProfile?: ResolvedWhatsAppClientProfile
  activeOrder?: any
  clientOrders?: any[]
  storeOrders?: any[]
  products?: Product[]
  onBack: () => void
  onCreateOrder: (conv: PendingWhatsAppConversation, draft?: WhatsAppPreorderDraft) => void
  onCloseConversation?: (docId: string) => void
  onInspectOrder?: (order: any) => void
  onAssignDelivery?: (order: any) => void
  onPrintOrder?: (order: any) => void
  embedded?: boolean
  flushEmbedded?: boolean
}

export function WhatsAppChatPreorderView({
  businessId,
  conversation: conversationProp,
  initialTab,
  initialProfile,
  activeOrder,
  clientOrders = [],
  storeOrders = [],
  products = [],
  onBack,
  onCreateOrder,
  onCloseConversation,
  onInspectOrder,
  onAssignDelivery,
  onPrintOrder,
  embedded = false,
  flushEmbedded = false,
}: WhatsAppChatPreorderViewProps) {
  const [swipeOffsetX, setSwipeOffsetX] = useState(0)
  const swipeStartRef = useRef<{ x: number; y: number; active: boolean } | null>(null)

  const handleChatTouchStart = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return
    const target = e.target as HTMLElement | null
    if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
    const touch = e.touches[0]
    swipeStartRef.current = { x: touch.clientX, y: touch.clientY, active: false }
  }, [])

  const handleChatTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current
    if (!start || e.touches.length !== 1) return
    const touch = e.touches[0]
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    if (!start.active) {
      if (Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) {
        swipeStartRef.current = null
        return
      }
      if (dx > 18 && dx > Math.abs(dy) * 1.4) {
        start.active = true
      } else {
        return
      }
    }
    setSwipeOffsetX(Math.min(180, Math.max(0, dx)))
  }, [])

  const handleChatTouchEnd = useCallback(() => {
    const start = swipeStartRef.current
    swipeStartRef.current = null
    if (start?.active && swipeOffsetX >= 85) {
      setSwipeOffsetX(0)
      onBack()
      return
    }
    setSwipeOffsetX(0)
  }, [onBack, swipeOffsetX])

  // Mantener copia viva desde el snapshot directo del documento de la conversación,
  // así los mensajes enviados/recibidos se reflejan en tiempo real incluso si el chat
  // salió del top 100 de la lista padre o se abrió desde una referencia congelada.
  const [liveConversationPatch, setLiveConversationPatch] = useState<{
    docId: string
    data: Partial<PendingWhatsAppConversation>
  } | null>(null)

  const conversation = useMemo<PendingWhatsAppConversation>(() => {
    if (!liveConversationPatch || liveConversationPatch.docId !== conversationProp.docId) {
      return conversationProp
    }
    return {
      ...conversationProp,
      ...liveConversationPatch.data,
    }
  }, [conversationProp, liveConversationPatch])

  const [activeTab, setActiveTab] = useState<PreorderTabKey | null>(initialTab ?? null)
  const [resolvedProfile, setResolvedProfile] = useState<ResolvedWhatsAppClientProfile | undefined>(initialProfile)
  const [showLocationsModal, setShowLocationsModal] = useState(false)
  const [openNewLocationFormInModal, setOpenNewLocationFormInModal] = useState(false)
  const [showClientInfoModal, setShowClientInfoModal] = useState(false)
  const [linkClientPanelMode, setLinkClientPanelMode] = useState<'link_new' | 'merge_duplicate' | null>(null)
  const [linkSuccessNotice, setLinkSuccessNotice] = useState<string | null>(null)
  const [editingRegisteredName, setEditingRegisteredName] = useState(false)
  const [registeredNameInput, setRegisteredNameInput] = useState('')
  const [savingRegisteredName, setSavingRegisteredName] = useState(false)
  const [copiedClientPhoneInTab, setCopiedClientPhoneInTab] = useState(false)
  const [expandOrderCardTrigger, setExpandOrderCardTrigger] = useState<{ orderId: string; count: number } | null>(null)
  const [showPreorderIndicators, setShowPreorderIndicators] = useState(true)
  const [creatingQuickOrder, setCreatingQuickOrder] = useState(false)

  // Estado de preorden
  const [draftItems, setDraftItems] = useState<WhatsAppPreorderDraftItem[]>([])
  const [productSearch, setProductSearch] = useState('')
  const [showProductSearch, setShowProductSearch] = useState(false)
  const [comboModalProduct, setComboModalProduct] = useState<Product | null>(null)
  const [expandedProductIds, setExpandedProductIds] = useState<Record<string, boolean>>({})
  const [expandedOrderReceiptKeys, setExpandedOrderReceiptKeys] = useState<Record<string, boolean>>({})
  // Control de días comprimidos/expandidos en el chat: por defecto solo "Hoy" inicia expandido
  const [dayExpandedOverrides, setDayExpandedOverrides] = useState<Record<string, boolean>>({})
  const [timingType, setTimingType] = useState<'' | 'immediate' | 'scheduled'>('')
  const [scheduledDate, setScheduledDate] = useState<string>(getTodayDateString)
  const [scheduledTime, setScheduledTime] = useState<string>('')
  const [deliveryType, setDeliveryType] = useState<'' | 'delivery' | 'pickup'>('')
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(null)
  const [customLocationInput, setCustomLocationInput] = useState<string>('')
  const [customLocationReference, setCustomLocationReference] = useState<string>('')
  const [orderNotas, setOrderNotas] = useState<string>('')
  const [recipientType, setRecipientType] = useState<'' | 'receiver' | 'gift'>('')
  const [recipientName, setRecipientName] = useState<string>('')
  const [recipientPhone, setRecipientPhone] = useState<string>('')
  const [savingCustomLocation, setSavingCustomLocation] = useState(false)
  const [paymentMethod, setPaymentMethod] = useState<'' | 'cash' | 'transfer' | 'mixed'>('')
  const [paymentStatus, setPaymentStatus] = useState<'' | 'pending' | 'validating' | 'pre_validated' | 'paid' | 'rejected'>('')
  const [receiptStatusOverrides, setReceiptStatusOverrides] = useState<Record<string, 'paid' | 'rejected'>>({})
  const [savingReceiptStatusUrl, setSavingReceiptStatusUrl] = useState<string | null>(null)

  const handleReceiptPaymentDecision = async (
    mediaUrl: string,
    decision: 'paid' | 'rejected',
    matchedOrder?: any
  ) => {
    if (!mediaUrl || savingReceiptStatusUrl) return
    setSavingReceiptStatusUrl(mediaUrl)
    setReceiptStatusOverrides((prev) => ({ ...prev, [mediaUrl]: decision }))
    setPaymentStatus(decision)

    try {
      // 1. Si el comprobante ya está vinculado a una orden en Firestore, actualizar con notación de puntos (igual que ManualOrderSidebar)
      if (matchedOrder?.id) {
        const orderUpdate: Record<string, any> = {
          'payment.paymentStatus': decision,
          updatedAt: new Date(),
        }
        if (Array.isArray(matchedOrder?.payment?.receipts) && matchedOrder.payment.receipts.length > 0) {
          orderUpdate['payment.receipts'] = matchedOrder.payment.receipts.map((r: any) =>
            r?.imageUrl === mediaUrl ? { ...r, status: decision } : r
          )
        }
        await updateOrder(String(matchedOrder.id), orderUpdate)
      }

      // 2. Sincronizar estado en la conversación (whatsappPending) para mantener congruencia con preorderState y receiptAttachment
      if (businessId && conversation.docId) {
        const convRef = doc(db, 'businesses', businessId, 'whatsappPending', conversation.docId)
        const convUpdate: Record<string, any> = {
          'preorderState.paymentStatus': decision,
          'preorderState.updatedAtMillis': Date.now(),
        }
        const att = conversation.receiptAttachment
        if (att) {
          if (att.imageUrl === mediaUrl || (att.receipts || []).some((r) => r.imageUrl === mediaUrl)) {
            convUpdate['receiptAttachment.validation.status'] = decision
          }
          if (Array.isArray(att.receipts) && att.receipts.length > 0) {
            convUpdate['receiptAttachment.receipts'] = att.receipts.map((r) =>
              r.imageUrl === mediaUrl ? { ...r, status: decision } : r
            )
          }
        }
        await updateDoc(convRef, convUpdate).catch(() => {})
      }
    } catch (err) {
      console.error('[WhatsAppChat] Error actualizando estado del comprobante:', err)
    } finally {
      setSavingReceiptStatusUrl(null)
    }
  }
  const [cashAmountInput, setCashAmountInput] = useState<string>('')
  const [transferAmountInput, setTransferAmountInput] = useState<string>('')
  const [newClientName, setNewClientName] = useState<string>('')
  const [isEditingClientName, setIsEditingClientName] = useState<boolean>(false)
  const [savingNewClient, setSavingNewClient] = useState<boolean>(false)
  const [replyText, setReplyText] = useState<string>('')
  const [sendingReply, setSendingReply] = useState<boolean>(false)
  const [generatingAiReply, setGeneratingAiReply] = useState<boolean>(false)
  const [aiReplyError, setAiReplyError] = useState<string | null>(null)
  const [togglingAiPause, setTogglingAiPause] = useState<boolean>(false)
  const [aiStoreAutoReplyActive, setAiStoreAutoReplyActive] = useState<boolean>(false)
  const [aiPauseMinutes, setAiPauseMinutes] = useState<number>(30)
  const [aiPausedFlag, setAiPausedFlag] = useState<boolean>(Boolean(conversation.aiPaused))
  const [aiPausedUntilMillis, setAiPausedUntilMillis] = useState<number | null>(
    typeof conversation.aiPausedUntilMillis === 'number' ? conversation.aiPausedUntilMillis : null
  )
  const [aiPauseClockMs, setAiPauseClockMs] = useState<number>(() => Date.now())
  const [showPauseAiModal, setShowPauseAiModal] = useState<boolean>(false)
  const [isAiGeneratedDraft, setIsAiGeneratedDraft] = useState<boolean>(false)

  useEffect(() => {
    setAiPausedFlag(Boolean(conversation.aiPaused))
    setAiPausedUntilMillis(
      typeof conversation.aiPausedUntilMillis === 'number' ? conversation.aiPausedUntilMillis : null
    )
    setAiPauseClockMs(Date.now())
  }, [conversation.docId, conversation.aiPaused, conversation.aiPausedUntilMillis])

  useEffect(() => {
    if (!aiPausedFlag || !aiPausedUntilMillis) return
    const remainingMs = aiPausedUntilMillis - Date.now()
    if (remainingMs <= 0) {
      setAiPauseClockMs(Date.now())
      return
    }
    const timer = window.setTimeout(() => {
      setAiPauseClockMs(Date.now())
    }, Math.min(remainingMs + 250, 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [aiPausedFlag, aiPausedUntilMillis])

  useEffect(() => {
    if (!businessId) {
      setAiStoreAutoReplyActive(false)
      return
    }

    let cancelled = false
    let unsubConfig: (() => void) | null = null

    if (businessId === 'fuddi_admin') {
      setAiPauseMinutes(0)
      setAiIgnoredLabels([])
      void fetch('/api/ai-agent/global-config', {
        headers: { 'x-fuddi-admin': 'authenticated' },
        cache: 'no-store',
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (cancelled) return
          setAiStoreAutoReplyActive(Boolean(data?.storeAssistantConfig?.enabled))
        })
        .catch(() => {
          if (!cancelled) setAiStoreAutoReplyActive(false)
        })
    } else {
      unsubConfig = onSnapshot(
        doc(db, 'businesses', businessId, 'aiAgentConfig', 'settings'),
        (snap) => {
          if (!snap.exists()) {
            setAiStoreAutoReplyActive(false)
            return
          }
          const data = snap.data() || {}
          const isInstagramConv =
            conversation.channel === 'instagram' ||
            conversation.sourcePackage === 'instagram' ||
            conversation.docId?.startsWith('ig:')
          const channelEnabled = isInstagramConv
            ? data.channels?.instagram !== false
            : data.channels?.whatsapp !== false
          setAiStoreAutoReplyActive(Boolean(data.enabled && data.mode === 'auto_reply' && channelEnabled))
          const rawPause = Number(data.pauseOnHumanReplyMinutes)
          setAiPauseMinutes(Number.isFinite(rawPause) ? Math.max(0, Math.min(1440, rawPause)) : 30)
          setAiIgnoredLabels(
            Array.isArray(data.ignoredLabels)
              ? data.ignoredLabels.map((l: unknown) => String(l || '').trim()).filter(Boolean)
              : []
          )
        },
        () => {
          setAiStoreAutoReplyActive(false)
        }
      )
    }

    const unsubConv = conversation.docId
      ? onSnapshot(
          doc(db, 'businesses', businessId, 'whatsappPending', conversation.docId),
          (snap) => {
            if (!snap.exists()) return
            const data = snap.data() || {}
            setAiPausedFlag(data.aiPaused === true)
            setAiPausedUntilMillis(
              typeof data.aiPausedUntilMillis === 'number' ? data.aiPausedUntilMillis : null
            )
            setAiPauseClockMs(Date.now())

            const rawFuddiClientId = data.fuddiClientId
            const normalizedFuddiClientId =
              typeof rawFuddiClientId === 'string'
                ? rawFuddiClientId.trim()
                : rawFuddiClientId && typeof rawFuddiClientId === 'object' && typeof rawFuddiClientId.id === 'string'
                ? rawFuddiClientId.id.trim()
                : undefined

            setLiveConversationPatch({
              docId: snap.id,
              data: {
                ...(Array.isArray(data.chatHistory) ? { chatHistory: data.chatHistory } : {}),
                ...(Array.isArray(data.recentMessages) ? { recentMessages: data.recentMessages } : {}),
                ...(Array.isArray(data.sentReplies) ? { sentReplies: data.sentReplies } : {}),
                ...(typeof data.lastMessage === 'string' ? { lastMessage: data.lastMessage } : {}),
                ...(typeof data.timestampMillis === 'number' ? { timestampMillis: data.timestampMillis } : {}),
                ...(typeof data.unreadCount === 'number' ? { unreadCount: data.unreadCount } : {}),
                ...(data.pendingReply !== undefined
                  ? { pendingReply: data.pendingReply && typeof data.pendingReply === 'object' ? data.pendingReply : null }
                  : {}),
                ...(data.detectedLocationLink !== undefined
                  ? { detectedLocationLink: data.detectedLocationLink || null }
                  : {}),
                ...(data.preorderState !== undefined
                  ? { preorderState: data.preorderState && typeof data.preorderState === 'object' ? data.preorderState : null }
                  : {}),
                ...(Array.isArray(data.labels)
                  ? {
                      labels: data.labels
                        .filter((l: any) => typeof l === 'string' && l.trim())
                        .map((l: string) => l.trim()),
                    }
                  : {}),
                ...(data.status === 'pending' || data.status === 'confirmed' || data.status === 'closed'
                  ? { status: data.status }
                  : {}),
                ...(typeof data.confirmedOrderId === 'string' ? { confirmedOrderId: data.confirmedOrderId } : {}),
                ...(typeof data.confirmedOrderSource === 'string' ? { confirmedOrderSource: data.confirmedOrderSource } : {}),
                ...(typeof data.confirmedOrderTotal === 'number' ? { confirmedOrderTotal: data.confirmedOrderTotal } : {}),
                ...(typeof data.confirmedOrderSummary === 'string' ? { confirmedOrderSummary: data.confirmedOrderSummary } : {}),
                ...(typeof data.confirmedAtMillis === 'number' ? { confirmedAtMillis: data.confirmedAtMillis } : {}),
                ...(data.closedAtMillis !== undefined
                  ? { closedAtMillis: typeof data.closedAtMillis === 'number' ? data.closedAtMillis : null }
                  : {}),
                ...(data.resolvedAtMillis !== undefined
                  ? { resolvedAtMillis: typeof data.resolvedAtMillis === 'number' ? data.resolvedAtMillis : null }
                  : {}),
                ...(data.reopenedAtMillis !== undefined
                  ? { reopenedAtMillis: typeof data.reopenedAtMillis === 'number' ? data.reopenedAtMillis : null }
                  : {}),
                ...(normalizedFuddiClientId !== undefined ? { fuddiClientId: normalizedFuddiClientId } : {}),
                ...(typeof data.fuddiClientName === 'string' ? { fuddiClientName: data.fuddiClientName } : {}),
                ...(typeof data.isRegisteredClient === 'boolean' ? { isRegisteredClient: data.isRegisteredClient } : {}),
                aiPaused: data.aiPaused === true,
                aiPausedUntilMillis:
                  typeof data.aiPausedUntilMillis === 'number' ? data.aiPausedUntilMillis : null,
                contactPresence:
                  data.contactPresence === 'composing' || data.contactPresence === 'recording'
                    ? data.contactPresence
                    : null,
                contactPresenceUpdatedAtMillis:
                  typeof data.contactPresenceUpdatedAtMillis === 'number'
                    ? data.contactPresenceUpdatedAtMillis
                    : null,
              },
            })
          },
          () => {}
        )
      : undefined

    return () => {
      cancelled = true
      unsubConfig?.()
      unsubConv?.()
    }
  }, [businessId, conversation.channel, conversation.sourcePackage, conversation.docId])

  const [optimisticReplies, setOptimisticReplies] = useState<
    Array<{
      id: string
      text: string
      createdAt: number
      mediaUrl?: string
      mediaType?: 'image' | 'sticker'
      quotedText?: string
      quotedFromMe?: boolean
      linkPreview?: {
        url: string
        matchedText?: string
        title?: string
        description?: string
        image?: string | null
        siteName?: string
      } | null
    }>
  >([])

  const [replyingToMessage, setReplyingToMessage] = useState<{
    id: string
    waMsgId?: string
    text: string
    fromMe: boolean
    mediaType?: string
  } | null>(null)
  const [highlightedMsgKey, setHighlightedMsgKey] = useState<string | null>(null)
  const msgElementRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [presenceNowMs, setPresenceNowMs] = useState<number>(() => Date.now())

  const activeContactPresence = useMemo<'composing' | 'recording' | null>(() => {
    const p = conversation.contactPresence
    if (p !== 'composing' && p !== 'recording') return null
    const updatedAt = Number(conversation.contactPresenceUpdatedAtMillis || 0)
    if (!updatedAt || presenceNowMs - updatedAt > 25_000) return null
    return p
  }, [conversation.contactPresence, conversation.contactPresenceUpdatedAtMillis, presenceNowMs])

  useEffect(() => {
    const p = conversation.contactPresence
    const updatedAt = Number(conversation.contactPresenceUpdatedAtMillis || 0)
    if ((p !== 'composing' && p !== 'recording') || !updatedAt) return
    const remaining = 25_500 - (Date.now() - updatedAt)
    if (remaining <= 0) {
      setPresenceNowMs(Date.now())
      return
    }
    const timer = setTimeout(() => setPresenceNowMs(Date.now()), remaining)
    return () => clearTimeout(timer)
  }, [conversation.contactPresence, conversation.contactPresenceUpdatedAtMillis])

  // Suscribirse a la presencia ("Escribiendo...") del contacto al abrir una conversación de WhatsApp
  useEffect(() => {
    if (!businessId || !conversation.docId) return
    const isIg =
      conversation.channel === 'instagram' ||
      conversation.sourcePackage === 'instagram' ||
      conversation.docId.startsWith('ig:')
    if (isIg) return
    const targetPhone = conversation.phone || conversation.rawPhone || ''
    let cancelled = false
    void (async () => {
      try {
        const idToken = await auth.currentUser?.getIdToken().catch(() => undefined)
        if (cancelled) return
        const headers: Record<string, string> = { 'Content-Type': 'application/json' }
        if (idToken) headers.Authorization = `Bearer ${idToken}`
        if (businessId === 'fuddi_admin') headers['x-fuddi-admin'] = 'authenticated'
        await fetch('/api/whatsapp/bridge', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            action: 'subscribe-presence',
            businessId,
            docId: conversation.docId,
            phone: targetPhone,
          }),
        })
      } catch {
        // Ignorar fallo silencioso de presencia
      }
    })()
    return () => {
      cancelled = true
    }
  }, [businessId, conversation.docId, conversation.channel, conversation.sourcePackage, conversation.phone, conversation.rawPhone])

  // Limpiar mensajes optimistas y cita activa al cambiar de chat
  useEffect(() => {
    setOptimisticReplies([])
    setReplyingToMessage(null)
    setHighlightedMsgKey(null)
  }, [conversation.docId])

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)
    }
  }, [])

  const getQuotedSummaryText = useCallback((msg: any): string => {
    const clean = String(msg?.text || '').trim()
    if (clean) return clean.slice(0, 300)
    if (msg?.mediaType === 'image') return '📷 Imagen'
    if (msg?.mediaType === 'video') return '🎬 Video'
    if (msg?.mediaType === 'gif') return '🎞️ GIF'
    if (msg?.mediaType === 'audio') return '🎵 Audio'
    if (msg?.mediaType === 'sticker') return '💟 Sticker'
    if (msg?.mediaType === 'document') return msg?.fileName ? `📄 ${msg.fileName}` : '📄 Documento'
    if (msg?.mediaType === 'location') return '📍 Ubicación'
    if (msg?.mediaType === 'order') return '🛒 Pedido del catálogo'
    if (msg?.mediaType === 'contact') return '👤 Contacto'
    return 'Mensaje'
  }, [])

  const handleSelectReplyToMessage = useCallback(
    (msg: any) => {
      const id = String(msg?.id || '').trim()
      const waMsgId = String(msg?.waMsgId || '').trim() || undefined
      if (!id && !waMsgId) return
      setReplyingToMessage({
        id: id || waMsgId || '',
        waMsgId,
        text: getQuotedSummaryText(msg),
        fromMe: Boolean(msg?.fromMe),
        mediaType: msg?.mediaType ? String(msg.mediaType) : undefined,
      })
      setOpenReactionMsgKey(null)
      requestAnimationFrame(() => {
        replyInputRef.current?.focus()
      })
    },
    [getQuotedSummaryText]
  )

  const handleJumpToQuotedMessage = useCallback(
    (quotedMessageId?: string, quotedText?: string) => {
      const targetId = String(quotedMessageId || '').trim()
      const targetText = String(quotedText || '').trim().toLowerCase()
      const refs = msgElementRefs.current
      let matchedKey: string | null = null

      if (targetId) {
        const directEl = refs[`id:${targetId}`]
        if (directEl) {
          matchedKey = directEl.dataset.msgKey || null
        }
      }
      if (!matchedKey && targetText) {
        const hist = Array.isArray(conversation.chatHistory) ? conversation.chatHistory : []
        for (let i = hist.length - 1; i >= 0; i--) {
          const item = hist[i]
          const itemText = String(item?.text || '').trim().toLowerCase()
          if (itemText && (itemText === targetText || itemText.startsWith(targetText.slice(0, 40)))) {
            const candidateEl = refs[`id:${item.waMsgId || item.id}`] || refs[`id:${item.id}`]
            if (candidateEl) {
              matchedKey = candidateEl.dataset.msgKey || null
              break
            }
          }
        }
      }

      if (!matchedKey) return
      const targetEl = refs[`key:${matchedKey}`]
      if (!targetEl) return
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setHighlightedMsgKey(matchedKey)
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)
      highlightTimerRef.current = setTimeout(() => {
        setHighlightedMsgKey(null)
      }, 1800)
    },
    [conversation.chatHistory]
  )

  // Eliminar automáticamente cada mensaje optimista cuando ya aparezca confirmado en Firestore
  useEffect(() => {
    if (optimisticReplies.length === 0) return
    const hist = Array.isArray(conversation.chatHistory) ? conversation.chatHistory : []
    const sent = Array.isArray(conversation.sentReplies) ? conversation.sentReplies : []
    setOptimisticReplies((prev) => {
      const next = prev.filter((opt) => {
        const matchedInHistory = hist.some(
          (m) =>
            m?.id === opt.id ||
            (m?.fromMe === true &&
              String(m?.text || '').trim() === opt.text.trim() &&
              Number(m?.timestampMillis || 0) >= opt.createdAt - 10_000)
        )
        if (matchedInHistory) return false
        const matchedInSent = sent.some((r) => r?.id === opt.id)
        if (matchedInSent) return false
        return true
      })
      return next.length === prev.length ? prev : next
    })
  }, [conversation.chatHistory, conversation.sentReplies, optimisticReplies.length])
  const [draftLinkPreview, setDraftLinkPreview] = useState<{
    url: string
    matchedText: string
    title: string
    description: string
    image: string | null
    siteName: string
  } | null>(null)
  const [draftMediaAttachment, setDraftMediaAttachment] = useState<{
    url: string
    type: 'image'
    label?: string
  } | null>(null)
  const [loadingLinkPreview, setLoadingLinkPreview] = useState<boolean>(false)
  const [dismissedPreviewUrl, setDismissedPreviewUrl] = useState<string | null>(null)
  const [previewImageModal, setPreviewImageModal] = useState<{ url: string; caption?: string } | null>(null)
  const [showHeaderMenu, setShowHeaderMenu] = useState<boolean>(false)
  const [showHeaderLabelPicker, setShowHeaderLabelPicker] = useState<boolean>(false)
  const [customHeaderLabelInput, setCustomHeaderLabelInput] = useState<string>('')
  const [aiIgnoredLabels, setAiIgnoredLabels] = useState<string[]>([])
  const [localLabels, setLocalLabels] = useState<string[]>(
    Array.isArray(conversation.labels) ? conversation.labels : []
  )
  const isFuddiChat = useMemo(
    () =>
      isFuddiOfficialChat({
        phone: conversation.phone,
        rawPhone: conversation.rawPhone,
        docId: conversation.docId,
        id: conversation.id,
        channel: conversation.channel,
      }),
    [conversation.phone, conversation.rawPhone, conversation.docId, conversation.id, conversation.channel]
  )
  const aiPauseState = evaluateChatAiPause({
    labels: localLabels,
    ignoredLabels: aiIgnoredLabels,
    aiPaused: aiPausedFlag,
    aiPausedUntilMillis,
    nowMillis: aiPauseClockMs,
  })
  const aiPausedInChat = aiPauseState.isPaused
  const isAiActiveInChat = !isFuddiChat && aiStoreAutoReplyActive && !aiPausedInChat
  const lockComposerForAi = isAiActiveInChat && !isAiGeneratedDraft
  const [showAttachMenu, setShowAttachMenu] = useState<boolean>(false)
  const [attachMenuView, setAttachMenuView] = useState<'main' | 'products'>('main')
  const [attachProductSearch, setAttachProductSearch] = useState<string>('')
  const [showStickerPicker, setShowStickerPicker] = useState<boolean>(false)
  const [savedStickers, setSavedStickers] = useState<
    Array<{
      id: string
      url: string
      mimetype: string
      isAnimated: boolean
      lastUsedAtMillis: number
      useCount: number
    }>
  >([])
  const [loadingSavedStickers, setLoadingSavedStickers] = useState<boolean>(false)
  const [deletingStickerId, setDeletingStickerId] = useState<string | null>(null)
  const [savedStickerUrlsSet, setSavedStickerUrlsSet] = useState<Record<string, boolean>>({})
  const [savingStickerUrl, setSavingStickerUrl] = useState<string | null>(null)
  const [isDraggingStickerImage, setIsDraggingStickerImage] = useState<boolean>(false)
  const dragStickerDepthRef = useRef<number>(0)
  const [stickerCreatorModal, setStickerCreatorModal] = useState<{
    previewUrl: string
    webpBase64: string
    isAnimated: boolean
    description: string
    saveToLibrary: boolean
    submitting: boolean
    error: string | null
  } | null>(null)
  const [businessUsername, setBusinessUsername] = useState<string>('')
  const [businessData, setBusinessData] = useState<Business | null>(null)
  const resolvedLocStorageKey = businessId ? `fuddi_wa_resolved_locs_${businessId}` : ''
  const [resolvedLocationsByCoord, setResolvedLocationsByCoord] = useState<
    Record<string, Awaited<ReturnType<typeof getDeliveryDetailsForLocation>>>
  >(() => {
    if (typeof window === 'undefined' || !businessId) return {}
    try {
      const raw = window.localStorage.getItem(`fuddi_wa_resolved_locs_${businessId}`)
      if (!raw) return {}
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  })
  const resolvingCoordsRef = useRef<Set<string>>(new Set())
  const isMountedRef = useRef<boolean>(true)
  const lastMarkedReadKeyRef = useRef<string>('')

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined' || !resolvedLocStorageKey) return
    try {
      const raw = window.localStorage.getItem(resolvedLocStorageKey)
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        setResolvedLocationsByCoord((prev) => ({ ...parsed, ...prev }))
      }
    } catch {
      // Ignorar errores de lectura de localStorage
    }
  }, [resolvedLocStorageKey])
  const [customQuickReplies, setCustomQuickReplies] = useState<
    Array<{ id: string; shortcut: string; message: string; isDefault?: boolean; mediaUrl?: string }>
  >([])
  const [quickReplySelectedIdx, setQuickReplySelectedIdx] = useState<number>(0)
  const [quickReplyDismissed, setQuickReplyDismissed] = useState<boolean>(false)
  const [showNewQuickReplyForm, setShowNewQuickReplyForm] = useState<boolean>(false)
  const [editingQuickReplyId, setEditingQuickReplyId] = useState<string | null>(null)
  const [newQuickShortcut, setNewQuickShortcut] = useState<string>('')
  const [newQuickMessage, setNewQuickMessage] = useState<string>('')
  const [newQuickMediaUrl, setNewQuickMediaUrl] = useState<string>('')
  const [savingQuickReply, setSavingQuickReply] = useState<boolean>(false)
  const [openReactionMsgKey, setOpenReactionMsgKey] = useState<string | null>(null)
  const [optimisticReactions, setOptimisticReactions] = useState<Record<string, string | null>>({})
  const [appliedCatalogMsgKeys, setAppliedCatalogMsgKeys] = useState<Record<string, boolean>>({})
  const headerMenuRef = useRef<HTMLDivElement | null>(null)
  const attachMenuRef = useRef<HTMLDivElement | null>(null)
  const stickerPickerRef = useRef<HTMLDivElement | null>(null)
  const stickerFileInputRef = useRef<HTMLInputElement | null>(null)
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    const el = replyInputRef.current
    if (!el) return
    el.style.height = 'auto'
    const maxHeight = 64 // ~3 líneas con text-xs leading-4 + padding
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden'
  }, [replyText])
  const messagesScrollRef = useRef<HTMLDivElement | null>(null)
  const isInitialScrollPendingRef = useRef<boolean>(true)

  const scrollMessagesToBottom = useCallback((smooth = false) => {
    const el = messagesScrollRef.current
    if (!el) return
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    } else {
      el.scrollTop = el.scrollHeight
    }
  }, [])

  const chatMessageCount = Array.isArray(conversation.chatHistory)
    ? conversation.chatHistory.length
    : (conversation.recentMessages?.length || 0) + (conversation.sentReplies?.length || 0)

  const lastChatTimestamp = Array.isArray(conversation.chatHistory) && conversation.chatHistory.length > 0
    ? conversation.chatHistory[conversation.chatHistory.length - 1]?.timestampMillis || 0
    : conversation.timestampMillis || 0

  useLayoutEffect(() => {
    isInitialScrollPendingRef.current = true
    scrollMessagesToBottom(false)
    const raf = requestAnimationFrame(() => scrollMessagesToBottom(false))
    const t = setTimeout(() => {
      scrollMessagesToBottom(false)
      isInitialScrollPendingRef.current = false
    }, 120)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(t)
    }
  }, [conversation.docId, scrollMessagesToBottom])

  useEffect(() => {
    if (!showHeaderMenu) return
    const handleOutsideClick = (event: MouseEvent) => {
      if (headerMenuRef.current && !headerMenuRef.current.contains(event.target as Node)) {
        setShowHeaderMenu(false)
      }
    }
    document.addEventListener('mousedown', handleOutsideClick)
    return () => document.removeEventListener('mousedown', handleOutsideClick)
  }, [showHeaderMenu])

  useEffect(() => {
    if (!showAttachMenu) return
    const handleOutsideClick = (event: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(event.target as Node)) {
        setShowAttachMenu(false)
        setAttachMenuView('main')
        setAttachProductSearch('')
      }
    }
    document.addEventListener('mousedown', handleOutsideClick)
    return () => document.removeEventListener('mousedown', handleOutsideClick)
  }, [showAttachMenu])

  useEffect(() => {
    if (!showStickerPicker) return
    const handleOutsideClick = (event: MouseEvent) => {
      if (stickerPickerRef.current && !stickerPickerRef.current.contains(event.target as Node)) {
        setShowStickerPicker(false)
      }
    }
    document.addEventListener('mousedown', handleOutsideClick)
    return () => document.removeEventListener('mousedown', handleOutsideClick)
  }, [showStickerPicker])

  const fetchSavedStickers = useCallback(async () => {
    if (!businessId) return
    setLoadingSavedStickers(true)
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined)
      const headers: Record<string, string> = {}
      if (idToken) headers.Authorization = `Bearer ${idToken}`
      if (businessId === 'fuddi_admin') headers['x-fuddi-admin'] = 'authenticated'
      const res = await fetch(
        `/api/whatsapp/stickers?businessId=${encodeURIComponent(businessId)}`,
        { headers, cache: 'no-store' }
      )
      if (!res.ok) return
      const data = await res.json().catch(() => null)
      if (data?.ok && Array.isArray(data.stickers)) {
        setSavedStickers(data.stickers)
        const urlMap: Record<string, boolean> = {}
        for (const s of data.stickers) {
          if (s?.url) urlMap[s.url] = true
        }
        setSavedStickerUrlsSet(urlMap)
      }
    } catch {
      // Ignorar errores transitorios cargando stickers
    } finally {
      setLoadingSavedStickers(false)
    }
  }, [businessId])

  const handleSaveChatSticker = async (url: string) => {
    if (!businessId || !url || savingStickerUrl === url) return
    setSavingStickerUrl(url)
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined)
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (idToken) headers.Authorization = `Bearer ${idToken}`
      if (businessId === 'fuddi_admin') headers['x-fuddi-admin'] = 'authenticated'
      const res = await fetch('/api/whatsapp/stickers', {
        method: 'POST',
        headers,
        body: JSON.stringify({ businessId, url }),
      })
      if (res.ok) {
        setSavedStickerUrlsSet((prev) => ({ ...prev, [url]: true }))
        void fetchSavedStickers()
      }
    } catch {
      // Ignorar
    } finally {
      setSavingStickerUrl(null)
    }
  }

  const handleDeleteSavedSticker = async (stickerId: string) => {
    if (!businessId || !stickerId || deletingStickerId) return
    setDeletingStickerId(stickerId)
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined)
      const headers: Record<string, string> = {}
      if (idToken) headers.Authorization = `Bearer ${idToken}`
      if (businessId === 'fuddi_admin') headers['x-fuddi-admin'] = 'authenticated'
      const res = await fetch(
        `/api/whatsapp/stickers?businessId=${encodeURIComponent(businessId)}&stickerId=${encodeURIComponent(stickerId)}`,
        { method: 'DELETE', headers }
      )
      if (res.ok) {
        setSavedStickers((prev) => prev.filter((s) => s.id !== stickerId))
      }
    } catch {
      // Ignorar
    } finally {
      setDeletingStickerId(null)
    }
  }

  const handleSendSavedSticker = async (sticker: { id: string; url: string }) => {
    if (!businessId || !sticker?.url || sendingReply) return
    setShowStickerPicker(false)
    const quotedToSend = replyingToMessage
    setReplyingToMessage(null)
    const replyId = `stk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    const nowSent = Date.now()
    setSendingReply(true)
    setOptimisticReplies((prev) => [
      ...prev,
      {
        id: replyId,
        text: '💟 Sticker',
        createdAt: nowSent,
        mediaUrl: sticker.url,
        mediaType: 'sticker',
        ...(quotedToSend
          ? { quotedText: quotedToSend.text, quotedFromMe: quotedToSend.fromMe }
          : {}),
      },
    ])
    setTimeout(() => {
      setOptimisticReplies((prev) => prev.filter((item) => item.id !== replyId))
    }, 20_000)

    const targetPhone =
      resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone || ''
    let sendFailed = false
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined)
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (idToken) headers.Authorization = `Bearer ${idToken}`
      if (businessId === 'fuddi_admin') headers['x-fuddi-admin'] = 'authenticated'

      const res = await fetch('/api/whatsapp/bridge', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'send',
          businessId,
          docId: conversation.docId,
          phone: targetPhone,
          text: '',
          replyId,
          mediaUrl: sticker.url,
          mediaType: 'sticker',
          ...(quotedToSend ? { quotedMessage: quotedToSend } : {}),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        sendFailed = true
      } else {
        void fetch('/api/whatsapp/stickers', {
          method: 'POST',
          headers,
          body: JSON.stringify({ businessId, stickerId: sticker.id, url: sticker.url }),
        }).catch(() => {})
      }
    } catch {
      sendFailed = true
    } finally {
      if (sendFailed) {
        setOptimisticReplies((prev) => prev.filter((item) => item.id !== replyId))
      }
      setSendingReply(false)
    }
  }

  const convertDroppedImageToStickerWebp = useCallback(
    async (file: File): Promise<{ webpBase64: string; previewUrl: string; isAnimated: boolean }> => {
      const arrayBuf = await file.arrayBuffer()
      const bytes = new Uint8Array(arrayBuf)
      const isWebpFile =
        file.type === 'image/webp' ||
        (bytes.length >= 12 &&
          String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === 'RIFF' &&
          String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === 'WEBP')

      if (isWebpFile) {
        let isAnimated = false
        for (let i = 12; i < bytes.length - 4; i++) {
          if (
            bytes[i] === 0x41 &&
            bytes[i + 1] === 0x4e &&
            ((bytes[i + 2] === 0x49 && bytes[i + 3] === 0x4d) ||
              (bytes[i + 2] === 0x4d && bytes[i + 3] === 0x46))
          ) {
            isAnimated = true
            break
          }
        }
        if (isAnimated) {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(String(reader.result || ''))
            reader.onerror = () => reject(new Error('No se pudo leer el WebP animado'))
            reader.readAsDataURL(file)
          })
          return { webpBase64: dataUrl, previewUrl: dataUrl, isAnimated: true }
        }
      }

      const objectUrl = URL.createObjectURL(file)
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image()
          el.onload = () => resolve(el)
          el.onerror = () => reject(new Error('No se pudo cargar la imagen'))
          el.src = objectUrl
        })
        const size = 512
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('Canvas no disponible')
        ctx.clearRect(0, 0, size, size)
        const scale = Math.min(size / img.naturalWidth, size / img.naturalHeight)
        const drawW = Math.round(img.naturalWidth * scale)
        const drawH = Math.round(img.naturalHeight * scale)
        const dx = Math.round((size - drawW) / 2)
        const dy = Math.round((size - drawH) / 2)
        ctx.drawImage(img, dx, dy, drawW, drawH)
        const webpDataUrl = canvas.toDataURL('image/webp', 0.9)
        if (!webpDataUrl.startsWith('data:image/webp')) {
          throw new Error('Tu navegador no soporta conversión a WebP para stickers')
        }
        return { webpBase64: webpDataUrl, previewUrl: webpDataUrl, isAnimated: false }
      } finally {
        URL.revokeObjectURL(objectUrl)
      }
    },
    []
  )

  const handleChatDragEnter = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      const isIg =
        conversation.channel === 'instagram' ||
        conversation.sourcePackage === 'instagram' ||
        conversation.docId?.startsWith('ig:')
      if (isIg) return
      if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return
      e.preventDefault()
      dragStickerDepthRef.current += 1
      setIsDraggingStickerImage(true)
    },
    [conversation.channel, conversation.sourcePackage, conversation.docId]
  )

  const handleChatDragOver = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      const isIg =
        conversation.channel === 'instagram' ||
        conversation.sourcePackage === 'instagram' ||
        conversation.docId?.startsWith('ig:')
      if (isIg) return
      if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    },
    [conversation.channel, conversation.sourcePackage, conversation.docId]
  )

  const handleChatDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return
    e.preventDefault()
    dragStickerDepthRef.current = Math.max(0, dragStickerDepthRef.current - 1)
    if (dragStickerDepthRef.current === 0) {
      setIsDraggingStickerImage(false)
    }
  }, [])

  const openStickerCreatorFromFile = useCallback(
    async (imageFile: File) => {
      try {
        const converted = await convertDroppedImageToStickerWebp(imageFile)
        setStickerCreatorModal({
          previewUrl: converted.previewUrl,
          webpBase64: converted.webpBase64,
          isAnimated: converted.isAnimated,
          description: '',
          saveToLibrary: false,
          submitting: false,
          error: null,
        })
      } catch (err: any) {
        setStickerCreatorModal({
          previewUrl: '',
          webpBase64: '',
          isAnimated: false,
          description: '',
          saveToLibrary: false,
          submitting: false,
          error: err?.message || 'No se pudo procesar la imagen para sticker',
        })
      }
    },
    [convertDroppedImageToStickerWebp]
  )

  const handleChatDrop = useCallback(
    async (e: React.DragEvent<HTMLDivElement>) => {
      const isIg =
        conversation.channel === 'instagram' ||
        conversation.sourcePackage === 'instagram' ||
        conversation.docId?.startsWith('ig:')
      dragStickerDepthRef.current = 0
      setIsDraggingStickerImage(false)
      if (isIg) return
      const files = Array.from(e.dataTransfer?.files || [])
      const imageFile = files.find((f) => f.type.startsWith('image/'))
      if (!imageFile) return
      e.preventDefault()
      e.stopPropagation()
      await openStickerCreatorFromFile(imageFile)
    },
    [conversation.channel, conversation.sourcePackage, conversation.docId, openStickerCreatorFromFile]
  )

  const handleConfirmCreateSticker = async () => {
    if (!stickerCreatorModal || !stickerCreatorModal.webpBase64 || stickerCreatorModal.submitting) {
      return
    }
    setStickerCreatorModal((prev) => (prev ? { ...prev, submitting: true, error: null } : null))
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined)
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (idToken) headers.Authorization = `Bearer ${idToken}`
      if (businessId === 'fuddi_admin') headers['x-fuddi-admin'] = 'authenticated'

      const publisherName =
        businessId === 'fuddi_admin' ? 'Fuddi' : businessData?.name || 'Fuddi'

      const res = await fetch('/api/whatsapp/stickers', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          businessId,
          webpBase64: stickerCreatorModal.webpBase64,
          description: stickerCreatorModal.description.trim(),
          publisher: publisherName,
          isAnimated: stickerCreatorModal.isAnimated,
          saveToLibrary: stickerCreatorModal.saveToLibrary,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok || !data?.url) {
        setStickerCreatorModal((prev) =>
          prev
            ? {
                ...prev,
                submitting: false,
                error: data?.error || 'No se pudo crear el sticker',
              }
            : null
        )
        return
      }

      const shouldRefresh = stickerCreatorModal.saveToLibrary
      setStickerCreatorModal(null)
      await handleSendSavedSticker({ id: String(data.id || ''), url: String(data.url) })
      if (shouldRefresh) {
        void fetchSavedStickers()
      }
    } catch (err: any) {
      setStickerCreatorModal((prev) =>
        prev
          ? {
              ...prev,
              submitting: false,
              error: err?.message || 'Error creando el sticker',
            }
          : null
      )
    }
  }

  useEffect(() => {
    if (!businessId) return
    let cancelled = false
    getDoc(doc(db, 'businesses', businessId))
      .then((snap) => {
        if (!cancelled && snap.exists()) {
          const data = snap.data()
          setBusinessData({ id: snap.id, ...data } as Business)
          const uname = String(data?.username || '').trim()
          if (uname) setBusinessUsername(uname)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [businessId])

  useEffect(() => {
    if (!businessId) return
    const q = query(
      collection(db, 'businesses', businessId, 'quickReplies'),
      orderBy('shortcut', 'asc')
    )
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => {
            const data = d.data() || {}
            const shortcut = String(data.shortcut || '').trim().replace(/^\/+/, '').toLowerCase()
            const message = String(data.message || data.text || '').trim()
            const mediaUrl = String(data.mediaUrl || '').trim() || undefined
            if (!shortcut || !message) return null
            return { id: d.id, shortcut, message, ...(mediaUrl ? { mediaUrl } : {}) }
          })
          .filter(Boolean) as Array<{ id: string; shortcut: string; message: string; mediaUrl?: string }>
        setCustomQuickReplies(list)
      },
      () => {}
    )
    return () => unsub()
  }, [businessId])

  const quickReplyTemplates = useMemo(() => {
    const accounts =
      businessData?.bankAccounts && businessData.bankAccounts.length > 0
        ? businessData.bankAccounts
        : businessData?.bankAccount
          ? [businessData.bankAccount]
          : []

    const transferMessage =
      accounts.length > 0
        ? [
            '🏦 *Datos para transferencia:*',
            ...accounts.map((acc) => {
              const lines = [
                `• *Banco:* ${acc.bankName}`,
                `  *Tipo:* ${acc.accountType}`,
                `  *Cuenta:* ${acc.accountNumber}`,
                `  *Titular:* ${acc.accountHolder}`,
              ]
              if (acc.idNumber) lines.push(`  *Cédula/RUC:* ${acc.idNumber}`)
              if (acc.email) lines.push(`  *Correo:* ${acc.email}`)
              return lines.join('\n')
            }),
          ].join('\n\n')
        : ''

    const storeAddress = businessData?.pickupSettings?.references?.trim() || ''

    const pickupCoords = businessData?.pickupSettings?.latlong?.trim()
    const mapCoords =
      businessData?.mapLocation?.lat && businessData?.mapLocation?.lng
        ? `${businessData.mapLocation.lat},${businessData.mapLocation.lng}`
        : ''
    const coordsForMaps = pickupCoords || mapCoords

    const pickupMessage =
      storeAddress || coordsForMaps
        ? [
            '📍 *Dirección de retiro:*',
            storeAddress || null,
            coordsForMaps ? `https://maps.google.com/?q=${encodeURIComponent(coordsForMaps)}` : null,
          ]
            .filter(Boolean)
            .join('\n')
        : ''

    const storePhotoUrl = businessData?.pickupSettings?.storePhotoUrl?.trim() || ''

    return { transferMessage, pickupMessage, storePhotoUrl }
  }, [businessData])

  const defaultQuickReplies = useMemo(() => {
    const { transferMessage, pickupMessage, storePhotoUrl } = quickReplyTemplates

    const defaults: Array<{ id: string; shortcut: string; message: string; isDefault?: boolean; mediaUrl?: string }> = [
      {
        id: 'def-hola',
        shortcut: 'hola',
        message: '¡Hola! 👋 Gracias por escribirnos. ¿En qué te podemos ayudar hoy?',
        isDefault: true,
      },
      ...(businessUsername
        ? [
            {
              id: 'def-menu',
              shortcut: 'menu',
              message: `Aquí puedes ver nuestro menú completo y hacer tu pedido: https://www.fuddi.shop/${businessUsername}`,
              isDefault: true,
            },
          ]
        : []),
      {
        id: 'def-ubicacion',
        shortcut: 'ubicacion',
        message: 'Por favor compártenos tu ubicación 📍 para calcular el envío y despachar tu pedido.',
        isDefault: true,
      },
      {
        id: 'def-pago',
        shortcut: 'pago',
        message: '¿Tu pago sería en efectivo 💵 o transferencia bancaria 🏦?',
        isDefault: true,
      },
      ...(transferMessage
        ? [
            {
              id: 'def-transferencia',
              shortcut: 'transferencia',
              message: transferMessage,
              isDefault: true,
            },
          ]
        : []),
      ...(pickupMessage
        ? [
            {
              id: 'def-retiro',
              shortcut: 'retiro',
              message: pickupMessage,
              isDefault: true,
              ...(storePhotoUrl ? { mediaUrl: storePhotoUrl } : {}),
            },
          ]
        : []),
      {
        id: 'def-gracias',
        shortcut: 'gracias',
        message: '¡Muchas gracias por tu pedido! 🙌 Ya lo estamos preparando.',
        isDefault: true,
      },
    ]
    return defaults
  }, [businessUsername, quickReplyTemplates])

  const allQuickReplies = useMemo(() => {
    if (customQuickReplies.length > 0) return customQuickReplies
    return defaultQuickReplies
  }, [customQuickReplies, defaultQuickReplies])

  const slashMatch = useMemo(() => {
    const m = replyText.match(/(^|\s)\/([^\s]*)$/)
    if (!m) return null
    return {
      query: (m[2] || '').toLowerCase(),
      fullTokenLength: (m[1]?.length || 0) + 1 + (m[2]?.length || 0),
      prefix: m[1] || '',
    }
  }, [replyText])

  const filteredQuickReplies = useMemo(() => {
    if (!slashMatch) return []
    const q = slashMatch.query
    if (!q) return allQuickReplies
    return allQuickReplies.filter(
      (item) =>
        item.shortcut.toLowerCase().includes(q) ||
        item.message.toLowerCase().includes(q)
    )
  }, [slashMatch, allQuickReplies])

  const isQuickReplyMenuOpen = Boolean(slashMatch && !quickReplyDismissed)

  useEffect(() => {
    setQuickReplySelectedIdx(0)
    if (!slashMatch) {
      setQuickReplyDismissed(false)
      setShowNewQuickReplyForm(false)
    }
  }, [slashMatch?.query, Boolean(slashMatch)])

  const applyQuickReply = useCallback(
    (message: string, mediaUrl?: string) => {
      setDismissedPreviewUrl(null)
      setDraftMediaAttachment(
        mediaUrl ? { url: mediaUrl, type: 'image', label: 'Foto de referencia del local' } : null
      )
      setReplyText((prev) => {
        const m = prev.match(/(^|\s)\/([^\s]*)$/)
        if (!m) return message
        const before = prev.slice(0, prev.length - m[0].length)
        const spacer = m[1] || ''
        return `${before}${spacer}${message}`
      })
      setQuickReplyDismissed(false)
      setShowNewQuickReplyForm(false)
      setTimeout(() => replyInputRef.current?.focus(), 20)
    },
    []
  )

  const handleSaveQuickReply = async () => {
    const cleanShortcut = newQuickShortcut.trim().replace(/^\/+/, '').replace(/\s+/g, '').toLowerCase()
    const cleanMessage = newQuickMessage.trim()
    if (!businessId || !cleanShortcut || !cleanMessage || savingQuickReply) return
    setSavingQuickReply(true)
    try {
      const colRef = collection(db, 'businesses', businessId, 'quickReplies')
      const now = Date.now()

      if (editingQuickReplyId && !editingQuickReplyId.startsWith('def-')) {
        // Editar una respuesta personalizada existente en Firestore
        await updateDoc(doc(db, 'businesses', businessId, 'quickReplies', editingQuickReplyId), {
          shortcut: cleanShortcut,
          message: cleanMessage,
          mediaUrl: newQuickMediaUrl || null,
          updatedAtMillis: now,
        })
      } else if (customQuickReplies.length === 0) {
        // Primera vez que se crea o edita una predeterminada: sembrar todas en Firestore aplicando el cambio
        const toSeed: Array<{ shortcut: string; message: string; mediaUrl?: string }> = defaultQuickReplies.map((item) =>
          item.id === editingQuickReplyId
            ? { shortcut: cleanShortcut, message: cleanMessage, ...(newQuickMediaUrl ? { mediaUrl: newQuickMediaUrl } : {}) }
            : { shortcut: item.shortcut, message: item.message, ...(item.mediaUrl ? { mediaUrl: item.mediaUrl } : {}) }
        )
        if (!editingQuickReplyId) {
          toSeed.push({
            shortcut: cleanShortcut,
            message: cleanMessage,
            ...(newQuickMediaUrl ? { mediaUrl: newQuickMediaUrl } : {}),
          })
        }
        await Promise.all(
          toSeed.map((entry, idx) =>
            addDoc(colRef, {
              shortcut: entry.shortcut,
              message: entry.message,
              ...(entry.mediaUrl ? { mediaUrl: entry.mediaUrl } : {}),
              createdAtMillis: now + idx,
            })
          )
        )
      } else {
        await addDoc(colRef, {
          shortcut: cleanShortcut,
          message: cleanMessage,
          ...(newQuickMediaUrl ? { mediaUrl: newQuickMediaUrl } : {}),
          createdAtMillis: now,
        })
      }

      setEditingQuickReplyId(null)
      setNewQuickShortcut('')
      setNewQuickMessage('')
      setNewQuickMediaUrl('')
      setShowNewQuickReplyForm(false)
    } catch (err) {
      console.error('[QuickReplies] Error guardando respuesta rápida:', err)
    } finally {
      setSavingQuickReply(false)
    }
  }

  const handleStartEditQuickReply = (item: { id: string; shortcut: string; message: string; mediaUrl?: string }) => {
    setEditingQuickReplyId(item.id)
    setNewQuickShortcut(item.shortcut)
    setNewQuickMessage(item.message)
    setNewQuickMediaUrl(item.mediaUrl || '')
    setShowNewQuickReplyForm(true)
  }

  const handleDeleteQuickReply = async (item: { id: string; isDefault?: boolean }) => {
    if (!businessId || !item.id) return
    try {
      if (item.isDefault && customQuickReplies.length === 0) {
        const colRef = collection(db, 'businesses', businessId, 'quickReplies')
        const now = Date.now()
        const remaining = defaultQuickReplies.filter((d) => d.id !== item.id)
        await Promise.all(
          remaining.map((entry, idx) =>
            addDoc(colRef, {
              shortcut: entry.shortcut,
              message: entry.message,
              ...(entry.mediaUrl ? { mediaUrl: entry.mediaUrl } : {}),
              createdAtMillis: now + idx,
            })
          )
        )
        return
      }
      await deleteDoc(doc(db, 'businesses', businessId, 'quickReplies', item.id))
    } catch (err) {
      console.error('[QuickReplies] Error eliminando respuesta rápida:', err)
    }
  }

  const attachableProducts = useMemo(() => {
    const available = products.filter((p) => p.isAvailable !== false)
    const term = attachProductSearch.trim().toLowerCase()
    if (!term) return available
    return available.filter((p) =>
      String(p.name || '').toLowerCase().includes(term) ||
      String(p.description || '').toLowerCase().includes(term)
    )
  }, [products, attachProductSearch])

  const insertLinkIntoReply = useCallback((url: string) => {
    setDismissedPreviewUrl(null)
    setReplyText((prev) => {
      const trimmed = prev.trim()
      return trimmed ? `${trimmed} ${url}` : url
    })
    setShowAttachMenu(false)
    setAttachMenuView('main')
    setAttachProductSearch('')
    setTimeout(() => replyInputRef.current?.focus(), 30)
  }, [])

  useEffect(() => {
    scrollMessagesToBottom(false)
    const raf = requestAnimationFrame(() => scrollMessagesToBottom(false))
    return () => cancelAnimationFrame(raf)
  }, [chatMessageCount, lastChatTimestamp, optimisticReplies.length, clientOrders.length, activeOrder?.id, scrollMessagesToBottom])

  useEffect(() => {
    const match = replyText.match(/https?:\/\/[^\s<>()]+/i)
    const detectedUrl = match?.[0]?.replace(/[.,;!?)]+$/, '') || null

    if (!detectedUrl) {
      setDraftLinkPreview(null)
      setLoadingLinkPreview(false)
      setDismissedPreviewUrl(null)
      return
    }

    if (dismissedPreviewUrl === detectedUrl) {
      setDraftLinkPreview(null)
      setLoadingLinkPreview(false)
      return
    }

    if (draftLinkPreview?.matchedText === detectedUrl) {
      return
    }

    let cancelled = false
    setLoadingLinkPreview(true)
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/whatsapp/link-preview?url=${encodeURIComponent(detectedUrl)}`,
          { cache: 'no-store' }
        )
        if (!cancelled && res.ok) {
          const data = await res.json()
          setDraftLinkPreview(data?.preview || null)
        }
      } catch {
        if (!cancelled) setDraftLinkPreview(null)
      } finally {
        if (!cancelled) setLoadingLinkPreview(false)
      }
    }, 450)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [replyText, dismissedPreviewUrl, draftLinkPreview?.matchedText])

  const handleReactToMessage = async (msg: any, emoji: string) => {
    const msgId = String(msg?.id || '').trim()
    if (!businessId || !conversation.docId || !msgId) return
    const existingList: Array<{ emoji: string; fromMe: boolean }> = Array.isArray(msg?.reactions)
      ? msg.reactions
      : []
    const currentMyEmoji =
      optimisticReactions[msgId] !== undefined
        ? optimisticReactions[msgId]
        : existingList.find((r) => r?.fromMe)?.emoji || null
    const nextEmoji = currentMyEmoji === emoji ? '' : emoji

    setOpenReactionMsgKey(null)
    setOptimisticReactions((prev) => ({ ...prev, [msgId]: nextEmoji || null }))

    const targetPhone =
      resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone || ''
    try {
      const idToken = await auth.currentUser?.getIdToken()
      await fetch('/api/whatsapp/bridge', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          action: 'react',
          businessId,
          docId: conversation.docId,
          phone: targetPhone,
          messageId: msg.waMsgId || msgId,
          fromMe: Boolean(msg.fromMe),
          emoji: nextEmoji,
        }),
      })
    } catch {
      // Ignorar fallo transitorio de red
    }
  }

  const [transcribingAudioKeys, setTranscribingAudioKeys] = useState<Record<string, boolean>>({})
  const [localAudioTranscriptions, setLocalAudioTranscriptions] = useState<
    Record<string, import('@/types').ChatAudioTranscription>
  >({})
  const [audioTranscriptionErrors, setAudioTranscriptionErrors] = useState<Record<string, string>>({})

  const [analyzingImageUrls, setAnalyzingImageUrls] = useState<Record<string, boolean>>({})
  const [localImageAnalysis, setLocalImageAnalysis] = useState<
    Record<
      string,
      {
        classification?: import('@/types').ChatImageClassification
        validation?: import('@/types').PaymentAiValidation
        linkedOrderId?: string | null
      }
    >
  >({})
  const [imageAnalysisErrors, setImageAnalysisErrors] = useState<Record<string, string>>({})
  const [imageAnalysisRetryVersion, setImageAnalysisRetryVersion] = useState(0)
  const analyzedImageUrlsRef = useRef<Set<string>>(new Set())

  // Analizar automáticamente imágenes entrantes del cliente que aún no tengan clasificación,
  // independientemente de si el agente de IA está en pausa o desactivado (igual que las ubicaciones).
  useEffect(() => {
    if (!businessId || !conversation.docId) return
    const history = Array.isArray(conversation.chatHistory) ? conversation.chatHistory : []
    const isInstagramConversation =
      conversation.channel === 'instagram' ||
      conversation.sourcePackage === 'instagram' ||
      conversation.docId?.startsWith('ig:')

    const pendingImages = history.filter((m) => {
      if (!m || m.fromMe) return false
      if (m.mediaType !== 'image' || !m.mediaUrl) return false
      const url = String(m.mediaUrl).trim()
      if (!/^https?:\/\//i.test(url)) return false
      if (m.imageClassification || m.receiptValidation) return false
      if (analyzedImageUrlsRef.current.has(url)) return false
      return true
    })

    if (pendingImages.length === 0) return

    const run = async () => {
      const isAdminInbox = businessId === 'fuddi_admin'
      const idToken = await auth.currentUser?.getIdToken().catch(() => null)
      if (!idToken && !isAdminInbox) return

      for (const imgMsg of pendingImages.slice(-4)) {
        const url = String(imgMsg.mediaUrl || '').trim()
        if (!url || analyzedImageUrlsRef.current.has(url)) continue
        analyzedImageUrlsRef.current.add(url)
        setImageAnalysisErrors((prev) => {
          const next = { ...prev }
          delete next[url]
          return next
        })
        setAnalyzingImageUrls((prev) => ({ ...prev, [url]: true }))

        try {
          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
          }
          if (idToken) headers.Authorization = `Bearer ${idToken}`
          if (isAdminInbox) headers['x-fuddi-admin'] = 'authenticated'

          const res = await fetch('/api/chat/analyze-image', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              businessId,
              docId: conversation.docId,
              imageUrl: url,
              channel: isInstagramConversation ? 'instagram' : 'whatsapp',
              customerPhone: conversation.phone || conversation.rawPhone || '',
              customerClientId: conversation.fuddiClientId || '',
            }),
          })

          const data = await res.json().catch(() => ({}))
          if (!res.ok || !data?.ok || (!data.classification && !data.validation)) {
            throw new Error(data?.error || `Error del servidor (${res.status})`)
          }

          setLocalImageAnalysis((prev) => ({
            ...prev,
            [url]: {
              classification: data.classification || undefined,
              validation: data.validation || undefined,
              linkedOrderId: data.linkedOrderId ?? null,
            },
          }))
        } catch (err) {
          analyzedImageUrlsRef.current.delete(url)
          setImageAnalysisErrors((prev) => ({
            ...prev,
            [url]: String(err instanceof Error ? err.message : err || 'Error desconocido').slice(0, 160),
          }))
        } finally {
          setAnalyzingImageUrls((prev) => ({ ...prev, [url]: false }))
        }
      }
    }

    void run()
  }, [
    businessId,
    conversation.docId,
    conversation.chatHistory,
    conversation.channel,
    conversation.sourcePackage,
    conversation.phone,
    conversation.rawPhone,
    conversation.fuddiClientId,
    imageAnalysisRetryVersion,
  ])

  const handleTranscribeAudio = async (msgKey: string, msg: any) => {
    if (!businessId || !conversation.docId || !msg?.mediaUrl) return
    const compositeKey = `${conversation.docId}::${msgKey}`
    if (transcribingAudioKeys[compositeKey]) return

    setTranscribingAudioKeys((prev) => ({ ...prev, [compositeKey]: true }))
    setAudioTranscriptionErrors((prev) => {
      const next = { ...prev }
      delete next[compositeKey]
      return next
    })

    try {
      const idToken = await auth.currentUser?.getIdToken()
      const res = await fetch('/api/chat/transcribe-audio', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          businessId,
          docId: conversation.docId,
          messageId: msg.id || msg.waMsgId || undefined,
          audioUrl: msg.mediaUrl,
        }),
      })

      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok || !data?.transcription?.text) {
        throw new Error(data?.error || 'No se pudo transcribir el audio.')
      }

      setLocalAudioTranscriptions((prev) => ({
        ...prev,
        [compositeKey]: data.transcription,
      }))
    } catch (err: any) {
      setAudioTranscriptionErrors((prev) => ({
        ...prev,
        [compositeKey]: err?.message || 'Error al transcribir el audio.',
      }))
    } finally {
      setTranscribingAudioKeys((prev) => ({ ...prev, [compositeKey]: false }))
    }
  }

  const handleGenerateAiSuggestion = async () => {
    if (!businessId || !conversation.docId || generatingAiReply) return
    setGeneratingAiReply(true)
    setAiReplyError(null)
    try {
      const idToken = await auth.currentUser?.getIdToken()
      const isInstagramConversation =
        conversation.channel === 'instagram' ||
        conversation.sourcePackage === 'instagram' ||
        conversation.docId?.startsWith('ig:')

      const baseHistory = Array.isArray(conversation.chatHistory) ? conversation.chatHistory : []
      const pendingManualHistory = optimisticReplies
        .filter((opt) => String(opt.text || '').trim().length > 0)
        .map((opt) => ({
          id: opt.id,
          text: opt.text,
          timestampMillis: opt.createdAt,
          fromMe: true,
          source: opt.id.startsWith('ai_') ? 'ai_agent' : 'web',
          ...(opt.mediaUrl ? { mediaUrl: opt.mediaUrl } : {}),
          ...(opt.quotedText ? { quotedText: opt.quotedText } : {}),
        }))
      const combinedChatHistory = [...baseHistory, ...pendingManualHistory]

      const res = await fetch('/api/ai-agent/reply', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          businessId,
          docId: conversation.docId,
          channel: isInstagramConversation ? 'instagram' : 'whatsapp',
          customerName:
            resolvedProfile?.clientName ||
            conversation.fuddiClientName ||
            conversation.effectiveName ||
            conversation.displayName ||
            '',
          customerPhone:
            resolvedProfile?.clientPhone ||
            conversation.phone ||
            conversation.rawPhone ||
            '',
          customerClientId:
            resolvedProfile?.clientId ||
            conversation.fuddiClientId ||
            '',
          confirmedOrderId: conversation.confirmedOrderId || '',
          chatHistory: combinedChatHistory,
        }),
      })

      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok || !data?.reply) {
        throw new Error(data?.error || 'No se pudo generar la respuesta con IA.')
      }

      // Al generar respuesta con ✨, el servidor reactiva el agente en la conversación
      setAiPausedFlag(false)
      setAiPausedUntilMillis(null)
      setAiPauseClockMs(Date.now())
      setIsAiGeneratedDraft(true)
      setReplyText(String(data.reply))
      setTimeout(() => replyInputRef.current?.focus(), 30)
    } catch (err: any) {
      setAiReplyError(err?.message || 'Error al generar respuesta con IA.')
    } finally {
      setGeneratingAiReply(false)
    }
  }

  const handleConfirmPauseAiFromModal = async () => {
    if (!businessId || !conversation.docId || togglingAiPause) return
    const nowMs = Date.now()
    const pausedUntil = aiPauseMinutes > 0 ? nowMs + aiPauseMinutes * 60_000 : null
    setTogglingAiPause(true)
    setAiPausedFlag(true)
    setAiPausedUntilMillis(pausedUntil)
    setAiPauseClockMs(nowMs)
    setShowPauseAiModal(false)
    try {
      await updateDoc(doc(db, 'businesses', businessId, 'whatsappPending', conversation.docId), {
        aiPaused: true,
        aiPausedUntilMillis: pausedUntil,
        aiPausedAtMillis: nowMs,
        aiPausedBy: 'human_reply',
      })
      setTimeout(() => replyInputRef.current?.focus(), 80)
    } catch (err) {
      console.error('[WhatsAppChatView] Error pausando IA:', err)
      setAiPausedFlag(false)
      setAiPausedUntilMillis(null)
    } finally {
      setTogglingAiPause(false)
    }
  }

  useEffect(() => {
    setLocalLabels(Array.isArray(conversation.labels) ? conversation.labels : [])
  }, [conversation.labels])

  const allHeaderLabelChoices = Array.from(new Set([...PRESET_CHAT_LABELS, ...localLabels]))

  const handleToggleHeaderLabel = async (rawLabel: string) => {
    const clean = rawLabel.trim().slice(0, 40)
    if (!clean) return
    const exists = localLabels.some((l) => l.toLowerCase() === clean.toLowerCase())
    const nextLabels = exists
      ? localLabels.filter((l) => l.toLowerCase() !== clean.toLowerCase())
      : [...localLabels, clean]
    setLocalLabels(nextLabels)
    if (businessId && conversation.docId) {
      try {
        await updateDoc(
          doc(db, 'businesses', businessId, 'whatsappPending', conversation.docId),
          { labels: nextLabels }
        )
      } catch (err) {
        console.error('[WhatsAppChatPreorderView] Error guardando etiquetas del chat:', err)
      }
    }
  }

  const handleToggleConversationAiPause = async () => {
    if (isFuddiChat || !businessId || !conversation.docId || togglingAiPause) return
    setTogglingAiPause(true)
    const nextPaused = !aiPausedInChat
    const nowMs = Date.now()
    const pausedUntil = nextPaused && aiPauseMinutes > 0 ? nowMs + aiPauseMinutes * 60_000 : null
    setAiPausedFlag(nextPaused)
    setAiPausedUntilMillis(pausedUntil)
    setAiPauseClockMs(nowMs)
    try {
      await updateDoc(
        doc(db, 'businesses', businessId, 'whatsappPending', conversation.docId),
        nextPaused
          ? {
              aiPaused: true,
              aiPausedUntilMillis: pausedUntil,
              aiPausedAtMillis: nowMs,
              aiPausedBy: 'human_reply',
            }
          : {
              aiPaused: false,
              aiPausedUntilMillis: null,
              aiResumedAtMillis: nowMs,
            }
      )
    } catch (err) {
      console.error('[WhatsAppChatView] Error cambiando pausa de IA:', err)
      setAiPausedFlag(!nextPaused)
    } finally {
      setTogglingAiPause(false)
    }
  }

  const handleSendDirectReply = async () => {
    const cleanText = replyText.trim()
    const attachmentToSend = draftMediaAttachment
    if ((!cleanText && !attachmentToSend) || !businessId || !conversation.docId || sendingReply) return
    const activateAiAfterSend = isAiGeneratedDraft
    const previewToSend = dismissedPreviewUrl
      ? null
      : draftLinkPreview || undefined
    const quotedToSend = replyingToMessage
    setReplyText('')
    setIsAiGeneratedDraft(false)
    setDraftLinkPreview(null)
    setDraftMediaAttachment(null)
    setReplyingToMessage(null)
    setLoadingLinkPreview(false)
    setDismissedPreviewUrl(null)
    setSendingReply(true)
    const nowSent = Date.now()
    const replyId = activateAiAfterSend ? `ai_${nowSent}` : `web_${nowSent}`
    setOptimisticReplies((prev) => [
      ...prev,
      {
        id: replyId,
        text: cleanText,
        createdAt: nowSent,
        ...(attachmentToSend ? { mediaUrl: attachmentToSend.url } : {}),
        ...(quotedToSend
          ? { quotedText: quotedToSend.text, quotedFromMe: quotedToSend.fromMe }
          : {}),
        linkPreview: previewToSend || null,
      },
    ])
    // Timeout de seguridad para no dejar un mensaje optimista colgado si fallara la sincronización
    setTimeout(() => {
      setOptimisticReplies((prev) => prev.filter((item) => item.id !== replyId))
    }, 20_000)

    const targetPhone =
      resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone || ''
    let sendFailed = false
    try {
      const isInstagramConversation =
        conversation.channel === 'instagram' ||
        conversation.sourcePackage === 'instagram' ||
        conversation.docId?.startsWith('ig:')

      if (isInstagramConversation) {
        const recipientId =
          conversation.instagramSenderId || conversation.docId.replace(/^ig:/, '')
        const res = await fetch('/api/instagram/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessId,
            docId: conversation.docId,
            recipientId,
            text: cleanText,
            ...(attachmentToSend ? { mediaUrl: attachmentToSend.url } : {}),
          }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.ok) {
          sendFailed = true
          console.error('[Instagram] Error enviando DM:', data?.error)
        } else if (activateAiAfterSend) {
          await updateDoc(doc(db, 'businesses', businessId, 'whatsappPending', conversation.docId), {
            aiPaused: false,
            aiPausedUntilMillis: null,
            aiResumedAtMillis: Date.now(),
          }).catch(() => {})
        }
        return
      }

      // 1. Intentar envío directo por el puente multi-dispositivo (Baileys) autenticado con Firebase ID Token
      let sentViaBaileys = false
      try {
        const idToken = await auth.currentUser?.getIdToken()
        const res = await fetch('/api/whatsapp/bridge', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
          },
          body: JSON.stringify({
            action: 'send',
            businessId,
            docId: conversation.docId,
            phone: targetPhone,
            text: cleanText,
            replyId,
            ...(attachmentToSend ? { mediaUrl: attachmentToSend.url } : {}),
            ...(previewToSend !== undefined ? { linkPreview: previewToSend } : {}),
            ...(quotedToSend ? { quotedMessage: quotedToSend } : {}),
          }),
        })
        if (res.ok) {
          const data = await res.json()
          if (data?.ok) {
            sentViaBaileys = true
          }
        }
      } catch {
        // Si no está activo en este servidor, continuar con el puente de Firestore
      }

      // 2. Si no se envió directo en la llamada HTTP, encolar en Firestore para que lo despache el worker de Baileys o la notificación activa del teléfono Android
      if (!sentViaBaileys) {
        await updateDoc(doc(db, 'businesses', businessId, 'whatsappPending', conversation.docId), {
          pendingReply: {
            id: replyId,
            text: cleanText,
            status: 'pending',
            requestedAtMillis: Date.now(),
          },
          ...(activateAiAfterSend
            ? { aiPaused: false, aiPausedUntilMillis: null, aiResumedAtMillis: Date.now() }
            : {}),
        })
      } else if (activateAiAfterSend) {
        await updateDoc(doc(db, 'businesses', businessId, 'whatsappPending', conversation.docId), {
          aiPaused: false,
          aiPausedUntilMillis: null,
          aiResumedAtMillis: Date.now(),
        }).catch(() => {})
      }
    } catch (err) {
      sendFailed = true
      console.error('[WhatsAppChatView] Error requesting direct reply:', err)
    } finally {
      if (sendFailed) {
        setOptimisticReplies((prev) => prev.filter((item) => item.id !== replyId))
      }
      setSendingReply(false)
    }
  }

  // Persistir la preorden en Firestore (compartida con la tarjeta de "Clientes comprando ahora")
  const [basePreorderState] = useState(() => buildBasePreorderState())
  usePersistedPreorderState({
    businessId,
    docId: conversation.docId,
    remoteState: conversation.preorderState,
    baseState: basePreorderState,
    localState: {
      items: draftItems,
      timingType,
      scheduledDate,
      scheduledTime,
      deliveryType,
      selectedLocationId,
      customLocationInput,
      customLocationReference,
      recipientType,
      recipientName,
      recipientPhone,
      paymentMethod,
      paymentStatus,
      cashAmountInput,
      transferAmountInput,
      notas: orderNotas,
    },
    applyState: (s) => {
      setDraftItems(s.items)
      setTimingType(s.timingType)
      setScheduledDate(s.scheduledDate)
      setScheduledTime(s.scheduledTime)
      setDeliveryType(s.deliveryType)
      setSelectedLocationId(s.selectedLocationId)
      setCustomLocationInput(s.customLocationInput)
      setCustomLocationReference(s.customLocationReference || '')
      setRecipientType(s.recipientType === 'receiver' || s.recipientType === 'gift' ? s.recipientType : '')
      setRecipientName(s.recipientName || '')
      setRecipientPhone(s.recipientPhone || '')
      setPaymentMethod(s.paymentMethod)
      setPaymentStatus(s.paymentStatus || '')
      setCashAmountInput(s.cashAmountInput)
      setTransferAmountInput(s.transferAmountInput)
      setOrderNotas(s.notas || '')
    },
  })

  const clientNameInputRef = useRef<HTMLInputElement | null>(null)
  const productSearchInputRef = useRef<HTMLInputElement | null>(null)
  const customLocationInputRef = useRef<HTMLInputElement | null>(null)
  const customLocationReferenceInputRef = useRef<HTMLInputElement | null>(null)
  const cashAmountInputRef = useRef<HTMLInputElement | null>(null)
  const transferAmountInputRef = useRef<HTMLInputElement | null>(null)

  const extractClientIdString = (value: unknown): string => {
    if (typeof value === 'string') return value.trim()
    if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') {
      return (value as { id: string }).id.trim()
    }
    return ''
  }

  // Resolver perfil del cliente si no vino precargado o si cambió el clientId vinculado
  useEffect(() => {
    const existingClientId = extractClientIdString(conversation.fuddiClientId)
    if (resolvedProfile && (!existingClientId || resolvedProfile.clientId === existingClientId)) return
    let cancelled = false
    const candidatePhone = (conversation.phone || conversation.rawPhone || '').trim()
    const hasValidCandidatePhone = candidatePhone.replace(/\D/g, '').length >= 9
    if (!existingClientId && !hasValidCandidatePhone) return

    ;(async () => {
      try {
        let clientId = existingClientId
        let clientName = (conversation.fuddiClientName || '').trim()
        let clientPhone = candidatePhone
        let primaryPhone: string | undefined
        let additionalPhones: string[] | undefined
        let phoneHistory: ClientPhoneHistoryEntry[] | undefined
        let clientEmail = (conversation.fuddiClientEmail || '').trim()
        let clientNotes = (conversation.fuddiClientNotes || '').trim()
        let isRegistered = Boolean(conversation.isRegisteredClient && clientId)

        if (clientId) {
          const clientSnap = await getDoc(doc(db, 'clients', clientId))
          if (clientSnap.exists()) {
            const found = clientSnap.data() || {}
            const freshName = String(found.nombres || '').trim()
            const freshPhone = String(found.celular || '').trim()
            const freshEmail = String(found.email || '').trim()
            const freshNotes = String(found.notas || '').trim()
            if (freshName) clientName = freshName
            primaryPhone = freshPhone || undefined
            additionalPhones = Array.isArray(found.additionalPhones)
              ? found.additionalPhones.map((p: unknown) => String(p || '').trim()).filter(Boolean)
              : undefined
            phoneHistory = Array.isArray(found.phoneHistory)
              ? found.phoneHistory.filter((h: any) => h && typeof h === 'object')
              : undefined
            // Preservar siempre el teléfono activo del chat si es válido (>= 9 dígitos)
            if (!hasValidCandidatePhone && freshPhone) clientPhone = freshPhone
            clientEmail = freshEmail || clientEmail
            clientNotes = freshNotes || clientNotes
            isRegistered = true
          }
        } else if (hasValidCandidatePhone) {
          const found = await searchClientByPhone(candidatePhone)
          if (found) {
            clientId = found.id
            clientName = (found.nombres || '').trim() || clientName
            primaryPhone = (found.celular || '').trim() || undefined
            additionalPhones = found.additionalPhones
            phoneHistory = found.phoneHistory
            // Preservar siempre el teléfono activo del chat si es válido (>= 9 dígitos)
            if (!hasValidCandidatePhone && found.celular) clientPhone = found.celular.trim()
            clientEmail = (found.email || '').trim() || clientEmail
            clientNotes = (found.notas || '').trim() || clientNotes
            isRegistered = true
          }
        }
        if (businessId && conversation.docId && clientId && isRegistered && clientName) {
          const prevName = (conversation.fuddiClientName || '').trim()
          const prevEff = (conversation.effectiveName || '').trim()
          if (clientName !== prevName || clientName !== prevEff) {
            updateDoc(doc(db, 'businesses', businessId, 'whatsappPending', conversation.docId), {
              fuddiClientId: clientId,
              fuddiClientName: clientName,
              effectiveName: clientName,
              displayName: clientName,
              isRegisteredClient: true,
            }).catch(() => {})
          }
        }
        const locations = clientId ? await getClientLocations(clientId) : []
        if (!cancelled) {
          setResolvedProfile({
            clientId: clientId || undefined,
            clientName: clientName || undefined,
            clientPhone: clientPhone || undefined,
            primaryPhone,
            additionalPhones,
            phoneHistory,
            clientEmail: clientEmail || undefined,
            clientNotes: clientNotes || undefined,
            isRegistered,
            locations,
          })
        }
      } catch (err) {
        console.error('[WhatsAppChatView] Error resolving client:', err)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [conversation, resolvedProfile])

  const displayName = cleanWhatsAppDisplayName(
    [
      resolvedProfile?.clientName,
      conversation.fuddiClientName,
      conversation.effectiveName,
      conversation.displayName,
    ],
    resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone
  )

  const isRegisteredClient = Boolean(resolvedProfile?.isRegistered || conversation.isRegisteredClient)
  const savedLocations = resolvedProfile?.locations || []
  const primaryLocation =
    selectedLocationId && selectedLocationId !== '__custom__'
      ? savedLocations.find(l => l.id === selectedLocationId) || null
      : null

  const effectiveDeliveryType: '' | 'delivery' | 'pickup' =
    deliveryType || (primaryLocation || customLocationInput.trim() ? 'delivery' : '')
  const isPickup = effectiveDeliveryType === 'pickup'

  const isProductsComplete = draftItems.length > 0
  const isImmediateTiming = timingType === 'immediate'
  const isTimingComplete =
    timingType === 'immediate' ||
    (timingType === 'scheduled' && Boolean(scheduledDate && scheduledTime))
  const isDeliveryComplete =
    isPickup || Boolean(primaryLocation || customLocationInput.trim())
  const parsedCashAmount = parseFloat(cashAmountInput) || 0
  const parsedTransferAmount = parseFloat(transferAmountInput) || 0
  const isPaymentComplete =
    paymentMethod === 'cash' ||
    paymentMethod === 'transfer' ||
    (paymentMethod === 'mixed' && parsedCashAmount > 0 && parsedTransferAmount > 0)
  const allStepsComplete =
    isProductsComplete && isTimingComplete && isDeliveryComplete && isPaymentComplete

  const timeLabel = formatWhatsAppTime(conversation.timestampMillis || Date.now())
  const cleanPhone = (resolvedProfile?.clientPhone || conversation.rawPhone || conversation.phone || '').replace(/\D/g, '')
  const isUnregisteredClient = !isRegisteredClient && (resolvedProfile !== undefined || cleanPhone.length < 9)
  const messages =
    conversation.recentMessages && conversation.recentMessages.length > 0
      ? conversation.recentMessages
      : conversation.lastMessage
        ? [conversation.lastMessage]
        : []

  const filteredProducts = useMemo(() => {
    const available = products.filter(p => p.isAvailable !== false)
    const trimmed = productSearch.trim()
    if (!trimmed) return available
    return available
      .map(p => ({ product: p, score: scoreProductSmartMatch(p, trimmed) }))
      .filter(entry => entry.score >= 22)
      .sort((a, b) => b.score - a.score)
      .slice(0, 25)
      .map(entry => entry.product)
  }, [products, productSearch])

  const handleClientPhoneLinked = (result: LinkPhoneToClientResult) => {
    const activeChatPhone = (conversation.phone || conversation.rawPhone || result.linkedPhone).trim()
    setResolvedProfile({
      clientId: result.client.id,
      clientName: result.client.nombres || undefined,
      clientPhone: activeChatPhone || result.linkedPhone,
      primaryPhone: result.client.celular || undefined,
      additionalPhones: result.client.additionalPhones,
      phoneHistory: result.client.phoneHistory,
      clientEmail: result.client.email || undefined,
      clientNotes: result.client.notas || undefined,
      isRegistered: true,
      locations: result.locations,
    })
    setLinkClientPanelMode(null)
    if (result.locations.length > 0 && !selectedLocationId) {
      const favorite = result.locations.find((l) => l.isFavorite)
      const autoLoc = favorite || (result.locations.length === 1 ? result.locations[0] : null)
      if (autoLoc) {
        setSelectedLocationId(autoLoc.id)
        setDeliveryType('delivery')
      }
    }
    const locCount = result.locations.length
    setLinkSuccessNotice(
      `Número vinculado a ${result.client.nombres} · ${locCount} ${locCount === 1 ? 'ubicación cargada' : 'ubicaciones cargadas'}`
    )
    setTimeout(() => setLinkSuccessNotice(null), 5000)
  }

  const handleSaveNewClient = async () => {
    const trimmedName = newClientName.trim()
    const rawPhoneToSave = (resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone || '').trim()
    if (!trimmedName || !rawPhoneToSave || savingNewClient) return

    setSavingNewClient(true)
    try {
      const createdClient = await createClient({
        celular: rawPhoneToSave,
        nombres: trimmedName,
      })
      const newClientId = extractClientIdString(createdClient)
      if (!newClientId) {
        throw new Error('No se pudo obtener el ID del cliente creado')
      }
      if (businessId && conversation.docId) {
        updateDoc(doc(db, 'businesses', businessId, 'whatsappPending', conversation.docId), {
          fuddiClientId: newClientId,
          fuddiClientName: trimmedName,
          effectiveName: trimmedName,
          isRegisteredClient: true,
        }).catch(() => {})
      }
      setResolvedProfile({
        clientId: newClientId,
        clientName: trimmedName,
        clientPhone: rawPhoneToSave,
        isRegistered: true,
        locations: savedLocations,
      })
      setNewClientName('')
      setIsEditingClientName(false)
    } catch (err) {
      console.error('[WhatsAppChatView] Error saving new client:', err)
    } finally {
      setSavingNewClient(false)
    }
  }

  const handleUpdateRegisteredClientName = async () => {
    const trimmedName = registeredNameInput.trim()
    const clientId = extractClientIdString(resolvedProfile?.clientId || conversation.fuddiClientId)
    if (!trimmedName || !clientId || savingRegisteredName) return

    setSavingRegisteredName(true)
    try {
      await updateDoc(doc(db, 'clients', clientId), {
        nombres: trimmedName,
      })
      if (businessId && conversation.docId) {
        updateDoc(doc(db, 'businesses', businessId, 'whatsappPending', conversation.docId), {
          fuddiClientName: trimmedName,
          effectiveName: trimmedName,
        }).catch(() => {})
      }
      setResolvedProfile((prev) =>
        prev
          ? { ...prev, clientName: trimmedName }
          : {
              clientId,
              clientName: trimmedName,
              clientPhone: conversation.phone || conversation.rawPhone || undefined,
              isRegistered: true,
              locations: savedLocations,
            }
      )
      setEditingRegisteredName(false)
      setRegisteredNameInput('')
    } catch (err) {
      console.error('[WhatsAppChatView] Error updating client name:', err)
    } finally {
      setSavingRegisteredName(false)
    }
  }

  const handleAddDraftComboItem = (comboItem: WhatsAppPreorderDraftItem) => {
    const comboKey = JSON.stringify(comboItem.comboSelection || {})
    setDraftItems(prev => {
      const idx = prev.findIndex(
        item =>
          item.productId === comboItem.productId &&
          (item.variant || '') === (comboItem.variant || '') &&
          Boolean(item.isCombo) &&
          JSON.stringify(item.comboSelection || {}) === comboKey
      )
      if (idx >= 0) {
        return prev.map((item, i) => (i === idx ? { ...item, quantity: item.quantity + 1 } : item))
      }
      return [...prev, comboItem]
    })
  }

  const handleAddDraftProduct = (product: Product, variantObj?: any) => {
    const variantName = variantObj?.name as string | undefined
    const priceSource = variantObj || product
    const unitPrice = getManualOrderStorePrice(priceSource)
    const meta = getPriceMetadata(priceSource)
    const fullName = variantName ? `${product.name} - ${variantName}` : product.name

    setDraftItems(prev => {
      const idx = prev.findIndex(
        item => item.productId === product.id && (item.variant || '') === (variantName || '')
      )
      if (idx >= 0) {
        return prev.map((item, i) => (i === idx ? { ...item, quantity: item.quantity + 1 } : item))
      }
      return [
        ...prev,
        {
          productId: product.id,
          name: fullName,
          productName: product.name,
          variant: variantName,
          variantName,
          price: unitPrice,
          quantity: 1,
          image: product.image,
          basePrice: meta.basePrice,
          commission: meta.commission,
          commissionType: meta.commissionType,
          storeReceives: meta.storeReceives,
          ingredients: variantObj?.ingredients || product.ingredients,
        },
      ]
    })
  }

  const handleUpdateDraftItemQty = (index: number, delta: number) => {
    setDraftItems(prev =>
      prev
        .map((item, i) => (i === index ? { ...item, quantity: item.quantity + delta } : item))
        .filter(item => item.quantity > 0)
    )
  }

  const draftSubtotal = useMemo(
    () => draftItems.reduce((acc, item) => acc + item.price * item.quantity, 0),
    [draftItems]
  )

  const sentOrderBubbles = useMemo(() => {
    const byId = new Map<string, any>()
    for (const o of clientOrders) {
      if (o?.id) byId.set(String(o.id), o)
    }
    if (activeOrder?.id && !byId.has(String(activeOrder.id))) {
      byId.set(String(activeOrder.id), activeOrder)
    }

    const list = Array.from(byId.values())
      .filter((o) => String(o.status || '').toLowerCase() !== 'cancelled')
      .map((o) => {
        const rawTs = o.createdAt
        let createdMs = 0
        if (rawTs instanceof Date) createdMs = rawTs.getTime()
        else if (rawTs && typeof rawTs.toDate === 'function') createdMs = rawTs.toDate().getTime()
        else if (rawTs && typeof rawTs.seconds === 'number') createdMs = rawTs.seconds * 1000
        else if (typeof rawTs === 'number') createdMs = rawTs
        else if (typeof rawTs === 'string') createdMs = new Date(rawTs).getTime() || 0
        return { order: o, createdMs }
      })
      .sort((a, b) => a.createdMs - b.createdMs)

    // Si hay una orden confirmada en la conversación que no está en clientOrders, mostrar resumen de respaldo
    if (
      conversation.confirmedOrderId &&
      !byId.has(String(conversation.confirmedOrderId)) &&
      (conversation.confirmedOrderSummary || typeof conversation.confirmedOrderTotal === 'number')
    ) {
      list.push({
        order: {
          id: conversation.confirmedOrderId,
          status: 'confirmed',
          total: conversation.confirmedOrderTotal,
          _fallbackSummary: conversation.confirmedOrderSummary,
        },
        createdMs: conversation.confirmedAtMillis || conversation.resolvedAtMillis || Date.now(),
      })
    }

    return list
  }, [clientOrders, activeOrder, conversation])

  const headerActiveOrders = useMemo(() => {
    return sentOrderBubbles
      .map((b) => b.order)
      .filter((o) => {
        if (!o || o._fallbackSummary) return false
        const st = String(o.status || '').toLowerCase()
        return st !== 'delivered' && st !== 'cancelled'
      })
  }, [sentOrderBubbles])

  useEffect(() => {
    if (headerActiveOrders.length > 0) {
      setShowPreorderIndicators(false)
    }
  }, [headerActiveOrders.length])

  const timelineEntries = useMemo(() => {
    type TimelineEntry =
      | { kind: 'message'; key: string; timestampMillis: number; msg: any }
      | { kind: 'order'; key: string; timestampMillis: number; order: any; createdMs: number }

    const entries: TimelineEntry[] = []

    if (Array.isArray(conversation.chatHistory) && conversation.chatHistory.length > 0) {
      conversation.chatHistory.forEach((msg, idx) => {
        entries.push({
          kind: 'message',
          key: msg.id || `${msg.fromMe ? 'me' : 'in'}-${idx}`,
          timestampMillis: Number(msg.timestampMillis || 0),
          msg,
        })
      })
    } else {
      const baseTs = Math.max(1, (conversation.timestampMillis || Date.now()) - messages.length * 1000)
      messages.forEach((txt, idx) => {
        entries.push({
          kind: 'message',
          key: `fallback-in-${idx}`,
          timestampMillis: baseTs + idx * 1000,
          msg: { id: `fallback-in-${idx}`, text: txt, fromMe: false, timestampMillis: baseTs + idx * 1000 },
        })
      })
      if (Array.isArray(conversation.sentReplies)) {
        conversation.sentReplies.forEach((reply, idx) => {
          entries.push({
            kind: 'message',
            key: reply.id || `fallback-reply-${idx}`,
            timestampMillis: Number(reply.timestampMillis || 0),
            msg: {
              id: reply.id || `fallback-reply-${idx}`,
              text: reply.text,
              fromMe: true,
              timestampMillis: Number(reply.timestampMillis || 0),
            },
          })
        })
      }
    }

    sentOrderBubbles.forEach(({ order, createdMs }) => {
      entries.push({
        kind: 'order',
        key: `sent-order-${order.id}`,
        timestampMillis: createdMs || Date.now(),
        order,
        createdMs,
      })
    })

    return entries.sort((a, b) => a.timestampMillis - b.timestampMillis)
  }, [conversation.chatHistory, conversation.sentReplies, conversation.timestampMillis, messages, sentOrderBubbles])

  const getTimelineDayKey = useCallback((ts: number) => {
    if (!ts || !Number.isFinite(ts)) return ''
    const d = new Date(ts)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }, [])

  const timelineDayCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const entry of timelineEntries) {
      const ts =
        entry.kind === 'order'
          ? Number(entry.createdMs || 0)
          : Number(entry.msg?.timestampMillis || 0)
      const key = getTimelineDayKey(ts)
      if (key) {
        counts.set(key, (counts.get(key) || 0) + 1)
      }
    }
    return counts
  }, [timelineEntries, getTimelineDayKey])

  // Al cambiar de conversación, volver al estado inicial (fechas anteriores comprimidas, "Hoy" expandido)
  useEffect(() => {
    setDayExpandedOverrides({})
  }, [conversation.docId, conversation.phone])

  // Si se solicita enfocar/expandir una orden de una fecha anterior, abrir automáticamente ese día
  useEffect(() => {
    if (!expandOrderCardTrigger?.orderId) return
    const targetEntry = timelineEntries.find(
      (entry) => entry.kind === 'order' && String(entry.order?.id) === String(expandOrderCardTrigger.orderId)
    )
    if (!targetEntry || targetEntry.kind !== 'order') return
    const key = getTimelineDayKey(Number(targetEntry.createdMs || 0))
    if (!key) return
    setDayExpandedOverrides((prev) => (prev[key] === true ? prev : { ...prev, [key]: true }))
  }, [expandOrderCardTrigger, timelineEntries, getTimelineDayKey])

  // Al abrir el chat (o al recibir nuevos mensajes con el chat abierto), marcar como leído en Firestore y en WhatsApp (Baileys)
  useEffect(() => {
    if (!businessId || !conversation.docId) return
    const unread = Number(conversation.unreadCount || 0)
    const incomingIds = (Array.isArray(conversation.chatHistory) ? conversation.chatHistory : [])
      .filter((m) => m && !m.fromMe)
      .slice(-20)
      .map((m) => String(m.waMsgId || m.id || '').trim())
      .filter(Boolean)
    const latestIncomingId = incomingIds[incomingIds.length - 1] || ''
    const markKey = `${conversation.docId}|${latestIncomingId}|${unread > 0 ? 'u' : 'r'}`

    if (unread <= 0 && lastMarkedReadKeyRef.current.startsWith(`${conversation.docId}|${latestIncomingId}|`)) {
      return
    }
    if (lastMarkedReadKeyRef.current === markKey) return
    lastMarkedReadKeyRef.current = markKey

    const targetPhone =
      resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone || ''

    if (unread > 0) {
      updateDoc(doc(db, 'businesses', businessId, 'whatsappPending', conversation.docId), {
        unreadCount: 0,
      }).catch(() => {})
    }

    ;(async () => {
      try {
        const idToken = await auth.currentUser?.getIdToken()
        await fetch('/api/whatsapp/bridge', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
          },
          body: JSON.stringify({
            action: 'mark-read',
            businessId,
            docId: conversation.docId,
            phone: targetPhone,
            messageIds: incomingIds,
          }),
        })
      } catch {
        // Ignorar fallo transitorio de red
      }
    })()
  }, [
    businessId,
    conversation.docId,
    conversation.unreadCount,
    conversation.chatHistory,
    conversation.phone,
    conversation.rawPhone,
    resolvedProfile?.clientPhone,
  ])

  // Si la conversación aún no tiene foto de perfil almacenada, solicitarla una sola vez en segundo plano
  useEffect(() => {
    if (!businessId || !conversation.docId || conversation.profilePictureUrl) return
    const cacheKey = `${businessId}:${conversation.docId}`
    if (profilePicRefreshedDocs.has(cacheKey)) return
    profilePicRefreshedDocs.add(cacheKey)

    const isInstagram =
      conversation.channel === 'instagram' ||
      conversation.sourcePackage === 'instagram' ||
      conversation.docId.startsWith('ig:')

    ;(async () => {
      try {
        if (isInstagram) {
          await fetch('/api/instagram/profile-picture', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              businessId,
              docId: conversation.docId,
              igUserId: conversation.instagramSenderId || conversation.docId.replace(/^ig:/, ''),
            }),
          })
        } else {
          const idToken = await auth.currentUser?.getIdToken()
          const targetPhone =
            resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone || ''
          await fetch('/api/whatsapp/bridge', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
            },
            body: JSON.stringify({
              action: 'refresh-profile-pic',
              businessId,
              docId: conversation.docId,
              phone: targetPhone,
            }),
          })
        }
      } catch {
        // Silencioso: se mostrará el fallback con iniciales
      }
    })()
  }, [
    businessId,
    conversation.docId,
    conversation.profilePictureUrl,
    conversation.channel,
    conversation.sourcePackage,
    conversation.instagramSenderId,
    conversation.phone,
    conversation.rawPhone,
    resolvedProfile?.clientPhone,
  ])

  const customLocationPreview = useMemo(
    () => extractLocationPreviewFromMessage(customLocationInput),
    [customLocationInput]
  )
  const resolvedCustomLocation = customLocationPreview
    ? resolvedLocationsByCoord[`${customLocationPreview.lat},${customLocationPreview.lng}`]
    : undefined

  // Resolver automáticamente el sector y la tarifa de envío para las ubicaciones enviadas por el cliente
  useEffect(() => {
    if (!businessId) return

    const coordsToResolve: Array<{ key: string; lat: number; lng: number }> = []
    const seen = new Set<string>()

    const enqueuePreview = (preview: ReturnType<typeof extractLocationPreviewFromMessage>) => {
      if (!preview) return
      const key = `${preview.lat},${preview.lng}`
      if (seen.has(key) || resolvedLocationsByCoord[key] || resolvingCoordsRef.current.has(key)) {
        return
      }
      const latNum = Number(preview.lat)
      const lngNum = Number(preview.lng)
      if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) return
      seen.add(key)
      coordsToResolve.push({ key, lat: latNum, lng: lngNum })
    }

    enqueuePreview(customLocationPreview)

    for (const entry of timelineEntries) {
      if (entry.kind !== 'message' || entry.msg?.fromMe) continue
      if (parseFuddiOrderReceiptMessage(entry.msg?.text)) continue
      enqueuePreview(extractLocationPreviewFromMessage(entry.msg?.text))
    }

    if (coordsToResolve.length === 0) return

    coordsToResolve.forEach(({ key, lat, lng }) => {
      resolvingCoordsRef.current.add(key)
      getDeliveryDetailsForLocation({ lat, lng }, businessId, businessData ?? undefined)
        .then((details) => {
          if (!isMountedRef.current) return
          setResolvedLocationsByCoord((prev) => {
            const next = { ...prev, [key]: details }
            if (typeof window !== 'undefined' && resolvedLocStorageKey) {
              try {
                const entries = Object.entries(next).slice(-150)
                window.localStorage.setItem(resolvedLocStorageKey, JSON.stringify(Object.fromEntries(entries)))
              } catch {
                // Ignorar cuota llena de localStorage
              }
            }
            return next
          })
        })
        .catch(() => {})
        .finally(() => {
          resolvingCoordsRef.current.delete(key)
        })
    })
  }, [timelineEntries, customLocationPreview, businessId, businessData, resolvedLocationsByCoord, resolvedLocStorageKey])

  const handleApplyCatalogOrderToOrder = (
    msgKey: string,
    matchedItems: Array<{ product: Product; variant?: any; quantity: number }>
  ) => {
    if (matchedItems.length === 0) return
    setDraftItems((prev) => {
      const next = [...prev]
      for (const entry of matchedItems) {
        const variantName = entry.variant?.name as string | undefined
        const priceSource = entry.variant || entry.product
        const unitPrice = getManualOrderStorePrice(priceSource)
        const meta = getPriceMetadata(priceSource)
        const fullName = variantName ? `${entry.product.name} - ${variantName}` : entry.product.name
        const idx = next.findIndex(
          (item) => item.productId === entry.product.id && (item.variant || '') === (variantName || '')
        )
        if (idx >= 0) {
          next[idx] = { ...next[idx], quantity: next[idx].quantity + entry.quantity }
        } else {
          next.push({
            productId: entry.product.id,
            name: fullName,
            productName: entry.product.name,
            variant: variantName,
            variantName,
            price: unitPrice,
            quantity: entry.quantity,
            image: entry.product.image,
            basePrice: meta.basePrice,
            commission: meta.commission,
            commissionType: meta.commissionType,
            storeReceives: meta.storeReceives,
            ingredients: entry.variant?.ingredients || entry.product.ingredients,
          })
        }
      }
      return next
    })
    setAppliedCatalogMsgKeys((prev) => ({ ...prev, [msgKey]: true }))
    setActiveTab('products')
  }

  const handleApplyLocationToOrder = (
    preview: NonNullable<ReturnType<typeof extractLocationPreviewFromMessage>>,
    matchedSaved: ReturnType<typeof findMatchingSavedLocation>
  ) => {
    setDeliveryType('delivery')
    if (matchedSaved) {
      setSelectedLocationId(matchedSaved.location.id)
      setCustomLocationInput('')
      setCustomLocationReference('')
    } else {
      setSelectedLocationId('__custom__')
      setCustomLocationInput(preview.mapsUrl)
    }
    setActiveTab('delivery')
  }

  const handleSaveCustomLocation = async () => {
    if (!customLocationPreview || savingCustomLocation) return
    const refText = customLocationReference.trim()
    if (!refText) return
    const clientKey =
      extractClientIdString(resolvedProfile?.clientId) ||
      extractClientIdString(conversation.fuddiClientId) ||
      (resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone || '').replace(/\D/g, '')
    if (!clientKey) return

    setSavingCustomLocation(true)
    try {
      const latlong = `${customLocationPreview.lat},${customLocationPreview.lng}`
      const sector = resolvedCustomLocation?.zoneName || customLocationPreview.label || ''
      const tarifa =
        resolvedCustomLocation && !resolvedCustomLocation.isOutOfCoverage
          ? String(resolvedCustomLocation.fee)
          : '1.25'

      const newId = await createClientLocation({
        id_cliente: clientKey,
        latlong,
        referencia: refText,
        tarifa,
        sector,
        createdBy: 'admin',
      })

      const newLocation: ClientLocation = {
        id: newId,
        id_cliente: clientKey,
        latlong,
        referencia: refText,
        tarifa,
        sector,
        createdBy: 'admin',
      }

      setResolvedProfile((prev) => {
        if (!prev) {
          return {
            clientId: clientKey,
            isRegistered: true,
            locations: [newLocation],
          }
        }
        return {
          ...prev,
          locations: [newLocation, ...(prev.locations || [])],
        }
      })
      setSelectedLocationId(newId)
      setCustomLocationInput('')
      setCustomLocationReference('')
    } catch (err) {
      console.error('[WhatsAppChatPreorder] Error saving custom location:', err)
    } finally {
      setSavingCustomLocation(false)
    }
  }

  const getOrderStatusLabel = (status?: string): string => {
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

  const enrichedConversation: PendingWhatsAppConversation = resolvedProfile
    ? {
        ...conversation,
        fuddiClientId: resolvedProfile.clientId || conversation.fuddiClientId,
        fuddiClientName: resolvedProfile.clientName || conversation.fuddiClientName,
        effectiveName: resolvedProfile.clientName || conversation.effectiveName,
        phone: resolvedProfile.clientPhone || conversation.phone,
        fuddiClientEmail: resolvedProfile.clientEmail || conversation.fuddiClientEmail,
        fuddiClientNotes: resolvedProfile.clientNotes || conversation.fuddiClientNotes,
        isRegisteredClient,
      }
    : conversation

  const buildDraft = (): WhatsAppPreorderDraft => ({
    items: draftItems.length > 0 ? draftItems : undefined,
    timingType: timingType || undefined,
    scheduledDate: timingType === 'scheduled' ? scheduledDate : undefined,
    scheduledTime: timingType === 'scheduled' ? scheduledTime : undefined,
    deliveryType: effectiveDeliveryType || undefined,
    selectedLocation: effectiveDeliveryType === 'delivery' ? primaryLocation : null,
    customLocationInput:
      effectiveDeliveryType === 'delivery' && !primaryLocation
        ? (customLocationInput.trim() || undefined)
        : undefined,
    customLocationReference:
      effectiveDeliveryType === 'delivery'
        ? (customLocationReference.trim() || undefined)
        : undefined,
    paymentMethod: paymentMethod || undefined,
    paymentStatus:
      paymentStatus ||
      (conversation.receiptAttachment?.imageUrl
        ? (conversation.receiptAttachment.validation?.status || 'validating')
        : paymentMethod
          ? 'pending'
          : undefined),
    cashAmount: paymentMethod === 'mixed' ? parsedCashAmount : undefined,
    transferAmount: paymentMethod === 'mixed' ? parsedTransferAmount : undefined,
    notas: orderNotas.trim() || undefined,
    ...(recipientType && (recipientName.trim() || recipientPhone.trim())
      ? {
          recipient: {
            type: recipientType,
            name: recipientName.trim() || 'Destinatario',
            ...(recipientPhone.trim() ? { phone: recipientPhone.trim() } : {}),
          } as OrderRecipient,
        }
      : {}),
    ...(conversation.receiptAttachment?.imageUrl
      ? {
          receiptImageUrl: conversation.receiptAttachment.imageUrl,
          ...(conversation.receiptAttachment.receipts?.length
            ? { receipts: conversation.receiptAttachment.receipts }
            : {}),
          selectedBank:
            normalizeBankName(
              (conversation.receiptAttachment as any)?.selectedBank ||
                conversation.receiptAttachment.validation?.bankName ||
                ''
            ) || undefined,
          aiValidation: conversation.receiptAttachment.validation,
        }
      : {}),
  })

  const handleCreateQuickOrder = () => {
    if (creatingQuickOrder || !businessId) return
    const draft = buildDraft()
    const rawItems = draft.items ?? []
    if (rawItems.length === 0) return

    // Capturar snapshots antes de limpiar la UI al instante
    const capturedProfile = resolvedProfile
    const capturedConversation = conversation
    const capturedCleanPhone = cleanPhone

    // Liberar y limpiar la interfaz inmediatamente sin congelar la pantalla
    setDraftItems([])
    setTimingType('')
    setScheduledTime('')
    setDeliveryType('')
    setSelectedLocationId(null)
    setCustomLocationInput('')
    setCustomLocationReference('')
    setOrderNotas('')
    setRecipientType('')
    setRecipientName('')
    setRecipientPhone('')
    setPaymentMethod('')
    setPaymentStatus('')
    setCashAmountInput('')
    setTransferAmountInput('')
    setActiveTab(null)

    void (async () => {
    try {
      // 1. Resolver cliente registrado (nombre real + id + teléfono)
      const candidatePhone = (
        capturedProfile?.clientPhone ||
        capturedConversation.phone ||
        capturedConversation.rawPhone ||
        capturedCleanPhone ||
        ''
      ).trim()
      let customerId = extractClientIdString(capturedProfile?.clientId) || extractClientIdString(capturedConversation.fuddiClientId)
      let customerName = (capturedProfile?.clientName || capturedConversation.fuddiClientName || '').trim()
      let customerPhone = candidatePhone
      let customerTelegramChatId = ''

      if ((!customerId || !customerName) && candidatePhone.replace(/\D/g, '').length >= 9) {
        try {
          const found = await searchClientByPhone(candidatePhone)
          if (found) {
            customerId = found.id || customerId
            customerName = (found.nombres || '').trim() || customerName
            // Preservar siempre el teléfono activo del chat si es válido (>= 9 dígitos)
            if (customerPhone.replace(/\D/g, '').length < 9 && found.celular) {
              customerPhone = found.celular.trim()
            }
            customerTelegramChatId = ((found as any).telegramChatId || '').trim()
            if (!capturedProfile?.isRegistered && isMountedRef.current) {
              const foundLocations = await getClientLocations(found.id).catch(() => capturedProfile?.locations || [])
              if (isMountedRef.current) {
                setResolvedProfile({
                  clientId: found.id,
                  clientName: (found.nombres || '').trim() || undefined,
                  clientPhone: customerPhone || undefined,
                  primaryPhone: (found.celular || '').trim() || undefined,
                  additionalPhones: found.additionalPhones,
                  phoneHistory: found.phoneHistory,
                  clientEmail: (found.email || '').trim() || undefined,
                  clientNotes: (found.notas || '').trim() || undefined,
                  isRegistered: true,
                  locations: foundLocations,
                })
              }
            }
          }
        } catch (err) {
          console.warn('[WhatsAppChatPreorder] No se pudo buscar cliente por teléfono:', err)
        }
      }

      const finalCustomerName =
        customerName ||
        cleanWhatsAppDisplayName(
          [conversation.fuddiClientName, conversation.effectiveName, conversation.displayName],
          customerPhone
        ) ||
        customerPhone ||
        'Cliente'
      const finalCustomerPhone = customerPhone || cleanPhone || ''

      // 2. Normalizar productos igual que ManualOrderSidebar (name/productName separados de variant/variantName)
      const normalizedItems = rawItems.map((it) => {
        const catalogProduct = products.find((p) => p.id === it.productId)
        let variantStr = (it.variantName || it.variant || '').trim()
        let baseName = (catalogProduct?.name || it.productName || it.name || 'Producto').trim()

        // Si el texto tiene variante pegada al final ("Producto - Variante" o "Producto (Variante)"), separarla
        if (variantStr) {
          const dashSuffix = ` - ${variantStr}`
          const parenSuffix = ` (${variantStr})`
          if (baseName.toLowerCase().endsWith(dashSuffix.toLowerCase())) {
            baseName = baseName.slice(0, -dashSuffix.length).trim()
          } else if (baseName.toLowerCase().endsWith(parenSuffix.toLowerCase())) {
            baseName = baseName.slice(0, -parenSuffix.length).trim()
          }
        } else if (catalogProduct?.variants && catalogProduct.variants.length > 0) {
          const parenMatch = baseName.match(/^(.+?)\s*\(([^()]+)\)$/)
          const dashMatch = !parenMatch ? baseName.match(/^(.+?)\s*-\s*([^-]+)$/) : null
          const matched = parenMatch || dashMatch
          if (matched) {
            const candidateVar = matched[2].trim()
            const existsInCatalog = catalogProduct.variants.some(
              (v) => (v.name || '').trim().toLowerCase() === candidateVar.toLowerCase()
            )
            if (existsInCatalog) {
              baseName = catalogProduct.name.trim()
              variantStr = candidateVar
            }
          }
        }

        const matchedVariantObj =
          variantStr && catalogProduct?.variants
            ? catalogProduct.variants.find(
                (v) => (v.name || '').trim().toLowerCase() === variantStr.toLowerCase()
              )
            : undefined

        const storePrice =
          typeof it.basePrice === 'number' && !isNaN(it.basePrice)
            ? it.basePrice
            : typeof it.price === 'number' && !isNaN(it.price)
              ? it.price
              : getManualOrderStorePrice(matchedVariantObj || catalogProduct || { price: 0 })

        return {
          productId: it.productId,
          name: baseName,
          productName: baseName,
          price: storePrice,
          quantity: it.quantity,
          variant: variantStr,
          variantName: variantStr,
          image: it.image || catalogProduct?.image || '',
          originalBusinessId:
            (catalogProduct as any)?.originalBusinessId ||
            catalogProduct?.businessId ||
            businessId,
          originalBusinessName:
            (catalogProduct as any)?.originalBusinessName ||
            businessData?.name ||
            '',
          originalBusinessImage:
            (catalogProduct as any)?.originalBusinessImage ||
            businessData?.image ||
            null,
          basePrice: storePrice,
          commission: 0,
          commissionType: 'no_commission',
          storeReceives: storePrice,
          ingredients:
            Array.isArray(it.ingredients) && it.ingredients.length > 0
              ? it.ingredients
              : matchedVariantObj?.ingredients || catalogProduct?.ingredients || [],
          isCombo: Boolean(it.isCombo || (catalogProduct as any)?.isCombo),
          ...(it.comboSelection ? { comboSelection: it.comboSelection } : {}),
        }
      })

      const subtotal = normalizedItems.reduce((acc, it) => acc + it.price * it.quantity, 0)

      // 3. Resolver ubicación y costo de envío igual que ManualOrderSidebar
      const effectiveType: 'delivery' | 'pickup' =
        draft.deliveryType === 'pickup' ? 'pickup' : 'delivery'

      let deliveryCost = 0
      let deliveryPayload: any

      if (effectiveType === 'delivery') {
        let latlong = ''
        let references = ''
        let sector = ''
        let photo = ''
        let selectedLocationObj: any = null

        const normalizeLocCompare = (txt: string) =>
          txt
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        const combineLocationParts = (basePart: string, extraPart: string): string => {
          const base = basePart.trim()
          const extra = extraPart.trim()
          if (!base) return extra
          if (!extra) return base
          const normBase = normalizeLocCompare(base)
          const normExtra = normalizeLocCompare(extra)
          if (!normBase) return extra
          if (!normExtra) return base
          if (normExtra.includes(normBase)) return extra
          if (normBase.includes(normExtra)) return base
          return `${base} - ${extra}`
        }

        if (draft.selectedLocation) {
          const sel = draft.selectedLocation
          latlong = (sel.latlong || '').trim()
          references = combineLocationParts(
            (sel.referencia || '').trim(),
            (draft.customLocationReference || '').trim()
          )
          sector = (sel.sector || '').trim()
          photo = (sel.photo || '').trim()

          let resolvedFeeFromZone = false
          const parsedCoord = latlong ? parseLatLong(latlong) : null
          if (parsedCoord) {
            const coordKey = `${parsedCoord.lat},${parsedCoord.lng}`
            const cachedDetails = resolvedLocationsByCoord[coordKey]
            const details =
              cachedDetails ||
              (await getDeliveryDetailsForLocation(parsedCoord, businessId, businessData ?? undefined).catch(() => null))
            if (details) {
              if (!sector && details.zoneName) sector = details.zoneName
              if (!details.isOutOfCoverage && typeof details.fee === 'number' && !isNaN(details.fee)) {
                deliveryCost = details.fee
                resolvedFeeFromZone = true
              }
            }
          }
          if (!resolvedFeeFromZone) {
            const rawTarifaStr = String(sel.tarifa ?? '').trim()
            const isLegacyOneDollar =
              !latlong && (rawTarifaStr === '1' || rawTarifaStr === '1.0' || rawTarifaStr === '1.00')
            const parsedTarifa = rawTarifaStr ? parseFloat(rawTarifaStr) : NaN
            if (!isLegacyOneDollar && !isNaN(parsedTarifa) && parsedTarifa > 0) {
              deliveryCost = parsedTarifa
            } else {
              // Igual que ManualOrderSidebar: ubicaciones sin GPS ni tarifa válida usan la tarifa estándar ($1.25)
              deliveryCost = 1.25
            }
          }

          selectedLocationObj = {
            id: sel.id || '',
            id_cliente: sel.id_cliente || customerId || '',
            latlong,
            referencia: references,
            sector,
            tarifa: String(deliveryCost),
            photo,
          }
        } else {
          const rawCustomInput = (draft.customLocationInput || '').trim()
          const rawCustomRef = (draft.customLocationReference || '').trim()
          const preview = extractLocationPreviewFromMessage(rawCustomInput)
          const parsedCoord = preview
            ? { lat: Number(preview.lat), lng: Number(preview.lng) }
            : rawCustomInput
              ? parseLatLong(rawCustomInput)
              : null

          let resolvedFeeFromZone = false
          if (parsedCoord && Number.isFinite(parsedCoord.lat) && Number.isFinite(parsedCoord.lng)) {
            latlong = `${parsedCoord.lat},${parsedCoord.lng}`
            const coordKey = latlong
            const cachedDetails = resolvedLocationsByCoord[coordKey]
            const details =
              cachedDetails ||
              (await getDeliveryDetailsForLocation(parsedCoord, businessId, businessData ?? undefined).catch(() => null))
            if (details) {
              sector = details.zoneName || preview?.label || ''
              if (!details.isOutOfCoverage && typeof details.fee === 'number' && !isNaN(details.fee)) {
                deliveryCost = details.fee
                resolvedFeeFromZone = true
              }
            } else {
              sector = preview?.label || ''
            }
          }
          if (!resolvedFeeFromZone) {
            deliveryCost = 1.25
          }

          const plainPlaceName = !latlong && !/^https?:\/\//i.test(rawCustomInput) ? rawCustomInput : ''
          references = combineLocationParts(plainPlaceName, rawCustomRef)

          // Si es una ubicación nueva con coordenadas y referencia para un cliente identificado, guardarla también en ubicaciones
          let savedNewLocationId = ''
          const clientKeyForLoc = customerId || finalCustomerPhone.replace(/\D/g, '')
          if (latlong && references && clientKeyForLoc) {
            try {
              savedNewLocationId = await createClientLocation({
                id_cliente: clientKeyForLoc,
                latlong,
                referencia: references,
                tarifa: String(deliveryCost),
                sector,
                createdBy: 'admin',
              })
              const newLoc: ClientLocation = {
                id: savedNewLocationId,
                id_cliente: clientKeyForLoc,
                latlong,
                referencia: references,
                tarifa: String(deliveryCost),
                sector,
                createdBy: 'admin',
              }
              if (isMountedRef.current) {
                setResolvedProfile((prev) =>
                  prev
                    ? { ...prev, locations: [newLoc, ...(prev.locations || [])] }
                    : {
                        clientId: customerId || undefined,
                        clientName: finalCustomerName,
                        clientPhone: finalCustomerPhone,
                        isRegistered: Boolean(customerId),
                        locations: [newLoc],
                      }
                )
              }
            } catch (locErr) {
              console.warn('[WhatsAppChatPreorder] No se pudo guardar ubicación nueva del cliente:', locErr)
            }
          }

          selectedLocationObj =
            latlong || references
              ? {
                  id: savedNewLocationId,
                  id_cliente: clientKeyForLoc || '',
                  latlong,
                  referencia: references,
                  sector,
                  tarifa: String(deliveryCost),
                  photo: '',
                }
              : null
        }

        deliveryPayload = {
          type: 'delivery',
          latlong,
          references,
          sector,
          tarifa: String(deliveryCost),
          photo,
          deliveryCost,
          selectedLocation: selectedLocationObj,
          assignedDelivery: null,
          assignedDeliveryData: null,
        }
      } else {
        deliveryPayload = {
          type: 'pickup',
          latlong: '',
          references: '',
          sector: '',
          tarifa: '0',
          photo: '',
          deliveryCost: 0,
          selectedLocation: null,
          assignedDelivery: null,
          assignedDeliveryData: null,
          acceptanceStatus: null,
        }
      }

      const total = subtotal + deliveryCost

      // 4. Construir businessSnapshot igual que ManualOrderSidebar
      const businessSnapshotData = businessData
        ? {
            id: businessData.id,
            name: businessData.name,
            phone: businessData.phone,
            logo: businessData.image || '',
            username: businessData.username || '',
            latlong:
              businessData.pickupSettings?.latlong ||
              (businessData.mapLocation
                ? `${businessData.mapLocation.lat},${businessData.mapLocation.lng}`
                : ''),
            references: businessData.pickupSettings?.references || '',
            storePhotoUrl:
              businessData.pickupSettings?.storePhotoUrl || businessData.locationImage || '',
            ...(businessData.pickupSettings
              ? {
                  pickupSettings: {
                    enabled: !!businessData.pickupSettings.enabled,
                    latlong: businessData.pickupSettings.latlong || '',
                    references: businessData.pickupSettings.references || '',
                    restrictToPrevious: !!businessData.pickupSettings.restrictToPrevious,
                    storePhotoUrl: businessData.pickupSettings.storePhotoUrl || '',
                  },
                }
              : {}),
          }
        : null

      // 5. Construir timing usando el contrato canónico unificado (Ecuador UTC-5, Timestamp nativo, HH:mm 24h)
      const now = new Date()
      const baseDeliveryTime = businessData?.deliveryTime || 30
      const canonicalTiming = draft.timingType === 'scheduled'
        ? buildCanonicalOrderTimingDates({
            type: 'scheduled',
            scheduledDate: draft.scheduledDate,
            scheduledTime: draft.scheduledTime,
            now,
          })
        : buildCanonicalOrderTimingDates({
            type: 'immediate',
            estimatedMinutes: baseDeliveryTime + 1,
            now,
          })
      const timingPayload = {
        type: canonicalTiming.type,
        scheduledDate: Timestamp.fromDate(canonicalTiming.scheduledDate),
        scheduledTime: canonicalTiming.scheduledTime,
      }

      // 6. Construir payment igual que ManualOrderSidebar
      const resolvedMethod = draft.paymentMethod || 'cash'
      const isTransferOrMixed = resolvedMethod === 'transfer' || resolvedMethod === 'mixed'
      const selectedBank = isTransferOrMixed ? normalizeBankName(draft.selectedBank || '') : ''
      const matchedBankAccount =
        isTransferOrMixed && (selectedBank || draft.aiValidation?.destinationAccount)
          ? resolveMatchingBankAccount(
              businessData,
              selectedBank,
              draft.aiValidation?.destinationAccount
            )
          : undefined

      const paymentPayload: any = {
        method: resolvedMethod,
        paymentStatus: draft.paymentStatus || (draft.receiptImageUrl ? 'validating' : 'pending'),
        selectedBank,
        ...(draft.receiptImageUrl ? { receiptImageUrl: draft.receiptImageUrl } : {}),
        ...(draft.receipts && draft.receipts.length > 0 ? { receipts: draft.receipts } : {}),
        ...(draft.aiValidation ? { aiValidation: draft.aiValidation } : {}),
        ...(matchedBankAccount ? { bankAccount: matchedBankAccount } : {}),
        ...(resolvedMethod === 'mixed'
          ? {
              cashAmount: draft.cashAmount || 0,
              transferAmount: draft.transferAmount || 0,
            }
          : {}),
      }

      const distinctBusinessIds = Array.from(
        new Set(normalizedItems.map((i) => i.originalBusinessId || businessId).filter(Boolean))
      ) as string[]

      const orderData: any = {
        businessId,
        businessIds: distinctBusinessIds,
        ...(distinctBusinessIds.length > 1 ? { isMultiStore: true } : {}),
        businessSnapshot: businessSnapshotData,
        items: normalizedItems,
        customer: {
          name: finalCustomerName,
          phone: finalCustomerPhone,
          ...(customerId ? { id: customerId } : {}),
          ...(customerTelegramChatId ? { telegramChatId: customerTelegramChatId } : {}),
        },
        ...(draft.recipient ? { recipient: draft.recipient } : {}),
        delivery: deliveryPayload,
        timing: timingPayload,
        payment: paymentPayload,
        subtotal,
        total,
        creditUsed: 0,
        ...(draft.notas ? { notas: draft.notas } : {}),
        status: 'confirmed',
        createdByAdmin: true,
        paymentCollector: 'store',
        source: 'whatsapp_chat',
        createdAt: now,
        updatedAt: now,
      }

      await createOrder(orderData)
    } catch (err) {
      console.error('Error creando pedido rápido desde chat:', err)
    }
    })()
  }

  const stepIndicators: Array<{
    key: PreorderTabKey
    completed: boolean
    completedClass: string
    icon: React.ReactNode
    label: string
    title: string
  }> = [
    {
      key: 'products',
      completed: isProductsComplete,
      completedClass: 'bg-emerald-100 text-emerald-600',
      icon: <i className="bi bi-bag-fill"></i>,
      label: 'Productos',
      title: isProductsComplete
        ? `${draftItems.reduce((s, i) => s + i.quantity, 0)} producto(s)`
        : 'Agregar productos',
    },
    {
      key: 'timing',
      completed: isTimingComplete,
      completedClass: isImmediateTiming
        ? 'bg-amber-100 text-amber-500'
        : 'bg-emerald-100 text-emerald-600',
      icon: <i className={`bi ${isImmediateTiming ? 'bi-lightning-charge-fill' : 'bi-clock-fill'}`}></i>,
      label: 'Horario',
      title: isTimingComplete
        ? timingType === 'scheduled'
          ? `Programado: ${scheduledDate} ${scheduledTime}`
          : 'Entrega inmediata'
        : 'Elegir horario',
    },
    {
      key: 'delivery',
      completed: isDeliveryComplete,
      completedClass: 'bg-emerald-100 text-emerald-600',
      icon: isPickup ? <i className="bi bi-shop"></i> : <Motorbike className="w-3.5 h-3.5" strokeWidth={2.2} />,
      label: 'Entrega',
      title: isPickup
        ? 'Recoger en tienda'
        : primaryLocation
          ? `Dirección: ${primaryLocation.referencia || primaryLocation.sector || 'Guardada'}`
          : 'Elegir entrega',
    },
    {
      key: 'payment',
      completed: isPaymentComplete,
      completedClass: 'bg-emerald-100 text-emerald-600',
      icon: <i className={`bi ${paymentMethod === 'cash' ? 'bi-cash-coin' : 'bi-credit-card-fill'}`}></i>,
      label: 'Pago',
      title: isPaymentComplete ? 'Método de pago listo' : 'Elegir método de pago',
    },
  ]

  return (
    <div
      onTouchStart={handleChatTouchStart}
      onTouchMove={handleChatTouchMove}
      onTouchEnd={handleChatTouchEnd}
      onTouchCancel={handleChatTouchEnd}
      onDragEnter={handleChatDragEnter}
      onDragOver={handleChatDragOver}
      onDragLeave={handleChatDragLeave}
      onDrop={(e) => void handleChatDrop(e)}
      style={
        swipeOffsetX > 0
          ? { transform: `translateX(${swipeOffsetX}px)`, transition: 'none' }
          : undefined
      }
      className={
        embedded
          ? `relative h-full w-full flex flex-col bg-slate-50 overflow-hidden animate-in fade-in duration-150 ${
              flushEmbedded ? '' : 'rounded-xl border border-blue-100/80 shadow-sm'
            }`
          : 'fixed inset-0 z-30 h-[100dvh] w-full flex flex-col bg-slate-50 overflow-hidden animate-in fade-in slide-in-from-right-3 duration-150'
      }
    >
      {isDraggingStickerImage && (
        <div className="pointer-events-none absolute inset-0 z-[90] bg-[#1F1A17]/40 backdrop-blur-[2px] flex items-center justify-center p-6 animate-in fade-in duration-100">
          <div className="bg-white border-2 border-dashed border-[#C11640] rounded-2xl px-6 py-5 shadow-2xl flex flex-col items-center gap-2 text-center max-w-xs">
            <span className="w-12 h-12 rounded-full bg-[#C11640]/10 text-[#C11640] inline-flex items-center justify-center">
              <i className="bi bi-sticky-fill text-2xl"></i>
            </span>
            <p className="text-sm font-black text-[#1F1A17] tracking-tight">
              Suelta la imagen para crear un sticker
            </p>
            <p className="text-xs text-slate-500">
              Podrás añadirle una descripción antes de enviarlo
            </p>
          </div>
        </div>
      )}
      {/* Top Header (siempre fijo arriba) */}
      <div
        onClick={() => {
          if (activeTab) setActiveTab(null)
        }}
        className={`bg-white border-b border-slate-200 ${embedded ? 'px-3' : 'px-3 sm:px-6'} py-2.5 shrink-0`}
      >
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
              src={conversation.profilePictureUrl}
              name={displayName}
              channel={
                conversation.channel === 'instagram' ||
                conversation.sourcePackage === 'instagram' ||
                conversation.docId?.startsWith('ig:')
                  ? 'instagram'
                  : 'whatsapp'
              }
              size="sm"
            />

            {isEditingClientName ? (
              <div className="flex items-center gap-1 flex-1 min-w-0">
                <input
                  ref={clientNameInputRef}
                  type="text"
                  value={newClientName}
                  onChange={(e) => setNewClientName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void handleSaveNewClient()
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      setIsEditingClientName(false)
                      setNewClientName('')
                    }
                  }}
                  placeholder="Nombre del cliente..."
                  className="flex-1 min-w-0 h-8 px-2.5 text-xs font-semibold text-gray-900 bg-white border border-amber-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-400/40"
                />
                <button
                  type="button"
                  style={{ minHeight: 0, minWidth: 0 }}
                  disabled={!newClientName.trim() || savingNewClient}
                  onClick={() => void handleSaveNewClient()}
                  className="w-8 h-8 min-h-0 min-w-0 p-0 shrink-0 rounded-md bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white inline-flex items-center justify-center"
                >
                  {savingNewClient ? (
                    <span className="w-3 h-3 border-2 border-white/40 border-t-white rounded-full animate-spin"></span>
                  ) : (
                    <i className="bi bi-check2 text-sm"></i>
                  )}
                </button>
                <button
                  type="button"
                  style={{ minHeight: 0, minWidth: 0 }}
                  onClick={() => {
                    setIsEditingClientName(false)
                    setNewClientName('')
                  }}
                  className="w-8 h-8 min-h-0 min-w-0 p-0 shrink-0 rounded-md bg-gray-100 hover:bg-gray-200 text-gray-500 inline-flex items-center justify-center"
                >
                  <i className="bi bi-x text-sm"></i>
                </button>
              </div>
            ) : (
              <div className="flex flex-col min-w-0">
                <button
                  type="button"
                  style={{ minHeight: 0 }}
                  onClick={() => setShowClientInfoModal(true)}
                  title="Ver información del cliente"
                  className="group inline-flex items-center gap-1 min-w-0 text-left cursor-pointer rounded-md focus:outline-none"
                >
                  <h2 className="text-sm sm:text-base font-black text-gray-900 group-hover:text-rose-700 tracking-tight leading-tight truncate transition-colors">
                    {displayName}
                  </h2>
                  <i className="bi bi-chevron-right text-[10px] text-slate-400 group-hover:text-rose-500 shrink-0 transition-colors"></i>
                </button>
                {activeContactPresence && (
                  <div className="flex items-center gap-1.5 mt-0.5 text-[11px] font-semibold text-emerald-600 leading-none">
                    {activeContactPresence === 'recording' ? (
                      <>
                        <i className="bi bi-mic-fill text-[10px] animate-pulse"></i>
                        <span>Grabando audio...</span>
                      </>
                    ) : (
                      <>
                        <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                          <span className="w-1 h-1 rounded-full bg-emerald-500 animate-bounce [animation-delay:-0.3s]" />
                          <span className="w-1 h-1 rounded-full bg-emerald-500 animate-bounce [animation-delay:-0.15s]" />
                          <span className="w-1 h-1 rounded-full bg-emerald-500 animate-bounce" />
                        </span>
                        <span>Escribiendo...</span>
                      </>
                    )}
                  </div>
                )}
                {localLabels.length > 0 && (
                  <div className="flex items-center gap-2 flex-wrap mt-0.5">
                    {localLabels.map((lbl) => (
                      <span
                        key={lbl}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 leading-none"
                      >
                        <i className="bi bi-tag text-[10px] text-slate-400"></i>
                        <span className="truncate">{lbl}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {!isEditingClientName && (
            <div className="shrink-0 flex items-center gap-1.5">
              {aiStoreAutoReplyActive && !isFuddiChat && (
                <button
                  type="button"
                  style={{ minHeight: 0, minWidth: 0 }}
                  disabled={togglingAiPause || aiPauseState.pausedByLabel}
                  onClick={() => {
                    if (isAiActiveInChat) {
                      setShowPauseAiModal(true)
                    } else {
                      void handleToggleConversationAiPause()
                    }
                  }}
                  title={
                    aiPauseState.pausedByLabel
                      ? `Iris pausada porque este chat está etiquetado como "${aiPauseState.matchedPauseLabel}"`
                      : isAiActiveInChat
                        ? 'Iris activa en este chat · Clic para pausar'
                        : 'Iris pausada en este chat · Clic para reactivar'
                  }
                  aria-label={isAiActiveInChat ? 'Iris activa' : 'Iris pausada'}
                  className={`relative w-7 h-7 min-h-0 min-w-0 p-0 shrink-0 rounded-full border inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50 ${
                    isAiActiveInChat
                      ? 'bg-violet-50 hover:bg-violet-100 text-violet-700 border-violet-300'
                      : 'bg-slate-100 hover:bg-slate-200 text-slate-400 border-slate-200'
                  }`}
                >
                  <i className="bi bi-robot text-xs"></i>
                  {isAiActiveInChat ? (
                    <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-white animate-pulse" />
                  ) : (
                    <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-amber-400 text-white ring-1 ring-white inline-flex items-center justify-center">
                      <i className="bi bi-pause-fill text-[8px] leading-none"></i>
                    </span>
                  )}
                </button>
              )}
              {(cleanPhone || onCloseConversation || (businessId && conversation.docId) || (activeOrder && onInspectOrder)) && (
                <div ref={headerMenuRef} className="relative">
                  <button
                    type="button"
                    style={{ minHeight: 0, minWidth: 0 }}
                    onClick={() =>
                      setShowHeaderMenu((prev) => {
                        const next = !prev
                        if (!next) setShowHeaderLabelPicker(false)
                        return next
                      })
                    }
                    title="Más opciones"
                    className="w-7 h-7 min-h-0 min-w-0 p-0 shrink-0 rounded-full inline-flex items-center justify-center text-xs text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    <i className="bi bi-three-dots-vertical"></i>
                  </button>
                  {showHeaderMenu && (
                    <div className="absolute right-0 mt-1.5 w-56 bg-white border border-slate-200 rounded-xl shadow-lg py-1.5 px-1.5 z-40 animate-in fade-in zoom-in-95 duration-100 space-y-1">
                      {businessId && conversation.docId && (
                        <div>
                          <button
                            type="button"
                            style={{ minHeight: 0 }}
                            onClick={() => setShowHeaderLabelPicker((prev) => !prev)}
                            className="w-full h-8 px-2.5 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold rounded-lg transition-colors flex items-center justify-between gap-2 cursor-pointer"
                          >
                            <span className="inline-flex items-center gap-2">
                              <i className="bi bi-tag text-sm text-slate-500"></i>
                              <span>Añadir etiqueta</span>
                            </span>
                            <i className={`bi bi-chevron-${showHeaderLabelPicker ? 'up' : 'down'} text-[10px] text-slate-400`}></i>
                          </button>
                          {showHeaderLabelPicker && (
                            <div className="mt-1 pt-1.5 pb-1 border-y border-slate-100 space-y-1.5 px-1">
                              <div className="flex flex-wrap gap-1">
                                {allHeaderLabelChoices.map((lbl) => {
                                  const active = localLabels.some(
                                    (x) => x.toLowerCase() === lbl.toLowerCase()
                                  )
                                  return (
                                    <button
                                      key={lbl}
                                      type="button"
                                      style={{ minHeight: 0 }}
                                      onClick={() => void handleToggleHeaderLabel(lbl)}
                                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold transition-all cursor-pointer ${
                                        active
                                          ? `${getChatLabelBadgeClass(lbl)} ring-1 ring-offset-0 ring-current/30`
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
                                  value={customHeaderLabelInput}
                                  onChange={(e) => setCustomHeaderLabelInput(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && customHeaderLabelInput.trim()) {
                                      e.preventDefault()
                                      void handleToggleHeaderLabel(customHeaderLabelInput)
                                      setCustomHeaderLabelInput('')
                                    }
                                  }}
                                  placeholder="Nueva etiqueta..."
                                  className="flex-1 min-w-0 h-7 px-2 text-[11px] text-slate-800 bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-400"
                                />
                                <button
                                  type="button"
                                  style={{ minHeight: 0, minWidth: 0 }}
                                  disabled={!customHeaderLabelInput.trim()}
                                  onClick={() => {
                                    if (!customHeaderLabelInput.trim()) return
                                    void handleToggleHeaderLabel(customHeaderLabelInput)
                                    setCustomHeaderLabelInput('')
                                  }}
                                  className="w-7 h-7 shrink-0 rounded-md bg-slate-800 hover:bg-slate-900 disabled:opacity-40 text-white inline-flex items-center justify-center cursor-pointer"
                                  title="Agregar etiqueta"
                                >
                                  <i className="bi bi-plus text-sm"></i>
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                      {activeOrder && onInspectOrder && (
                        <button
                          type="button"
                          style={{ minHeight: 0 }}
                          onClick={() => {
                            setShowHeaderMenu(false)
                            setShowHeaderLabelPicker(false)
                            onInspectOrder(activeOrder)
                          }}
                          className="w-full h-8 px-2.5 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold rounded-lg transition-colors inline-flex items-center gap-2 cursor-pointer"
                        >
                          <i className="bi bi-pencil-square text-sm text-slate-500"></i>
                          Editar pedido
                        </button>
                      )}
                      {cleanPhone && (
                        <a
                          href={`https://wa.me/${cleanPhone}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => setShowHeaderMenu(false)}
                          className="w-full h-8 px-2.5 bg-white hover:bg-green-50 text-green-700 text-xs font-bold rounded-lg transition-colors inline-flex items-center gap-2"
                        >
                          <i className="bi bi-whatsapp text-sm"></i>
                          Chat en WhatsApp
                        </a>
                      )}
                      {businessId && conversation.docId && !isFuddiChat && (
                        <button
                          type="button"
                          style={{ minHeight: 0 }}
                          disabled={togglingAiPause}
                          onClick={() => {
                            setShowHeaderMenu(false)
                            void handleToggleConversationAiPause()
                          }}
                          className="w-full h-8 px-2.5 bg-white hover:bg-violet-50 text-violet-700 text-xs font-bold rounded-lg transition-colors inline-flex items-center gap-2 cursor-pointer"
                        >
                          <i className={`bi ${aiPausedInChat ? 'bi-play-circle' : 'bi-pause-circle'} text-sm`}></i>
                          {aiPausedInChat ? 'Reactivar IA aquí' : 'Pausar IA aquí'}
                        </button>
                      )}
                      {onCloseConversation && (
                        <button
                          type="button"
                          style={{ minHeight: 0 }}
                          onClick={() => {
                            setShowHeaderMenu(false)
                            onCloseConversation(conversation.docId)
                            onBack()
                          }}
                          className="w-full h-8 px-2.5 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold rounded-lg transition-colors inline-flex items-center gap-2 cursor-pointer"
                        >
                          <i className="bi bi-archive text-sm"></i>
                          Archivar conversación
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Top Scrollable Area: Client Messages (única zona con scroll) */}
      <div
        ref={messagesScrollRef}
        onClick={() => {
          if (activeTab) setActiveTab(null)
        }}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 sm:px-6 py-2.5"
      >
        <div className="max-w-3xl mx-auto flex flex-col items-start gap-1.5">
          {timelineEntries.length > 0 ? (() => {
            const todayDayKey = getTimelineDayKey(Date.now())
            return timelineEntries.map((entry, idx) => {
              const entryTs =
                entry.kind === 'order'
                  ? Number(entry.createdMs || 0)
                  : Number(entry.msg?.timestampMillis || 0)
              const prevEntry = idx > 0 ? timelineEntries[idx - 1] : null
              const prevTs = prevEntry
                ? prevEntry.kind === 'order'
                  ? Number(prevEntry.createdMs || 0)
                  : Number(prevEntry.msg?.timestampMillis || 0)
                : 0
              const formatDaySeparator = (ts: number) => {
                const target = new Date(ts)
                const now = new Date()
                const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
                const targetStart = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime()
                const diffDays = Math.round((todayStart - targetStart) / (24 * 60 * 60 * 1000))
                if (diffDays === 0) return 'Hoy'
                if (diffDays === 1) return 'Ayer'
                if (diffDays > 1 && diffDays < 7) {
                  const weekday = new Intl.DateTimeFormat('es-EC', { weekday: 'long' }).format(target)
                  return weekday.charAt(0).toUpperCase() + weekday.slice(1)
                }
                return new Intl.DateTimeFormat('es-EC', {
                  day: 'numeric',
                  month: 'long',
                  ...(target.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
                }).format(target)
              }
              const currentDayKey = getTimelineDayKey(entryTs)
              const prevDayKey = getTimelineDayKey(prevTs)
              const isDayExpanded =
                !currentDayKey ||
                (currentDayKey in dayExpandedOverrides
                  ? dayExpandedOverrides[currentDayKey]
                  : currentDayKey === todayDayKey)
              const dayCount = currentDayKey ? timelineDayCounts.get(currentDayKey) || 0 : 0
              const daySeparatorNode =
                currentDayKey && currentDayKey !== prevDayKey ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      setDayExpandedOverrides((prev) => ({
                        ...prev,
                        [currentDayKey]: !isDayExpanded,
                      }))
                    }}
                    className={`self-center my-2 px-3 py-1 rounded-full border shadow-xs text-[11px] font-bold select-none inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                      isDayExpanded
                        ? 'bg-white/95 border-slate-200/80 text-slate-500 hover:bg-slate-50 hover:text-slate-700'
                        : 'bg-white border-slate-300/90 text-slate-600 hover:bg-slate-50 hover:border-slate-400/80'
                    }`}
                    title={isDayExpanded ? 'Comprimir mensajes de esta fecha' : 'Expandir mensajes de esta fecha'}
                  >
                    <span>{formatDaySeparator(entryTs)}</span>
                    {!isDayExpanded && dayCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-semibold leading-none">
                        {dayCount}
                      </span>
                    )}
                    <i
                      className={`bi ${isDayExpanded ? 'bi-chevron-down' : 'bi-chevron-right'} text-[9px] text-slate-400`}
                    />
                  </button>
                ) : null

              if (!isDayExpanded) {
                return daySeparatorNode ? (
                  <React.Fragment key={entry.key}>{daySeparatorNode}</React.Fragment>
                ) : null
              }

              if (entry.kind === 'order') {
                const { order, createdMs } = entry
                const orderTime = formatWhatsAppTime(createdMs || Date.now())
                return (
                  <React.Fragment key={entry.key}>
                    {daySeparatorNode}
                    <div
                      id={`wa-order-card-${order.id}`}
                      className="self-center my-1 w-full max-w-[88%] sm:max-w-[75%]"
                    >
                      <WhatsAppOrderNoticeCard
                        order={order}
                        timeLabel={orderTime}
                        defaultExpanded={false}
                        expandTrigger={expandOrderCardTrigger?.orderId === String(order.id) ? expandOrderCardTrigger.count : 0}
                        collapsible={true}
                        onAssignDelivery={onAssignDelivery}
                        onPrintOrder={onPrintOrder}
                        onEditOrder={onInspectOrder}
                      />
                    </div>
                  </React.Fragment>
                )
              }

              const msg = entry.msg
              const storeOrderNotification =
                !msg.fromMe && !msg.mediaUrl
                  ? parseStoreOrderNotificationMessage(msg.text)
                  : null
              if (storeOrderNotification) {
                const resolvedNotifiedOrder = resolveStoreNotifiedOrder(
                  storeOrderNotification,
                  Number(msg.timestampMillis || 0),
                  [...storeOrders, ...clientOrders, ...(activeOrder ? [activeOrder] : [])]
                )
                const notifTime = formatWhatsAppTime(msg.timestampMillis || Date.now())
                return (
                  <React.Fragment key={entry.key}>
                    {daySeparatorNode}
                    <div className="self-start my-1 w-full max-w-[92%] sm:max-w-[82%]">
                      <WhatsAppOrderNoticeCard
                        order={resolvedNotifiedOrder}
                        timeLabel={notifTime}
                        showCustomerHeader={true}
                        defaultExpanded={false}
                        collapsible={true}
                        onAssignDelivery={onAssignDelivery}
                        onPrintOrder={onPrintOrder}
                        onEditOrder={onInspectOrder}
                      />
                    </div>
                  </React.Fragment>
                )
              }

              const sharedContact = !msg.fromMe ? parseSharedContactFromMessage(msg.text, msg.mediaType) : null
              const orderReceiptMessage =
                !msg.fromMe && !msg.mediaUrl ? parseFuddiOrderReceiptMessage(msg.text) : null
              const isOrderReceiptExpanded = Boolean(expandedOrderReceiptKeys[entry.key])
              const locationPreview =
                !msg.fromMe && !orderReceiptMessage ? extractLocationPreviewFromMessage(msg.text) : null
              const locationCoordKey = locationPreview ? `${locationPreview.lat},${locationPreview.lng}` : ''
              const resolvedLoc = locationCoordKey ? resolvedLocationsByCoord[locationCoordKey] : undefined
              const matchedSavedLoc = locationPreview
                ? findMatchingSavedLocation(
                    Number(locationPreview.lat),
                    Number(locationPreview.lng),
                    savedLocations
                  )
                : null
              const parsedCatalogItems = !msg.fromMe
                ? parseWhatsAppCatalogOrderMessage(msg.text, msg.mediaType)
                : []
              const matchedCatalogItems = parsedCatalogItems
                .map((it) => {
                  const match = matchCatalogItemToStoreProduct(it, products)
                  return match ? { product: match.product, variant: match.variant, quantity: it.quantity } : null
                })
                .filter((x): x is { product: Product; variant: any; quantity: number } => Boolean(x))
              const isCatalogAppliedToOrder = Boolean(appliedCatalogMsgKeys[entry.key])
              const catalogApplyTooltip = isCatalogAppliedToOrder
                ? 'Productos agregados al pedido en curso (clic para sumar nuevamente)'
                : `Agregar al pedido: ${matchedCatalogItems
                    .map((m) => `${m.quantity}x ${m.variant?.name ? `${m.product.name} - ${m.variant.name}` : m.product.name}`)
                    .join(', ')}`
              const isStickerMsg = Boolean(msg.mediaUrl && msg.mediaType === 'sticker')
              const isImageOnlyMsg = Boolean(msg.mediaUrl && msg.mediaType === 'image')
              const cleanedImageCaption = isImageOnlyMsg
                ? String(msg.text || '')
                    .replace(/^📷\s*/, '')
                    .trim()
                : ''
              const hasRealImageCaption =
                Boolean(cleanedImageCaption) &&
                !/^imagen enviada$/i.test(cleanedImageCaption) &&
                !/^imagen$/i.test(cleanedImageCaption) &&
                !/^envi[oó] una foto\.?$/i.test(cleanedImageCaption)

              const imageBadgeNode = (() => {
                if (msg.fromMe || !msg.mediaUrl || (msg.mediaType && msg.mediaType !== 'image')) {
                  return null
                }
                const msgAny = msg as any
                const localAnalysis = localImageAnalysis[msg.mediaUrl]
                const isAnalyzing = Boolean(analyzingImageUrls[msg.mediaUrl])
                const matchedOrder = [activeOrder, ...clientOrders]
                  .filter(Boolean)
                  .find(
                    (ord: any) =>
                      ord?.payment?.receiptImageUrl === msg.mediaUrl ||
                      (msgAny.linkedOrderId && ord?.id === msgAny.linkedOrderId) ||
                      (localAnalysis?.linkedOrderId && ord?.id === localAnalysis.linkedOrderId) ||
                      (conversation.receiptAttachment?.imageUrl === msg.mediaUrl &&
                        conversation.receiptAttachment?.linkedOrderId &&
                        ord?.id === conversation.receiptAttachment.linkedOrderId)
                  )
                const validation =
                  msgAny.receiptValidation ||
                  localAnalysis?.validation ||
                  (conversation.receiptAttachment?.imageUrl === msg.mediaUrl
                    ? conversation.receiptAttachment?.validation
                    : undefined) ||
                  matchedOrder?.payment?.aiValidation

                const cls = (msgAny.imageClassification || localAnalysis?.classification) as
                  | import('@/types').ChatImageClassification
                  | undefined

                const isDetectedReceipt = Boolean(
                  validation?.isReceipt ||
                    cls?.category === 'receipt' ||
                    matchedOrder?.payment?.receiptImageUrl === msg.mediaUrl ||
                    conversation.receiptAttachment?.imageUrl === msg.mediaUrl
                )

                if (!isDetectedReceipt) {
                  if (!cls) {
                    if (isAnalyzing) {
                      return (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="px-2.5 py-1.5 bg-slate-50/90 border-t border-slate-100 flex items-center gap-1.5"
                        >
                          <i className="bi bi-arrow-repeat animate-spin text-[10px] text-slate-400"></i>
                          <span className="text-[10px] font-medium text-slate-500">
                            Identificando imagen...
                          </span>
                        </div>
                      )
                    }

                    const analysisError = imageAnalysisErrors[msg.mediaUrl]
                    if (!analysisError) return null
                    return (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="px-2.5 py-1.5 bg-rose-50/90 border-t border-rose-100 flex items-center gap-2"
                      >
                        <i className="bi bi-exclamation-circle-fill text-[10px] text-rose-500 shrink-0"></i>
                        <span className="text-[10px] font-medium text-rose-700 truncate" title={analysisError}>
                          No se pudo identificar la imagen: {analysisError}
                        </span>
                        <button
                          type="button"
                          aria-label="Reintentar análisis de imagen"
                          onClick={(e) => {
                            e.stopPropagation()
                            setImageAnalysisRetryVersion((version) => version + 1)
                          }}
                          className="shrink-0 text-[10px] font-bold text-rose-700 hover:text-rose-900 underline cursor-pointer"
                        >
                          Reintentar
                        </button>
                      </div>
                    )
                  }
                  if (cls.category === 'other') return null

                  const catMeta: Record<
                    string,
                    { icon: string; badgeClass: string; iconClass: string; defaultLabel: string }
                  > = {
                    location_reference: {
                      icon: 'bi-geo-alt-fill',
                      badgeClass: 'bg-sky-100 text-sky-800 border-sky-200',
                      iconClass: 'text-sky-600',
                      defaultLabel: 'Referencia de ubicación',
                    },
                    product_capture: {
                      icon: 'bi-bag-heart-fill',
                      badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
                      iconClass: 'text-amber-600',
                      defaultLabel: 'Captura de producto',
                    },
                    order_capture: {
                      icon: 'bi-card-checklist',
                      badgeClass: 'bg-teal-100 text-teal-800 border-teal-200',
                      iconClass: 'text-teal-600',
                      defaultLabel: 'Captura de orden',
                    },
                  }
                  const meta = catMeta[cls.category]
                  if (!meta) return null

                  return (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="px-2.5 py-1.5 bg-slate-50/95 border-t border-slate-100 space-y-0.5"
                    >
                      <div className="flex items-center gap-1.5">
                        <i className={`bi ${meta.icon} text-[11px] ${meta.iconClass}`}></i>
                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 rounded-full border text-[9px] font-black uppercase tracking-wider ${meta.badgeClass}`}
                        >
                          {cls.label || meta.defaultLabel}
                        </span>
                      </div>
                      {cls.summary && (
                        <p className="text-[10px] font-medium text-slate-500 leading-snug">
                          {cls.summary}
                        </p>
                      )}
                    </div>
                  )
                }

                const rawStatus: string =
                  receiptStatusOverrides[msg.mediaUrl] ||
                  matchedOrder?.payment?.paymentStatus ||
                  validation?.status ||
                  'validating'
                const effectiveStatus = rawStatus === 'pending' ? 'validating' : rawStatus

                const badgeStyle =
                  effectiveStatus === 'paid'
                    ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                    : effectiveStatus === 'pre_validated'
                    ? 'bg-violet-100 text-violet-800 border-violet-200'
                    : effectiveStatus === 'rejected'
                    ? 'bg-rose-100 text-rose-800 border-rose-200'
                    : 'bg-amber-100 text-amber-800 border-amber-200'

                const statusLabel =
                  effectiveStatus === 'paid'
                    ? 'Pagado'
                    : effectiveStatus === 'pre_validated'
                    ? 'Pre validado'
                    : effectiveStatus === 'rejected'
                    ? 'Rechazado'
                    : 'Validando'

                const metaParts: string[] = []
                if (typeof validation?.amount === 'number' && validation.amount > 0) {
                  metaParts.push(`$${validation.amount.toFixed(2)}`)
                }
                if (validation?.bankName) {
                  metaParts.push(validation.bankName)
                }

                return (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="px-2.5 py-1.5 bg-slate-50/95 border-t border-slate-100 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-700">
                        <i className="bi bi-receipt text-violet-600"></i>
                        Comprobante
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[9px] font-black uppercase tracking-wider ${badgeStyle}`}
                      >
                        {effectiveStatus === 'pre_validated' && (
                          <i className="bi bi-stars text-[8px]"></i>
                        )}
                        {statusLabel}
                      </span>
                    </div>
                    {metaParts.length > 0 && (
                      <p className="text-[10px] font-medium text-slate-500 truncate">
                        {metaParts.join(' · ')}
                      </p>
                    )}
                    <div className="pt-1 flex items-center gap-1.5">
                      <button
                        type="button"
                        style={{ minHeight: 0 }}
                        disabled={savingReceiptStatusUrl === msg.mediaUrl}
                        onClick={() => void handleReceiptPaymentDecision(msg.mediaUrl, 'paid', matchedOrder)}
                        className={`flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md border text-[10px] font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                          effectiveStatus === 'paid'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-white text-emerald-700 border-emerald-200 hover:bg-emerald-50'
                        }`}
                      >
                        <i className="bi bi-check-lg text-[11px]"></i>
                        Confirmar
                      </button>
                      <button
                        type="button"
                        style={{ minHeight: 0 }}
                        disabled={savingReceiptStatusUrl === msg.mediaUrl}
                        onClick={() => void handleReceiptPaymentDecision(msg.mediaUrl, 'rejected', matchedOrder)}
                        className={`flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md border text-[10px] font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                          effectiveStatus === 'rejected'
                            ? 'bg-rose-600 text-white border-rose-600'
                            : 'bg-white text-rose-700 border-rose-200 hover:bg-rose-50'
                        }`}
                      >
                        <i className="bi bi-x-lg text-[10px]"></i>
                        Rechazar
                      </button>
                    </div>
                  </div>
                )
              })()

              const msgIdStr = String(msg?.id || '')
              const isInstagramChat =
                conversation.channel === 'instagram' ||
                conversation.sourcePackage === 'instagram' ||
                conversation.docId?.startsWith('ig:')
              const canReactToMsg =
                Boolean(msgIdStr) &&
                !msgIdStr.startsWith('fallback-') &&
                !msgIdStr.startsWith('in_') &&
                (Boolean(msg?.waMsgId) || !msgIdStr.startsWith('web_'))
              const canQuoteMsg = !isInstagramChat && canReactToMsg
              const quotedTextVal = String((msg as any)?.quotedText || '').trim()
              const quotedMsgIdVal = String((msg as any)?.quotedMessageId || '').trim()
              const quotedFromMeVal =
                typeof (msg as any)?.quotedFromMe === 'boolean'
                  ? Boolean((msg as any).quotedFromMe)
                  : quotedMsgIdVal
                    ? conversation.chatHistory?.find(
                        (h) => h?.id === quotedMsgIdVal || h?.waMsgId === quotedMsgIdVal
                      )?.fromMe
                    : undefined
              const isStoryReplyVal = Boolean((msg as any)?.isStoryReply)
              const quotedAuthorLabel = isStoryReplyVal
                ? 'Historia de WhatsApp'
                : quotedFromMeVal === true
                  ? 'Tú'
                  : quotedFromMeVal === false
                    ? displayName
                    : 'Mensaje citado'
              const quotedAccentBorder =
                quotedFromMeVal === true ? 'border-l-[#465945]' : 'border-l-[#C11640]'
              const quotedAccentText =
                quotedFromMeVal === true ? 'text-[#465945]' : 'text-[#C11640]'
              const quotedBlockNode =
                quotedTextVal || quotedMsgIdVal ? (
                  <button
                    type="button"
                    style={{ minHeight: 0 }}
                    onClick={(e) => {
                      e.stopPropagation()
                      handleJumpToQuotedMessage(quotedMsgIdVal, quotedTextVal)
                    }}
                    title={quotedMsgIdVal ? 'Ir al mensaje citado' : undefined}
                    className={`w-full text-left rounded-lg border-l-[3px] ${quotedAccentBorder} px-2 py-1.5 transition-colors cursor-pointer ${
                      msg.fromMe
                        ? 'bg-emerald-950/[0.06] hover:bg-emerald-950/[0.1]'
                        : 'bg-slate-100/90 hover:bg-slate-200/75'
                    }`}
                  >
                    <div className="flex items-center gap-1 min-w-0">
                      {isStoryReplyVal && (
                        <i className={`bi bi-circle-half text-[10px] ${quotedAccentText} shrink-0`}></i>
                      )}
                      <span className={`text-[11px] font-bold leading-tight truncate ${quotedAccentText}`}>
                        {quotedAuthorLabel}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 line-clamp-2 leading-snug break-words mt-0.5">
                      {quotedTextVal || 'Mensaje original'}
                    </p>
                  </button>
                ) : null
              const baseReactions: Array<{ emoji: string; fromMe: boolean }> = Array.isArray(msg?.reactions)
                ? msg.reactions
                : []
              const effectiveReactions =
                msgIdStr && optimisticReactions[msgIdStr] !== undefined
                  ? [
                      ...baseReactions.filter((r) => !r?.fromMe),
                      ...(optimisticReactions[msgIdStr]
                        ? [{ emoji: optimisticReactions[msgIdStr] as string, fromMe: true }]
                        : []),
                    ]
                  : baseReactions
              const myReactionEmoji = effectiveReactions.find((r) => r?.fromMe)?.emoji || null
              const isReactionPickerOpen = openReactionMsgKey === entry.key

              const bubbleNode = isStickerMsg ? (
                <div className="group/stk relative inline-flex flex-col items-end">
                  <button
                    type="button"
                    style={{ minHeight: 0 }}
                    onClick={() =>
                      setPreviewImageModal({
                        url: msg.mediaUrl,
                        caption: 'Sticker',
                      })
                    }
                    className="relative inline-flex flex-col items-end bg-transparent p-1 rounded-xl hover:bg-slate-100/60 transition-colors cursor-zoom-in"
                    title="Clic para ampliar sticker"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={msg.mediaUrl}
                      alt="Sticker"
                      onLoad={() => {
                        if (isInitialScrollPendingRef.current) {
                          scrollMessagesToBottom(false)
                        }
                      }}
                      className="w-32 h-32 sm:w-36 sm:h-36 object-contain drop-shadow-xs select-none"
                    />
                    {msg.timestampMillis ? (
                      <span className="mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-slate-900/50 text-[10px] font-medium text-white">
                        <span>{formatWhatsAppBubbleTime(msg.timestampMillis)}</span>
                        {msg.fromMe && renderWhatsAppDeliveryTick((msg as any).deliveryStatus, true)}
                      </span>
                    ) : null}
                  </button>
                  {msg.mediaUrl && (
                    <button
                      type="button"
                      style={{ minHeight: 0, minWidth: 0 }}
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleSaveChatSticker(msg.mediaUrl!)
                      }}
                      disabled={savingStickerUrl === msg.mediaUrl || Boolean(savedStickerUrlsSet[msg.mediaUrl])}
                      title={
                        savedStickerUrlsSet[msg.mediaUrl]
                          ? 'Guardado en tus stickers'
                          : 'Guardar en tus stickers'
                      }
                      className={`absolute top-1 left-1 w-6 h-6 rounded-full inline-flex items-center justify-center shadow-xs border transition-opacity cursor-pointer ${
                        savedStickerUrlsSet[msg.mediaUrl]
                          ? 'bg-emerald-600 text-white border-emerald-500 opacity-0 group-hover/stk:opacity-100'
                          : 'bg-white/95 text-slate-700 hover:text-rose-600 border-slate-200 opacity-0 group-hover/stk:opacity-100'
                      }`}
                    >
                      <i
                        className={`bi ${
                          savedStickerUrlsSet[msg.mediaUrl]
                            ? 'bi-bookmark-check-fill text-[11px]'
                            : 'bi-bookmark-plus text-[11px]'
                        }`}
                      ></i>
                    </button>
                  )}
                </div>
              ) : msg.fromMe ? (
                <div className="bg-[#dcf8c6] border border-emerald-200/90 rounded-xl rounded-tr-xs px-3 py-1.5 text-xs text-slate-800 shadow-2xs space-y-1.5">
                  {quotedBlockNode}
                  {msg.mediaUrl && msg.mediaType === 'gif' && (
                    <div className="rounded-lg overflow-hidden border border-emerald-200/80 bg-black/5 max-w-[240px]">
                      <video
                        src={msg.mediaUrl}
                        autoPlay
                        loop
                        muted
                        playsInline
                        className="w-full max-h-56 object-contain"
                      />
                    </div>
                  )}
                  {msg.mediaUrl && msg.mediaType === 'video' && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="rounded-lg overflow-hidden border border-emerald-200/80 bg-black max-w-[250px]"
                    >
                      <video
                        src={msg.mediaUrl}
                        controls
                        playsInline
                        preload="metadata"
                        className="w-full max-h-60 object-contain"
                      />
                    </div>
                  )}
                  {msg.mediaUrl && (!msg.mediaType || msg.mediaType === 'image') && (
                    <div
                      onClick={(e) => {
                        e.stopPropagation()
                        setPreviewImageModal({ url: msg.mediaUrl!, caption: msg.text || undefined })
                      }}
                      className="rounded-lg overflow-hidden border border-emerald-200/80 bg-white/60 cursor-pointer"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={msg.mediaUrl}
                        alt="Imagen enviada"
                        onLoad={() => {
                          if (isInitialScrollPendingRef.current) {
                            scrollMessagesToBottom(false)
                          }
                        }}
                        className="w-full max-h-56 object-cover"
                      />
                    </div>
                  )}
                  {msg.linkPreview && (msg.linkPreview.title || msg.linkPreview.image) && (
                    <a
                      href={msg.linkPreview.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-stretch gap-2 rounded-lg overflow-hidden bg-emerald-900/[0.06] hover:bg-emerald-900/[0.1] border border-emerald-200/80 transition-colors"
                    >
                      {msg.linkPreview.image && (
                        <div className="w-16 shrink-0 bg-slate-200 overflow-hidden">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={msg.linkPreview.image}
                            alt={msg.linkPreview.title || 'Vista previa'}
                            onLoad={() => {
                              if (isInitialScrollPendingRef.current) {
                                scrollMessagesToBottom(false)
                              }
                            }}
                            className="w-full h-full object-cover"
                          />
                        </div>
                      )}
                      <div className="min-w-0 flex-1 py-1.5 pr-2 pl-1 space-y-0.5">
                        {msg.linkPreview.title && (
                          <p className="text-[11px] font-bold text-slate-900 line-clamp-1 leading-tight">
                            {msg.linkPreview.title}
                          </p>
                        )}
                        {msg.linkPreview.description && (
                          <p className="text-[10px] text-slate-600 line-clamp-2 leading-snug">
                            {msg.linkPreview.description}
                          </p>
                        )}
                        {msg.linkPreview.siteName && (
                          <p className="text-[10px] text-emerald-800/75 truncate">
                            {msg.linkPreview.siteName}
                          </p>
                        )}
                      </div>
                    </a>
                  )}
                  <p className="text-[13px] whitespace-pre-wrap break-words leading-snug">{formatWhatsAppMessageText(msg.text)}</p>
                  <div className="flex items-center justify-end gap-1 pt-0.5 text-[10px] text-emerald-800/80">
                    {((msg as any).source === 'ai_agent' ||
                      (msg as any).source === 'auto_reply' ||
                      String((msg as any).id || '').startsWith('ai_') ||
                      String((msg as any).id || '').startsWith('auto_')) && (
                      <>
                        <i className="bi bi-robot text-emerald-800/80" title="Agente IA" />
                        <span aria-hidden="true">·</span>
                      </>
                    )}
                    <span>{formatWhatsAppBubbleTime(msg.timestampMillis)}</span>
                    {renderWhatsAppDeliveryTick((msg as any).deliveryStatus)}
                  </div>
                </div>
              ) : orderReceiptMessage ? (
                <div className="max-w-[290px] sm:max-w-[330px] bg-white border border-amber-200/90 rounded-xl overflow-hidden shadow-2xs">
                  <button
                    type="button"
                    style={{ minHeight: 0 }}
                    onClick={() =>
                      setExpandedOrderReceiptKeys((prev) => ({
                        ...prev,
                        [entry.key]: !prev[entry.key],
                      }))
                    }
                    className="w-full px-2.5 py-2 flex items-center gap-2.5 text-left hover:bg-amber-50/50 transition-colors cursor-pointer"
                    title={isOrderReceiptExpanded ? 'Ocultar comprobante' : 'Clic para ver el mensaje completo'}
                  >
                    <span className="w-8 h-8 rounded-lg bg-amber-50 border border-amber-200/80 text-amber-700 flex items-center justify-center shrink-0">
                      <i className="bi bi-receipt text-sm"></i>
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-slate-900 leading-tight truncate">
                        Comprobante de pedido
                      </p>
                      <p className="text-[11px] text-slate-500 truncate leading-snug">
                        {[orderReceiptMessage.totalLabel, orderReceiptMessage.paymentMethod]
                          .filter(Boolean)
                          .join(' · ') || 'Clic para ver el mensaje'}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-0.5 shrink-0 pl-1">
                      <i
                        className={`bi bi-chevron-${isOrderReceiptExpanded ? 'up' : 'down'} text-[11px] text-slate-400`}
                      ></i>
                      {msg.timestampMillis ? (
                        <span className="text-[10px] text-slate-400 leading-none">
                          {formatWhatsAppBubbleTime(msg.timestampMillis)}
                        </span>
                      ) : null}
                    </div>
                  </button>
                  {isOrderReceiptExpanded && (
                    <div className="px-3 py-2 border-t border-amber-100 bg-amber-50/25 text-[13px] leading-snug text-slate-800 whitespace-pre-wrap break-words select-text">
                      {formatWhatsAppMessageText(msg.text)}
                    </div>
                  )}
                </div>
              ) : locationPreview ? (
                <div className="w-[260px] sm:w-[285px] bg-white border border-slate-200/90 rounded-xl overflow-hidden shadow-2xs">
                  <a
                    href={locationPreview.mapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block group"
                    title="Clic para abrir en Google Maps"
                  >
                    <div className="relative w-full h-[136px] bg-slate-100 overflow-hidden">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={locationPreview.staticMapUrl}
                        alt={resolvedLoc?.zoneName || locationPreview.label}
                        onLoad={() => {
                          if (isInitialScrollPendingRef.current) {
                            scrollMessagesToBottom(false)
                          }
                        }}
                        className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                      />
                    </div>
                    <div className="px-2.5 py-2 space-y-1 bg-white group-hover:bg-blue-50/40 transition-colors">
                      {matchedSavedLoc ? (
                        <>
                          <div className="flex items-start justify-between gap-2">
                            <span className="text-xs font-bold text-slate-900 flex items-start gap-1.5 min-w-0">
                              <i className="bi bi-bookmark-check-fill text-blue-600 shrink-0 mt-0.5"></i>
                              <span className="line-clamp-2 leading-snug">
                                {matchedSavedLoc.location.referencia ||
                                  matchedSavedLoc.location.sector ||
                                  'Ubicación guardada'}
                              </span>
                            </span>
                            <span className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-200/80 text-[10px] font-bold">
                              Guardada
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] text-slate-600 font-medium truncate">
                              {[
                                resolvedLoc?.zoneName || matchedSavedLoc.location.sector,
                                resolvedLoc && !resolvedLoc.isOutOfCoverage
                                  ? resolvedLoc.fee <= 0
                                    ? 'Envío gratis'
                                    : `Envío $${resolvedLoc.fee.toFixed(2)}`
                                  : matchedSavedLoc.location.tarifa &&
                                      !Number.isNaN(Number(matchedSavedLoc.location.tarifa)) &&
                                      Number(matchedSavedLoc.location.tarifa) > 0
                                    ? `Envío $${(
                                        !matchedSavedLoc.location.latlong &&
                                        ['1', '1.0', '1.00'].includes(String(matchedSavedLoc.location.tarifa).trim())
                                          ? 1.25
                                          : Number(matchedSavedLoc.location.tarifa)
                                      ).toFixed(2)}`
                                    : 'Envío $1.25',
                              ]
                                .filter(Boolean)
                                .join(' · ') || 'Ubicación registrada del cliente'}
                            </span>
                            <span className="text-[10px] text-slate-400 shrink-0">
                              {formatWhatsAppBubbleTime(msg.timestampMillis)}
                            </span>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-slate-900 truncate inline-flex items-center gap-1.5 min-w-0">
                              <i className="bi bi-geo-alt-fill text-rose-500 shrink-0"></i>
                              <span className="truncate">
                                {resolvedLoc?.zoneName || (businessId ? 'Buscando sector...' : locationPreview.label)}
                              </span>
                            </span>
                            {resolvedLoc ? (
                              resolvedLoc.isOutOfCoverage ? (
                                <span className="shrink-0 inline-flex items-center px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200/80 text-[10px] font-bold">
                                  {resolvedLoc.isInactiveZone ? 'Sin envío' : 'Sin cobertura'}
                                </span>
                              ) : (
                                <span className="shrink-0 inline-flex items-center gap-1 text-[11px] font-bold text-slate-600">
                                  {resolvedLoc.fee <= 0 ? 'Envío gratis' : `Envío $${resolvedLoc.fee.toFixed(2)}`}
                                </span>
                              )
                            ) : businessId ? (
                              <span className="shrink-0 text-[10px] text-slate-400 font-medium">
                                Calculando...
                              </span>
                            ) : null}
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] text-slate-500 truncate">
                              {locationPreview.label &&
                              locationPreview.label !== 'Ubicación enviada' &&
                              locationPreview.label.toLowerCase() !== String(resolvedLoc?.zoneName || '').toLowerCase()
                                ? locationPreview.label
                                : ''}
                            </span>
                            <span className="text-[10px] text-slate-400 shrink-0">
                              {formatWhatsAppBubbleTime(msg.timestampMillis)}
                            </span>
                          </div>
                        </>
                      )}
                    </div>
                  </a>
                </div>
              ) : isImageOnlyMsg ? (
                <div className="w-[240px] sm:w-[270px] bg-white border border-slate-200/90 rounded-xl overflow-hidden shadow-2xs">
                  {quotedBlockNode && <div className="p-1.5 pb-0">{quotedBlockNode}</div>}
                  <button
                    type="button"
                    style={{ minHeight: 0 }}
                    onClick={() =>
                      setPreviewImageModal({
                        url: msg.mediaUrl,
                        caption: hasRealImageCaption ? cleanedImageCaption : undefined,
                      })
                    }
                    className="relative block w-full bg-slate-100 cursor-zoom-in text-left"
                    title="Clic para ampliar imagen"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={msg.mediaUrl}
                      alt={hasRealImageCaption ? cleanedImageCaption : 'Imagen recibida'}
                      onLoad={() => {
                        if (isInitialScrollPendingRef.current) {
                          scrollMessagesToBottom(false)
                        }
                      }}
                      className="w-full max-h-72 object-cover block"
                    />
                    {!hasRealImageCaption && msg.timestampMillis ? (
                      <span className="absolute bottom-1.5 right-2 px-1.5 py-0.5 rounded-md bg-black/55 text-[10px] font-medium text-white">
                        {formatWhatsAppBubbleTime(msg.timestampMillis)}
                      </span>
                    ) : null}
                  </button>
                  {imageBadgeNode}
                  {hasRealImageCaption && (
                    <div className="w-full text-left px-2.5 py-1.5 text-[13px] leading-snug text-slate-800 whitespace-pre-wrap break-words border-t border-slate-100 select-text">
                      <span className="block">{formatWhatsAppMessageText(cleanedImageCaption)}</span>
                      {msg.timestampMillis ? (
                        <span className="flex items-center justify-end text-[10px] text-slate-400 pt-0.5">
                          {formatWhatsAppBubbleTime(msg.timestampMillis)}
                        </span>
                      ) : null}
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-left bg-white border border-slate-200/90 rounded-xl px-2.5 py-1.5 text-[13px] leading-snug text-slate-800 whitespace-pre-wrap break-words shadow-2xs space-y-1.5 select-text">
                  {quotedBlockNode}
                  {msg.mediaUrl && msg.mediaType === 'gif' && (
                    <div className="overflow-hidden rounded-lg border border-slate-200 bg-black/5 max-w-[240px]">
                      <video
                        src={msg.mediaUrl}
                        autoPlay
                        loop
                        muted
                        playsInline
                        className="w-full max-h-56 object-contain"
                      />
                    </div>
                  )}
                  {msg.mediaUrl && msg.mediaType === 'video' && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="overflow-hidden rounded-lg border border-slate-200 bg-black max-w-[250px]"
                    >
                      <video
                        src={msg.mediaUrl}
                        controls
                        playsInline
                        preload="metadata"
                        className="w-full max-h-60 object-contain"
                      />
                    </div>
                  )}
                  {msg.mediaUrl && (msg.mediaType === 'image' || msg.mediaType === 'order') && (
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        e.stopPropagation()
                        setPreviewImageModal({ url: msg.mediaUrl, caption: msg.text || undefined })
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          e.stopPropagation()
                          setPreviewImageModal({ url: msg.mediaUrl, caption: msg.text || undefined })
                        }
                      }}
                      className="block overflow-hidden rounded-lg border border-slate-200 bg-slate-100 max-w-[240px] cursor-zoom-in"
                      title="Clic para ampliar imagen"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={msg.mediaUrl}
                        alt={msg.text || 'Imagen recibida'}
                        onLoad={() => {
                          if (isInitialScrollPendingRef.current) {
                            scrollMessagesToBottom(false)
                          }
                        }}
                        className="w-full max-h-56 object-cover"
                      />
                    </div>
                  )}
                  {imageBadgeNode && (
                    <div className="mt-1 rounded-lg border border-slate-200/90 overflow-hidden max-w-[240px]">
                      {imageBadgeNode}
                    </div>
                  )}
                  {msg.mediaUrl && msg.mediaType === 'document' && (
                    <a
                      href={msg.mediaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 font-semibold text-xs"
                    >
                      <i className="bi bi-file-earmark-arrow-down-fill"></i>
                      <span className="truncate max-w-[200px]">
                        {msg.fileName || 'Abrir documento'}
                      </span>
                    </a>
                  )}
                  {msg.mediaUrl && msg.mediaType === 'audio' && (() => {
                    const compositeKey = `${conversation.docId}::${entry.key}`
                    const transcription =
                      (msg as any).audioTranscription || localAudioTranscriptions[compositeKey]
                    const isTranscribing = Boolean(transcribingAudioKeys[compositeKey])
                    const transError = audioTranscriptionErrors[compositeKey]

                    return (
                      <div onClick={(e) => e.stopPropagation()} className="pt-0.5 space-y-1.5 max-w-[260px]">
                        <audio controls src={msg.mediaUrl} className="h-8 w-full max-w-[240px]" />

                        {transcription?.text ? (
                          <div
                            className={`rounded-lg px-2.5 py-1.5 border text-left ${
                              msg.fromMe
                                ? 'bg-white/75 border-emerald-200/80'
                                : 'bg-slate-50/90 border-slate-200/80'
                            }`}
                          >
                            <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-violet-600 mb-0.5">
                              <i className="bi bi-soundwave text-[11px]"></i>
                              <span>Transcripción</span>
                            </div>
                            <p className="text-[13px] font-medium text-slate-700 leading-relaxed whitespace-pre-wrap break-words select-text">
                              {transcription.text}
                            </p>
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <span
                              role="button"
                              tabIndex={isTranscribing ? -1 : 0}
                              aria-disabled={isTranscribing}
                              onClick={(e) => {
                                e.stopPropagation()
                                if (!isTranscribing) handleTranscribeAudio(entry.key, msg)
                              }}
                              onKeyDown={(e) => {
                                if ((e.key === 'Enter' || e.key === ' ') && !isTranscribing) {
                                  e.preventDefault()
                                  e.stopPropagation()
                                  handleTranscribeAudio(entry.key, msg)
                                }
                              }}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-all active:scale-95 select-none ${
                                isTranscribing
                                  ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-wait'
                                  : 'bg-violet-50 hover:bg-violet-100 text-violet-700 border-violet-200/90 cursor-pointer'
                              }`}
                            >
                              {isTranscribing ? (
                                <>
                                  <i className="bi bi-arrow-repeat animate-spin text-[11px]"></i>
                                  <span>Transcribiendo...</span>
                                </>
                              ) : (
                                <>
                                  <i className="bi bi-soundwave text-[11px]"></i>
                                  <span>Transcribir audio</span>
                                </>
                              )}
                            </span>
                            {transError && (
                              <p className="text-[10px] font-medium text-rose-600 leading-snug">
                                {transError}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })()}
                  <span className="block">{formatWhatsAppMessageText(msg.text)}</span>
                  {msg.timestampMillis ? (
                    <span className="flex items-center justify-end text-[10px] text-slate-400 pt-0.5">
                      {formatWhatsAppBubbleTime(msg.timestampMillis)}
                    </span>
                  ) : null}
                </div>
              )

              const isLocationAppliedToOrder = Boolean(
                locationPreview &&
                  effectiveDeliveryType === 'delivery' &&
                  (matchedSavedLoc
                    ? primaryLocation?.id === matchedSavedLoc.location.id
                    : selectedLocationId === '__custom__' &&
                      customLocationInput.includes(`${locationPreview.lat},${locationPreview.lng}`))
              )

              return (
                <React.Fragment key={entry.key}>
                  {daySeparatorNode}
                  <div
                    ref={(el) => {
                      msgElementRefs.current[`key:${entry.key}`] = el
                      if (msgIdStr) msgElementRefs.current[`id:${msgIdStr}`] = el
                      if (msg?.waMsgId) msgElementRefs.current[`id:${msg.waMsgId}`] = el
                    }}
                    data-msg-key={entry.key}
                    onClick={(e) => e.stopPropagation()}
                    className={`group/msg relative flex flex-col max-w-[92%] sm:max-w-[80%] rounded-xl transition-all duration-300 ${
                      msg.fromMe ? 'self-end items-end' : 'self-start items-start'
                    } ${
                      highlightedMsgKey === entry.key
                        ? 'ring-2 ring-amber-400 bg-amber-100/40 p-1 -m-1'
                        : ''
                    }`}
                  >
                  <div
                    className={`relative flex items-center gap-1.5 ${
                      msg.fromMe ? 'flex-row-reverse' : 'flex-row'
                    }`}
                  >
                    {bubbleNode}

                    {(locationPreview || matchedCatalogItems.length > 0 || sharedContact || canReactToMsg || canQuoteMsg) && (
                      <div className="flex flex-col items-center gap-1.5 shrink-0">
                        {sharedContact && (
                          <button
                            type="button"
                            style={{ minHeight: 0, minWidth: 0 }}
                            onClick={(e) => {
                              e.stopPropagation()
                              setRecipientType((prev) => prev || 'receiver')
                              setRecipientName(sharedContact.name)
                              setRecipientPhone(sharedContact.phone)
                              setActiveTab('delivery')
                            }}
                            title={`Usar a ${sharedContact.name}${sharedContact.phone ? ` (${sharedContact.phone})` : ''} como quien recibe / regalo`}
                            aria-label="Usar contacto como destinatario del pedido"
                            className={`w-8 h-8 rounded-full border shadow-xs inline-flex items-center justify-center transition-all active:scale-95 cursor-pointer ${
                              recipientType &&
                              ((sharedContact.phone && recipientPhone === sharedContact.phone) ||
                                recipientName.trim().toLowerCase() === sharedContact.name.trim().toLowerCase())
                                ? 'bg-violet-600 text-white border-violet-600'
                                : 'bg-violet-50 hover:bg-violet-600 text-violet-700 hover:text-white border-violet-200'
                            }`}
                          >
                            <i className="bi bi-person-plus-fill text-xs"></i>
                          </button>
                        )}
                        {locationPreview && (
                          <button
                            type="button"
                            style={{ minHeight: 0, minWidth: 0 }}
                            onClick={(e) => {
                              e.stopPropagation()
                              handleApplyLocationToOrder(locationPreview, matchedSavedLoc)
                            }}
                            title={
                              isLocationAppliedToOrder
                                ? 'Ubicación agregada al pedido en curso'
                                : 'Agregar esta ubicación al pedido en curso'
                            }
                            aria-label={
                              isLocationAppliedToOrder
                                ? 'Ubicación agregada al pedido en curso'
                                : 'Agregar esta ubicación al pedido en curso'
                            }
                            className={`w-8 h-8 rounded-full border shadow-xs inline-flex items-center justify-center transition-all active:scale-95 cursor-pointer ${
                              isLocationAppliedToOrder
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white border-emerald-200'
                            }`}
                          >
                            <i
                              className={`bi ${
                                isLocationAppliedToOrder ? 'bi-check-lg text-sm' : 'bi-cart-plus-fill text-xs'
                              }`}
                            ></i>
                          </button>
                        )}

                        {matchedCatalogItems.length > 0 && (
                          <button
                            type="button"
                            style={{ minHeight: 0, minWidth: 0 }}
                            onClick={(e) => {
                              e.stopPropagation()
                              handleApplyCatalogOrderToOrder(entry.key, matchedCatalogItems)
                            }}
                            title={catalogApplyTooltip}
                            aria-label={catalogApplyTooltip}
                            className={`w-8 h-8 rounded-full border shadow-xs inline-flex items-center justify-center transition-all active:scale-95 cursor-pointer ${
                              isCatalogAppliedToOrder
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white border-emerald-200'
                            }`}
                          >
                            <i
                              className={`bi ${
                                isCatalogAppliedToOrder ? 'bi-check-lg text-sm' : 'bi-cart-plus-fill text-xs'
                              }`}
                            ></i>
                          </button>
                        )}

                        {(canQuoteMsg || canReactToMsg) && (
                          <div className="relative flex items-center gap-1 shrink-0">
                            {canQuoteMsg && (
                              <button
                                type="button"
                                style={{ minHeight: 0, minWidth: 0 }}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  handleSelectReplyToMessage(msg)
                                }}
                                title="Responder / Citar mensaje"
                                aria-label="Responder / Citar mensaje"
                                className={`w-6 h-6 rounded-full bg-white/90 hover:bg-slate-100 border border-slate-200/80 text-slate-400 hover:text-slate-700 shadow-2xs inline-flex items-center justify-center transition-opacity cursor-pointer ${
                                  replyingToMessage &&
                                  (replyingToMessage.id === msgIdStr ||
                                    (msg?.waMsgId && replyingToMessage.waMsgId === msg.waMsgId))
                                    ? 'opacity-100 text-[#C11640] border-rose-200 bg-rose-50'
                                    : 'opacity-40 sm:opacity-0 sm:group-hover/msg:opacity-100'
                                }`}
                              >
                                <i className="bi bi-reply-fill text-[11px]"></i>
                              </button>
                            )}

                            {canReactToMsg && (
                              <button
                                type="button"
                                style={{ minHeight: 0, minWidth: 0 }}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setOpenReactionMsgKey((prev) =>
                                    prev === entry.key ? null : entry.key
                                  )
                                }}
                                title="Reaccionar"
                                className={`w-6 h-6 rounded-full bg-white/90 hover:bg-slate-100 border border-slate-200/80 text-slate-400 hover:text-slate-700 shadow-2xs inline-flex items-center justify-center transition-opacity cursor-pointer ${
                                  isReactionPickerOpen
                                    ? 'opacity-100'
                                    : 'opacity-40 sm:opacity-0 sm:group-hover/msg:opacity-100'
                                }`}
                              >
                                <i className="bi bi-emoji-smile text-[11px]"></i>
                              </button>
                            )}

                            {isReactionPickerOpen && (
                              <div
                                className={`absolute bottom-full mb-1.5 ${
                                  msg.fromMe ? 'right-0' : 'left-0'
                                } flex items-center gap-0.5 bg-white border border-slate-200 rounded-full shadow-lg px-1.5 py-1 z-30 animate-in fade-in zoom-in-95 duration-100`}
                              >
                                {QUICK_REACTION_EMOJIS.map((em) => (
                                  <button
                                    key={em}
                                    type="button"
                                    style={{ minHeight: 0, minWidth: 0 }}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      void handleReactToMessage(msg, em)
                                    }}
                                    className={`w-7 h-7 rounded-full hover:bg-slate-100 hover:scale-110 transition-transform inline-flex items-center justify-center text-sm cursor-pointer ${
                                      myReactionEmoji === em ? 'bg-emerald-50 ring-1 ring-emerald-300' : ''
                                    }`}
                                    title={myReactionEmoji === em ? 'Quitar reacción' : `Reaccionar con ${em}`}
                                  >
                                    {em}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {effectiveReactions.length > 0 && (
                    <div
                      className={`flex items-center gap-1 -mt-1.5 z-10 ${
                        msg.fromMe ? 'mr-2' : 'ml-2'
                      }`}
                    >
                      {effectiveReactions.map((r, rIdx) => (
                        <button
                          key={`${r.emoji}-${r.fromMe ? 'me' : 'in'}-${rIdx}`}
                          type="button"
                          style={{ minHeight: 0, minWidth: 0 }}
                          onClick={() => {
                            if (r.fromMe && canReactToMsg) {
                              void handleReactToMessage(msg, r.emoji)
                            }
                          }}
                          title={r.fromMe ? 'Toca para quitar tu reacción' : 'Reacción del cliente'}
                          className={`px-1.5 py-0.5 rounded-full bg-white border border-slate-200 shadow-xs text-xs leading-none inline-flex items-center justify-center ${
                            r.fromMe && canReactToMsg ? 'cursor-pointer hover:bg-slate-50' : 'cursor-default'
                          }`}
                        >
                          {r.emoji}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                </React.Fragment>
              )
            })
          })() : (
            <p className="w-full text-xs text-slate-400 bg-white rounded-xl border border-slate-200 px-3 py-4 text-center">
              Sin mensajes registrados
            </p>
          )}

          {conversation.pendingReply?.status === 'pending' &&
            !optimisticReplies.some((opt) => opt.id === conversation.pendingReply?.id) && (
              <div className="self-end max-w-[88%] sm:max-w-[75%] bg-[#dcf8c6]/80 border border-emerald-200 rounded-xl rounded-tr-xs px-3 py-1.5 text-xs text-slate-800 shadow-2xs">
                <p className="whitespace-pre-wrap break-words leading-snug">
                  {formatWhatsAppMessageText(conversation.pendingReply.text)}
                </p>
                <div className="flex items-center justify-end gap-1 pt-0.5 text-[10px] text-emerald-800">
                  <span>Enviando...</span>
                  <i className="bi bi-clock text-[10px]"></i>
                </div>
              </div>
            )}

          {optimisticReplies
            .filter(
              (opt) =>
                !conversation.chatHistory?.some(
                  (m) =>
                    m.id === opt.id ||
                    (m.fromMe === true &&
                      String(m.text || '').trim() === opt.text.trim() &&
                      Number(m.timestampMillis || 0) >= opt.createdAt - 10_000)
                ) && !conversation.sentReplies?.some((r) => r.id === opt.id)
            )
            .map((opt) =>
              opt.mediaType === 'sticker' && opt.mediaUrl ? (
                <div key={opt.id} className="self-end inline-flex flex-col items-end p-1">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={opt.mediaUrl}
                    alt="Enviando sticker"
                    className="w-32 h-32 sm:w-36 sm:h-36 object-contain opacity-80 drop-shadow-xs select-none"
                  />
                  <span className="mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-slate-900/50 text-[10px] font-medium text-white">
                    <span>Enviando...</span>
                    <i className="bi bi-clock text-[10px]"></i>
                  </span>
                </div>
              ) : (
                <div
                  key={opt.id}
                  className="self-end max-w-[88%] sm:max-w-[75%] bg-[#dcf8c6]/80 border border-emerald-200 rounded-xl rounded-tr-xs px-3 py-1.5 text-xs text-slate-800 shadow-2xs space-y-1"
                >
                  {opt.quotedText && (
                    <div
                      className={`rounded-lg border-l-[3px] ${
                        opt.quotedFromMe ? 'border-l-[#465945]' : 'border-l-[#C11640]'
                      } bg-emerald-950/[0.06] px-2 py-1`}
                    >
                      <p
                        className={`text-[11px] font-bold leading-tight truncate ${
                          opt.quotedFromMe ? 'text-[#465945]' : 'text-[#C11640]'
                        }`}
                      >
                        {opt.quotedFromMe ? 'Tú' : displayName}
                      </p>
                      <p className="text-[11px] text-slate-600 line-clamp-2 leading-snug break-words">
                        {opt.quotedText}
                      </p>
                    </div>
                  )}
                  {opt.mediaUrl && (
                    <img
                      src={opt.mediaUrl}
                      alt="Enviando imagen"
                      className="max-h-48 rounded-lg object-cover border border-emerald-200/70"
                    />
                  )}
                  {opt.text && (
                    <p className="whitespace-pre-wrap break-words leading-snug">
                      {formatWhatsAppMessageText(opt.text)}
                    </p>
                  )}
                  <div className="flex items-center justify-end gap-1 pt-0.5 text-[10px] text-emerald-800">
                    <span>Enviando...</span>
                    <i className="bi bi-clock text-[10px]"></i>
                  </div>
                </div>
              )
            )}

          {conversation.pendingReply?.status === 'failed' && (
            <div className="self-end max-w-[88%] sm:max-w-[75%] bg-amber-50 border border-amber-200 rounded-xl rounded-tr-xs px-3 py-2 text-xs text-amber-900 shadow-2xs space-y-1">
              <p className="whitespace-pre-wrap break-words leading-snug">{formatWhatsAppMessageText(conversation.pendingReply.text)}</p>
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-amber-200/70">
                <span className="text-[10px] font-semibold text-amber-800">
                  La notificación ya no estaba activa en el teléfono
                </span>
                {cleanPhone && (
                  <a
                    href={`https://wa.me/${cleanPhone}?text=${encodeURIComponent(conversation.pendingReply.text)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-green-700 hover:underline"
                  >
                    <i className="bi bi-whatsapp"></i>
                    Enviar por WhatsApp
                  </a>
                )}
              </div>
            </div>
          )}
          {activeContactPresence && (
            <div className="self-start inline-flex items-center gap-2 bg-white border border-slate-200/90 rounded-xl rounded-tl-xs px-3 py-2 shadow-2xs animate-in fade-in slide-in-from-bottom-1 duration-150">
              {activeContactPresence === 'recording' ? (
                <>
                  <i className="bi bi-mic-fill text-xs text-emerald-600 animate-pulse"></i>
                  <span className="text-xs font-semibold text-emerald-700">Grabando audio...</span>
                </>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1" aria-hidden="true">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce [animation-delay:-0.3s]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce [animation-delay:-0.15s]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce" />
                  </span>
                  <span className="text-[11px] font-semibold text-slate-500">Escribiendo...</span>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Footer: Active Form + Actions (siempre fijo abajo y visible) */}
      <div className="relative z-40 bg-white border-t border-slate-200 shadow-[0_-4px_16px_rgba(15,23,42,0.06)] shrink-0 overflow-visible">
        {activeTab && (
          <div className="absolute bottom-full left-0 right-0 z-40 bg-white border-t border-slate-200 shadow-[0_-8px_24px_rgba(15,23,42,0.12)]">
            <div
              className={`max-w-3xl mx-auto px-3 sm:px-6 py-2.5 overscroll-contain ${
                activeTab === 'products'
                  ? 'h-[75dvh] max-h-[75dvh] flex flex-col overflow-hidden'
                  : 'max-h-[45dvh] overflow-y-auto space-y-2.5'
              }`}
            >
          {/* Active Preorder Form Drawer in Footer */}
          {activeTab === 'client' && (
            <div className="bg-slate-50/80 border border-slate-200 rounded-xl p-2.5 space-y-2.5 animate-in slide-in-from-bottom-2 duration-150">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 flex items-center gap-1.5">
                  <i className="bi bi-person-fill"></i>
                  Cliente
                  <span
                    className={`normal-case tracking-normal text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${
                      !isUnregisteredClient
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : 'bg-amber-50 text-amber-700 border-amber-200'
                    }`}
                  >
                    {!isUnregisteredClient ? 'Registrado' : 'Nuevo'}
                  </span>
                </p>
                <button
                  type="button"
                  style={{ minHeight: 0 }}
                  onClick={() => {
                    setActiveTab(null)
                    setShowClientInfoModal(true)
                  }}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-bold transition-colors cursor-pointer"
                >
                  <i className="bi bi-person-vcard"></i>
                  Ver ficha completa
                </button>
              </div>

              {linkSuccessNotice && (
                <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-2.5 py-2 text-[11px] font-bold text-emerald-800 flex items-center gap-1.5">
                  <i className="bi bi-check-circle-fill text-emerald-600 shrink-0"></i>
                  <span className="leading-snug">{linkSuccessNotice}</span>
                </div>
              )}

              {linkClientPanelMode ? (
                <LinkExistingClientPanel
                  newPhone={resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone || ''}
                  businessId={businessId}
                  conversationDocId={conversation.docId}
                  activeOrderId={activeOrder?.id}
                  excludeClientId={
                    linkClientPanelMode === 'merge_duplicate'
                      ? extractClientIdString(resolvedProfile?.clientId || conversation.fuddiClientId) || undefined
                      : undefined
                  }
                  mode={linkClientPanelMode}
                  onLinked={handleClientPhoneLinked}
                  onCancel={() => setLinkClientPanelMode(null)}
                />
              ) : isUnregisteredClient ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-600 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5">
                    <span className="font-medium truncate">
                      <i className="bi bi-whatsapp text-emerald-600 mr-1.5"></i>
                      {resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone || 'Sin número'}
                    </span>
                    <span className="text-[10px] font-semibold text-amber-600 shrink-0">Sin registrar en Fuddi</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newClientName}
                          onChange={(e) => setNewClientName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void handleSaveNewClient()
                        }
                      }}
                      placeholder="Nombre completo del cliente..."
                      className="flex-1 min-w-0 h-8 px-2.5 text-xs font-semibold text-gray-900 bg-white border border-amber-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-400/40"
                    />
                    <button
                      type="button"
                      style={{ minHeight: 0 }}
                      disabled={!newClientName.trim() || savingNewClient}
                      onClick={() => void handleSaveNewClient()}
                      className="h-8 px-3 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1 shrink-0 transition-colors cursor-pointer"
                    >
                      {savingNewClient ? (
                        <span className="w-3 h-3 border-2 border-white/40 border-t-white rounded-full animate-spin"></span>
                      ) : (
                        <i className="bi bi-person-plus-fill"></i>
                      )}
                      <span>Registrar</span>
                    </button>
                  </div>
                  {(resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone) && (
                    <button
                      type="button"
                      style={{ minHeight: 0 }}
                      onClick={() => setLinkClientPanelMode('link_new')}
                      className="w-full h-8 px-3 rounded-full border border-[#E8E1D3] bg-white hover:bg-[#F9F5E9] text-[#465945] text-[11px] font-bold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <i className="bi bi-link-45deg text-sm"></i>
                      <span>¿Ya es cliente? Vincular número</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="bg-white border border-slate-200 rounded-lg p-2.5 space-y-1.5">
                    {editingRegisteredName ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={registeredNameInput}
                          onChange={(e) => setRegisteredNameInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              void handleUpdateRegisteredClientName()
                            } else if (e.key === 'Escape') {
                              e.preventDefault()
                              setEditingRegisteredName(false)
                              setRegisteredNameInput('')
                            }
                          }}
                          placeholder="Nombre completo..."
                          autoFocus
                          className="flex-1 min-w-0 h-8 px-2.5 text-xs font-semibold text-gray-900 bg-white border border-blue-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-400/40"
                        />
                        <button
                          type="button"
                          style={{ minHeight: 0, minWidth: 0 }}
                          disabled={!registeredNameInput.trim() || savingRegisteredName}
                          onClick={() => void handleUpdateRegisteredClientName()}
                          className="w-8 h-8 min-h-0 min-w-0 p-0 shrink-0 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white inline-flex items-center justify-center cursor-pointer"
                          title="Guardar nombre"
                        >
                          {savingRegisteredName ? (
                            <span className="w-3 h-3 border-2 border-white/40 border-t-white rounded-full animate-spin"></span>
                          ) : (
                            <i className="bi bi-check2 text-sm"></i>
                          )}
                        </button>
                        <button
                          type="button"
                          style={{ minHeight: 0, minWidth: 0 }}
                          onClick={() => {
                            setEditingRegisteredName(false)
                            setRegisteredNameInput('')
                          }}
                          className="w-8 h-8 min-h-0 min-w-0 p-0 shrink-0 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-500 inline-flex items-center justify-center cursor-pointer"
                          title="Cancelar"
                        >
                          <i className="bi bi-x text-sm"></i>
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-black text-gray-900 tracking-tight truncate">
                          {displayName}
                        </span>
                        {extractClientIdString(resolvedProfile?.clientId || conversation.fuddiClientId) && (
                          <button
                            type="button"
                            style={{ minHeight: 0, minWidth: 0 }}
                            onClick={() => {
                              setRegisteredNameInput(displayName)
                              setEditingRegisteredName(true)
                            }}
                            title="Editar nombre del cliente"
                            className="w-6 h-6 min-h-0 min-w-0 p-0 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-600 inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                          >
                            <i className="bi bi-pencil text-[10px]"></i>
                          </button>
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 flex-wrap text-xs text-slate-600">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <i className="bi bi-telephone text-slate-400"></i>
                        {resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone || 'Sin número'}
                      </span>
                      {cleanPhone && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            style={{ minHeight: 0 }}
                            onClick={() => {
                              const raw = resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone || cleanPhone
                              navigator.clipboard?.writeText(raw).then(() => {
                                setCopiedClientPhoneInTab(true)
                                setTimeout(() => setCopiedClientPhoneInTab(false), 1500)
                              }).catch(() => {})
                            }}
                            className="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <i className={`bi ${copiedClientPhoneInTab ? 'bi-check2 text-emerald-600' : 'bi-copy'}`}></i>
                            <span>{copiedClientPhoneInTab ? 'Copiado' : 'Copiar'}</span>
                          </button>
                          <a
                            href={`tel:${resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone || cleanPhone}`}
                            className="px-2 py-0.5 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-bold inline-flex items-center gap-1"
                          >
                            <i className="bi bi-telephone-fill text-[9px]"></i>
                            <span>Llamar</span>
                          </a>
                        </div>
                      )}
                    </div>

                    {(resolvedProfile?.clientEmail || conversation.fuddiClientEmail) && (
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                        <i className="bi bi-envelope text-slate-400"></i>
                        <span className="truncate">{resolvedProfile?.clientEmail || conversation.fuddiClientEmail}</span>
                      </div>
                    )}
                    {(resolvedProfile?.clientNotes || conversation.fuddiClientNotes) && (
                      <div className="flex items-start gap-1.5 text-[11px] font-medium text-slate-600 pt-0.5">
                        <i className="bi bi-sticky text-amber-500 mt-0.5 shrink-0"></i>
                        <span className="leading-relaxed break-words">
                          {resolvedProfile?.clientNotes || conversation.fuddiClientNotes}
                        </span>
                      </div>
                    )}

                    {/* Teléfonos adicionales / principal distinto */}
                    {(() => {
                      const activeNum = (resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone || '').replace(/\D/g, '')
                      const primaryNum = (resolvedProfile?.primaryPhone || '').replace(/\D/g, '')
                      const extraList = (resolvedProfile?.additionalPhones || []).filter(Boolean)
                      const allUnique = Array.from(
                        new Set([
                          ...(resolvedProfile?.primaryPhone ? [resolvedProfile.primaryPhone] : []),
                          ...extraList,
                        ].filter(Boolean))
                      )
                      if (allUnique.length <= 1 && (!primaryNum || primaryNum === activeNum)) return null
                      return (
                        <div className="flex flex-wrap gap-1 pt-1 border-t border-slate-100">
                          {allUnique.map((num) => {
                            const isPrimary = Boolean(primaryNum && num.replace(/\D/g, '') === primaryNum)
                            const isChatNum = Boolean(activeNum && num.replace(/\D/g, '').endsWith(activeNum.slice(-9)))
                            return (
                              <span
                                key={num}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold tabular-nums ${
                                  isChatNum
                                    ? 'bg-[#465945] text-white'
                                    : 'bg-[#F9F5E9] text-[#6E655D] border border-[#E8E1D3]'
                                }`}
                              >
                                {num}
                                {isPrimary && <span className="opacity-80">· Principal</span>}
                              </span>
                            )
                          })}
                        </div>
                      )
                    })()}
                  </div>

                  <div className="grid grid-cols-3 gap-1.5 text-center">
                    <div className="bg-white border border-slate-200/80 rounded-lg py-1.5 px-2">
                      <p className="text-[9px] font-bold uppercase text-slate-400">Pedidos</p>
                      <p className="text-xs font-black text-gray-900">{sentOrderBubbles.length}</p>
                    </div>
                    <div className="bg-white border border-slate-200/80 rounded-lg py-1.5 px-2">
                      <p className="text-[9px] font-bold uppercase text-slate-400">Ubicaciones</p>
                      <p className="text-xs font-black text-gray-900">{savedLocations.length}</p>
                    </div>
                    <div className="bg-white border border-slate-200/80 rounded-lg py-1.5 px-2">
                      <p className="text-[9px] font-bold uppercase text-slate-400">Etiquetas</p>
                      <p className="text-xs font-black text-gray-900">{localLabels.length}</p>
                    </div>
                  </div>

                  <button
                    type="button"
                    style={{ minHeight: 0 }}
                    onClick={() => setLinkClientPanelMode('merge_duplicate')}
                    className="w-full h-8 px-3 rounded-full border border-[#E8E1D3] bg-white hover:bg-[#F9F5E9] text-[#465945] text-[11px] font-bold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <i className="bi bi-link-45deg text-sm"></i>
                    <span>¿Ya tenía otro registro? Vincular / fusionar</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {activeTab === 'products' && (
            <div className="bg-slate-50/80 border border-slate-200 rounded-xl p-2.5 flex flex-col gap-2 flex-1 min-h-0 animate-in slide-in-from-bottom-2 duration-150">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-blue-700 flex items-center gap-1.5">
                  <i className="bi bi-bag-fill"></i>
                  Productos
                </p>
                <div className="flex items-center gap-1.5">
                  {draftItems.length > 0 && (
                    <>
                      <span className="text-xs font-black text-gray-900">${draftSubtotal.toFixed(2)}</span>
                      <button
                        type="button"
                        style={{ minHeight: 0 }}
                        onClick={() => {
                          setDraftItems([])
                          setAppliedCatalogMsgKeys({})
                        }}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white hover:bg-rose-50 text-rose-600 border border-rose-200/80 text-[10px] font-bold transition-colors cursor-pointer"
                        title="Quitar todos los productos"
                      >
                        <i className="bi bi-x-circle"></i>
                        Limpiar
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    style={{ minHeight: 0, minWidth: 0 }}
                    onClick={() => {
                      if (showProductSearch || productSearch.trim()) {
                        setProductSearch('')
                        setShowProductSearch(false)
                      } else {
                        setShowProductSearch(true)
                        setTimeout(() => productSearchInputRef.current?.focus(), 30)
                      }
                    }}
                    title={showProductSearch || productSearch.trim() ? 'Ocultar búsqueda' : 'Buscar producto'}
                    aria-label="Buscar producto"
                    className={`w-7 h-7 min-h-0 min-w-0 p-0 rounded-full border inline-flex items-center justify-center text-xs transition-colors cursor-pointer ${
                      showProductSearch || productSearch.trim()
                        ? 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700'
                        : 'bg-white text-slate-500 border-slate-200 hover:bg-blue-50 hover:text-blue-600'
                    }`}
                  >
                    <i className={`bi ${showProductSearch || productSearch.trim() ? 'bi-x-lg text-[10px]' : 'bi-search text-[11px]'}`}></i>
                  </button>
                </div>
              </div>

              {draftItems.length > 0 && (
                <div className="space-y-1 max-h-28 shrink-0 overflow-y-auto">
                  {draftItems.map((item, idx) => (
                    <div
                      key={`${item.productId}-${item.variant || ''}`}
                      className="flex items-center justify-between gap-2 bg-emerald-50/80 border border-emerald-100 rounded-lg px-2 py-1 text-xs"
                    >
                      <span className="font-semibold text-gray-800 truncate flex-1">{item.name}</span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          style={{ minHeight: 0, minWidth: 0 }}
                          onClick={() => handleUpdateDraftItemQty(idx, -1)}
                          className="w-6 h-6 min-h-0 min-w-0 rounded bg-white border border-gray-200 text-gray-600 hover:bg-gray-100 flex items-center justify-center font-bold"
                        >
                          -
                        </button>
                        <span className="w-5 text-center font-bold text-gray-900">{item.quantity}</span>
                        <button
                          type="button"
                          style={{ minHeight: 0, minWidth: 0 }}
                          onClick={() => handleUpdateDraftItemQty(idx, 1)}
                          className="w-6 h-6 min-h-0 min-w-0 rounded bg-white border border-gray-200 text-gray-600 hover:bg-gray-100 flex items-center justify-center font-bold"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {(showProductSearch || productSearch.trim().length > 0) && (
                <div className="relative animate-in fade-in slide-in-from-top-1 duration-150">
                  <i className="bi bi-search text-[11px] text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"></i>
                  <input
                    ref={productSearchInputRef}
                    type="text"
                    value={productSearch}
                      onChange={(e) => setProductSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault()
                        setProductSearch('')
                        setShowProductSearch(false)
                      }
                    }}
                    placeholder="Buscar producto (o toca un mensaje arriba)..."
                    className="w-full pl-7 pr-7 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
                  />
                  {productSearch && (
                    <button
                      type="button"
                      style={{ minHeight: 0, minWidth: 0 }}
                      onClick={() => {
                        setProductSearch('')
                        productSearchInputRef.current?.focus()
                      }}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 inline-flex items-center justify-center cursor-pointer"
                      title="Limpiar búsqueda"
                    >
                      <i className="bi bi-x text-sm leading-none"></i>
                    </button>
                  )}
                </div>
              )}

              {filteredProducts.length > 0 ? (
                <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-gray-100 bg-white rounded-lg border border-gray-100 px-2">
                  {filteredProducts.map(prod => {
                    const isComboProd = prod.isCombo === true && Array.isArray(prod.variants) && prod.variants.length > 0
                    const hasVariants = !isComboProd && Array.isArray(prod.variants) && prod.variants.length > 0
                    const hasOptions = Array.isArray(prod.optionGroups) && prod.optionGroups.length > 0
                    const needsModal = isComboProd || hasVariants || hasOptions
                    if (needsModal) {
                      const minCombo = Math.max(1, prod.minComboItems || 1)
                      return (
                        <button
                          key={prod.id}
                          type="button"
                          style={{ minHeight: 0 }}
                          onClick={() => setComboModalProduct(prod)}
                          className="w-full py-2 text-left hover:bg-blue-50/60 rounded flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer"
                        >
                          <span className="flex items-center gap-1.5 min-w-0">
                            <span className="font-bold text-gray-800 truncate">{prod.name}</span>
                            {isComboProd ? (
                              <span className="shrink-0 text-[9px] font-bold px-1.5 py-0.5 rounded bg-violet-100 text-violet-700">
                                Combo (mín. {minCombo})
                              </span>
                            ) : hasVariants ? (
                              <span className="shrink-0 text-[9px] font-semibold px-1.5 py-0.5 rounded bg-blue-50 text-blue-700">
                                {prod.variants!.length} opc.
                              </span>
                            ) : (
                              <span className="shrink-0 text-[9px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                Personalizar
                              </span>
                            )}
                          </span>
                          <span className="shrink-0 font-bold text-blue-600">
                            {isComboProd ? 'Armar' : hasVariants ? 'Elegir' : `+ $${getManualOrderStorePrice(prod).toFixed(2)}`}
                          </span>
                        </button>
                      )
                    }
                    return (
                      <button
                        key={prod.id}
                        type="button"
                        style={{ minHeight: 0 }}
                        onClick={() => handleAddDraftProduct(prod)}
                        className="w-full py-2 text-left hover:bg-emerald-50/60 rounded flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer"
                      >
                        <span className="font-medium text-gray-800 truncate">{prod.name}</span>
                        <span className="shrink-0 font-bold text-emerald-700">
                          + ${getManualOrderStorePrice(prod).toFixed(2)}
                        </span>
                      </button>
                    )
                  })}
                </div>
              ) : (
                <p className="text-xs text-gray-400 text-center py-1">No se encontraron productos</p>
              )}
            </div>
          )}

          {activeTab === 'timing' && (
            <div className="bg-white border border-gray-200 rounded-xl p-3 space-y-3 animate-in slide-in-from-bottom-2 duration-150">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-gray-900">Programación</h3>
                {timingType && (
                  <button
                    type="button"
                    style={{ minHeight: 0 }}
                    onClick={() => {
                      setTimingType('')
                      setScheduledTime('')
                      setScheduledDate(getTodayDateString())
                    }}
                    className="text-xs text-red-500 hover:text-red-700 transition-colors font-medium cursor-pointer"
                    title="Quitar horario seleccionado"
                  >
                    Quitar selección
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  style={{ minHeight: 0 }}
                  onClick={() => setTimingType('immediate')}
                  className={`p-3 rounded-lg border-2 transition-all flex flex-col items-center space-y-1 cursor-pointer ${
                    timingType === 'immediate'
                      ? 'border-orange-500 bg-orange-50 text-orange-700'
                      : 'border-gray-300 hover:border-gray-400 text-gray-700 bg-white'
                  }`}
                >
                  <i className="bi bi-lightning-fill text-lg"></i>
                  <span className="text-xs font-medium">Inmediato</span>
                </button>
                <button
                  type="button"
                  style={{ minHeight: 0 }}
                  onClick={() => setTimingType('scheduled')}
                  className={`p-3 rounded-lg border-2 transition-all flex flex-col items-center space-y-1 cursor-pointer ${
                    timingType === 'scheduled'
                      ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                      : 'border-gray-300 hover:border-gray-400 text-gray-700 bg-white'
                  }`}
                >
                  <i className="bi bi-calendar-event text-lg"></i>
                  <span className="text-xs font-medium">Programado</span>
                </button>
              </div>
              {timingType === 'scheduled' && (() => {
                const tomorrow = new Date()
                tomorrow.setDate(tomorrow.getDate() + 1)
                const tomorrowStr = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`
                const isTomorrowSelected = scheduledDate === tomorrowStr
                return (
                  <div className="space-y-2">
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">Fecha</label>
                      <div className="flex gap-2">
                        <input
                          type="date"
                          value={scheduledDate}
                          onChange={(e) => setScheduledDate(e.target.value)}
                          className="flex-1 px-2.5 py-1.5 text-xs border border-gray-300 rounded focus:ring-1 focus:ring-blue-500 focus:border-blue-500 bg-white"
                        />
                        <button
                          type="button"
                          style={{ minHeight: 0 }}
                          onClick={() => setScheduledDate(tomorrowStr)}
                          className={`px-3 py-1.5 text-xs font-semibold rounded border transition-all cursor-pointer ${
                            isTomorrowSelected
                              ? 'bg-blue-600 border-blue-600 text-white hover:bg-blue-700'
                              : 'bg-gray-100 border-gray-300 text-gray-700 hover:bg-gray-200'
                          }`}
                        >
                          Mañana
                        </button>
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-600 mb-1">Hora</label>
                      <input
                        type="time"
                        value={scheduledTime}
                        onChange={(e) => setScheduledTime(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs border border-gray-300 rounded focus:ring-1 focus:ring-blue-500 focus:border-blue-500 bg-white"
                      />
                    </div>
                  </div>
                )
              })()}
            </div>
          )}

          {activeTab === 'delivery' && (
            <div className="bg-white border border-gray-200 rounded-xl p-3 space-y-3 animate-in slide-in-from-bottom-2 duration-150">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-gray-900">Tipo de entrega</h3>
                {(effectiveDeliveryType || primaryLocation || customLocationInput.trim() || customLocationReference.trim()) && (
                  <button
                    type="button"
                    style={{ minHeight: 0 }}
                    onClick={() => {
                      setDeliveryType('')
                      setSelectedLocationId(null)
                      setCustomLocationInput('')
                      setCustomLocationReference('')
                    }}
                    className="text-xs text-red-500 hover:text-red-700 transition-colors font-medium cursor-pointer"
                    title="Quitar entrega seleccionada"
                  >
                    Quitar selección
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  style={{ minHeight: 0 }}
                  onClick={() => setDeliveryType('pickup')}
                  className={`p-3 rounded-lg border-2 transition-all flex flex-col items-center space-y-1 cursor-pointer ${
                    effectiveDeliveryType === 'pickup'
                      ? 'border-blue-500 bg-blue-50 text-blue-700'
                      : 'border-gray-300 hover:border-gray-400 text-gray-700 bg-white'
                  }`}
                >
                  <i className="bi bi-shop text-lg"></i>
                  <span className="text-xs font-medium">Recoger en tienda</span>
                </button>
                <button
                  type="button"
                  style={{ minHeight: 0 }}
                  onClick={() => {
                    setDeliveryType('delivery')
                    if (!primaryLocation && !customLocationPreview) {
                      setOpenNewLocationFormInModal(savedLocations.length === 0)
                      setShowLocationsModal(true)
                    }
                  }}
                  className={`p-3 rounded-lg border-2 transition-all flex flex-col items-center space-y-1 cursor-pointer ${
                    effectiveDeliveryType === 'delivery'
                      ? 'border-blue-500 bg-blue-50 text-blue-700'
                      : 'border-gray-300 hover:border-gray-400 text-gray-700 bg-white'
                  }`}
                >
                  <Motorbike className="w-5 h-5" strokeWidth={2} />
                  <span className="text-xs font-medium">Delivery</span>
                </button>
              </div>

              {effectiveDeliveryType === 'pickup' ? (
                <p className="text-xs text-blue-700 font-medium bg-blue-50/70 rounded-lg px-3 py-2 flex items-center gap-1.5">
                  <i className="bi bi-shop"></i>
                  El cliente retirará el pedido en la tienda
                </p>
              ) : primaryLocation ? (
                <div
                  className="p-3 bg-green-50 border border-green-200 rounded-md cursor-pointer hover:bg-green-100 transition-colors"
                  onClick={() => {
                    setOpenNewLocationFormInModal(false)
                    setShowLocationsModal(true)
                  }}
                >
                  <div className="flex justify-between items-center mb-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-green-800 truncate">
                        {primaryLocation.referencia || primaryLocation.sector || 'Ubicación registrada'}
                      </p>
                      <p className="text-xs text-green-600">
                        {primaryLocation.sector ? `${primaryLocation.sector} · ` : ''}
                        Tarifa: $
                        {!primaryLocation.latlong ||
                        primaryLocation.tarifa === '1' ||
                        primaryLocation.tarifa === '1.0' ||
                        primaryLocation.tarifa === '1.00' ||
                        !primaryLocation.tarifa
                          ? '1.25'
                          : parseFloat(primaryLocation.tarifa).toFixed(2)}
                      </p>
                    </div>
                    <div className="text-green-600 shrink-0 ml-2">
                      <i className="bi bi-chevron-down"></i>
                    </div>
                  </div>
                  {primaryLocation.latlong && !primaryLocation.latlong.startsWith('pluscode:') && (
                    <div className="w-full h-[76px] bg-gray-200 rounded-md overflow-hidden relative">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`https://maps.googleapis.com/maps/api/staticmap?center=${primaryLocation.latlong}&zoom=14&size=512x152&scale=2&maptype=roadmap&markers=color:red%7C${primaryLocation.latlong}&key=${GOOGLE_MAPS_API_KEY}`}
                        alt="Ubicación en mapa"
                        className="w-full h-full object-cover"
                        loading="lazy"
                        decoding="async"
                      />
                    </div>
                  )}
                </div>
              ) : customLocationPreview ? (
                <div className="space-y-2">
                  <div className="bg-white border border-slate-200/90 rounded-xl overflow-hidden shadow-2xs flex items-stretch">
                    <a
                      href={customLocationPreview.mapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="relative w-28 sm:w-32 shrink-0 bg-slate-100 overflow-hidden group block"
                      title="Abrir ubicación en Google Maps"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={customLocationPreview.staticMapUrl}
                        alt={resolvedCustomLocation?.zoneName || 'Ubicación seleccionada'}
                        className="w-full h-full object-cover min-h-[78px] group-hover:scale-105 transition-transform duration-200"
                      />
                    </a>
                    <div className="flex-1 min-w-0 p-2.5 flex flex-col justify-between gap-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                            Nueva ubicación
                          </p>
                          <p className="text-xs font-black text-slate-900 truncate flex items-center gap-1 mt-0.5">
                            <i className="bi bi-geo-alt-fill text-rose-500 shrink-0"></i>
                            <span className="truncate">
                              {resolvedCustomLocation?.zoneName ||
                                (businessId ? 'Buscando sector...' : customLocationPreview.label)}
                            </span>
                          </p>
                        </div>
                        <button
                          type="button"
                          style={{ minHeight: 0, minWidth: 0 }}
                          onClick={() => {
                            setCustomLocationInput('')
                            setCustomLocationReference('')
                            setSelectedLocationId(null)
                          }}
                          title="Cambiar ubicación"
                          className="shrink-0 w-6 h-6 rounded-full bg-slate-100 hover:bg-rose-50 text-slate-500 hover:text-rose-600 inline-flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <i className="bi bi-x text-sm"></i>
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        {resolvedCustomLocation ? (
                          resolvedCustomLocation.isOutOfCoverage ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200/80 text-[10px] font-bold">
                              {resolvedCustomLocation.isInactiveZone ? 'Sin envío' : 'Sin cobertura'}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600">
                              {resolvedCustomLocation.fee <= 0
                                ? 'Envío gratis'
                                : `Envío $${resolvedCustomLocation.fee.toFixed(2)}`}
                            </span>
                          )
                        ) : businessId ? (
                          <span className="text-[10px] text-slate-400 font-medium">
                            Calculando envío...
                          </span>
                        ) : null}
                        <a
                          href={customLocationPreview.mapsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[10px] font-bold text-blue-600 hover:text-blue-700 inline-flex items-center gap-1"
                        >
                          <span>Ver mapa</span>
                          <i className="bi bi-box-arrow-up-right text-[9px]"></i>
                        </a>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      ref={customLocationReferenceInputRef}
                      type="text"
                      value={customLocationReference}
                          onChange={(e) => setCustomLocationReference(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && customLocationReference.trim()) {
                          e.preventDefault()
                          void handleSaveCustomLocation()
                        }
                      }}
                      placeholder="Referencias (ej: casa esquinera, portón negro, frente al parque...)"
                      className="flex-1 min-w-0 px-3 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                    />
                    <button
                      type="button"
                      style={{ minHeight: 0 }}
                      disabled={!customLocationReference.trim() || savingCustomLocation}
                      onClick={() => void handleSaveCustomLocation()}
                      className="shrink-0 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1 transition-colors cursor-pointer"
                      title="Guardar ubicación en el perfil del cliente"
                    >
                      {savingCustomLocation ? (
                        <span className="w-3 h-3 border-2 border-white/40 border-t-white rounded-full animate-spin"></span>
                      ) : (
                        <i className="bi bi-bookmark-check-fill text-xs"></i>
                      )}
                      <span>Guardar</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {savedLocations.length > 0 && (
                    <div className="space-y-1">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        Ubicaciones guardadas del cliente
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {savedLocations.map((loc) => (
                          <button
                            key={loc.id}
                            type="button"
                            style={{ minHeight: 0 }}
                            onClick={() => {
                              setSelectedLocationId(loc.id)
                              setCustomLocationInput('')
                              setCustomLocationReference('')
                              setDeliveryType('delivery')
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 text-xs font-semibold text-slate-700 hover:text-emerald-800 transition-colors cursor-pointer"
                          >
                            <i className="bi bi-geo-alt-fill text-emerald-600 text-[11px]"></i>
                            <span className="truncate max-w-[200px]">
                              {loc.referencia || loc.sector || 'Ubicación guardada'}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <button
                    type="button"
                    style={{ minHeight: 0 }}
                    onClick={() => {
                      setDeliveryType('delivery')
                      setOpenNewLocationFormInModal(savedLocations.length === 0)
                      setShowLocationsModal(true)
                    }}
                    className="w-full p-3 rounded-lg border-2 border-gray-300 hover:border-gray-400 transition-all flex items-center justify-center space-x-2 text-gray-700 bg-white cursor-pointer"
                  >
                    <i className="bi bi-geo-alt"></i>
                    <span className="text-sm font-medium">
                      {savedLocations.length > 0 ? 'Seleccionar o crear ubicación' : 'Seleccionar ubicación'}
                    </span>
                  </button>
                </div>
              )}

              {/* Segundo contacto: Recibe otra persona / Regalo para */}
              <div className="pt-2 border-t border-slate-200/80 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    style={{ minHeight: 0 }}
                    onClick={() => {
                      if (recipientType) {
                        setRecipientType('')
                        setRecipientName('')
                        setRecipientPhone('')
                      } else {
                        setRecipientType('receiver')
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 text-[11px] font-bold transition-colors cursor-pointer ${
                      recipientType ? 'text-violet-700' : 'text-slate-600 hover:text-violet-700'
                    }`}
                  >
                    <i className={`bi ${recipientType === 'gift' ? 'bi-gift-fill text-pink-600' : recipientType === 'receiver' ? 'bi-person-check-fill text-violet-600' : 'bi-person-plus'}`}></i>
                    <span>
                      {recipientType ? 'Segundo contacto activo' : '+ Agregar quien recibe o regalo'}
                    </span>
                  </button>
                  {recipientType && (
                    <button
                      type="button"
                      style={{ minHeight: 0 }}
                      onClick={() => {
                        setRecipientType('')
                        setRecipientName('')
                        setRecipientPhone('')
                      }}
                      className="text-[10px] font-bold text-rose-600 hover:text-rose-700 cursor-pointer"
                    >
                      Quitar
                    </button>
                  )}
                </div>

                {recipientType && (
                  <div className="bg-white border border-violet-200/80 rounded-lg p-2 space-y-2">
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        style={{ minHeight: 0 }}
                        onClick={() => setRecipientType('receiver')}
                        className={`py-1.5 px-2 rounded-md border text-[11px] font-bold inline-flex items-center justify-center gap-1 transition-all cursor-pointer ${
                          recipientType === 'receiver'
                            ? 'bg-violet-50 border-violet-400 text-violet-800'
                            : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                        }`}
                      >
                        <i className="bi bi-person-check-fill"></i>
                        <span>Recibe:</span>
                      </button>
                      <button
                        type="button"
                        style={{ minHeight: 0 }}
                        onClick={() => setRecipientType('gift')}
                        className={`py-1.5 px-2 rounded-md border text-[11px] font-bold inline-flex items-center justify-center gap-1 transition-all cursor-pointer ${
                          recipientType === 'gift'
                            ? 'bg-pink-50 border-pink-400 text-pink-800'
                            : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                        }`}
                      >
                        <i className="bi bi-gift-fill"></i>
                        <span>Regalo para:</span>
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      <input
                        type="text"
                        value={recipientName}
                        onChange={(e) => setRecipientName(e.target.value)}
                        placeholder={recipientType === 'gift' ? 'Nombre de quien recibe el regalo' : 'Nombre de quien recibe'}
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-violet-500/30"
                      />
                      <input
                        type="tel"
                        value={recipientPhone}
                        onChange={(e) => setRecipientPhone(e.target.value)}
                        placeholder="Número (ej: 0991234567)"
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-violet-500/30"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'payment' && (
            <div className="bg-white border border-gray-200 rounded-xl p-3 space-y-3 animate-in slide-in-from-bottom-2 duration-150">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-gray-900">Método de pago</h3>
                {paymentMethod && (
                  <button
                    type="button"
                    style={{ minHeight: 0 }}
                    onClick={() => {
                      setPaymentMethod('')
                      setPaymentStatus('')
                      setCashAmountInput('')
                      setTransferAmountInput('')
                    }}
                    className="text-xs text-red-500 hover:text-red-700 transition-colors font-medium cursor-pointer"
                    title="Quitar método de pago"
                  >
                    Quitar selección
                  </button>
                )}
              </div>
              <div className="grid grid-cols-3 gap-2">
                {[
                  {
                    key: 'cash' as const,
                    label: 'Efectivo',
                    icon: 'bi-cash',
                    activeClass: 'border-green-500 bg-green-50 text-green-700',
                  },
                  {
                    key: 'transfer' as const,
                    label: 'Transferencia',
                    icon: 'bi-bank',
                    activeClass: 'border-blue-500 bg-blue-50 text-blue-700',
                  },
                  {
                    key: 'mixed' as const,
                    label: 'Mixto',
                    icon: 'bi-cash-coin',
                    activeClass: 'border-purple-500 bg-purple-50 text-purple-700',
                  },
                ].map(opt => {
                  const isSelected = paymentMethod === opt.key
                  const effectiveStatus = paymentStatus || (opt.key === 'cash' ? 'paid' : 'validating')
                  const statusLabel =
                    effectiveStatus === 'paid'
                      ? 'Pagado'
                      : effectiveStatus === 'pre_validated'
                        ? 'Pre validado'
                        : effectiveStatus === 'rejected'
                          ? 'Rechazado'
                          : 'Validando'
                  return (
                    <div
                      key={opt.key}
                      role="button"
                      onClick={() => {
                        if (opt.key === 'mixed') {
                          setPaymentMethod('mixed')
                          if (!cashAmountInput && !transferAmountInput && draftSubtotal > 0) {
                            const half = (draftSubtotal / 2).toFixed(2)
                            setCashAmountInput(half)
                            setTransferAmountInput(half)
                          }
                        } else if (paymentMethod === opt.key) {
                          const statuses: ('paid' | 'pre_validated' | 'validating' | 'rejected')[] = [
                            'paid',
                            'pre_validated',
                            'validating',
                            'rejected',
                          ]
                          const normalized =
                            paymentStatus === 'pending' || !paymentStatus ? 'validating' : paymentStatus
                          const nextStatus =
                            statuses[(statuses.indexOf(normalized) + 1) % statuses.length]
                          setPaymentStatus(nextStatus)
                        } else {
                          setPaymentMethod(opt.key)
                          setPaymentStatus(opt.key === 'cash' ? 'paid' : 'validating')
                          setCashAmountInput('')
                          setTransferAmountInput('')
                        }
                      }}
                      className={`p-3 rounded-lg border-2 transition-all flex flex-col items-center space-y-1 cursor-pointer ${
                        isSelected
                          ? opt.activeClass
                          : 'border-gray-300 hover:border-gray-400 text-gray-700 bg-white'
                      }`}
                    >
                      <i className={`bi ${opt.icon} text-lg`}></i>
                      <span className="text-xs font-medium">{opt.label}</span>
                      {isSelected && opt.key !== 'mixed' && (
                        <span className="text-[10px] font-bold uppercase mt-0.5">{statusLabel}</span>
                      )}
                    </div>
                  )
                })}
              </div>
              {paymentMethod === 'mixed' && (
                <div className="grid grid-cols-2 gap-2 pt-0.5">
                  <div>
                    <label className="block text-[10px] font-bold text-gray-500 uppercase mb-1">Efectivo ($)</label>
                    <input
                      ref={cashAmountInputRef}
                      type="number"
                      min="0"
                      step="0.01"
                      value={cashAmountInput}
                          onChange={(e) => setCashAmountInput(e.target.value)}
                      placeholder="0.00"
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-gray-500 uppercase mb-1">Transferencia ($)</label>
                    <input
                      ref={transferAmountInputRef}
                      type="number"
                      min="0"
                      step="0.01"
                      value={transferAmountInput}
                          onChange={(e) => setTransferAmountInput(e.target.value)}
                      placeholder="0.00"
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                    />
                  </div>
                </div>
              )}

              {/* Estado del pago */}
              {paymentMethod && (() => {
                const effectivePayStatus =
                  paymentStatus ||
                  (conversation.receiptAttachment?.imageUrl
                    ? (conversation.receiptAttachment.validation?.status || 'validating')
                    : 'pending')
                const statusOptions: Array<{
                  key: 'pending' | 'validating' | 'pre_validated' | 'paid' | 'rejected'
                  label: string
                  activeClass: string
                }> = [
                  { key: 'pending', label: 'Pendiente', activeClass: 'bg-slate-800 text-white border-slate-800' },
                  { key: 'validating', label: 'Validando', activeClass: 'bg-amber-100 text-amber-800 border-amber-300' },
                  { key: 'pre_validated', label: 'Pre validado', activeClass: 'bg-violet-100 text-violet-800 border-violet-300' },
                  { key: 'paid', label: 'Pagado', activeClass: 'bg-emerald-600 text-white border-emerald-600' },
                  { key: 'rejected', label: 'Rechazado', activeClass: 'bg-rose-100 text-rose-800 border-rose-300' },
                ]
                return (
                  <div className="pt-1 border-t border-slate-200/70 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                        Estado del pago
                      </span>
                      {conversation.receiptAttachment?.validation?.validatedByAi && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-violet-700 bg-violet-50 border border-violet-200 px-1.5 py-0.5 rounded-full">
                          <i className="bi bi-stars text-[9px]"></i>
                          Revisado por IA
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {statusOptions.map((st) => {
                        const isSelected = effectivePayStatus === st.key
                        return (
                          <button
                            key={st.key}
                            type="button"
                            style={{ minHeight: 0 }}
                            onClick={() => setPaymentStatus(st.key)}
                            className={`px-2 py-1 rounded-lg border text-[10px] font-bold transition-all cursor-pointer ${
                              isSelected
                                ? st.activeClass
                                : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                            }`}
                          >
                            {st.label}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )
              })()}

              {/* Visualización de comprobante(s) adjunto(s) */}
              {(() => {
                const att = conversation.receiptAttachment
                const receiptsList =
                  att?.receipts && att.receipts.length > 0
                    ? att.receipts
                    : att?.imageUrl
                      ? [
                          {
                            imageUrl: att.imageUrl,
                            amount: att.validation?.amount ?? null,
                            bankName: att.validation?.bankName ?? null,
                            referenceNumber: att.validation?.referenceNumber ?? null,
                            status: att.validation?.status || ('validating' as const),
                            validatedAtMillis: att.receivedAtMillis || Date.now(),
                          },
                        ]
                      : []

                if (receiptsList.length === 0) {
                  if (paymentMethod === 'transfer' || paymentMethod === 'mixed') {
                    return (
                      <div className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-white border border-dashed border-slate-300 text-[11px] text-slate-500">
                        <i className="bi bi-receipt text-slate-400"></i>
                        <span>Sin comprobante adjunto aún · Se vinculará automáticamente cuando el cliente lo envíe.</span>
                      </div>
                    )
                  }
                  return null
                }

                const totalTransf =
                  typeof att?.totalTransferred === 'number' && att.totalTransferred > 0
                    ? att.totalTransferred
                    : receiptsList
                        .filter((r) => r.status !== 'rejected' && typeof r.amount === 'number')
                        .reduce((s, r) => s + Number(r.amount || 0), 0)

                return (
                  <div className="pt-1 border-t border-slate-200/70 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500 flex items-center gap-1">
                        <i className="bi bi-paperclip"></i>
                        Comprobante{receiptsList.length > 1 ? `s (${receiptsList.length})` : ' adjunto'}
                      </span>
                      {totalTransf > 0 && (
                        <span className="text-[11px] font-black text-emerald-700">
                          Total transf.: ${totalTransf.toFixed(2)}
                        </span>
                      )}
                    </div>
                    <div className="space-y-1.5 max-h-36 overflow-y-auto">
                      {receiptsList.map((rec, idx) => (
                        <button
                          key={`${rec.imageUrl}-${idx}`}
                          type="button"
                          onClick={() =>
                            setPreviewImageModal({
                              url: rec.imageUrl,
                              caption: [
                                rec.amount != null ? `$${rec.amount.toFixed(2)}` : null,
                                rec.bankName || null,
                                rec.referenceNumber ? `Ref. ${rec.referenceNumber}` : null,
                              ]
                                .filter(Boolean)
                                .join(' · ') || 'Comprobante de transferencia',
                            })
                          }
                          className="w-full flex items-center gap-2.5 p-1.5 rounded-lg bg-white border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/30 transition-all text-left cursor-pointer"
                        >
                          <img
                            src={rec.imageUrl}
                            alt={`Comprobante ${idx + 1}`}
                            className="w-11 h-11 rounded-md object-cover border border-slate-200 shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-xs font-black text-gray-900">
                                {rec.amount != null ? `$${rec.amount.toFixed(2)}` : 'Comprobante'}
                              </span>
                              <span
                                className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${
                                  rec.status === 'pre_validated'
                                    ? 'bg-violet-100 text-violet-800'
                                    : rec.status === 'rejected'
                                      ? 'bg-rose-100 text-rose-800'
                                      : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {rec.status === 'pre_validated'
                                  ? 'Pre validado'
                                  : rec.status === 'rejected'
                                    ? 'Rechazado'
                                    : 'Validando'}
                              </span>
                            </div>
                            <p className="text-[10px] text-gray-500 truncate mt-0.5">
                              {[rec.bankName, rec.referenceNumber ? `Ref. ${rec.referenceNumber}` : null]
                                .filter(Boolean)
                                .join(' · ') || 'Toca para ampliar el comprobante'}
                            </p>
                          </div>
                          <i className="bi bi-arrows-fullscreen text-xs text-slate-400 pr-1"></i>
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })()}
            </div>
          )}
            </div>
          </div>
        )}

        <div className="max-w-3xl mx-auto px-3 sm:px-6 py-2.5 space-y-2.5">
          {/* Barra compacta de pasos de preorden (arriba de la barra de mensajes) */}
          {businessId !== 'fuddi_admin' && (
          <div className="flex items-center justify-end gap-1.5">
            {showPreorderIndicators && (
              <>
                <button
                  type="button"
                  style={{ minHeight: 0, minWidth: 0 }}
                  onClick={() => setActiveTab(prev => (prev === 'client' ? null : 'client'))}
                  title={
                    !isUnregisteredClient
                      ? `Cliente registrado: ${displayName}`
                      : 'Cliente no registrado · Clic para registrar'
                  }
                  className={`w-7 h-7 min-h-0 min-w-0 p-0 shrink-0 rounded-full inline-flex items-center justify-center text-xs leading-none transition-all cursor-pointer ${
                    !isUnregisteredClient
                      ? 'bg-emerald-100 text-emerald-600'
                      : 'bg-gray-100 text-gray-400 hover:bg-gray-200/80'
                  } ${activeTab === 'client' ? 'ring-2 ring-blue-500/80 ring-offset-1' : 'hover:ring-2 hover:ring-gray-300'}`}
                >
                  <i className="bi bi-person-fill"></i>
                </button>
                {stepIndicators.map(step => {
                  const isActive = activeTab === step.key
                  return (
                    <button
                      key={step.key}
                      type="button"
                      style={{ minHeight: 0, minWidth: 0 }}
                      onClick={() => setActiveTab(prev => (prev === step.key ? null : step.key))}
                      title={step.title}
                      className={`w-7 h-7 min-h-0 min-w-0 p-0 shrink-0 rounded-full inline-flex items-center justify-center text-xs leading-none transition-all cursor-pointer ${
                        step.completed
                          ? step.completedClass
                          : 'bg-gray-100 text-gray-400 hover:bg-gray-200/80'
                      } ${isActive ? 'ring-2 ring-blue-500/80 ring-offset-1' : 'hover:ring-2 hover:ring-gray-300'}`}
                    >
                      {step.icon}
                    </button>
                  )
                })}
              </>
            )}
            {headerActiveOrders.length > 0 && (() => {
              const latestActiveOrder = headerActiveOrders[headerActiveOrders.length - 1]
              const statusLabel = getOrderStatusLabel(latestActiveOrder?.status)
              const extraCount = headerActiveOrders.length > 1 ? ` +${headerActiveOrders.length - 1}` : ''
              return (
                <button
                  type="button"
                  style={{ minHeight: 0, minWidth: 0 }}
                  onClick={() => {
                    if (activeTab) setActiveTab(null)
                    setShowPreorderIndicators((visible) => !visible)
                    if (!latestActiveOrder?.id) return
                    const targetOrderId = String(latestActiveOrder.id)
                    setExpandOrderCardTrigger((prev) => ({
                      orderId: targetOrderId,
                      count: (prev?.count || 0) + 1,
                    }))
                    setTimeout(() => {
                      const el = document.getElementById(`wa-order-card-${targetOrderId}`)
                      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                    }, 30)
                  }}
                  title={showPreorderIndicators ? `Pedido: ${statusLabel} · Contraer opciones` : `Pedido: ${statusLabel} · Mostrar opciones`}
                  aria-label={`Estado del pedido: ${statusLabel}`}
                  className="h-7 min-h-0 px-2.5 shrink-0 rounded-full inline-flex items-center gap-1 text-[11px] font-bold leading-none transition-all cursor-pointer bg-blue-50 border border-blue-200 text-blue-700 hover:bg-blue-100 hover:ring-2 hover:ring-blue-300"
                >
                  <span>{statusLabel}{extraCount}</span>
                  <i className={`bi ${showPreorderIndicators ? 'bi-chevron-right' : 'bi-chevron-left'} text-[9px] text-blue-500`}></i>
                </button>
              )
            })()}
          </div>
          )}

          {/* Mensaje citado seleccionado para responder */}
          {replyingToMessage && (
            <div className="mb-2 flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/90 px-2.5 py-1.5 text-xs animate-in fade-in slide-in-from-bottom-1 duration-150">
              <div
                className={`min-w-0 flex-1 border-l-[3px] pl-2 ${
                  replyingToMessage.fromMe ? 'border-l-[#465945]' : 'border-l-[#C11640]'
                }`}
              >
                <div className="flex items-center gap-1 text-[11px] font-bold leading-tight">
                  <i
                    className={`bi bi-reply-fill text-[11px] ${
                      replyingToMessage.fromMe ? 'text-[#465945]' : 'text-[#C11640]'
                    }`}
                  ></i>
                  <span
                    className={`truncate ${
                      replyingToMessage.fromMe ? 'text-[#465945]' : 'text-[#C11640]'
                    }`}
                  >
                    {replyingToMessage.fromMe ? 'Respondiendo a ti' : `Respondiendo a ${displayName}`}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 line-clamp-2 leading-snug break-words mt-0.5">
                  {replyingToMessage.text}
                </p>
              </div>
              <button
                type="button"
                style={{ minHeight: 0, minWidth: 0 }}
                onClick={() => setReplyingToMessage(null)}
                className="w-6 h-6 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                title="Cancelar respuesta"
                aria-label="Cancelar respuesta"
              >
                <i className="bi bi-x-lg text-[10px]"></i>
              </button>
            </div>
          )}

          {/* Vista previa de enlace en vivo al escribir una URL (igual que WhatsApp) */}
          {draftMediaAttachment && (
            <div className="mb-2 flex items-center gap-2.5 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1.5 text-xs">
              <img
                src={draftMediaAttachment.url}
                alt={draftMediaAttachment.label || 'Imagen adjunta'}
                className="h-10 w-10 rounded object-cover border border-gray-200 shrink-0"
              />
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-gray-800 truncate">
                  {draftMediaAttachment.label || 'Imagen adjunta'}
                </p>
                <p className="text-[11px] text-gray-500">Se enviará como archivo de imagen</p>
              </div>
              <button
                type="button"
                onClick={() => setDraftMediaAttachment(null)}
                className="p-1 text-gray-400 hover:text-gray-700 rounded"
                title="Quitar imagen adjunta"
              >
                <i className="bi bi-x-lg text-xs"></i>
              </button>
            </div>
          )}
          {(loadingLinkPreview || draftLinkPreview) && (
            <div className="flex items-stretch gap-2.5 bg-slate-50 border border-slate-200 rounded-xl overflow-hidden animate-in fade-in slide-in-from-bottom-1 duration-150">
              {loadingLinkPreview && !draftLinkPreview ? (
                <div className="flex items-center gap-2 px-3 py-2 text-xs text-slate-500">
                  <span className="w-3.5 h-3.5 border-2 border-slate-300 border-t-green-600 rounded-full animate-spin shrink-0"></span>
                  <span>Cargando vista previa del enlace...</span>
                </div>
              ) : draftLinkPreview ? (
                <>
                  {draftLinkPreview.image && (
                    <div className="w-16 sm:w-20 shrink-0 bg-slate-200 overflow-hidden">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={draftLinkPreview.image}
                        alt={draftLinkPreview.title}
                        className="w-full h-full object-cover"
                      />
                    </div>
                  )}
                  <div className="min-w-0 flex-1 py-2 pl-1 pr-1 space-y-0.5">
                    <p className="text-xs font-bold text-slate-900 line-clamp-1 leading-tight">
                      {draftLinkPreview.title}
                    </p>
                    {draftLinkPreview.description && (
                      <p className="text-[11px] text-slate-600 line-clamp-2 leading-snug">
                        {draftLinkPreview.description}
                      </p>
                    )}
                    <p className="text-[10px] text-slate-400 truncate">
                      {draftLinkPreview.siteName}
                    </p>
                  </div>
                  <button
                    type="button"
                    style={{ minHeight: 0, minWidth: 0 }}
                    onClick={() => {
                      setDismissedPreviewUrl(draftLinkPreview.matchedText)
                      setDraftLinkPreview(null)
                    }}
                    title="Quitar vista previa"
                    className="self-start m-1.5 w-6 h-6 rounded-full hover:bg-slate-200/80 text-slate-500 inline-flex items-center justify-center shrink-0 cursor-pointer"
                  >
                    <i className="bi bi-x text-sm"></i>
                  </button>
                </>
              ) : null}
            </div>
          )}

          {/* Direct Reply Input Bar (envía por medio de la notificación activa en el teléfono Android) */}
          <div className="relative flex items-center gap-2">
            {/* Popover flotante de respuestas rápidas al escribir "/" */}
            {isQuickReplyMenuOpen && (
              <div className="absolute left-0 right-0 bottom-full mb-2.5 bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden z-[70] animate-in fade-in slide-in-from-bottom-2 duration-150">
                <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-100 bg-slate-50/80">
                  <span className="text-[11px] font-bold text-slate-700 inline-flex items-center gap-1.5">
                    <i className="bi bi-lightning-charge-fill text-amber-500"></i>
                    Respuestas rápidas
                    {slashMatch?.query ? (
                      <span className="text-slate-400 font-medium">/{slashMatch.query}</span>
                    ) : null}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      style={{ minHeight: 0 }}
                      onClick={() => {
                        setShowNewQuickReplyForm((prev) => {
                          const next = !prev
                          if (next) {
                            setEditingQuickReplyId(null)
                            setNewQuickShortcut(slashMatch?.query || '')
                            setNewQuickMessage('')
                          } else {
                            setEditingQuickReplyId(null)
                          }
                          return next
                        })
                      }}
                      className="text-[11px] font-bold text-emerald-700 hover:text-emerald-800 px-2 py-0.5 rounded-md bg-emerald-50 hover:bg-emerald-100 transition-colors cursor-pointer"
                    >
                      {showNewQuickReplyForm ? 'Ver lista' : '+ Nueva'}
                    </button>
                    <button
                      type="button"
                      style={{ minHeight: 0, minWidth: 0 }}
                      onClick={() => setQuickReplyDismissed(true)}
                      className="w-6 h-6 rounded-full hover:bg-slate-200/80 text-slate-400 inline-flex items-center justify-center cursor-pointer"
                      title="Cerrar"
                    >
                      <i className="bi bi-x text-sm"></i>
                    </button>
                  </div>
                </div>

                {showNewQuickReplyForm ? (
                  <div className="p-3 space-y-2 bg-white">
                    {!editingQuickReplyId && (quickReplyTemplates.pickupMessage || quickReplyTemplates.storePhotoUrl || quickReplyTemplates.transferMessage) && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Plantilla:</span>
                        {(quickReplyTemplates.pickupMessage || quickReplyTemplates.storePhotoUrl) && (
                          <button
                            type="button"
                            style={{ minHeight: 0 }}
                            onClick={() => {
                              setNewQuickShortcut('retiro')
                              setNewQuickMessage(quickReplyTemplates.pickupMessage || '📍 *Dirección de retiro:*')
                              setNewQuickMediaUrl(quickReplyTemplates.storePhotoUrl || '')
                            }}
                            className="h-6 px-2 text-[11px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md cursor-pointer inline-flex items-center gap-1"
                          >
                            <i className="bi bi-geo-alt-fill text-[10px]"></i>
                            Dirección con foto
                          </button>
                        )}
                        {quickReplyTemplates.transferMessage && (
                          <button
                            type="button"
                            style={{ minHeight: 0 }}
                            onClick={() => {
                              setNewQuickShortcut('transferencia')
                              setNewQuickMessage(quickReplyTemplates.transferMessage)
                              setNewQuickMediaUrl('')
                            }}
                            className="h-6 px-2 text-[11px] font-semibold text-sky-700 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-md cursor-pointer inline-flex items-center gap-1"
                          >
                            <i className="bi bi-bank text-[10px]"></i>
                            Datos para transferencias
                          </button>
                        )}
                      </div>
                    )}
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold text-slate-400">/</span>
                      <input
                        type="text"
                        value={newQuickShortcut}
                        onChange={(e) => setNewQuickShortcut(e.target.value)}
                        placeholder="atajo (ej. horario)"
                        className="flex-1 min-w-0 h-8 px-2.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                      />
                    </div>
                    <textarea
                      rows={3}
                      value={newQuickMessage}
                      onChange={(e) => setNewQuickMessage(e.target.value)}
                      placeholder="Texto de la respuesta rápida..."
                      className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30 resize-none"
                    />
                    {newQuickMediaUrl && (
                      <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs">
                        <img
                          src={newQuickMediaUrl}
                          alt="Foto de referencia"
                          className="h-8 w-8 rounded object-cover border border-slate-200 shrink-0"
                        />
                        <span className="flex-1 truncate text-[11px] font-medium text-slate-600">
                          Foto de referencia adjunta
                        </span>
                        <button
                          type="button"
                          style={{ minHeight: 0 }}
                          onClick={() => setNewQuickMediaUrl('')}
                          className="p-0.5 text-slate-400 hover:text-slate-700"
                          title="Quitar foto"
                        >
                          <i className="bi bi-x text-sm"></i>
                        </button>
                      </div>
                    )}
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        style={{ minHeight: 0 }}
                        onClick={() => {
                          setEditingQuickReplyId(null)
                          setNewQuickMediaUrl('')
                          setShowNewQuickReplyForm(false)
                        }}
                        className="h-7 px-2.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        style={{ minHeight: 0 }}
                        disabled={!newQuickShortcut.trim() || !newQuickMessage.trim() || savingQuickReply}
                        onClick={() => void handleSaveQuickReply()}
                        className="h-7 px-3 text-[11px] font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 rounded-lg cursor-pointer"
                      >
                        {savingQuickReply ? 'Guardando...' : editingQuickReplyId ? 'Actualizar' : 'Guardar'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 p-1">
                    {filteredQuickReplies.length === 0 ? (
                      <div className="py-4 px-3 text-center space-y-1.5">
                        <p className="text-xs text-slate-400">
                          Sin respuestas para <span className="font-bold text-slate-600">/{slashMatch?.query}</span>
                        </p>
                        <button
                          type="button"
                          style={{ minHeight: 0 }}
                          onClick={() => {
                            setNewQuickShortcut(slashMatch?.query || '')
                            setShowNewQuickReplyForm(true)
                          }}
                          className="text-xs font-bold text-emerald-700 hover:underline cursor-pointer"
                        >
                          Crear respuesta /{slashMatch?.query || 'nueva'}
                        </button>
                      </div>
                    ) : (
                      filteredQuickReplies.map((item, idx) => {
                        const isSelected = idx === quickReplySelectedIdx
                        return (
                          <div
                            key={item.id}
                            className={`flex items-start gap-2 rounded-lg transition-colors ${
                              isSelected ? 'bg-emerald-50/90' : 'hover:bg-slate-50'
                            }`}
                          >
                            <button
                              type="button"
                              style={{ minHeight: 0 }}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => applyQuickReply(item.message, item.mediaUrl)}
                              className="flex-1 min-w-0 text-left px-2.5 py-2 cursor-pointer flex items-start gap-2.5"
                            >
                              {item.mediaUrl && (
                                <img
                                  src={item.mediaUrl}
                                  alt={`/${item.shortcut}`}
                                  className="w-9 h-9 rounded-md object-cover border border-slate-200 shrink-0 mt-0.5"
                                />
                              )}
                              <div className="min-w-0 flex-1">
                                <span className="inline-block text-[11px] font-black text-emerald-700">
                                  /{item.shortcut}
                                </span>
                                <p className="text-xs text-slate-600 line-clamp-2 leading-snug mt-0.5">
                                  {item.message}
                                </p>
                              </div>
                            </button>
                            <div className="flex items-center gap-0.5 p-1.5 shrink-0">
                              <button
                                type="button"
                                style={{ minHeight: 0, minWidth: 0 }}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => handleStartEditQuickReply(item)}
                                title="Editar respuesta rápida"
                                className="w-6 h-6 rounded-full hover:bg-slate-200/80 text-slate-400 hover:text-slate-700 inline-flex items-center justify-center shrink-0 cursor-pointer"
                              >
                                <i className="bi bi-pencil text-[11px]"></i>
                              </button>
                              <button
                                type="button"
                                style={{ minHeight: 0, minWidth: 0 }}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => void handleDeleteQuickReply(item)}
                                title="Eliminar respuesta rápida"
                                className="w-6 h-6 rounded-full hover:bg-rose-50 text-slate-300 hover:text-rose-500 inline-flex items-center justify-center shrink-0 cursor-pointer"
                              >
                                <i className="bi bi-trash3 text-[11px]"></i>
                              </button>
                            </div>
                          </div>
                        )
                      })
                    )}
                  </div>
                )}
              </div>
            )}
            <div ref={attachMenuRef} className="relative shrink-0">
              <button
                type="button"
                style={{ minHeight: 0, minWidth: 0 }}
                onClick={() => {
                  setShowStickerPicker(false)
                  setShowAttachMenu((prev) => {
                    const next = !prev
                    if (!next) {
                      setAttachMenuView('main')
                      setAttachProductSearch('')
                    }
                    return next
                  })
                }}
                title="Añadir al mensaje"
                className="w-8 h-8 min-h-0 min-w-0 p-0 shrink-0 rounded-full bg-slate-200/80 hover:bg-slate-300/80 text-slate-900 transition-colors inline-flex items-center justify-center cursor-pointer"
              >
                <i className={`bi ${showAttachMenu ? 'bi-x-lg text-xs' : 'bi-plus-lg text-sm'}`}></i>
              </button>

              {showAttachMenu && (
                <div className="absolute left-0 bottom-full mb-2.5 w-72 sm:w-80 bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden z-[70] animate-in fade-in slide-in-from-bottom-2 duration-150">
                  {attachMenuView === 'main' ? (
                    <div className="p-1.5 space-y-1">
                      <button
                        type="button"
                        style={{ minHeight: 0 }}
                        onClick={() => setAttachMenuView('products')}
                        className="w-full px-3 py-2 rounded-xl hover:bg-slate-50 text-left flex items-center gap-2.5 transition-colors cursor-pointer"
                      >
                        <span className="w-8 h-8 rounded-full bg-rose-50 text-rose-600 inline-flex items-center justify-center shrink-0">
                          <i className="bi bi-bag-heart-fill text-sm"></i>
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-slate-900 leading-tight">
                            Enlace de producto
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            Inserta un producto de tu menú
                          </p>
                        </div>
                        <i className="bi bi-chevron-right text-xs text-slate-400"></i>
                      </button>

                      {businessUsername && (
                        <button
                          type="button"
                          style={{ minHeight: 0 }}
                          onClick={() =>
                            insertLinkIntoReply(`https://www.fuddi.shop/${businessUsername}`)
                          }
                          className="w-full px-3 py-2 rounded-xl hover:bg-slate-50 text-left flex items-center gap-2.5 transition-colors cursor-pointer"
                        >
                          <span className="w-8 h-8 rounded-full bg-emerald-50 text-emerald-600 inline-flex items-center justify-center shrink-0">
                            <i className="bi bi-shop text-sm"></i>
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-bold text-slate-900 leading-tight">
                              Enlace de mi menú
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">
                              fuddi.shop/{businessUsername}
                            </p>
                          </div>
                        </button>
                      )}

                      <button
                        type="button"
                        style={{ minHeight: 0 }}
                        onClick={() => {
                          setShowAttachMenu(false)
                          setQuickReplyDismissed(false)
                          setReplyText((prev) => {
                            const trimmed = prev.trim()
                            return trimmed ? `${trimmed} /` : '/'
                          })
                          setTimeout(() => replyInputRef.current?.focus(), 30)
                        }}
                        className="w-full px-3 py-2 rounded-xl hover:bg-slate-50 text-left flex items-center gap-2.5 transition-colors cursor-pointer"
                      >
                        <span className="w-8 h-8 rounded-full bg-amber-50 text-amber-600 inline-flex items-center justify-center shrink-0">
                          <i className="bi bi-lightning-charge-fill text-sm"></i>
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-slate-900 leading-tight">
                            Respuestas rápidas
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            También puedes escribir / en el chat
                          </p>
                        </div>
                      </button>

                      {conversation.channel !== 'instagram' &&
                        conversation.sourcePackage !== 'instagram' &&
                        !conversation.docId?.startsWith('ig:') && (
                          <button
                            type="button"
                            style={{ minHeight: 0 }}
                            onClick={() => {
                              setShowAttachMenu(false)
                              stickerFileInputRef.current?.click()
                            }}
                            className="w-full px-3 py-2 rounded-xl hover:bg-slate-50 text-left flex items-center gap-2.5 transition-colors cursor-pointer"
                          >
                            <span className="w-8 h-8 rounded-full bg-[#C11640]/10 text-[#C11640] inline-flex items-center justify-center shrink-0">
                              <i className="bi bi-sticky-fill text-sm"></i>
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-bold text-slate-900 leading-tight">
                                Crear sticker
                              </p>
                              <p className="text-[11px] text-slate-500 truncate">
                                Elige una imagen o arrástrala al chat
                              </p>
                            </div>
                          </button>
                        )}
                    </div>
                  ) : (
                    <div className="flex flex-col max-h-72">
                      <div className="flex items-center gap-1.5 px-2.5 py-2 border-b border-slate-100 bg-slate-50/70">
                        <button
                          type="button"
                          style={{ minHeight: 0, minWidth: 0 }}
                          onClick={() => {
                            setAttachMenuView('main')
                            setAttachProductSearch('')
                          }}
                          className="w-6 h-6 rounded-full hover:bg-slate-200/80 text-slate-600 inline-flex items-center justify-center shrink-0 cursor-pointer"
                          title="Volver"
                        >
                          <i className="bi bi-arrow-left text-xs"></i>
                        </button>
                        <input
                          type="text"
                          value={attachProductSearch}
                          onChange={(e) => setAttachProductSearch(e.target.value)}
                          placeholder="Buscar producto del menú..."
                          autoFocus
                          className="flex-1 min-w-0 h-7 px-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500/30"
                        />
                      </div>

                      <div className="overflow-y-auto divide-y divide-slate-100 p-1">
                        {!businessUsername ? (
                          <p className="text-[11px] text-slate-400 text-center py-4 px-3">
                            Cargando enlace de tu tienda...
                          </p>
                        ) : attachableProducts.length === 0 ? (
                          <p className="text-[11px] text-slate-400 text-center py-4 px-3">
                            No se encontraron productos
                          </p>
                        ) : (
                          attachableProducts.map((prod) => {
                            const slug =
                              prod.slug || generateProductSlug(businessUsername, prod.id)
                            const prodUrl = `https://www.fuddi.shop/${businessUsername}/${slug}`
                            const price = getManualOrderStorePrice(prod)
                            return (
                              <button
                                key={prod.id}
                                type="button"
                                style={{ minHeight: 0 }}
                                onClick={() => insertLinkIntoReply(prodUrl)}
                                className="w-full px-2 py-1.5 rounded-lg hover:bg-slate-50 text-left flex items-center gap-2 transition-colors cursor-pointer"
                              >
                                {prod.image ? (
                                  /* eslint-disable-next-line @next/next/no-img-element */
                                  <img
                                    src={prod.image}
                                    alt={prod.name}
                                    className="w-9 h-9 rounded-lg object-cover bg-slate-100 shrink-0 border border-slate-200/70"
                                  />
                                ) : (
                                  <span className="w-9 h-9 rounded-lg bg-slate-100 text-slate-400 inline-flex items-center justify-center shrink-0">
                                    <i className="bi bi-bag text-sm"></i>
                                  </span>
                                )}
                                <div className="min-w-0 flex-1">
                                  <p className="text-xs font-bold text-slate-900 truncate leading-tight">
                                    {prod.name}
                                  </p>
                                  <p className="text-[11px] text-slate-500">
                                    ${price.toFixed(2)}
                                  </p>
                                </div>
                                <i className="bi bi-link-45deg text-base text-slate-400 shrink-0"></i>
                              </button>
                            )
                          })
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {conversation.channel !== 'instagram' &&
              conversation.sourcePackage !== 'instagram' &&
              !conversation.docId?.startsWith('ig:') && (
                <div ref={stickerPickerRef} className="relative shrink-0">
                  <input
                    ref={stickerFileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      e.target.value = ''
                      if (file) void openStickerCreatorFromFile(file)
                    }}
                  />
                  <button
                    type="button"
                    style={{ minHeight: 0, minWidth: 0 }}
                    onClick={() => {
                      setShowAttachMenu(false)
                      setShowStickerPicker((prev) => {
                        const next = !prev
                        if (next) void fetchSavedStickers()
                        return next
                      })
                    }}
                    title="Stickers guardados"
                    className={`w-8 h-8 min-h-0 min-w-0 p-0 shrink-0 rounded-full transition-colors inline-flex items-center justify-center cursor-pointer ${
                      showStickerPicker
                        ? 'bg-[#C11640] text-white'
                        : 'bg-slate-200/80 hover:bg-slate-300/80 text-slate-900'
                    }`}
                  >
                    <i className="bi bi-sticky text-sm"></i>
                  </button>

                  {showStickerPicker && (
                    <div className="absolute -left-10 bottom-full mb-2.5 w-72 sm:w-80 bg-white border border-slate-200 rounded-2xl shadow-2xl overflow-hidden z-[70] animate-in fade-in slide-in-from-bottom-2 duration-150">
                      <div className="flex items-center justify-between px-3 py-2 border-b border-slate-100 bg-slate-50/70">
                        <div className="flex items-center gap-1.5">
                          <i className="bi bi-sticky-fill text-xs text-[#C11640]"></i>
                          <span className="text-xs font-bold text-slate-900">
                            Stickers guardados
                          </span>
                          {savedStickers.length > 0 && (
                            <span className="text-[10px] font-semibold text-slate-500">
                              ({savedStickers.length})
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          style={{ minHeight: 0, minWidth: 0 }}
                          onClick={() => void fetchSavedStickers()}
                          title="Actualizar stickers"
                          className="w-6 h-6 rounded-full hover:bg-slate-200/80 text-slate-500 inline-flex items-center justify-center cursor-pointer"
                        >
                          <i
                            className={`bi bi-arrow-clockwise text-xs ${
                              loadingSavedStickers ? 'animate-spin' : ''
                            }`}
                          ></i>
                        </button>
                      </div>

                      <div className="max-h-64 overflow-y-auto p-2">
                        {loadingSavedStickers && savedStickers.length === 0 ? (
                          <div className="py-8 text-center text-xs text-slate-400">
                            Cargando stickers...
                          </div>
                        ) : savedStickers.length === 0 ? (
                          <div className="py-6 px-3 text-center space-y-1">
                            <p className="text-xs font-semibold text-slate-600">
                              Aún no tienes stickers guardados
                            </p>
                            <p className="text-[11px] text-slate-400 leading-snug">
                              Guarda stickers del chat con el marcador o crea uno nuevo desde el botón +.
                            </p>
                          </div>
                        ) : (
                          <div className="grid grid-cols-4 gap-1.5">
                            {savedStickers.map((stk) => (
                              <div
                                key={stk.id}
                                className="group/item relative aspect-square rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-100 flex items-center justify-center p-1 transition-colors"
                              >
                                <button
                                  type="button"
                                  style={{ minHeight: 0, minWidth: 0 }}
                                  onClick={() => void handleSendSavedSticker(stk)}
                                  className="w-full h-full flex items-center justify-center cursor-pointer"
                                  title="Enviar sticker"
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={stk.url}
                                    alt="Sticker"
                                    loading="lazy"
                                    className="w-full h-full object-contain select-none"
                                  />
                                </button>
                                <button
                                  type="button"
                                  style={{ minHeight: 0, minWidth: 0 }}
                                  disabled={deletingStickerId === stk.id}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    void handleDeleteSavedSticker(stk.id)
                                  }}
                                  title="Quitar sticker"
                                  className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-slate-800/85 hover:bg-rose-600 text-white inline-flex items-center justify-center opacity-0 group-hover/item:opacity-100 transition-opacity cursor-pointer"
                                >
                                  <i className="bi bi-x text-[10px]"></i>
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

            <div className="relative flex-1 min-w-0 flex items-center">
              {aiReplyError && (
                <div className="absolute left-0 right-0 bottom-full mb-1.5 z-40 px-2.5 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-medium flex items-center justify-between gap-2 shadow-sm">
                  <span className="truncate">{aiReplyError}</span>
                  <button
                    type="button"
                    style={{ minHeight: 0, minWidth: 0 }}
                    onClick={() => setAiReplyError(null)}
                    className="shrink-0 text-rose-500 hover:text-rose-800 cursor-pointer"
                    aria-label="Cerrar error"
                  >
                    <i className="bi bi-x text-sm"></i>
                  </button>
                </div>
              )}
              <textarea
                ref={replyInputRef}
                rows={1}
                readOnly={lockComposerForAi}
                autoCapitalize="sentences"
                spellCheck={true}
                value={replyText}
                onClick={() => {
                  if (lockComposerForAi) {
                    setShowPauseAiModal(true)
                  }
                }}
                onFocus={(e) => {
                  if (lockComposerForAi) {
                    e.currentTarget.blur()
                    setShowPauseAiModal(true)
                  }
                }}
                onChange={(e) => {
                  if (lockComposerForAi) return
                  const rawVal = e.target.value
                  setReplyText((prev) => autoCapitalizeSentences(prev, rawVal))
                  setQuickReplyDismissed(false)
                }}
                onKeyDown={(e) => {
                  if (lockComposerForAi) {
                    e.preventDefault()
                    setShowPauseAiModal(true)
                    return
                  }
                  if (isQuickReplyMenuOpen && !showNewQuickReplyForm && filteredQuickReplies.length > 0) {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      setQuickReplySelectedIdx((prev) => (prev + 1) % filteredQuickReplies.length)
                      return
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      setQuickReplySelectedIdx(
                        (prev) => (prev - 1 + filteredQuickReplies.length) % filteredQuickReplies.length
                      )
                      return
                    }
                    if (e.key === 'Enter' || e.key === 'Tab') {
                      e.preventDefault()
                      const chosen = filteredQuickReplies[quickReplySelectedIdx] || filteredQuickReplies[0]
                      if (chosen) applyQuickReply(chosen.message, (chosen as { mediaUrl?: string }).mediaUrl)
                      return
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      setQuickReplyDismissed(true)
                      return
                    }
                  }
                  if (e.key === 'Escape' && replyingToMessage) {
                    e.preventDefault()
                    setReplyingToMessage(null)
                    return
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    void handleSendDirectReply()
                  }
                }}
                placeholder={
                  lockComposerForAi
                    ? 'Agente de IA respondiendo · Toca para pausar...'
                    : 'Escribe un mensaje o / para respuestas rápidas...'
                }
                className={`w-full min-h-[32px] max-h-[64px] py-1.5 pl-3 ${replyText ? 'pr-7' : 'pr-3'} text-xs leading-4 resize-none [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden rounded-lg transition-colors ${
                  lockComposerForAi
                    ? 'bg-slate-200/80 border border-slate-300 text-slate-500 placeholder:text-slate-500 cursor-pointer focus:outline-none'
                    : 'bg-slate-50 border border-slate-200 focus:bg-white focus:outline-none focus:ring-2 focus:ring-green-500/30 focus:border-green-400'
                }`}
              />
              {replyText && (
                <button
                  type="button"
                  onClick={() => {
                    setReplyText('')
                    setIsAiGeneratedDraft(false)
                    setDraftLinkPreview(null)
                    setDismissedPreviewUrl(null)
                    setQuickReplyDismissed(false)
                    replyInputRef.current?.focus()
                  }}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 w-5 h-5 flex items-center justify-center rounded-full text-gray-400 hover:text-gray-600 hover:bg-gray-200/70 transition-colors"
                  title="Borrar texto"
                >
                  <i className="bi bi-x text-sm leading-none"></i>
                </button>
              )}
            </div>
            <button
              type="button"
              style={{ minHeight: 0, minWidth: 0 }}
              disabled={generatingAiReply || sendingReply}
              onClick={() => void handleGenerateAiSuggestion()}
              className="w-8 h-8 min-h-0 min-w-0 p-0 shrink-0 rounded-full bg-violet-50 hover:bg-violet-100 disabled:opacity-50 text-violet-600 border border-violet-200/80 transition-colors inline-flex items-center justify-center cursor-pointer"
              title="Sugerir respuesta con IA"
              aria-label="Sugerir respuesta con IA"
            >
              <i
                className={`bi ${
                  generatingAiReply ? 'bi-arrow-repeat animate-spin' : 'bi-stars'
                } text-xs`}
              ></i>
            </button>
            {replyText.trim() ? (
              <button
                type="button"
                style={{ minHeight: 0, minWidth: 0 }}
                disabled={sendingReply}
                onClick={() => void handleSendDirectReply()}
                className="w-8 h-8 min-h-0 min-w-0 p-0 shrink-0 rounded-full bg-green-600 hover:bg-green-700 disabled:opacity-40 text-white shadow-xs transition-colors inline-flex items-center justify-center cursor-pointer"
                title="Enviar"
              >
                <i className="bi bi-send-fill text-xs"></i>
              </button>
            ) : !isFuddiChat ? (
              <button
                type="button"
                style={{ minHeight: 0, minWidth: 0 }}
                disabled={creatingQuickOrder}
                onClick={() => {
                  if (allStepsComplete) {
                    void handleCreateQuickOrder()
                  } else {
                    onCreateOrder(enrichedConversation, buildDraft())
                  }
                }}
                className={`w-8 h-8 min-h-0 min-w-0 p-0 shrink-0 rounded-full text-white shadow-xs transition-all active:scale-95 inline-flex items-center justify-center cursor-pointer disabled:opacity-50 ${
                  allStepsComplete
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-rose-600 hover:bg-rose-700'
                }`}
                title={allStepsComplete ? 'Confirmar y crear pedido' : 'Crear pedido'}
                aria-label={allStepsComplete ? 'Confirmar y crear pedido' : 'Crear pedido'}
              >
                <i className={`bi ${allStepsComplete ? 'bi-check-lg text-sm' : 'bi-cart-plus-fill text-xs'}`}></i>
              </button>
            ) : null}
          </div>
        </div>
      </div>

      <ChatClientInfoModal
        isOpen={showClientInfoModal}
        onClose={() => setShowClientInfoModal(false)}
        displayName={displayName}
        profilePictureUrl={conversation.profilePictureUrl}
        channel={
          conversation.channel === 'instagram' ||
          conversation.sourcePackage === 'instagram' ||
          conversation.docId?.startsWith('ig:')
            ? 'instagram'
            : 'whatsapp'
        }
        phone={resolvedProfile?.clientPhone || conversation.phone || conversation.rawPhone}
        primaryPhone={resolvedProfile?.primaryPhone}
        additionalPhones={resolvedProfile?.additionalPhones}
        phoneHistory={resolvedProfile?.phoneHistory}
        clientId={extractClientIdString(resolvedProfile?.clientId || conversation.fuddiClientId) || undefined}
        email={resolvedProfile?.clientEmail || conversation.fuddiClientEmail}
        notes={resolvedProfile?.clientNotes || conversation.fuddiClientNotes}
        isRegistered={isRegisteredClient}
        labels={localLabels}
        locations={savedLocations}
        orders={activeOrder ? [activeOrder, ...clientOrders] : clientOrders}
        onInspectOrder={onInspectOrder}
        onStartRegisterClient={
          isUnregisteredClient
            ? () => {
                setIsEditingClientName(true)
                setTimeout(() => clientNameInputRef.current?.focus(), 30)
              }
            : undefined
        }
        onStartLinkExistingClient={() => {
          setActiveTab('client')
          setLinkClientPanelMode(isUnregisteredClient ? 'link_new' : 'merge_duplicate')
        }}
      />

      <ClientLocationsModal
        isOpen={showLocationsModal}
        title="Seleccionar ubicación"
        subtitle={displayName}
        locations={savedLocations}
        selectedLocationId={primaryLocation?.id}
        clientId={resolvedProfile?.clientId || conversation.fuddiClientId || cleanPhone || undefined}
        businessId={businessId}
        initialOpenNewForm={openNewLocationFormInModal}
        initialLocationInput={customLocationInput}
        onClose={() => {
          setShowLocationsModal(false)
          setOpenNewLocationFormInModal(false)
        }}
        onSelectLocation={(location) => {
          setSelectedLocationId(location.id)
          setCustomLocationInput('')
          setCustomLocationReference('')
          setDeliveryType('delivery')
          setShowLocationsModal(false)
          setOpenNewLocationFormInModal(false)
        }}
        onLocationCreated={(created) => {
          const loc = created as ClientLocation
          setResolvedProfile((prev) => {
            if (!prev) {
              return {
                clientId: loc.id_cliente,
                isRegistered: true,
                locations: [loc],
              }
            }
            return {
              ...prev,
              locations: [loc, ...(prev.locations || []).filter((l) => l.id !== loc.id)],
            }
          })
          setSelectedLocationId(created.id)
          setCustomLocationInput('')
          setCustomLocationReference('')
          setDeliveryType('delivery')
        }}
        onLocationUpdated={(updated) => {
          setResolvedProfile((prev) =>
            prev
              ? {
                  ...prev,
                  locations: (prev.locations || []).map((l) =>
                    l.id === updated.id ? ({ ...l, ...updated } as ClientLocation) : l
                  ),
                }
              : prev
          )
        }}
        onLocationDeleted={(deletedId) => {
          setResolvedProfile((prev) =>
            prev
              ? {
                  ...prev,
                  locations: (prev.locations || []).filter((l) => l.id !== deletedId),
                }
              : prev
          )
          if (selectedLocationId === deletedId) setSelectedLocationId(null)
        }}
      />

      {stickerCreatorModal &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] bg-slate-900/55 backdrop-blur-[2px] flex items-center justify-center p-4 animate-in fade-in duration-150"
            onClick={() => {
              if (!stickerCreatorModal.submitting) setStickerCreatorModal(null)
            }}
          >
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void handleConfirmCreateSticker()
              }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm bg-white rounded-2xl shadow-2xl border border-[#E8E1D3] p-5 space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-base font-black text-[#1F1A17] tracking-tight">
                  Crear sticker
                </h3>
                <button
                  type="button"
                  style={{ minHeight: 0, minWidth: 0 }}
                  disabled={stickerCreatorModal.submitting}
                  onClick={() => setStickerCreatorModal(null)}
                  className="w-7 h-7 rounded-full hover:bg-slate-100 text-slate-500 inline-flex items-center justify-center cursor-pointer"
                  aria-label="Cerrar"
                >
                  <i className="bi bi-x-lg text-xs"></i>
                </button>
              </div>

              {stickerCreatorModal.previewUrl && (
                <div className="flex justify-center py-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={stickerCreatorModal.previewUrl}
                    alt="Vista previa del sticker"
                    className="w-36 h-36 object-contain drop-shadow-sm select-none"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="sticker-description-input"
                  className="block text-xs font-bold text-[#1F1A17]"
                >
                  Descripción del sticker
                </label>
                <input
                  id="sticker-description-input"
                  type="text"
                  autoFocus
                  maxLength={128}
                  disabled={stickerCreatorModal.submitting}
                  value={stickerCreatorModal.description}
                  onChange={(e) =>
                    setStickerCreatorModal((prev) =>
                      prev ? { ...prev, description: e.target.value } : null
                    )
                  }
                  placeholder="Ej. ¡Gracias por tu pedido!"
                  className="w-full h-10 px-3 text-sm text-[#1F1A17] bg-white border border-[#E8E1D3] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                />
                <p className="text-[11px] text-slate-500 leading-snug">
                  Se muestra en WhatsApp debajo del sticker al tocarlo (junto a Añadir a favoritos).
                </p>
              </div>

              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={stickerCreatorModal.saveToLibrary}
                  disabled={stickerCreatorModal.submitting}
                  onChange={(e) =>
                    setStickerCreatorModal((prev) =>
                      prev ? { ...prev, saveToLibrary: e.target.checked } : null
                    )
                  }
                  className="w-4 h-4 rounded accent-[#465945] cursor-pointer"
                />
                <span>Guardar en mis stickers para volver a usarlo</span>
              </label>

              {stickerCreatorModal.error && (
                <p className="text-xs font-medium text-rose-600">{stickerCreatorModal.error}</p>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  style={{ minHeight: 0 }}
                  disabled={stickerCreatorModal.submitting}
                  onClick={() => setStickerCreatorModal(null)}
                  className="px-4 py-2 rounded-full text-xs font-semibold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  style={{ minHeight: 0 }}
                  disabled={stickerCreatorModal.submitting || !stickerCreatorModal.webpBase64}
                  className="px-5 py-2 rounded-full text-xs font-bold text-white bg-[#C11640] hover:bg-[#A31135] disabled:opacity-50 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {stickerCreatorModal.submitting ? (
                    <>
                      <span className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin"></span>
                      <span>Enviando...</span>
                    </>
                  ) : (
                    <>
                      <i className="bi bi-send-fill text-[11px]"></i>
                      <span>Enviar sticker</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}

      {previewImageModal &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
            onClick={() => setPreviewImageModal(null)}
          >
            <div
              className="relative max-w-2xl w-full max-h-[90dvh] flex flex-col items-center gap-2"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                style={{ minHeight: 0, minWidth: 0 }}
                onClick={() => setPreviewImageModal(null)}
                className="self-end w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 text-white inline-flex items-center justify-center transition-colors cursor-pointer"
                title="Cerrar"
              >
                <i className="bi bi-x-lg text-base"></i>
              </button>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={previewImageModal.url}
                alt={previewImageModal.caption || 'Imagen ampliada'}
                className="max-w-full max-h-[78dvh] object-contain rounded-xl shadow-2xl bg-black/40"
              />
              {previewImageModal.caption && (
                <p className="text-xs text-white/90 bg-black/60 px-3 py-1.5 rounded-lg max-w-full text-center whitespace-pre-wrap break-words">
                  {previewImageModal.caption}
                </p>
              )}
            </div>
          </div>,
          document.body
        )}

      {showPauseAiModal &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4"
            onClick={() => setShowPauseAiModal(false)}
          >
            <div
              className="w-full max-w-xs bg-white rounded-2xl shadow-2xl border border-slate-200 p-5 space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-violet-100 text-violet-700 flex items-center justify-center shrink-0">
                  <i className="bi bi-robot text-lg"></i>
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-black text-gray-900 tracking-tight leading-tight">
                    ¿Pausar a Iris?
                  </h3>
                  <p className="text-xs font-medium text-gray-500 leading-relaxed mt-1">
                    {aiPauseMinutes > 0
                      ? `Iris está respondiendo automáticamente en este chat. Si la pausas, podrás escribir manualmente y volverá a activarse automáticamente en ${
                          aiPauseMinutes >= 60 && aiPauseMinutes % 60 === 0
                            ? `${aiPauseMinutes / 60} ${aiPauseMinutes === 60 ? 'hora' : 'horas'}`
                            : `${aiPauseMinutes} minutos`
                        }.`
                      : 'Iris está respondiendo automáticamente en este chat. Si la pausas, podrás escribir manualmente.'}
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  style={{ minHeight: 0 }}
                  onClick={() => setShowPauseAiModal(false)}
                  className="px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  style={{ minHeight: 0 }}
                  disabled={togglingAiPause}
                  onClick={() => void handleConfirmPauseAiFromModal()}
                  className="px-3.5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer inline-flex items-center gap-1.5"
                >
                  <i className="bi bi-pause-circle"></i>
                  <span>{togglingAiPause ? 'Pausando...' : 'Pausar agente'}</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
      <ChatComboBuilderModal
        product={comboModalProduct}
        onClose={() => setComboModalProduct(null)}
        onConfirm={handleAddDraftComboItem}
      />
    </div>
  )
}

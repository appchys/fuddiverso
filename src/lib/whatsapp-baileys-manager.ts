import crypto from 'node:crypto'
import type {
  AuthenticationCreds,
  AuthenticationState,
  proto,
  SignalDataTypeMap,
  WASocket,
} from '@whiskeysockets/baileys'
import pino from 'pino'
import QRCode from 'qrcode'
import {
  cacheExternalProfilePictureToStorage,
  ensureAdminDb,
  uploadWhatsAppMediaToStorage,
} from '@/lib/firebase-admin'
import { getEcuadorDate, isStoreOpen } from '@/lib/store-utils'
import { formatEcuadorDateKey, parseAnyOrderDate } from '@/lib/order-timing'
import {
  createOrderFromAiPreorderDetailed,
  evaluateAndGenerateAutoAiReply,
  getAiAgentConfig,
  isBlockingAiOrderSkip,
  settleAiOrderBeforeSend,
} from '@/lib/ai-chat-agent'
import { sanitizeOutgoingAiReply } from '@/lib/iris-text-utils'
import { updateAiAgentLogOutcome } from '@/lib/ai-agent-logs'
import { evaluateCompletedOrderInsight, getAiInsightsConfig } from '@/lib/ai-agent-insights'
import {
  evaluateChatAiPause,
  findActiveHumanReplyInHistory,
  isHumanOutgoingMessage,
} from '@/lib/ai-pause-utils'
import {
  looksLikeTrainingCommand,
  trainerPhoneMatchKey,
  tryHandleStoreWhatsAppTrainingCommand,
} from '@/lib/ai-agent-trainer'
import {
  analyzeAdminWhatsAppImage,
  handleAdminWhatsAppStoreInquiry,
  recordAdminAssistantOutgoingMessage,
  type AdminAttachedImage,
} from '@/lib/store-assistant-agent'
import { getStoreAutoMessagesConfig } from '@/lib/store-auto-messages'
import { processChatImageReceiptForBusiness } from '@/lib/ai-receipt-validator'
import {
  processChatAudioTranscriptionForBusiness,
  transcribeAudioFromUrl,
} from '@/lib/ai-audio-transcriber'
import {
  extractFirstUrlFromText,
  fetchLinkPreviewMetadata,
  fetchLinkPreviewJpegThumbnail,
  type LinkPreviewData,
} from '@/lib/link-preview'

type BaileysModule = typeof import('@whiskeysockets/baileys')

let cachedBaileysModule: BaileysModule | null = null
async function loadBaileys(): Promise<BaileysModule> {
  if (!cachedBaileysModule) {
    // Referencia estática para que @vercel/nft trace todas las dependencias transitivas de Baileys en Vercel
    cachedBaileysModule = await import('@whiskeysockets/baileys')
  }
  return cachedBaileysModule
}

export type BaileysConnectionStatus = 'disconnected' | 'connecting' | 'qr' | 'connected'

export type MessageDeliveryStatus = 'pending' | 'sent' | 'delivered' | 'read'

function mapWaStatusToDeliveryStatus(rawStatus: any): MessageDeliveryStatus | null {
  if (rawStatus === null || rawStatus === undefined) return null
  if (typeof rawStatus === 'string') {
    const upper = rawStatus.trim().toUpperCase()
    if (upper === 'READ' || upper === 'PLAYED') return 'read'
    if (upper === 'DELIVERY_ACK' || upper === 'DELIVERED') return 'delivered'
    if (upper === 'SERVER_ACK' || upper === 'SENT') return 'sent'
    if (upper === 'PENDING') return 'pending'
  }
  const num = typeof rawStatus === 'number' ? rawStatus : Number(rawStatus)
  if (!Number.isFinite(num)) return null
  if (num >= 4) return 'read' // READ (4) / PLAYED (5)
  if (num === 3) return 'delivered' // DELIVERY_ACK
  if (num === 2) return 'sent' // SERVER_ACK
  if (num === 1) return 'pending' // PENDING
  return null
}

function deliveryStatusRank(status?: string | null): number {
  switch (status) {
    case 'read':
      return 4
    case 'delivered':
      return 3
    case 'sent':
      return 2
    case 'pending':
      return 1
    default:
      return 0
  }
}

function maxDeliveryStatus(
  a?: string | null,
  b?: string | null
): MessageDeliveryStatus | undefined {
  const ra = deliveryStatusRank(a)
  const rb = deliveryStatusRank(b)
  if (ra === 0 && rb === 0) return undefined
  return (ra >= rb ? a : b) as MessageDeliveryStatus
}

function rememberWaMsgIdDoc(session: ManagedSession, waMsgId: string, docId: string) {
  if (!waMsgId || !docId) return
  session.waMsgIdToDocId.set(waMsgId, docId)
  if (session.waMsgIdToDocId.size > 600) {
    const oldestKey = session.waMsgIdToDocId.keys().next().value
    if (oldestKey) session.waMsgIdToDocId.delete(oldestKey)
  }
}

function rememberPendingStatus(
  session: ManagedSession,
  waMsgId: string,
  status: MessageDeliveryStatus
) {
  if (!waMsgId) return
  const prev = session.pendingStatusByWaMsgId.get(waMsgId)
  const merged = maxDeliveryStatus(prev, status)
  if (merged) {
    session.pendingStatusByWaMsgId.set(waMsgId, merged)
  }
  if (session.pendingStatusByWaMsgId.size > 600) {
    const oldestKey = session.pendingStatusByWaMsgId.keys().next().value
    if (oldestKey) session.pendingStatusByWaMsgId.delete(oldestKey)
  }
}

/** ID reservado para la sesión de WhatsApp del Administrador (/admin) que notifica pedidos a las tiendas */
export const ADMIN_WHATSAPP_SESSION_ID = '__fuddi_admin__'

/**
 * Firestore prohíbe IDs de documento que coincidan con el patrón `__.*__` (reservados por el sistema).
 * Mapeamos de forma determinista el ID lógico de sesión a un ID de documento válido en Firestore,
 * manteniendo compatibilidad total con clientes que envían `businessId: '__fuddi_admin__'`.
 */
function toSafeFirestoreDocId(businessId: string): string {
  if (/^__.*__$/.test(businessId)) {
    return businessId.replace(/^_+/, '').replace(/_+$/, '') || 'fuddi_admin'
  }
  return businessId
}

export interface BaileysBusinessState {
  businessId: string
  status: BaileysConnectionStatus
  qrDataUrl: string | null
  pairingCode: string | null
  connectedPhone: string | null
  connectedName: string | null
  lastError: string | null
  updatedAtMillis: number
}

export interface QuotedMessagePayload {
  id: string
  waMsgId?: string
  text: string
  fromMe: boolean
  mediaType?: string
}

interface ManagedSession {
  businessId: string
  socket: WASocket | null
  state: BaileysBusinessState
  firestoreUnsub: (() => void) | null
  excludedUnsub: (() => void) | null
  adminOrdersUnsub?: (() => void) | null
  adminFollowUpInterval?: ReturnType<typeof setInterval> | null
  aiPauseSweepInterval?: ReturnType<typeof setInterval> | null
  aiPauseSweepInFlight?: boolean
  deliveredOrdersUnsub: (() => void) | null
  processedDeliveredOrderIds: Set<string>
  excludedPhones: Set<string>
  processedReplyIds: Set<string>
  sentByBridgeMsgIds: Set<string>
  waMsgIdToDocId: Map<string, string>
  pendingStatusByWaMsgId: Map<string, MessageDeliveryStatus>
  baileysHistoryByDoc: Map<string, any[]>
  repairingDocIds: Set<string>
  knownContactJids: Set<string>
  contactsPersistTimer: ReturnType<typeof setTimeout> | null
  presenceClearTimers: Map<string, ReturnType<typeof setTimeout>>
  subscribedPresenceJids: Map<string, number>
  reconnectTimer: ReturnType<typeof setTimeout> | null
  reconnectAttempts: number
  outgoingSendTimestamps: number[]
  autoReplyCooldowns: Map<string, number>
  aiDebounceTimers: Map<string, ReturnType<typeof setTimeout>>
  aiDelayTimers: Map<string, { timer: ReturnType<typeof setTimeout>; resolve: () => void }>
  aiLatestGeneration: Map<string, number>
  aiInFlightPromises: Map<string, Promise<void>>
  aiPendingReceiptNotes: Map<string, string>
  isConnecting: boolean
  manualDisconnect: boolean
  stateWaiters: Array<() => void>
}

const MAX_RECENT_MESSAGES = 8
const MAX_CHAT_HISTORY = 60
const MAX_OUTGOING_PER_MINUTE = 25
const MAX_OUTGOING_TEXT_LENGTH = 4000
const AI_REPLY_DEBOUNCE_MS = 8_000

export function isWhatsAppLidDigits(raw?: string | null): boolean {
  const digits = String(raw || '').replace(/\D/g, '')
  return (
    digits.length >= 13 &&
    !digits.startsWith('593') &&
    !digits.startsWith('00593')
  )
}

export function normalizeEcuadorPhone(raw?: string | null): string {
  if (!raw) return ''
  const trimmed = String(raw).trim()
  if (trimmed.endsWith('@lid')) {
    return trimmed.split('@')[0].replace(/\D/g, '')
  }
  let digits = trimmed.replace(/\D/g, '')
  if (isWhatsAppLidDigits(digits)) {
    return digits
  }
  if (digits.startsWith('00593')) {
    digits = digits.slice(5)
  } else if (digits.startsWith('593') && digits.length >= 11) {
    digits = digits.slice(3)
  }
  if (digits.length === 11 && digits.startsWith('009')) {
    digits = digits.slice(1)
  } else if (digits.length === 9 && digits.startsWith('9')) {
    digits = `0${digits}`
  }
  return digits
}

export function ecuadorPhoneToIntlDigits(rawPhone: string): string | null {
  const digits = String(rawPhone || '').replace(/\D/g, '')
  if (digits.length < 9) return null
  if (digits.startsWith('00593') && digits.length >= 14) {
    return `593${digits.slice(5)}`
  }
  if (digits.length === 10 && digits.startsWith('09')) {
    return `593${digits.slice(1)}`
  }
  if (digits.length === 9 && digits.startsWith('9')) {
    return `593${digits}`
  }
  return digits
}

export function ecuadorPhoneToJid(
  rawPhoneOrJid: string,
  explicitWhatsappJid?: string | null
): string | null {
  const cleanExplicit = String(explicitWhatsappJid || '').trim()
  if (
    cleanExplicit &&
    (cleanExplicit.endsWith('@s.whatsapp.net') || cleanExplicit.endsWith('@lid'))
  ) {
    return cleanExplicit
  }
  const cleanInput = String(rawPhoneOrJid || '').trim()
  if (cleanInput.endsWith('@s.whatsapp.net') || cleanInput.endsWith('@lid')) {
    return cleanInput
  }
  const digits = cleanInput.replace(/\D/g, '')
  if (digits.length < 9) return null
  // Si es un identificador LID de WhatsApp Business (13-16 dígitos que no son teléfono 593)
  if (isWhatsAppLidDigits(digits)) {
    return `${digits}@lid`
  }
  const intl = ecuadorPhoneToIntlDigits(digits)
  return intl ? `${intl}@s.whatsapp.net` : null
}

function extractLocationLinkFromText(text: string): string | null {
  const urlMatch = text.match(
    /(https?:\/\/(?:maps\.app\.goo\.gl|www\.google\.com\/maps|maps\.google\.com|goo\.gl\/maps)[^\s]+)/i
  )
  if (urlMatch?.[1]) return urlMatch[1]
  const coordMatch = text.match(/([-+]?\d{1,2}\.\d{4,},\s*[-+]?\d{1,3}\.\d{4,})/)
  if (coordMatch?.[1]) return coordMatch[1]
  return null
}

function parseVcardSummary(displayName?: string | null, vcard?: string | null): string {
  const rawVcard = String(vcard || '')
  let name = String(displayName || '').trim()
  if (!name) {
    const fnMatch = rawVcard.match(/^FN[;:](.+)$/im)
    if (fnMatch?.[1]) {
      name = fnMatch[1].trim()
    }
  }
  const phones: string[] = []
  const telRegex = /TEL[^:]*:([+\d\s\-()]+)/gi
  let match: RegExpExecArray | null
  while ((match = telRegex.exec(rawVcard)) !== null) {
    const rawNum = match[1].trim()
    const norm = normalizeEcuadorPhone(rawNum) || rawNum
    if (norm && !phones.includes(norm)) {
      phones.push(norm)
    }
  }
  const label = name || 'Contacto'
  return phones.length > 0
    ? `👤 Contacto: ${label} — ${phones.join(', ')}`
    : `👤 Contacto: ${label}`
}

interface ExtractedRichContent {
  text: string
  locationLink: string | null
  mediaUrl?: string | null
  mediaType?: 'image' | 'document' | 'audio' | 'sticker' | 'video' | 'gif' | 'order' | 'contact' | 'location' | null
  fileName?: string | null
}

function detectStickerMediaInfo(
  buffer: Buffer,
  rawMime?: string | null,
  protoAnimated?: boolean | null,
  protoLottie?: boolean | null
): { contentType: string; ext: string; isAnimated: boolean; isLottie: boolean } {
  const isWebp =
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  const isGif =
    buffer.length >= 6 &&
    (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' ||
      buffer.subarray(0, 6).toString('ascii') === 'GIF89a')
  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  const isZip =
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04

  const isLottie = Boolean(protoLottie) || isZip || String(rawMime || '').includes('application/was')
  if (isLottie) {
    return { contentType: 'application/was', ext: 'was', isAnimated: true, isLottie: true }
  }
  if (isWebp) {
    const hasAnimChunk =
      buffer.includes(Buffer.from('ANIM')) || buffer.includes(Buffer.from('ANMF'))
    return {
      contentType: 'image/webp',
      ext: 'webp',
      isAnimated: Boolean(protoAnimated) || hasAnimChunk,
      isLottie: false,
    }
  }
  if (isGif) {
    return { contentType: 'image/gif', ext: 'gif', isAnimated: true, isLottie: false }
  }
  if (isPng) {
    return { contentType: 'image/png', ext: 'png', isAnimated: Boolean(protoAnimated), isLottie: false }
  }
  const fallbackMime = String(rawMime || 'image/webp').split(';')[0].trim() || 'image/webp'
  const ext = fallbackMime.includes('png') ? 'png' : fallbackMime.includes('gif') ? 'gif' : 'webp'
  return {
    contentType: fallbackMime,
    ext,
    isAnimated: Boolean(protoAnimated),
    isLottie: false,
  }
}

async function saveStickerToBusinessLibrary(
  businessId: string,
  params: {
    stickerHash: string
    url: string
    mimetype: string
    isAnimated: boolean
    isLottie: boolean
    source: 'incoming' | 'outgoing'
  }
): Promise<void> {
  if (!params.url || params.isLottie) return
  const db = ensureAdminDb()
  if (!db) return
  try {
    const { FieldValue } = await import('firebase-admin/firestore')
    const now = Date.now()
    const docRef = db
      .collection('businesses')
      .doc(toSafeFirestoreDocId(businessId))
      .collection('savedStickers')
      .doc(params.stickerHash)
    const snap = await docRef.get()
    if (snap.exists) {
      await docRef.update({
        lastUsedAtMillis: now,
        useCount: FieldValue.increment(1),
        ...(params.isAnimated ? { isAnimated: true } : {}),
      })
    } else {
      await docRef.set({
        id: params.stickerHash,
        url: params.url,
        mimetype: params.mimetype,
        isAnimated: params.isAnimated,
        isLottie: params.isLottie,
        source: params.source,
        createdAtMillis: now,
        lastUsedAtMillis: now,
        useCount: 1,
      })
    }
  } catch (err) {
    console.warn('[Baileys] Error guardando sticker en biblioteca:', err)
  }
}

const WA_CATALOG_GRAPHQL_URL = 'https://graph.whatsapp.com/graphql/catalog'
const WA_CATALOG_PUBLIC_TOKEN = 'WA|787118555984857|7bb1544a3599aa180ac9a3f7688ba243'
const WA_ORDER_INFO_DOC_ID = '26593811266898374'
const WA_PRODUCT_CATALOG_DOC_ID = '30445081048424116'

/**
 * Consulta los productos y el total de un pedido del catálogo de WhatsApp Business.
 * 1) Usa el endpoint HTTPS GraphQL de WhatsApp (`graph.whatsapp.com/graphql/catalog`, doc_id `26593811266898374`),
 *    ya que WhatsApp retiró tanto `fb:thrift_iq` (501) como el envío por socket `w:mex` (400).
 * 2) Si por alguna razón ese endpoint no devuelve líneas, consulta el catálogo público real de la tienda
 *    (`doc_id: 30445081048424116`) y hace coincidencia por precio unitario para identificar el producto.
 */
async function fetchOrderDetailsViaMex(
  session: ManagedSession,
  orderId: string,
  token: string,
  sellerJid?: string | null,
  fallbackItemCount = 0,
  fallbackTotal1000 = 0
): Promise<{
  products: Array<{
    id: string
    name: string
    price: number
    currency: string
    quantity: number
    imageUrl?: string
  }>
  total?: number
} | null> {
  const sock = session.socket
  const rawMe = sock?.user?.id || ''
  const ownPnDigits = rawMe.split(':')[0]?.split('@')[0]?.replace(/\D/g, '') || ''
  const ownPnJid = ownPnDigits ? `${ownPnDigits}@s.whatsapp.net` : ''
  const cleanSellerJid = String(sellerJid || '').trim()
  const targetPnJid =
    ownPnJid ||
    (cleanSellerJid.endsWith('@s.whatsapp.net')
      ? `${cleanSellerJid.split(':')[0].split('@')[0]}@s.whatsapp.net`
      : '')

  if (!targetPnJid) return null

  // 1. Consulta exacta del pedido (xwa_checkout_get_order_info) vía HTTPS GraphQL
  if (orderId && token) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 7000)
      try {
        const res = await fetch(WA_CATALOG_GRAPHQL_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            access_token: WA_CATALOG_PUBLIC_TOKEN,
            doc_id: WA_ORDER_INFO_DOC_ID,
            lang: 'es_ES',
            variables: {
              request: {
                order: {
                  id: orderId,
                  jid: targetPnJid,
                  token: { sensitive_string_value: token },
                  image_dimensions: { width: 100, height: 100 },
                  direct_connection_encrypted_info: null,
                },
              },
            },
          }),
        })
        if (res.ok) {
          const parsed = await res.json()
          const root = parsed?.data?.xwa_checkout_get_order_info
          const orderInfo = root?.order || root
          const rawProducts = Array.isArray(orderInfo?.products) ? orderInfo.products : []
          if (rawProducts.length > 0) {
            const products = rawProducts.map((p: any) => {
              const images = Array.isArray(p?.media?.images) ? p.media.images : []
              return {
                id: String(p?.id || ''),
                name: String(p?.name || p?.title || 'Producto').trim(),
                price: Number(p?.price || p?.price_amount_1000 || 0),
                currency: String(p?.currency || 'USD'),
                quantity: Number(p?.quantity || 1),
                imageUrl:
                  typeof images[0]?.request_image_url === 'string'
                    ? images[0].request_image_url
                    : undefined,
              }
            })
            const rawTotal = Number(orderInfo?.price_details?.total_amount || 0)
            return {
              products,
              total: rawTotal > 0 ? rawTotal : undefined,
            }
          }
        }
      } finally {
        clearTimeout(timer)
      }
    } catch (err) {
      console.warn('[Baileys GraphQL] Error consultando xwa_checkout_get_order_info:', err)
    }
  }

  // 2. Respaldo: consultar catálogo real de la tienda (xwa_product_catalog_get_product_catalog) y emparejar por precio
  if (fallbackTotal1000 > 0) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 7000)
      try {
        const res = await fetch(WA_CATALOG_GRAPHQL_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            access_token: WA_CATALOG_PUBLIC_TOKEN,
            doc_id: WA_PRODUCT_CATALOG_DOC_ID,
            lang: 'es_ES',
            variables: {
              request: {
                product_catalog: {
                  jid: targetPnJid,
                  allow_shop_source: 'ALLOWSHOPSOURCE_TRUE',
                  width: '100',
                  height: '100',
                  limit: '50',
                  after: null,
                  catalog_session_id: null,
                  direct_connection_encrypted_info: null,
                  variant_info_fields: null,
                  variant_thumbnail_height: null,
                  variant_thumbnail_width: null,
                },
              },
            },
          }),
        })
        if (res.ok) {
          const parsed = await res.json()
          const catalogProducts =
            parsed?.data?.xwa_product_catalog_get_product_catalog?.product_catalog?.products || []
          if (Array.isArray(catalogProducts) && catalogProducts.length > 0) {
            const qty = fallbackItemCount > 0 ? fallbackItemCount : 1
            const unit1000 = Math.round(fallbackTotal1000 / qty)
            const matched = catalogProducts.find((p: any) => {
              const pPrice = Number(p?.sale_price || p?.price || 0)
              return pPrice > 0 && Math.abs(pPrice - unit1000) <= 10
            })
            if (matched) {
              const images = Array.isArray(matched?.media?.images) ? matched.media.images : []
              return {
                products: [
                  {
                    id: String(matched.id || ''),
                    name: String(matched.name || 'Producto').trim(),
                    price: Number(matched.sale_price || matched.price || unit1000),
                    currency: String(matched.currency || 'USD'),
                    quantity: qty,
                    imageUrl:
                      typeof images[0]?.request_image_url === 'string'
                        ? images[0].request_image_url
                        : undefined,
                  },
                ],
                total: fallbackTotal1000,
              }
            }
          }
        }
      } finally {
        clearTimeout(timer)
      }
    } catch (err) {
      console.warn('[Baileys GraphQL] Error consultando catálogo público:', err)
    }
  }

  return null
}

/**
 * Determina si un mensaje proveniente de la notificación de Android (`in_...` / `source: 'notification'`)
 * es un eco genérico redundante de un mensaje enriquecido ya capturado por Baileys.
 */
function isRedundantAndroidEcho(androidItem: any, baileysItems: any[]): boolean {
  const id = String(androidItem?.id || '')
  const src = String(androidItem?.source || '')
  if (src === 'baileys' || (!id.startsWith('in_') && src !== 'notification')) {
    return false
  }
  const aText = String(androidItem?.text || '').trim()
  const aLower = aText.toLowerCase()
  const aTs = Number(androidItem?.timestampMillis || 0)

  return baileysItems.some((b) => {
    if (Boolean(b?.fromMe) !== Boolean(androidItem?.fromMe)) return false
    const bTs = Number(b?.timestampMillis || 0)
    if (aTs > 0 && bTs > 0 && Math.abs(aTs - bTs) > 60_000) return false
    const bText = String(b?.text || '').trim()
    if (bText.toLowerCase() === aLower) return true
    const bMedia = String(b?.mediaType || '')
    if (
      bMedia === 'order' &&
      (aText.startsWith('🛒') || aLower.includes('solicitud de pedido'))
    ) {
      return true
    }
    if (
      bMedia === 'image' &&
      (aText.startsWith('📷') || aLower.includes('envió una foto'))
    ) {
      return true
    }
    if (
      bMedia === 'audio' &&
      (aText.startsWith('🎤') || aLower.includes('mensaje de voz'))
    ) {
      return true
    }
    if (
      bMedia === 'sticker' &&
      (aText.startsWith('💟') || aLower.includes('sticker'))
    ) {
      return true
    }
    if (bMedia === 'document' && aText.startsWith('📄')) {
      return true
    }
    if (bMedia === 'contact' && aText.startsWith('👤')) {
      return true
    }
    if (
      bMedia === 'location' &&
      (aText.startsWith('📍') || aLower.includes('ubicación'))
    ) {
      return true
    }
    return false
  })
}

function recordBaileysHistoryEntry(session: ManagedSession, docId: string, entry: any) {
  const list = session.baileysHistoryByDoc.get(docId) || []
  const filtered = list.filter((x) => x?.id !== entry?.id)
  filtered.push(entry)
  session.baileysHistoryByDoc.set(docId, filtered.slice(-MAX_CHAT_HISTORY))
}

function mergeWithBaileysRichHistory(
  session: ManagedSession,
  docId: string,
  firestoreHistory: any[]
): any[] {
  const cachedBaileys = session.baileysHistoryByDoc.get(docId) || []
  const baseList = Array.isArray(firestoreHistory) ? firestoreHistory : []

  // Unir entradas existentes con las cacheadas por Baileys (priorizando la versión enriquecida con mediaUrl/mediaType)
  const byId = new Map<string, any>()
  for (const item of baseList) {
    if (!item || typeof item !== 'object') continue
    const key = String(item.id || `${item.timestampMillis}_${item.text}`)
    byId.set(key, item)
  }
  for (const bItem of cachedBaileys) {
    if (!bItem || typeof bItem !== 'object') continue
    const key = String(bItem.id || `${bItem.timestampMillis}_${bItem.text}`)
    const existing = byId.get(key)
    if (!existing) {
      byId.set(key, bItem)
    } else {
      const mergedDeliveryStatus = maxDeliveryStatus(existing.deliveryStatus, bItem.deliveryStatus)
      byId.set(key, {
        ...existing,
        ...bItem,
        ...(mergedDeliveryStatus ? { deliveryStatus: mergedDeliveryStatus } : {}),
        ...(existing.audioTranscription || bItem.audioTranscription
          ? { audioTranscription: existing.audioTranscription || bItem.audioTranscription }
          : {}),
        ...(existing.imageClassification || bItem.imageClassification
          ? { imageClassification: existing.imageClassification || bItem.imageClassification }
          : {}),
        ...(existing.receiptValidation || bItem.receiptValidation
          ? { receiptValidation: existing.receiptValidation || bItem.receiptValidation }
          : {}),
        ...(existing.linkedOrderId || bItem.linkedOrderId
          ? { linkedOrderId: existing.linkedOrderId || bItem.linkedOrderId }
          : {}),
        ...(existing.quotedText || bItem.quotedText
          ? { quotedText: bItem.quotedText || existing.quotedText }
          : {}),
        ...(existing.quotedMessageId || bItem.quotedMessageId
          ? { quotedMessageId: bItem.quotedMessageId || existing.quotedMessageId }
          : {}),
        ...(typeof bItem.quotedFromMe === 'boolean'
          ? { quotedFromMe: bItem.quotedFromMe }
          : typeof existing.quotedFromMe === 'boolean'
            ? { quotedFromMe: existing.quotedFromMe }
            : {}),
        ...(existing.isStoryReply || bItem.isStoryReply ? { isStoryReply: true } : {}),
        text:
          String(bItem.text || '').length >= String(existing.text || '').length
            ? bItem.text
            : existing.text,
      })
    }
  }

  const allItems = Array.from(byId.values())
  const allBaileysItems = allItems.filter((x) => x?.source === 'baileys')

  return allItems
    .filter((item) => !isRedundantAndroidEcho(item, allBaileysItems))
    .sort((a, b) => Number(a?.timestampMillis || 0) - Number(b?.timestampMillis || 0))
    .slice(-MAX_CHAT_HISTORY)
}

function unwrapWaMessage(raw: any): any {
  let cur = raw
  for (let i = 0; i < 5 && cur; i++) {
    if (cur.ephemeralMessage?.message) cur = cur.ephemeralMessage.message
    else if (cur.viewOnceMessage?.message) cur = cur.viewOnceMessage.message
    else if (cur.viewOnceMessageV2?.message) cur = cur.viewOnceMessageV2.message
    else if (cur.viewOnceMessageV2Extension?.message) cur = cur.viewOnceMessageV2Extension.message
    else if (cur.documentWithCaptionMessage?.message) cur = cur.documentWithCaptionMessage.message
    else if (cur.editedMessage?.message) cur = cur.editedMessage.message
    else if (cur.deviceSentMessage?.message) cur = cur.deviceSentMessage.message
    else if (cur.associatedChildMessage?.message) cur = cur.associatedChildMessage.message
    else if (cur.botInvokeMessage?.message) cur = cur.botInvokeMessage.message
    else break
  }
  return cur
}

function normalizeJidUserPart(jid?: string | null): string {
  const clean = String(jid || '').trim()
  if (!clean) return ''
  return clean.split('@')[0].split(':')[0].replace(/\D/g, '')
}

function extractQuotedContextFromMessage(
  msg: proto.IWebMessageInfo,
  selfJids?: Array<string | null | undefined>
): {
  quotedText?: string
  quotedMessageId?: string
  quotedFromMe?: boolean
  isStoryReply?: boolean
} {
  const m = msg.message
  if (!m) return {}

  const inner = unwrapWaMessage(m)
  if (!inner) return {}

  const ctx =
    inner.extendedTextMessage?.contextInfo ||
    inner.imageMessage?.contextInfo ||
    inner.videoMessage?.contextInfo ||
    inner.audioMessage?.contextInfo ||
    inner.stickerMessage?.contextInfo ||
    inner.documentMessage?.contextInfo ||
    inner.locationMessage?.contextInfo ||
    null

  if (!ctx) return {}

  const isStoryReply = String(ctx.remoteJid || '') === 'status@broadcast'
  const quotedMessageId = String(ctx.stanzaId || '').trim()
  const q = ctx.quotedMessage as any
  let quotedText = ''

  if (q) {
    const qInner =
      q.ephemeralMessage?.message ||
      q.viewOnceMessage?.message ||
      q.viewOnceMessageV2?.message ||
      q.documentWithCaptionMessage?.message ||
      q

    quotedText = String(
      qInner.conversation ||
        qInner.extendedTextMessage?.text ||
        qInner.imageMessage?.caption ||
        qInner.videoMessage?.caption ||
        qInner.documentMessage?.caption ||
        qInner.buttonsResponseMessage?.selectedDisplayText ||
        qInner.listResponseMessage?.title ||
        ''
    ).trim()

    if (!quotedText) {
      if (qInner.imageMessage) quotedText = '📷 Imagen'
      else if (qInner.videoMessage) quotedText = '🎬 Video'
      else if (qInner.audioMessage) quotedText = '🎵 Audio'
      else if (qInner.stickerMessage) quotedText = '💟 Sticker'
      else if (qInner.documentMessage) {
        const docName = String(qInner.documentMessage.fileName || '').trim()
        quotedText = docName ? `📄 ${docName}` : '📄 Documento'
      } else if (qInner.locationMessage) quotedText = '📍 Ubicación'
      else if (qInner.orderMessage) quotedText = '🛒 Pedido del catálogo'
      else if (qInner.contactMessage || qInner.contactsArrayMessage) quotedText = '👤 Contacto'
    }
  }

  let quotedFromMe: boolean | undefined
  const participant = String(ctx.participant || '').trim()
  if (participant && Array.isArray(selfJids) && selfJids.length > 0) {
    const participantUser = normalizeJidUserPart(participant)
    const selfUsers = selfJids.map(normalizeJidUserPart).filter(Boolean)
    if (participantUser && selfUsers.length > 0) {
      quotedFromMe = selfUsers.includes(participantUser)
    }
  }

  return {
    ...(quotedText ? { quotedText: quotedText.slice(0, 300) } : {}),
    ...(quotedMessageId ? { quotedMessageId } : {}),
    ...(typeof quotedFromMe === 'boolean' ? { quotedFromMe } : {}),
    ...(isStoryReply ? { isStoryReply: true } : {}),
  }
}

async function extractRichMessageContent(
  session: ManagedSession,
  msg: proto.IWebMessageInfo,
  logger: any
): Promise<ExtractedRichContent> {
  const m = msg.message
  if (!m) return { text: '', locationLink: null }

  const inner = unwrapWaMessage(m)
  if (!inner) return { text: '', locationLink: null }

  // 1. Ubicaciones (fijas o en tiempo real)
  if (inner.locationMessage) {
    const lat = inner.locationMessage.degreesLatitude
    const lng = inner.locationMessage.degreesLongitude
    if (typeof lat === 'number' && typeof lng === 'number') {
      const link = `https://www.google.com/maps?q=${lat},${lng}`
      const label = inner.locationMessage.name || inner.locationMessage.address || 'Ubicación enviada'
      return { text: `📍 ${label}: ${link}`, locationLink: link, mediaType: 'location' }
    }
  }

  if (inner.liveLocationMessage) {
    const lat = inner.liveLocationMessage.degreesLatitude
    const lng = inner.liveLocationMessage.degreesLongitude
    if (typeof lat === 'number' && typeof lng === 'number') {
      const link = `https://www.google.com/maps?q=${lat},${lng}`
      const caption = inner.liveLocationMessage.caption || 'Ubicación en tiempo real'
      return { text: `📍 ${caption}: ${link}`, locationLink: link, mediaType: 'location' }
    }
  }

  // 2. Contactos (individual o lista de contactos)
  if (inner.contactMessage) {
    const summary = parseVcardSummary(
      inner.contactMessage.displayName,
      inner.contactMessage.vcard
    )
    return { text: summary, locationLink: null, mediaType: 'contact' }
  }

  if (inner.contactsArrayMessage?.contacts?.length) {
    const lines = inner.contactsArrayMessage.contacts.map((c: any) =>
      parseVcardSummary(c.displayName, c.vcard)
    )
    return { text: lines.join('\n'), locationLink: null, mediaType: 'contact' }
  }

  // 3. Pedidos del catálogo de WhatsApp Business (orderMessage) y consultas de productos (productMessage)
  if (inner.orderMessage) {
    const orderMsg = inner.orderMessage
    const orderId = String(orderMsg.orderId || '').trim()
    const token = String(orderMsg.token || '').trim()
    const itemCount = Number(orderMsg.itemCount || 0)
    const rawTotal1000 = Number(orderMsg.totalAmount1000 || 0)
    const fallbackTotal = rawTotal1000 > 0 ? rawTotal1000 / 1000 : null
    const note = String(orderMsg.message || '').trim()

    let detailLines: string[] = []
    let detailTotal: number | null = fallbackTotal
    let thumbUrl: string | null = null

    if (orderMsg.thumbnail && orderMsg.thumbnail.length > 0) {
      thumbUrl = `data:image/jpeg;base64,${Buffer.from(orderMsg.thumbnail).toString('base64')}`
    }

    // 3a. Consultar detalles del pedido vía GraphQL HTTPS de WhatsApp (con respaldo por catálogo de tienda)
    if (session.socket) {
      const mexDetails = await fetchOrderDetailsViaMex(
        session,
        orderId,
        token,
        orderMsg.sellerJid,
        itemCount,
        rawTotal1000
      )
      if (mexDetails?.products?.length) {
        detailLines = mexDetails.products.map((p) => {
          const qty = Number(p.quantity || 1)
          const unitPrice = Number(p.price || 0) > 0 ? Number(p.price) / 1000 : null
          return `• ${qty}x ${p.name || 'Producto'}${
            unitPrice !== null ? ` ($${unitPrice.toFixed(2)})` : ''
          }`
        })
        if (!thumbUrl && mexDetails.products[0]?.imageUrl) {
          thumbUrl = mexDetails.products[0].imageUrl
        }
      }
      if (typeof mexDetails?.total === 'number' && mexDetails.total > 0) {
        detailTotal = mexDetails.total / 1000
      }
    }

    // 3b. Respaldo legacy getOrderDetails si MEX no devolvió líneas
    if (
      detailLines.length === 0 &&
      orderId &&
      token &&
      session.socket &&
      typeof session.socket.getOrderDetails === 'function'
    ) {
      try {
        const details = await session.socket.getOrderDetails(orderId, token)
        if (details?.products?.length) {
          detailLines = details.products.map((p: any) => {
            const qty = Number(p.quantity || 1)
            const unitPrice = Number(p.price || 0) > 0 ? Number(p.price) / 1000 : null
            return `• ${qty}x ${p.name || 'Producto'}${
              unitPrice !== null ? ` ($${unitPrice.toFixed(2)})` : ''
            }`
          })
        }
        if (typeof details?.price?.total === 'number' && details.price.total > 0) {
          detailTotal = details.price.total / 1000
        }
      } catch {
        // Ignorar fallo en endpoint legacy (501 feature-not-implemented)
      }
    }

    const parts: string[] = [
      `🛒 Pedido del catálogo de WhatsApp${itemCount > 0 ? ` (${itemCount} ítem${itemCount === 1 ? '' : 's'})` : ''}:`,
    ]
    if (detailLines.length > 0) {
      parts.push(...detailLines)
    } else if (orderMsg.orderTitle) {
      const storeName = String(session.state.connectedName || '').trim().toLowerCase()
      const cleanTitle = String(orderMsg.orderTitle).trim()
      if (cleanTitle && cleanTitle.toLowerCase() !== storeName) {
        parts.push(`• ${cleanTitle}`)
      }
    }
    if (detailTotal !== null) {
      parts.push(`Total catálogo: $${detailTotal.toFixed(2)}`)
    }
    if (note) {
      parts.push(`Nota: ${note}`)
    }

    return {
      text: parts.join('\n'),
      locationLink: null,
      mediaType: 'order',
      mediaUrl: thumbUrl,
    }
  }

  if (inner.productMessage?.product) {
    const prod = inner.productMessage.product
    const title = String(prod.title || 'Producto del catálogo').trim()
    const rawPrice1000 = Number(prod.priceAmount1000 || 0)
    const price = rawPrice1000 > 0 ? rawPrice1000 / 1000 : null
    const body = String(inner.productMessage.body || prod.description || '').trim()
    const summary = `🏷️ Producto del catálogo: ${title}${
      price !== null ? ` ($${price.toFixed(2)})` : ''
    }${body ? `\n${body}` : ''}`
    return {
      text: summary,
      locationLink: null,
      mediaType: 'order',
    }
  }

  // 4. Imágenes (ej. comprobantes de transferencia bancaria, fotos de productos/referencias)
  if (inner.imageMessage) {
    const imgMsg = inner.imageMessage
    const caption = String(imgMsg.caption || '').trim()
    const msgId = msg.key?.id || `img_${Date.now()}`
    let mediaUrl: string | null = null

    try {
      const { downloadMediaMessage } = await loadBaileys()
      const buffer = (await downloadMediaMessage(
        msg as any,
        'buffer',
        {},
        {
          logger,
          reuploadRequest: session.socket
            ? session.socket.updateMediaMessage
            : (async (m: any) => m),
        }
      )) as Buffer
      if (buffer && buffer.length > 0) {
        mediaUrl = await uploadWhatsAppMediaToStorage({
          businessId: session.businessId,
          fileName: `${msgId}.jpg`,
          buffer,
          contentType: imgMsg.mimetype || 'image/jpeg',
        })
      }
    } catch (err) {
      console.warn('[Baileys] Error descargando imagen, usando miniatura de respaldo:', err)
    }

    if (!mediaUrl && imgMsg.jpegThumbnail && imgMsg.jpegThumbnail.length > 0) {
      mediaUrl = `data:image/jpeg;base64,${Buffer.from(imgMsg.jpegThumbnail).toString('base64')}`
    }

    const text = caption ? `📷 ${caption}` : '📷 Imagen enviada'
    return {
      text,
      locationLink: caption ? extractLocationLinkFromText(caption) : null,
      mediaUrl,
      mediaType: 'image',
    }
  }

  // 5. Documentos / PDFs (ej. comprobantes de transferencia en PDF)
  if (inner.documentMessage) {
    const docMsg = inner.documentMessage
    const fileName = String(docMsg.fileName || docMsg.title || 'Documento').trim()
    const caption = String(docMsg.caption || '').trim()
    const msgId = msg.key?.id || `doc_${Date.now()}`
    let mediaUrl: string | null = null

    try {
      const { downloadMediaMessage } = await loadBaileys()
      const buffer = (await downloadMediaMessage(
        msg as any,
        'buffer',
        {},
        {
          logger,
          reuploadRequest: session.socket
            ? session.socket.updateMediaMessage
            : (async (m: any) => m),
        }
      )) as Buffer
      if (buffer && buffer.length > 0) {
        mediaUrl = await uploadWhatsAppMediaToStorage({
          businessId: session.businessId,
          fileName: `${msgId}_${fileName}`,
          buffer,
          contentType: docMsg.mimetype || 'application/octet-stream',
        })
      }
    } catch (err) {
      console.warn('[Baileys] Error descargando documento:', err)
    }

    const text = `📄 ${fileName}${caption ? ` — ${caption}` : ''}`
    return {
      text,
      locationLink: null,
      mediaUrl,
      mediaType: 'document',
      fileName,
    }
  }

  // 6. Notas de voz / Audios
  if (inner.audioMessage) {
    const secs = Number(inner.audioMessage.seconds || 0)
    const msgId = msg.key?.id || `aud_${Date.now()}`
    let mediaUrl: string | null = null

    try {
      const { downloadMediaMessage } = await loadBaileys()
      const buffer = (await downloadMediaMessage(
        msg as any,
        'buffer',
        {},
        {
          logger,
          reuploadRequest: session.socket
            ? session.socket.updateMediaMessage
            : (async (m: any) => m),
        }
      )) as Buffer
      if (buffer && buffer.length > 0) {
        mediaUrl = await uploadWhatsAppMediaToStorage({
          businessId: session.businessId,
          fileName: `${msgId}.ogg`,
          buffer,
          contentType: inner.audioMessage.mimetype || 'audio/ogg',
        })
      }
    } catch {
      // Ignorar fallo en audio
    }

    return {
      text: `🎤 Nota de voz${secs > 0 ? ` (${secs}s)` : ''}`,
      locationLink: null,
      mediaUrl,
      mediaType: 'audio',
    }
  }

  // 7. Videos, GIFs y Stickers
  const videoMsg = inner.videoMessage || (inner as any).ptvMessage
  if (videoMsg) {
    const isGif = Boolean(videoMsg.gifPlayback)
    const caption = String(videoMsg.caption || '').trim()
    const msgId = msg.key?.id || `vid_${Date.now()}`
    const fileLengthNum = Number(videoMsg.fileLength || 0)
    const MAX_VIDEO_BYTES = 20 * 1024 * 1024 // 20 MB
    let mediaUrl: string | null = null

    if (!fileLengthNum || fileLengthNum <= MAX_VIDEO_BYTES) {
      try {
        const { downloadMediaMessage } = await loadBaileys()
        const buffer = (await downloadMediaMessage(
          msg as any,
          'buffer',
          {},
          {
            logger,
            reuploadRequest: session.socket
              ? session.socket.updateMediaMessage
              : (async (m: any) => m),
          }
        )) as Buffer
        if (buffer && buffer.length > 0 && buffer.length <= MAX_VIDEO_BYTES) {
          const rawMime = String(videoMsg.mimetype || 'video/mp4').split(';')[0].trim()
          const ext = rawMime.includes('webm') ? 'webm' : 'mp4'
          mediaUrl = await uploadWhatsAppMediaToStorage({
            businessId: session.businessId,
            fileName: `${msgId}.${ext}`,
            buffer,
            contentType: rawMime || 'video/mp4',
          })
        }
      } catch (err) {
        console.warn('[Baileys] Error descargando video/GIF:', err)
      }
    }

    const defaultLabel = isGif ? '🎞️ GIF' : '🎥 Video enviado'
    return {
      text: caption ? `${isGif ? '🎞️' : '🎥'} ${caption}` : defaultLabel,
      locationLink: caption ? extractLocationLinkFromText(caption) : null,
      mediaUrl,
      mediaType: isGif ? 'gif' : 'video',
    }
  }

  if (inner.stickerMessage) {
    const msgId = msg.key?.id || `stk_${Date.now()}`
    let mediaUrl: string | null = null

    try {
      const { downloadMediaMessage } = await loadBaileys()
      const buffer = (await downloadMediaMessage(
        msg as any,
        'buffer',
        {},
        {
          logger,
          reuploadRequest: session.socket
            ? session.socket.updateMediaMessage
            : (async (m: any) => m),
        }
      )) as Buffer
      if (buffer && buffer.length > 0) {
        const info = detectStickerMediaInfo(
          buffer,
          inner.stickerMessage.mimetype,
          (inner.stickerMessage as any).isAnimated,
          (inner.stickerMessage as any).isLottie
        )
        mediaUrl = await uploadWhatsAppMediaToStorage({
          businessId: session.businessId,
          fileName: `${msgId}.${info.ext}`,
          buffer,
          contentType: info.contentType,
        })
      }
    } catch {
      // Ignorar fallo descargando sticker
    }

    return {
      text: '💟 Sticker',
      locationLink: null,
      mediaUrl,
      mediaType: 'sticker',
    }
  }

  // 8. Texto normal y respuestas a botones/listas
  const text = (
    inner.conversation ||
    inner.extendedTextMessage?.text ||
    inner.buttonsResponseMessage?.selectedDisplayText ||
    inner.listResponseMessage?.title ||
    inner.templateButtonReplyMessage?.selectedDisplayText ||
    ''
  ).trim()

  return {
    text,
    locationLink: text ? extractLocationLinkFromText(text) : null,
  }
}

function isSameLocalDay(millisA: number, millisB: number): boolean {
  const a = new Date(millisA)
  const b = new Date(millisB)
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

function legacySafeAuthKeyDocId(type: string, id: string): string {
  return `key_${type}_${id}`.replace(/[^a-zA-Z0-9_.-]/g, '_')
}

function safeAuthKeyDocId(type: string, id: string): string {
  if (/^[a-zA-Z0-9.-]+$/.test(id) && /^[a-zA-Z0-9-]+$/.test(type)) {
    return `key_${type}_${id}`
  }
  const safeType = String(type).replace(/[^a-zA-Z0-9_.-]/g, '_')
  const encodedId = Buffer.from(String(id), 'utf8').toString('base64url')
  return `key2_${safeType}_${encodedId}`
}

/**
 * AuthState de Baileys respaldado 100% en Firestore (compatible con Vercel Serverless,
 * donde /var/task es de solo lectura).
 */
async function useFirestoreAuthState(businessId: string): Promise<{
  state: AuthenticationState
  saveCreds: () => Promise<void>
  clearState: () => Promise<void>
  hasExistingCreds: boolean
}> {
  const { BufferJSON, initAuthCreds } = await loadBaileys()
  const db = ensureAdminDb()
  if (!db) {
    throw new Error('Firebase Admin no está disponible para guardar la sesión de WhatsApp')
  }

  const colRef = db
    .collection('businesses')
    .doc(toSafeFirestoreDocId(businessId))
    .collection('whatsappAuth')
  const credsDocRef = colRef.doc('creds')
  const keyCache = new Map<string, any>()

  const legacySafeDocId = legacySafeAuthKeyDocId
  const safeDocId = safeAuthKeyDocId

  let creds: AuthenticationCreds
  let hasExistingCreds = false

  try {
    const snap = await credsDocRef.get()
    if (snap.exists && snap.data()?.json) {
      creds = JSON.parse(String(snap.data()!.json), BufferJSON.reviver)
      hasExistingCreds = Boolean(creds?.registered || creds?.me?.id || creds?.account)
    } else {
      creds = initAuthCreds()
    }
  } catch {
    creds = initAuthCreds()
  }

  let credsSaveChain: Promise<void> = Promise.resolve()
  const saveCreds = async () => {
    const serialized = JSON.stringify(creds, BufferJSON.replacer)
    credsSaveChain = credsSaveChain
      .catch(() => {})
      .then(async () => {
        try {
          await credsDocRef.set(
            {
              json: serialized,
              updatedAtMillis: Date.now(),
            },
            { merge: true }
          )
        } catch (err) {
          console.warn('[Baileys FirestoreAuth] Error guardando creds:', err)
        }
      })
    return credsSaveChain
  }

  const clearState = async () => {
    keyCache.clear()
    try {
      while (true) {
        const snap = await colRef.limit(400).get()
        if (snap.empty) break
        const batch = db.batch()
        snap.docs.forEach((d) => batch.delete(d.ref))
        await batch.commit()
        if (snap.size < 400) break
      }
    } catch (err) {
      console.warn('[Baileys FirestoreAuth] Error limpiando sesión:', err)
    }
  }

  return {
    hasExistingCreds,
    saveCreds,
    clearState,
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const data: { [id: string]: SignalDataTypeMap[T] } = {}
          const missingIds: string[] = []
          const typeStr = String(type)

          for (const id of ids) {
            const cacheKey = `${typeStr}:${id}`
            if (keyCache.has(cacheKey)) {
              const cached = keyCache.get(cacheKey)
              if (cached !== null && cached !== undefined) {
                data[id] = cached
              }
            } else {
              missingIds.push(id)
            }
          }

          if (missingIds.length > 0) {
            await Promise.all(
              missingIds.map(async (id) => {
                const cacheKey = `${typeStr}:${id}`
                const primaryDocId = safeDocId(typeStr, id)
                const fallbackDocId = legacySafeDocId(typeStr, id)
                try {
                  let snap = await colRef.doc(primaryDocId).get()
                  if ((!snap.exists || !snap.data()?.json) && fallbackDocId !== primaryDocId) {
                    snap = await colRef.doc(fallbackDocId).get()
                  }
                  if (snap.exists && snap.data()?.json) {
                    const parsed = JSON.parse(String(snap.data()!.json), BufferJSON.reviver)
                    keyCache.set(cacheKey, parsed)
                    data[id] = parsed
                  } else {
                    keyCache.set(cacheKey, null)
                  }
                } catch {
                  // Ignorar error individual de lectura
                }
              })
            )
          }

          return data
        },
        set: async (data: any) => {
          let batch = db.batch()
          let ops = 0

          const flushBatch = async () => {
            if (ops === 0) return
            try {
              await batch.commit()
            } catch (err) {
              console.warn('[Baileys FirestoreAuth] Error guardando keys batch:', err)
            }
            batch = db.batch()
            ops = 0
          }

          for (const category in data) {
            const catData = data[category]
            if (!catData) continue
            for (const id in catData) {
              const value = catData[id]
              const cacheKey = `${category}:${id}`
              const primaryDocId = safeDocId(category, id)
              const fallbackDocId = legacySafeDocId(category, id)
              const docRef = colRef.doc(primaryDocId)
              if (value) {
                keyCache.set(cacheKey, value)
                batch.set(docRef, {
                  json: JSON.stringify(value, BufferJSON.replacer),
                  updatedAtMillis: Date.now(),
                })
                ops++
              } else {
                keyCache.set(cacheKey, null)
                batch.delete(docRef)
                ops++
                if (fallbackDocId !== primaryDocId) {
                  batch.delete(colRef.doc(fallbackDocId))
                  ops++
                }
              }
              if (ops >= 400) {
                await flushBatch()
              }
            }
          }

          await flushBatch()
        },
      },
    },
  }
}

const MANAGER_VERSION = 44
const FALLBACK_WA_WEB_VERSION: [number, number, number] = [2, 3000, 1056616254]
const WA_VERSION_CACHE_TTL_MS = 30 * 60 * 1000

function createSimpleRetryCache() {
  const store = new Map<string, any>()
  return {
    get: <T>(key: string): T | undefined => store.get(key) as T | undefined,
    set: <T>(key: string, value: T): void => {
      store.set(key, value)
      if (store.size > 2000) {
        const first = store.keys().next().value
        if (first !== undefined) store.delete(first)
      }
    },
    del: (key: string): void => {
      store.delete(key)
    },
    flushAll: (): void => {
      store.clear()
    },
  }
}

function isNewerWaVersion(
  candidate: [number, number, number],
  baseline: [number, number, number]
): boolean {
  for (let i = 0; i < 3; i++) {
    if (candidate[i] !== baseline[i]) return candidate[i] > baseline[i]
  }
  return false
}

// Neutralizar timers huérfanos de instancias anteriores (v1..v6) tras Hot Reload en Next.js dev
const globalForTimerPatch = globalThis as unknown as {
  __fuddiOrigSetTimeout?: typeof globalThis.setTimeout
}
if (!globalForTimerPatch.__fuddiOrigSetTimeout) {
  globalForTimerPatch.__fuddiOrigSetTimeout = globalThis.setTimeout.bind(globalThis)
  globalThis.setTimeout = ((fn: any, delay?: number, ...args: any[]) => {
    if (
      delay === 2500 &&
      typeof fn === 'function' &&
      String(fn).includes('connect(businessId')
    ) {
      return globalForTimerPatch.__fuddiOrigSetTimeout!(() => {}, 0)
    }
    return globalForTimerPatch.__fuddiOrigSetTimeout!(fn, delay, ...args)
  }) as typeof globalThis.setTimeout
}

class WhatsAppBaileysManager {
  public readonly version = MANAGER_VERSION
  private sessions = new Map<string, ManagedSession>()
  private lidToPhoneCache = new Map<string, string>()
  private phoneToLidCache = new Map<string, string>()
  private waPhoneExistsCache = new Map<string, { exists: boolean; jid: string | null; checkedAt: number }>()
  private waCheckTimestamps: number[] = []
  private processedAdminMsgIds = new Set<string>()
  private adminDebounceBuffers = new Map<
    string,
    {
      timer: ReturnType<typeof setTimeout>
      session: ManagedSession
      sock: WASocket
      remoteJid: string
      senderPhone: string
      lidFallback: string
      senderName?: string
      quotedText?: string
      items: Array<{
        text: string
        isCaptionlessImage?: boolean
      }>
      attachedImages: AdminAttachedImage[]
      generation: number
    }
  >()
  private adminLatestGeneration = new Map<string, number>()
  private adminInFlightBatches = new Map<
    string,
    {
      generation: number
      items: Array<{ text: string; isCaptionlessImage?: boolean }>
      attachedImages: AdminAttachedImage[]
      quotedText?: string
    }
  >()
  private profilePicCheckedAt = new Map<string, number>()
  private profilePicInFlight = new Set<string>()
  private logger = pino({ level: 'warn' })
  private cachedWaVersion: { version: [number, number, number]; fetchedAt: number } | null = null

  private async fetchAndStoreProfilePictureForJid(params: {
    session: ManagedSession
    docRef: FirebaseFirestore.DocumentReference
    docId: string
    candidateJids: Array<string | null | undefined>
    existingData?: Record<string, any> | null
    force?: boolean
  }): Promise<string | null> {
    const { session, docRef, docId, candidateJids, existingData, force = false } = params
    const sock = session.socket
    if (!sock || session.state.status !== 'connected') return null

    const safeBizId = toSafeFirestoreDocId(session.businessId)
    const cacheKey = `${safeBizId}:${docId}`
    if (this.profilePicInFlight.has(cacheKey)) return null

    const existingUrl =
      typeof existingData?.profilePictureUrl === 'string' && existingData.profilePictureUrl.trim()
        ? existingData.profilePictureUrl.trim()
        : null
    const persistedCheckedAt = Number(existingData?.profilePictureUpdatedAtMillis || 0)
    const memCheckedAt = this.profilePicCheckedAt.get(cacheKey) || 0
    const lastCheckedAt = Math.max(persistedCheckedAt, memCheckedAt)
    const ttlMs = existingUrl ? 24 * 60 * 60 * 1000 : 6 * 60 * 60 * 1000

    if (!force && lastCheckedAt > 0 && Date.now() - lastCheckedAt < ttlMs) {
      return existingUrl
    }

    const jids = Array.from(
      new Set(
        candidateJids
          .map((j) => String(j || '').trim())
          .filter(
            (j) =>
              Boolean(j) &&
              (j.endsWith('@s.whatsapp.net') || j.endsWith('@lid')) &&
              j !== 'status@broadcast'
          )
      )
    )
    if (jids.length === 0) return existingUrl

    this.profilePicInFlight.add(cacheKey)
    this.profilePicCheckedAt.set(cacheKey, Date.now())

    try {
      let rawWaPicUrl: string | null = null
      for (const jid of jids) {
        try {
          const url = await sock.profilePictureUrl(jid, 'image')
          if (typeof url === 'string' && url.trim()) {
            rawWaPicUrl = url.trim()
            break
          }
        } catch {
          try {
            const previewUrl = await sock.profilePictureUrl(jid, 'preview')
            if (typeof previewUrl === 'string' && previewUrl.trim()) {
              rawWaPicUrl = previewUrl.trim()
              break
            }
          } catch {
            // Contacto sin foto o privacidad activada; intentar siguiente JID si hay
          }
        }
      }

      const nowMs = Date.now()
      let storedUrl: string | null = existingUrl

      if (rawWaPicUrl) {
        const uploaded = await cacheExternalProfilePictureToStorage({
          businessId: safeBizId,
          docId,
          sourceUrl: rawWaPicUrl,
        })
        if (uploaded) {
          storedUrl = uploaded
        }
      }

      const updatePayload: Record<string, any> = {
        profilePictureUpdatedAtMillis: nowMs,
      }
      if (storedUrl) {
        updatePayload.profilePictureUrl = storedUrl
      }
      await docRef.set(updatePayload, { merge: true }).catch(() => {})
      return storedUrl
    } finally {
      this.profilePicInFlight.delete(cacheKey)
    }
  }

  public async refreshConversationProfilePicture(params: {
    businessId: string
    docId: string
    phone?: string
    force?: boolean
  }): Promise<{ ok: boolean; profilePictureUrl?: string | null }> {
    const { businessId, docId, phone, force = false } = params
    const session = this.getOrCreateSession(businessId)
    if (!session.socket || session.state.status !== 'connected') {
      return { ok: false }
    }
    const db = ensureAdminDb()
    if (!db) return { ok: false }

    const safeBizId = toSafeFirestoreDocId(businessId)
    const docRef = db
      .collection('businesses')
      .doc(safeBizId)
      .collection('whatsappPending')
      .doc(docId)

    const snap = await docRef.get().catch(() => null)
    const data = snap?.exists ? snap.data() || {} : {}
    if (data.channel === 'instagram' || docId.startsWith('ig:')) {
      return { ok: false }
    }

    const candidateJids: Array<string | null> = [
      typeof data.whatsappJid === 'string' ? data.whatsappJid : null,
      ecuadorPhoneToJid(phone || data.phone || data.rawPhone || '', null),
    ]

    const url = await this.fetchAndStoreProfilePictureForJid({
      session,
      docRef,
      docId,
      candidateJids,
      existingData: data,
      force,
    })
    return { ok: true, profilePictureUrl: url }
  }

  private async backfillMissingProfilePictures(session: ManagedSession): Promise<void> {
    try {
      const db = ensureAdminDb()
      if (!db || !session.socket || session.state.status !== 'connected') return

      const safeBizId = toSafeFirestoreDocId(session.businessId)
      const colRef = db
        .collection('businesses')
        .doc(safeBizId)
        .collection('whatsappPending')

      const snap = await colRef.orderBy('timestampMillis', 'desc').limit(25).get()
      for (const docSnap of snap.docs) {
        if (!session.socket || session.state.status !== 'connected') break
        const data = docSnap.data() || {}
        if (data.channel === 'instagram' || data.sourcePackage === 'instagram' || docSnap.id.startsWith('ig:')) {
          continue
        }
        const existingUrl =
          typeof data.profilePictureUrl === 'string' && data.profilePictureUrl.trim()
            ? data.profilePictureUrl.trim()
            : ''
        const lastChecked = Number(data.profilePictureUpdatedAtMillis || 0)
        const ttl = existingUrl ? 24 * 60 * 60 * 1000 : 6 * 60 * 60 * 1000
        if (lastChecked > 0 && Date.now() - lastChecked < ttl) continue

        const candidateJids: Array<string | null> = [
          typeof data.whatsappJid === 'string' ? data.whatsappJid : null,
          ecuadorPhoneToJid(String(data.phone || data.rawPhone || ''), null),
        ]

        await this.fetchAndStoreProfilePictureForJid({
          session,
          docRef: docSnap.ref,
          docId: docSnap.id,
          candidateJids,
          existingData: data,
        }).catch(() => {})

        await new Promise((resolve) => setTimeout(resolve, 350))
      }
    } catch {
      // Ignorar errores en backfill en segundo plano
    }
  }

  private async resolveLatestWaVersion(
    baileys: BaileysModule,
    forceRefresh = false
  ): Promise<[number, number, number]> {
    if (
      !forceRefresh &&
      this.cachedWaVersion &&
      Date.now() - this.cachedWaVersion.fetchedAt < WA_VERSION_CACHE_TTL_MS
    ) {
      return this.cachedWaVersion.version
    }

    let resolved: [number, number, number] = FALLBACK_WA_WEB_VERSION

    try {
      const fetchWaWeb = (baileys as any).fetchLatestWaWebVersion
      if (typeof fetchWaWeb === 'function') {
        const waLatest = await fetchWaWeb({})
        if (
          Array.isArray(waLatest?.version) &&
          waLatest.version.length === 3 &&
          waLatest.isLatest !== false
        ) {
          resolved = waLatest.version as [number, number, number]
        }
      }
    } catch {
      // Fallback abajo
    }

    if (resolved === FALLBACK_WA_WEB_VERSION) {
      try {
        const fetchBaileys = baileys.fetchLatestBaileysVersion
        if (typeof fetchBaileys === 'function') {
          const baileysLatest = await fetchBaileys()
          if (
            Array.isArray(baileysLatest?.version) &&
            baileysLatest.version.length === 3 &&
            isNewerWaVersion(
              baileysLatest.version as [number, number, number],
              FALLBACK_WA_WEB_VERSION
            )
          ) {
            resolved = baileysLatest.version as [number, number, number]
          }
        }
      } catch {
        // Usar FALLBACK_WA_WEB_VERSION
      }
    }

    this.cachedWaVersion = { version: resolved, fetchedAt: Date.now() }
    return resolved
  }

  public shutdownForUpgrade() {
    for (const s of this.sessions.values()) {
      s.manualDisconnect = true
      try {
        if (s.reconnectTimer) clearTimeout(s.reconnectTimer)
      } catch {}
      try {
        for (const docId of Array.from(s.aiDebounceTimers.keys())) {
          this.cancelPendingAiDebounce(s, docId)
        }
        for (const docId of Array.from(s.aiDelayTimers.keys())) {
          this.cancelPendingAiDebounce(s, docId)
        }
      } catch {}
      try {
        s.firestoreUnsub?.()
      } catch {}
      try {
        s.excludedUnsub?.()
        s.adminOrdersUnsub?.()
        if (s.adminFollowUpInterval) {
          clearInterval(s.adminFollowUpInterval)
          s.adminFollowUpInterval = null
        }
        if (s.aiPauseSweepInterval) {
          clearInterval(s.aiPauseSweepInterval)
          s.aiPauseSweepInterval = null
        }
        s.deliveredOrdersUnsub?.()
      } catch {}
      try {
        s.socket?.ev?.removeAllListeners?.('connection.update')
        s.socket?.ev?.removeAllListeners?.('messages.upsert')
        s.socket?.ev?.removeAllListeners?.('messages.update')
        s.socket?.ev?.removeAllListeners?.('messages.reaction')
        s.socket?.ev?.removeAllListeners?.('chats.update')
        s.socket?.ev?.removeAllListeners?.('presence.update')
        s.socket?.ev?.removeAllListeners?.('creds.update')
      } catch {}
      try {
        s.socket?.end?.(undefined)
      } catch {}
    }
    for (const timer of this.storeOrderFollowUpTimers.values()) {
      clearTimeout(timer)
    }
    this.storeOrderFollowUpTimers.clear()
    this.sessions.clear()
  }

  private async resolvePhoneFromLid(businessId: string, rawLidOrJid: string): Promise<string | null> {
    const lidDigits = String(rawLidOrJid || '').split('@')[0].split(':')[0].replace(/\D/g, '')
    if (!lidDigits || !isWhatsAppLidDigits(lidDigits)) return null
    const cacheKey = `${businessId}:${lidDigits}`
    if (this.lidToPhoneCache.has(cacheKey)) {
      return this.lidToPhoneCache.get(cacheKey) || null
    }
    const db = ensureAdminDb()
    if (!db) return null
    try {
      const authCol = db
        .collection('businesses')
        .doc(toSafeFirestoreDocId(businessId))
        .collection('whatsappAuth')
      const keyId = `${lidDigits}_reverse`
      const primaryId = safeAuthKeyDocId('lid-mapping', keyId)
      const legacyId = legacySafeAuthKeyDocId('lid-mapping', keyId)
      let snap = await authCol.doc(primaryId).get()
      if ((!snap.exists || !snap.data()?.json) && legacyId !== primaryId) {
        snap = await authCol.doc(legacyId).get()
      }
      if (snap.exists && snap.data()?.json) {
        const parsed = String(JSON.parse(String(snap.data()!.json)) || '').replace(/\D/g, '')
        const norm = normalizeEcuadorPhone(parsed)
        if (norm.length >= 9 && !isWhatsAppLidDigits(norm)) {
          this.lidToPhoneCache.set(cacheKey, norm)
          this.phoneToLidCache.set(`${businessId}:${norm}`, `${lidDigits}@lid`)
          return norm
        }
      }
    } catch {
      // Ignorar
    }
    return null
  }

  private async resolveLidFromPhone(businessId: string, normPhone: string): Promise<string | null> {
    const clean = normalizeEcuadorPhone(normPhone)
    if (!clean || isWhatsAppLidDigits(clean)) return null
    const cacheKey = `${businessId}:${clean}`
    if (this.phoneToLidCache.has(cacheKey)) {
      return this.phoneToLidCache.get(cacheKey) || null
    }
    const intl = ecuadorPhoneToIntlDigits(clean)
    const db = ensureAdminDb()
    if (!db || !intl) return null
    try {
      const authCol = db
        .collection('businesses')
        .doc(toSafeFirestoreDocId(businessId))
        .collection('whatsappAuth')
      const primaryId = safeAuthKeyDocId('lid-mapping', intl)
      const legacyId = legacySafeAuthKeyDocId('lid-mapping', intl)
      let snap = await authCol.doc(primaryId).get()
      if ((!snap.exists || !snap.data()?.json) && legacyId !== primaryId) {
        snap = await authCol.doc(legacyId).get()
      }
      if (snap.exists && snap.data()?.json) {
        const lidDigits = String(JSON.parse(String(snap.data()!.json)) || '').replace(/\D/g, '')
        if (lidDigits) {
          const lidJid = `${lidDigits}@lid`
          this.phoneToLidCache.set(cacheKey, lidJid)
          this.lidToPhoneCache.set(`${businessId}:${lidDigits}`, clean)
          return lidJid
        }
      }
    } catch {
      // Ignorar
    }
    return null
  }

  private getOrCreateSession(businessId: string): ManagedSession {
    let session = this.sessions.get(businessId)
    if (!session) {
      session = {
        businessId,
        socket: null,
        state: {
          businessId,
          status: 'disconnected',
          qrDataUrl: null,
          pairingCode: null,
          connectedPhone: null,
          connectedName: null,
          lastError: null,
          updatedAtMillis: Date.now(),
        },
        firestoreUnsub: null,
        excludedUnsub: null,
        deliveredOrdersUnsub: null,
        processedDeliveredOrderIds: new Set(),
        excludedPhones: new Set(),
        processedReplyIds: new Set(),
        sentByBridgeMsgIds: new Set(),
        waMsgIdToDocId: new Map(),
        pendingStatusByWaMsgId: new Map(),
        baileysHistoryByDoc: new Map(),
        repairingDocIds: new Set(),
        knownContactJids: new Set(),
        contactsPersistTimer: null,
        presenceClearTimers: new Map(),
        subscribedPresenceJids: new Map(),
        reconnectTimer: null,
        reconnectAttempts: 0,
        outgoingSendTimestamps: [],
        autoReplyCooldowns: new Map(),
        aiDebounceTimers: new Map(),
        aiDelayTimers: new Map(),
        aiLatestGeneration: new Map(),
        aiInFlightPromises: new Map(),
        aiPendingReceiptNotes: new Map(),
        isConnecting: false,
        manualDisconnect: false,
        stateWaiters: [],
      }
      this.sessions.set(businessId, session)
    }
    return session
  }

  private notifyStateWaiters(session: ManagedSession) {
    const waiters = session.stateWaiters.splice(0, session.stateWaiters.length)
    waiters.forEach((fn) => {
      try {
        fn()
      } catch {
        // Ignorar
      }
    })
  }

  private waitForStateChange(session: ManagedSession, timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      const timer = setTimeout(finish, timeoutMs)
      session.stateWaiters.push(() => {
        clearTimeout(timer)
        finish()
      })
    })
  }

  public async getStateAsync(businessId: string, holdMs = 0): Promise<BaileysBusinessState> {
    const session = this.getOrCreateSession(businessId)

    // Si en memoria está desconectado (y no fue por ceder la conexión ante otra instancia activa), revisar si hay credenciales en Firestore
    if (
      session.state.status === 'disconnected' &&
      !session.isConnecting &&
      !session.manualDisconnect &&
      session.state.lastError !== 'Conflict (440)'
    ) {
      try {
        const { hasExistingCreds } = await useFirestoreAuthState(businessId)
        if (hasExistingCreds) {
          await this.connect(businessId, { waitMs: Math.max(holdMs, 8000) })
          return session.state
        }
      } catch {
        // Ignorar
      }
    }

    // En Vercel Serverless, mientras el modal está esperando que el usuario escanee el QR o ingrese el código,
    // mantener viva la petición HTTP unos segundos permite que el WebSocket complete el handshake
    if (
      holdMs > 0 &&
      (session.state.status === 'qr' || session.state.status === 'connecting')
    ) {
      await this.waitForStateChange(session, Math.min(holdMs, 12000))
    }

    return session.state
  }

  private async persistConnectionState(session: ManagedSession) {
    session.state.updatedAtMillis = Date.now()
    this.notifyStateWaiters(session)
    const db = ensureAdminDb()
    if (!db) return
    try {
      await db
        .collection('businesses')
        .doc(toSafeFirestoreDocId(session.businessId))
        .collection('whatsappConnection')
        .doc('status')
        .set(
          {
            status: session.state.status,
            qrDataUrl: session.state.qrDataUrl,
            pairingCode: session.state.pairingCode,
            connectedPhone: session.state.connectedPhone,
            connectedName: session.state.connectedName,
            lastError: session.state.lastError,
            updatedAtMillis: session.state.updatedAtMillis,
            mode: 'baileys',
          },
          { merge: true }
        )
    } catch (err) {
      console.warn('[Baileys] Error guardando estado en Firestore:', err)
    }
  }

  private setupFirestoreListeners(session: ManagedSession) {
    const db = ensureAdminDb()
    if (!db) return

    // Para la sesión del Administrador (__fuddi_admin__), escuchar nuevas órdenes en Firestore
    // para notificar automáticamente por WhatsApp a la tienda (igual que el bot de Telegram)
    if (session.businessId === ADMIN_WHATSAPP_SESSION_ID) {
      if (!session.adminOrdersUnsub) {
        const listenSince = new Date()
        session.adminOrdersUnsub = db
          .collection('orders')
          .where('createdAt', '>=', listenSince)
          .onSnapshot(
            (snap) => {
              snap.docChanges().forEach((change) => {
                if (change.type !== 'added') return
                const orderData = change.doc.data() || {}
                const orderId = change.doc.id
                const targetBizIds = Array.from(
                  new Set(
                    [
                      orderData.businessId,
                      ...(Array.isArray(orderData.businessIds) ? orderData.businessIds : []),
                      ...(Array.isArray(orderData.items)
                        ? orderData.items.map((it: any) => it?.originalBusinessId).filter(Boolean)
                        : []),
                    ].filter(Boolean)
                  )
                )
                for (const targetBizId of targetBizIds) {
                  void this.notifyStoreNewOrderViaAdminWhatsApp({
                    businessId: String(targetBizId),
                    orderId,
                    orderData,
                  })
                }
              })
            },
            (err) => {
              console.warn('[Baileys Admin] Error en listener de nuevas órdenes:', err)
            }
          )
      }
      if (!session.adminFollowUpInterval) {
        session.adminFollowUpInterval = setInterval(() => {
          void this.sweepPendingStoreOrderFollowUps()
        }, 60_000)
      }
      // Continuar: el Administrador también tiene buzón de Mensajes (excluidos y respuestas pendientes)
    }

    if (session.businessId !== ADMIN_WHATSAPP_SESSION_ID && !session.aiPauseSweepInterval) {
      session.aiPauseSweepInterval = setInterval(() => {
        void this.sweepExpiredAiPauses(session)
      }, 60_000)
    }

    if (!session.excludedUnsub) {
      session.excludedUnsub = db
        .collection('businesses')
        .doc(toSafeFirestoreDocId(session.businessId))
        .collection('whatsappExcluded')
        .onSnapshot(
          (snap) => {
            const next = new Set<string>()
            snap.docs.forEach((d) => {
              const data = d.data() || {}
              const norm = normalizeEcuadorPhone(data.phone)
              if (norm.length >= 9) next.add(norm)
            })
            session.excludedPhones = next
          },
          (err) => console.warn('[Baileys] Error escuchando whatsappExcluded:', err)
        )
    }

    if (!session.firestoreUnsub) {
      session.firestoreUnsub = db
        .collection('businesses')
        .doc(toSafeFirestoreDocId(session.businessId))
        .collection('whatsappPending')
        .onSnapshot(
          (snap) => {
            if (session.state.status !== 'connected' || !session.socket) return
            snap.docs.forEach((docSnap) => {
              const data = docSnap.data() || {}

              // 1. Si Android sobrescribió chatHistory borrando mensajes enriquecidos de Baileys o agregando ecos genéricos ("🛒 Recibiste una solicitud de pedido."), restaurarlos
              if (
                session.baileysHistoryByDoc.has(docSnap.id) &&
                !session.repairingDocIds.has(docSnap.id)
              ) {
                const currentHistory: any[] = Array.isArray(data.chatHistory) ? data.chatHistory : []
                const repairedHistory = mergeWithBaileysRichHistory(
                  session,
                  docSnap.id,
                  currentHistory
                )
                const currentJson = JSON.stringify(
                  currentHistory.map((x) => ({
                    id: x?.id,
                    text: x?.text,
                    mediaUrl: x?.mediaUrl || null,
                    mediaType: x?.mediaType || null,
                  }))
                )
                const repairedJson = JSON.stringify(
                  repairedHistory.map((x) => ({
                    id: x?.id,
                    text: x?.text,
                    mediaUrl: x?.mediaUrl || null,
                    mediaType: x?.mediaType || null,
                  }))
                )
                if (currentJson !== repairedJson) {
                  session.repairingDocIds.add(docSnap.id)
                  const lastIncoming = [...repairedHistory]
                    .reverse()
                    .find((x) => !x?.fromMe && x?.text)
                  const updatePayload: Record<string, any> = {
                    chatHistory: repairedHistory,
                  }
                  if (lastIncoming?.text) {
                    updatePayload.lastMessage = lastIncoming.text
                  }
                  void docSnap.ref
                    .set(updatePayload, { merge: true })
                    .catch(() => {})
                    .finally(() => {
                      session.repairingDocIds.delete(docSnap.id)
                    })
                }
              }

              // Seguridad: el envío de mensajes ya no se dispara automáticamente por escritura en Firestore (pendingReply),
              // sino exclusivamente mediante la API autenticada (/api/whatsapp/bridge con Firebase ID Token + x-worker-secret).
            })
          },
          (err) => console.warn('[Baileys] Error escuchando whatsappPending:', err)
        )
    }
  }

  public async connect(
    businessId: string,
    options?: { pairingPhone?: string; waitMs?: number }
  ): Promise<BaileysBusinessState> {
    const session = this.getOrCreateSession(businessId)
    session.manualDisconnect = false
    const pairingPhone = options?.pairingPhone?.trim() || ''
    const waitMs = typeof options?.waitMs === 'number' ? options.waitMs : 12000

    // Si ya está conectado, devolver directo
    if (session.state.status === 'connected' && session.socket) {
      return session.state
    }

    // Si ya está en estado QR y ahora pidió código de emparejamiento por teléfono sobre el mismo socket activo
    if (pairingPhone && session.socket && session.state.status === 'qr') {
      const intlPhone = ecuadorPhoneToIntlDigits(pairingPhone)
      if (!intlPhone) {
        session.state.lastError = 'Ingresa un número celular válido (ej. 0991234567)'
        await this.persistConnectionState(session)
        return session.state
      }
      try {
        const code = await session.socket.requestPairingCode(intlPhone)
        session.state.pairingCode = code
        session.state.lastError = null
        await this.persistConnectionState(session)
      } catch (err: any) {
        session.state.lastError = err?.message || 'No se pudo generar el código de vinculación'
        await this.persistConnectionState(session)
      }
      return session.state
    }

    if (session.isConnecting) {
      if (waitMs > 0) {
        const deadline = Date.now() + waitMs
        while (session.isConnecting && session.state.status === 'connecting' && Date.now() < deadline) {
          const remaining = deadline - Date.now()
          if (remaining <= 0) break
          await this.waitForStateChange(session, remaining)
        }
      }
      return session.state
    }

    session.isConnecting = true
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer)
      session.reconnectTimer = null
    }

    session.state.status = 'connecting'
    session.state.lastError = null
    if (!pairingPhone) {
      session.state.pairingCode = null
    }
    await this.persistConnectionState(session)

    try {
      const baileys = await loadBaileys()
      const makeWASocket = baileys.makeWASocket || baileys.default
      const { DisconnectReason } = baileys
      const { state, saveCreds, clearState } = await useFirestoreAuthState(businessId)
      const version = await this.resolveLatestWaVersion(baileys)
      console.log(
        `[Baileys] Conectando business=${businessId} waVersion=${version.join('.')}`
      )

      try {
        if (session.socket) {
          session.socket.ev?.removeAllListeners?.('connection.update')
          session.socket.ev?.removeAllListeners?.('messages.upsert')
          session.socket.ev?.removeAllListeners?.('messages.update')
          session.socket.ev?.removeAllListeners?.('messages.reaction')
          session.socket.ev?.removeAllListeners?.('chats.update')
          session.socket.ev?.removeAllListeners?.('presence.update')
          session.socket.ev?.removeAllListeners?.('creds.update')
          session.socket.end?.(undefined)
          session.socket = null
        }
      } catch {
        // Ignorar
      }

      const sock = makeWASocket({
        version,
        auth: state,
        logger: this.logger as any,
        printQRInTerminal: false,
        browser: ['Ubuntu', 'Chrome', '20.0.04'],
        syncFullHistory: false,
        ...(businessId === ADMIN_WHATSAPP_SESSION_ID
          ? { shouldSyncHistoryMessage: () => false }
          : {}),
        fireInitQueries: false,
        markOnlineOnConnect: false,
        msgRetryCounterCache: createSimpleRetryCache() as any,
      })

      session.socket = sock
      this.setupFirestoreListeners(session)

      sock.ev.on('creds.update', saveCreds)

      let pairingRequestedForSocket = false

      sock.ev.on('connection.update', async (update) => {
        if (session.socket !== sock) return
        const { connection, lastDisconnect, qr } = update

        if (qr) {
          session.isConnecting = false
          try {
            const qrDataUrl = await QRCode.toDataURL(qr, {
              margin: 2,
              width: 280,
              color: { dark: '#0f172a', light: '#ffffff' },
            })
            session.state.status = 'qr'
            session.state.qrDataUrl = qrDataUrl

            // Si solicitó vincular por número de teléfono, pedir el código de 8 caracteres
            if (pairingPhone && !pairingRequestedForSocket && !sock.authState.creds.registered) {
              pairingRequestedForSocket = true
              const intlPhone = ecuadorPhoneToIntlDigits(pairingPhone)
              if (intlPhone) {
                try {
                  const code = await sock.requestPairingCode(intlPhone)
                  session.state.pairingCode = code
                } catch (pairErr: any) {
                  console.warn('[Baileys] Error solicitando pairingCode:', pairErr)
                  session.state.lastError =
                    pairErr?.message || 'No se pudo obtener el código por número'
                }
              }
            }

            await this.persistConnectionState(session)
          } catch (qrErr) {
            console.error('[Baileys] Error generando QR DataURL:', qrErr)
          }
        }

        if (connection === 'open') {
          session.isConnecting = false
          session.reconnectAttempts = 0
          const meJid = sock.user?.id || ''
          const rawMePhone = meJid.split(':')[0]?.split('@')[0] || ''
          session.state.status = 'connected'
          session.state.qrDataUrl = null
          session.state.pairingCode = null
          session.state.connectedPhone = normalizeEcuadorPhone(rawMePhone) || rawMePhone || null
          session.state.connectedName = sock.user?.name || null
          session.state.lastError = null
          console.log(
            `[Baileys] Conectado business=${businessId} phone=${session.state.connectedPhone} name=${session.state.connectedName || '-'}`
          )
          await this.persistConnectionState(session)
          await this.markAllConversationsDirectReplyReady(businessId, true)
          this.startDeliveredOrdersWatcher(session)
          void this.backfillMissingProfilePictures(session)
        }

        if (connection === 'close') {
          session.isConnecting = false
          session.socket = null
          const statusCode = (lastDisconnect?.error as any)?.output?.statusCode
          const disconnectMsg = (lastDisconnect?.error as any)?.message || String(statusCode || '')
          const loggedOut = statusCode === DisconnectReason.loggedOut
          const isAuthForbidden = statusCode === 401 || statusCode === 403 || statusCode === 405
          const isConflict =
            statusCode === 440 ||
            statusCode === DisconnectReason.connectionReplaced ||
            String(disconnectMsg).toLowerCase().includes('conflict')
          console.warn(
            `[Baileys] Conexión cerrada business=${businessId} code=${statusCode} msg=${disconnectMsg} loggedOut=${loggedOut} conflict=${isConflict}`
          )

          if (loggedOut) {
            await clearState()
            session.state.status = 'disconnected'
            session.state.qrDataUrl = null
            session.state.pairingCode = null
            session.state.connectedPhone = null
            session.state.connectedName = null
            session.state.lastError = 'Sesión cerrada desde el teléfono'
            await this.persistConnectionState(session)
          } else if (isAuthForbidden) {
            if (statusCode === 405) {
              // Invalidar cache de versión de WhatsApp Web para forzar consulta fresca en el próximo intento
              this.cachedWaVersion = null
            }
            session.state.status = 'disconnected'
            session.state.qrDataUrl = null
            session.state.pairingCode = null
            session.state.lastError = `Sesión rechazada por WhatsApp (${statusCode})`
            await this.persistConnectionState(session)
          } else if (isConflict) {
            // Otra instancia tomó la conexión activa; no reconectar en bucle
            session.state.status = 'disconnected'
            session.state.qrDataUrl = null
            session.state.pairingCode = null
            session.state.lastError = 'Conflict (440)'
            this.notifyStateWaiters(session)
          } else if (!session.manualDisconnect && this.version === MANAGER_VERSION) {
            // Backoff exponencial (3s -> 6s -> 12s -> 24s -> 60s máx) con jitter para proteger la cuenta ante WhatsApp
            const attempt = session.reconnectAttempts
            session.reconnectAttempts = Math.min(attempt + 1, 6)
            const baseDelay = Math.min(60_000, 3_000 * Math.pow(2, attempt))
            const jitter = Math.floor(Math.random() * 1000)
            const delayMs = baseDelay + jitter
            session.state.status = 'connecting'
            session.state.lastError = `Reconectando en ${Math.round(delayMs / 1000)}s (${disconnectMsg})`
            await this.persistConnectionState(session)
            session.reconnectTimer = setTimeout(() => {
              if (this.version !== MANAGER_VERSION || session.manualDisconnect) return
              void this.connect(businessId, { waitMs: 0 })
            }, delayMs)
          } else {
            session.state.status = 'disconnected'
            session.state.qrDataUrl = null
            session.state.pairingCode = null
            await this.persistConnectionState(session)
          }
        }
      })

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (session.businessId === ADMIN_WHATSAPP_SESSION_ID) {
          if (type !== 'notify' && type !== 'append') return
          for (const msg of messages) {
            // Persistir la conversación en el buzón de Mensajes de /admin (businesses/fuddi_admin/whatsappPending)
            let savedMeta:
              | {
                  docId: string
                  normPhone: string
                  text: string
                  mediaUrl?: string
                  mediaType?: string
                  msgId: string
                  quotedText?: string
                  fromMe: boolean
                }
              | undefined
            try {
              const res = await this.handleUpsertedMessage(session, msg, type)
              if (res) savedMeta = res
            } catch (err) {
              console.warn('[Baileys Admin] Error guardando mensaje en buzón:', err)
            }
            if (type !== 'notify') continue
            try {
              await this.handleAdminIncomingMessage(session, sock, msg, savedMeta)
            } catch (err) {
              console.warn('[Baileys Admin Assistant] Error procesando mensaje:', err)
            }
          }
          return
        }
        if (type !== 'notify' && type !== 'append') return
        for (const msg of messages) {
          try {
            await this.handleUpsertedMessage(session, msg, type)
          } catch (err) {
            console.warn('[Baileys] Error procesando mensaje:', err)
          }
        }
      })

      // Capturar confirmaciones de entrega/lectura (1 check, 2 checks, 2 checks azules),
      // recibos de lectura propia desde otros dispositivos (read-self / played en celular, Web o Desktop),
      // y mensajes cuyo contenido llegó diferido tras retry de descifrado Signal
      sock.ev.on('messages.update', async (updates) => {
        const statusUpdates: Array<{
          remoteJid: string
          waMsgId: string
          status: MessageDeliveryStatus
        }> = []
        const selfReadUpdates: Array<{
          remoteJid: string
          waMsgId: string
          readAtMillis: number
        }> = []

        for (const item of updates) {
          try {
            const remoteJid = item?.key?.remoteJid
            const waMsgId = item?.key?.id
            const mappedStatus = mapWaStatusToDeliveryStatus((item?.update as any)?.status)
            const isDirectChat =
              Boolean(remoteJid) &&
              remoteJid !== 'status@broadcast' &&
              !remoteJid!.endsWith('@g.us') &&
              !remoteJid!.endsWith('@newsletter') &&
              !remoteJid!.endsWith('@broadcast')

            if (remoteJid && waMsgId && mappedStatus && isDirectChat) {
              if (item?.key?.fromMe !== false) {
                rememberPendingStatus(session, waMsgId, mappedStatus)
                statusUpdates.push({ remoteJid, waMsgId, status: mappedStatus })
              } else if (mappedStatus === 'read') {
                // Otro dispositivo nuestro (p. ej. la app de WhatsApp en el celular) leyó o reprodujo
                // un mensaje entrante del cliente (receipt type="read-self" o "played")
                const rawTs = Number((item?.update as any)?.messageTimestamp || 0)
                const readAtMillis =
                  rawTs > 0 ? (rawTs < 10_000_000_000 ? rawTs * 1000 : rawTs) : Date.now()
                selfReadUpdates.push({ remoteJid, waMsgId, readAtMillis })
              }
            }

            const updatedMessage = item?.update?.message
            if (!updatedMessage || !remoteJid) continue
            const reconstructed: proto.IWebMessageInfo = {
              key: item.key,
              message: updatedMessage,
              messageTimestamp:
                (item.update as any)?.messageTimestamp || Math.floor(Date.now() / 1000),
              pushName: (item.update as any)?.pushName || undefined,
            }
            await this.handleUpsertedMessage(session, reconstructed, 'notify')
          } catch (err) {
            console.warn('[Baileys] Error procesando messages.update:', err)
          }
        }

        if (statusUpdates.length > 0) {
          await this.handleMessageStatusUpdates(session, statusUpdates).catch((err) =>
            console.warn('[Baileys] Error actualizando deliveryStatus:', err)
          )
        }

        if (selfReadUpdates.length > 0) {
          await this.handleSelfReadReceipts(session, selfReadUpdates).catch((err) =>
            console.warn('[Baileys] Error sincronizando lectura desde otro dispositivo:', err)
          )
        }
      })

      // Capturar estado de escritura ("Escribiendo..." / "Grabando audio...") en tiempo real
      sock.ev.on('presence.update', (update) => {
        void this.handlePresenceUpdate(session, update).catch((err) =>
          console.warn('[Baileys] Error procesando presence.update:', err?.message || err)
        )
      })

      // Recolectar contactos de WhatsApp para poder dirigir estados (status@broadcast) a la audiencia de la tienda
      sock.ev.on('contacts.upsert', (contacts) => {
        if (session.businessId === ADMIN_WHATSAPP_SESSION_ID) return
        if (!Array.isArray(contacts) || contacts.length === 0) return
        const jids = contacts
          .map((c: any) => String(c?.id || c?.jid || c?.phoneNumber || '').trim())
          .filter(Boolean)
        this.recordKnownContactJids(session, jids)
      })

      sock.ev.on('contacts.update', (contacts) => {
        if (session.businessId === ADMIN_WHATSAPP_SESSION_ID) return
        if (!Array.isArray(contacts) || contacts.length === 0) return
        const jids = contacts
          .map((c: any) => String(c?.id || c?.jid || c?.phoneNumber || '').trim())
          .filter(Boolean)
        this.recordKnownContactJids(session, jids)
      })

      sock.ev.on('messaging-history.set', (history: any) => {
        if (session.businessId === ADMIN_WHATSAPP_SESSION_ID) return
        const jids: string[] = []
        if (Array.isArray(history?.contacts)) {
          for (const c of history.contacts) {
            const candidate = String(c?.id || c?.jid || c?.phoneNumber || '').trim()
            if (candidate) jids.push(candidate)
          }
        }
        if (Array.isArray(history?.chats)) {
          for (const ch of history.chats) {
            const candidate = String(ch?.id || '').trim()
            if (candidate) jids.push(candidate)
          }
        }
        if (jids.length > 0) {
          this.recordKnownContactJids(session, jids)
        }
      })

      sock.ev.on('messages.reaction', async (reactions) => {
        for (const item of reactions) {
          try {
            const targetKey = item?.key
            const reaction = item?.reaction
            const remoteJid = String(targetKey?.remoteJid || reaction?.key?.remoteJid || '').trim()
            const targetWaId = String(targetKey?.id || '').trim()
            const emoji = String(reaction?.text || '').trim()
            const reactorIsMe = Boolean(reaction?.key?.fromMe)
            if (remoteJid && targetWaId) {
              await this.handleIncomingReaction(session, remoteJid, targetWaId, emoji, reactorIsMe)
            }
          } catch (err) {
            console.warn('[Baileys] Error procesando reacción entrante:', err)
          }
        }
      })

      // Sincronizar lectura desde WhatsApp → Firestore (si el usuario lee o marca como leído el chat en otro dispositivo, poner unreadCount = 0)
      sock.ev.on('chats.update', async (updates) => {
        const readJids: string[] = []
        for (const chat of updates) {
          if (chat?.unreadCount !== 0) continue
          const remoteJid = String(chat?.id || '').trim()
          if (
            !remoteJid ||
            remoteJid === 'status@broadcast' ||
            remoteJid.endsWith('@g.us') ||
            remoteJid.endsWith('@newsletter') ||
            remoteJid.endsWith('@broadcast')
          ) {
            continue
          }
          readJids.push(remoteJid)
        }
        if (readJids.length > 0) {
          await this.markChatsReadFromRemoteDevice(session, readJids).catch(() => {})
        }
      })

      // Esperar hasta que Baileys emita el primer QR, el pairingCode o abra la conexión
      if (waitMs > 0) {
        const deadline = Date.now() + waitMs
        while (session.state.status === 'connecting' && Date.now() < deadline) {
          const remaining = deadline - Date.now()
          if (remaining <= 0) break
          await this.waitForStateChange(session, remaining)
        }
      }
    } catch (err: any) {
      session.isConnecting = false
      session.state.status = 'disconnected'
      session.state.lastError = err?.message || 'Error al iniciar conexión de WhatsApp'
      await this.persistConnectionState(session)
    }

    return session.state
  }

  public async disconnect(businessId: string, logout = true): Promise<BaileysBusinessState> {
    const session = this.getOrCreateSession(businessId)
    session.manualDisconnect = true
    session.isConnecting = false

    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer)
      session.reconnectTimer = null
    }

    try {
      if (session.socket) {
        session.socket.ev?.removeAllListeners?.('connection.update')
        session.socket.ev?.removeAllListeners?.('messages.upsert')
        session.socket.ev?.removeAllListeners?.('messages.update')
        session.socket.ev?.removeAllListeners?.('messages.reaction')
        session.socket.ev?.removeAllListeners?.('chats.update')
        session.socket.ev?.removeAllListeners?.('presence.update')
        session.socket.ev?.removeAllListeners?.('creds.update')
        session.socket.ev?.removeAllListeners?.('messaging-history.set')
      }
      if (logout && session.socket) {
        await session.socket.logout()
      } else if (session.socket) {
        session.socket.end(undefined)
      }
    } catch {
      // Ignorar errores al cerrar socket
    }

    session.socket = null
    if (logout) {
      const cachePrefix = `${businessId}:`
      for (const key of this.phoneToLidCache.keys()) {
        if (key.startsWith(cachePrefix)) this.phoneToLidCache.delete(key)
      }
      for (const key of this.lidToPhoneCache.keys()) {
        if (key.startsWith(cachePrefix)) this.lidToPhoneCache.delete(key)
      }
      session.baileysHistoryByDoc.clear()
      session.knownContactJids.clear()
      session.processedReplyIds.clear()
      session.sentByBridgeMsgIds.clear()
      try {
        const { clearState } = await useFirestoreAuthState(businessId)
        await clearState()
      } catch {
        // Ignorar
      }
    }

    session.state.status = 'disconnected'
    session.state.qrDataUrl = null
    session.state.pairingCode = null
    session.state.connectedPhone = null
    session.state.connectedName = null
    await this.persistConnectionState(session)
    return session.state
  }

  private async markAllConversationsDirectReplyReady(businessId: string, ready: boolean) {
    const db = ensureAdminDb()
    if (!db) return
    try {
      const snap = await db
        .collection('businesses')
        .doc(toSafeFirestoreDocId(businessId))
        .collection('whatsappPending')
        .where('status', 'in', ['pending', 'confirmed'])
        .limit(50)
        .get()
      const batch = db.batch()
      snap.docs.forEach((d) => {
        batch.set(d.ref, { canReplyDirectly: ready }, { merge: true })
      })
      await batch.commit()
    } catch {
      // Ignorar
    }
  }

  private async lookupClientByPhone(normPhone: string): Promise<{
    id: string
    nombres: string
    email: string
    notas: string
  } | null> {
    const db = ensureAdminDb()
    if (!db || normPhone.length < 9) return null
    try {
      const candidates = Array.from(
        new Set([
          normPhone,
          normPhone.startsWith('0') ? `+593${normPhone.slice(1)}` : normPhone,
          normPhone.startsWith('0') ? `593${normPhone.slice(1)}` : normPhone,
        ])
      )
      for (const candidate of candidates) {
        const snap = await db
          .collection('clients')
          .where('celular', '==', candidate)
          .limit(1)
          .get()
        if (!snap.empty) {
          const doc = snap.docs[0]
          const d = doc.data() || {}
          return {
            id: doc.id,
            nombres: String(d.nombres || '').trim(),
            email: String(d.email || '').trim(),
            notas: String(d.notas || '').trim(),
          }
        }
      }
      if (candidates.length > 0) {
        const addSnap = await db
          .collection('clients')
          .where('additionalPhones', 'array-contains-any', candidates.slice(0, 10))
          .limit(1)
          .get()
        if (!addSnap.empty) {
          const doc = addSnap.docs[0]
          const d = doc.data() || {}
          return {
            id: doc.id,
            nombres: String(d.nombres || '').trim(),
            email: String(d.email || '').trim(),
            notas: String(d.notas || '').trim(),
          }
        }
      }
    } catch {
      // Ignorar
    }
    return null
  }

  private async handleIncomingReaction(
    session: ManagedSession,
    remoteJid: string,
    targetWaId: string,
    emoji: string,
    reactorIsMe: boolean
  ) {
    if (
      !remoteJid ||
      !targetWaId ||
      remoteJid === 'status@broadcast' ||
      remoteJid.endsWith('@g.us') ||
      remoteJid.endsWith('@newsletter')
    ) {
      return
    }

    const isLid = remoteJid.endsWith('@lid')
    let phoneSource = remoteJid.split('@')[0]
    if (isLid) {
      const mappedPhone = await this.resolvePhoneFromLid(session.businessId, remoteJid)
      if (mappedPhone) phoneSource = mappedPhone
    }
    const normPhone = normalizeEcuadorPhone(phoneSource)

    const db = ensureAdminDb()
    if (!db) return
    const colRef = db
      .collection('businesses')
      .doc(toSafeFirestoreDocId(session.businessId))
      .collection('whatsappPending')

    let targetDocRef: FirebaseFirestore.DocumentReference | null = null
    let targetDocData: Record<string, any> | null = null

    if (normPhone.length >= 9) {
      const colonSnap = await colRef.doc(`phone:${normPhone}`).get()
      if (colonSnap.exists) {
        targetDocRef = colonSnap.ref
        targetDocData = colonSnap.data() || {}
      } else {
        const underscoreSnap = await colRef.doc(`phone_${normPhone}`).get()
        if (underscoreSnap.exists) {
          targetDocRef = underscoreSnap.ref
          targetDocData = underscoreSnap.data() || {}
        }
      }
    }

    if (!targetDocRef) {
      const recentSnap = await colRef.orderBy('timestampMillis', 'desc').limit(30).get()
      const matched = recentSnap.docs.find((d) => {
        const data = d.data() || {}
        if (data.whatsappJid === remoteJid) return true
        const hist: any[] = Array.isArray(data.chatHistory) ? data.chatHistory : []
        return hist.some((h) => h?.id === targetWaId || h?.waMsgId === targetWaId)
      })
      if (matched) {
        targetDocRef = matched.ref
        targetDocData = matched.data() || {}
      }
    }

    if (!targetDocRef || !targetDocData || !Array.isArray(targetDocData.chatHistory)) return

    let updated = false
    const nextHistory = targetDocData.chatHistory.map((h: any) => {
      if (h?.id !== targetWaId && h?.waMsgId !== targetWaId) return h
      updated = true
      const prevReactions: Array<{ emoji: string; fromMe: boolean }> = Array.isArray(h.reactions)
        ? h.reactions
        : []
      const filtered = prevReactions.filter((r) => Boolean(r?.fromMe) !== reactorIsMe)
      const nextReactions = emoji ? [...filtered, { emoji, fromMe: reactorIsMe }] : filtered
      const updatedEntry = { ...h, reactions: nextReactions }
      recordBaileysHistoryEntry(session, targetDocRef!.id, updatedEntry)
      return updatedEntry
    })

    if (updated) {
      await targetDocRef.set({ chatHistory: nextHistory }, { merge: true })
    }
  }

  private async handleMessageStatusUpdates(
    session: ManagedSession,
    updates: Array<{ remoteJid: string; waMsgId: string; status: MessageDeliveryStatus }>
  ) {
    const db = ensureAdminDb()
    if (!db || updates.length === 0) return

    const colRef = db
      .collection('businesses')
      .doc(toSafeFirestoreDocId(session.businessId))
      .collection('whatsappPending')

    // Agrupar actualizaciones por remoteJid para hacer una sola transacción por conversación
    const byRemoteJid = new Map<string, Map<string, MessageDeliveryStatus>>()
    for (const u of updates) {
      let msgMap = byRemoteJid.get(u.remoteJid)
      if (!msgMap) {
        msgMap = new Map()
        byRemoteJid.set(u.remoteJid, msgMap)
      }
      const prev = msgMap.get(u.waMsgId)
      const best = maxDeliveryStatus(prev, u.status)
      if (best) msgMap.set(u.waMsgId, best)
    }

    for (const [remoteJid, msgStatusMap] of byRemoteJid.entries()) {
      const targetWaIds = Array.from(msgStatusMap.keys())
      let resolvedDocId: string | null = null

      // 1. Búsqueda instantánea por caché en memoria (waMsgId -> docId)
      for (const waId of targetWaIds) {
        const cachedDocId = session.waMsgIdToDocId.get(waId)
        if (cachedDocId) {
          resolvedDocId = cachedDocId
          break
        }
      }

      // 2. Fallback por teléfono / LID si el worker se reinició
      if (!resolvedDocId) {
        const isLid = remoteJid.endsWith('@lid')
        let phoneSource = remoteJid.split('@')[0]
        if (isLid) {
          const mappedPhone = await this.resolvePhoneFromLid(session.businessId, remoteJid)
          if (mappedPhone) phoneSource = mappedPhone
        }
        const normPhone = normalizeEcuadorPhone(phoneSource)
        if (normPhone.length >= 9) {
          const colonSnap = await colRef.doc(`phone:${normPhone}`).get()
          if (colonSnap.exists) {
            resolvedDocId = colonSnap.id
          } else {
            const underscoreSnap = await colRef.doc(`phone_${normPhone}`).get()
            if (underscoreSnap.exists) {
              resolvedDocId = underscoreSnap.id
            }
          }
        }
      }

      // 3. Fallback buscando en conversaciones recientes por whatsappJid o waMsgId
      if (!resolvedDocId) {
        const recentSnap = await colRef.orderBy('timestampMillis', 'desc').limit(30).get()
        const targetSet = new Set(targetWaIds)
        const matched = recentSnap.docs.find((d) => {
          const data = d.data() || {}
          if (data.whatsappJid === remoteJid) return true
          const hist: any[] = Array.isArray(data.chatHistory) ? data.chatHistory : []
          return hist.some(
            (h) => (h?.id && targetSet.has(h.id)) || (h?.waMsgId && targetSet.has(h.waMsgId))
          )
        })
        if (matched) {
          resolvedDocId = matched.id
        }
      }

      if (!resolvedDocId) continue
      for (const waId of targetWaIds) {
        rememberWaMsgIdDoc(session, waId, resolvedDocId)
      }

      const targetDocRef = colRef.doc(resolvedDocId)
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(targetDocRef)
        if (!snap.exists) return
        const data = snap.data() || {}
        const currentHistory: any[] = Array.isArray(data.chatHistory) ? data.chatHistory : []
        if (currentHistory.length === 0) return

        // Si algún mensaje alcanza 'read', hallar el timestamp más reciente leído para
        // promover también mensajes salientes anteriores en el mismo chat (comportamiento WhatsApp)
        let latestReadTs = 0
        for (const h of currentHistory) {
          if (!h?.fromMe) continue
          const matchedStatus =
            (h?.waMsgId ? msgStatusMap.get(h.waMsgId) : undefined) ||
            (h?.id ? msgStatusMap.get(h.id) : undefined)
          if (matchedStatus === 'read') {
            const ts = Number(h?.timestampMillis || 0)
            if (ts > latestReadTs) latestReadTs = ts
          }
        }

        let changed = false
        const nextHistory = currentHistory.map((h: any) => {
          if (!h?.fromMe) return h
          let candidateStatus =
            (h?.waMsgId ? msgStatusMap.get(h.waMsgId) : undefined) ||
            (h?.id ? msgStatusMap.get(h.id) : undefined)

          if (
            !candidateStatus &&
            latestReadTs > 0 &&
            Number(h?.timestampMillis || 0) > 0 &&
            Number(h?.timestampMillis || 0) <= latestReadTs &&
            deliveryStatusRank(h?.deliveryStatus) < 4
          ) {
            candidateStatus = 'read'
          }

          if (!candidateStatus) return h
          const nextStatus = maxDeliveryStatus(h?.deliveryStatus, candidateStatus)
          if (!nextStatus || nextStatus === h?.deliveryStatus) return h

          changed = true
          const updatedEntry = { ...h, deliveryStatus: nextStatus }
          recordBaileysHistoryEntry(session, resolvedDocId!, updatedEntry)
          return updatedEntry
        })

        if (changed) {
          tx.set(targetDocRef, { chatHistory: nextHistory }, { merge: true })
        }
      })
    }
  }

  private async resolveConversationDocIdsForJid(
    session: ManagedSession,
    colRef: FirebaseFirestore.CollectionReference,
    remoteJid: string,
    waMsgIds: string[] = []
  ): Promise<string[]> {
    const docIdSet = new Set<string>()
    const normalizedJid = remoteJid.replace(/:\d+@/, '@')

    // 1. Búsqueda instantánea por caché en memoria (waMsgId -> docId)
    for (const waId of waMsgIds) {
      const cachedDocId = session.waMsgIdToDocId.get(waId)
      if (cachedDocId) {
        docIdSet.add(cachedDocId)
      }
    }

    // 2. Resolución directa por teléfono / LID (phone:${normPhone} / phone_${normPhone})
    const isLid = normalizedJid.endsWith('@lid')
    let phoneSource = normalizedJid.split('@')[0]
    if (isLid) {
      const mappedPhone = await this.resolvePhoneFromLid(session.businessId, normalizedJid)
      if (mappedPhone) phoneSource = mappedPhone
    }
    const normPhone = normalizeEcuadorPhone(phoneSource)
    if (normPhone.length >= 9) {
      const [colonSnap, underscoreSnap] = await Promise.all([
        colRef.doc(`phone:${normPhone}`).get(),
        colRef.doc(`phone_${normPhone}`).get(),
      ])
      if (colonSnap.exists) docIdSet.add(colonSnap.id)
      if (underscoreSnap.exists) docIdSet.add(underscoreSnap.id)
    }

    // 3. Búsqueda por whatsappJid (soporta tanto @s.whatsapp.net como @lid alterno)
    if (docIdSet.size === 0) {
      const jidCandidates = new Set<string>([remoteJid, normalizedJid])
      if (normPhone.length >= 9) {
        const canonicalPhoneJid = ecuadorPhoneToJid(normPhone, null)
        if (canonicalPhoneJid) jidCandidates.add(canonicalPhoneJid)
        if (!isLid) {
          const mappedLid = await this.resolveLidFromPhone(session.businessId, normPhone)
          if (mappedLid) jidCandidates.add(mappedLid)
        }
      }
      for (const candidateJid of jidCandidates) {
        const snap = await colRef.where('whatsappJid', '==', candidateJid).limit(3).get()
        for (const docSnap of snap.docs) {
          docIdSet.add(docSnap.id)
        }
        if (docIdSet.size > 0) break
      }
    }

    // 4. Último recurso: buscar en conversaciones recientes por whatsappJid o waMsgIds en chatHistory
    if (docIdSet.size === 0 && waMsgIds.length > 0) {
      const recentSnap = await colRef.orderBy('timestampMillis', 'desc').limit(30).get()
      const targetSet = new Set(waMsgIds)
      for (const d of recentSnap.docs) {
        const data = d.data() || {}
        if (data.whatsappJid === remoteJid || data.whatsappJid === normalizedJid) {
          docIdSet.add(d.id)
          continue
        }
        const hist: any[] = Array.isArray(data.chatHistory) ? data.chatHistory : []
        if (
          hist.some(
            (h) => (h?.id && targetSet.has(h.id)) || (h?.waMsgId && targetSet.has(h.waMsgId))
          )
        ) {
          docIdSet.add(d.id)
        }
      }
    }

    return Array.from(docIdSet)
  }

  private async handleSelfReadReceipts(
    session: ManagedSession,
    updates: Array<{ remoteJid: string; waMsgId: string; readAtMillis: number }>
  ) {
    const db = ensureAdminDb()
    if (!db || updates.length === 0) return

    const colRef = db
      .collection('businesses')
      .doc(toSafeFirestoreDocId(session.businessId))
      .collection('whatsappPending')

    // Agrupar por remoteJid para minimizar lecturas/transacciones en Firestore
    const byRemoteJid = new Map<string, { waMsgIds: Set<string>; latestReadAtMillis: number }>()
    for (const u of updates) {
      let bucket = byRemoteJid.get(u.remoteJid)
      if (!bucket) {
        bucket = { waMsgIds: new Set(), latestReadAtMillis: 0 }
        byRemoteJid.set(u.remoteJid, bucket)
      }
      bucket.waMsgIds.add(u.waMsgId)
      if (u.readAtMillis > bucket.latestReadAtMillis) {
        bucket.latestReadAtMillis = u.readAtMillis
      }
    }

    for (const [remoteJid, { waMsgIds, latestReadAtMillis }] of byRemoteJid.entries()) {
      const targetWaIds = Array.from(waMsgIds)
      const docIds = await this.resolveConversationDocIdsForJid(
        session,
        colRef,
        remoteJid,
        targetWaIds
      )
      if (docIds.length === 0) continue

      for (const waId of targetWaIds) {
        rememberWaMsgIdDoc(session, waId, docIds[0])
      }

      for (const docId of docIds) {
        const targetDocRef = colRef.doc(docId)
        await db.runTransaction(async (tx) => {
          const snap = await tx.get(targetDocRef)
          if (!snap.exists) return
          const data = snap.data() || {}
          const currentUnread = typeof data.unreadCount === 'number' ? data.unreadCount : 0
          if (currentUnread <= 0) return

          const currentHistory: any[] = Array.isArray(data.chatHistory) ? data.chatHistory : []
          let matchedReadIdx = -1
          for (let i = currentHistory.length - 1; i >= 0; i--) {
            const h = currentHistory[i]
            if (!h || h.fromMe) continue
            const hId = String(h.id || '').trim()
            const hWaId = String(h.waMsgId || '').trim()
            if ((hId && waMsgIds.has(hId)) || (hWaId && waMsgIds.has(hWaId))) {
              matchedReadIdx = i
              break
            }
          }

          let nextUnread = 0
          if (matchedReadIdx >= 0) {
            // Contar si llegó algún mensaje entrante posterior al último leído desde el otro dispositivo
            let incomingAfter = 0
            for (let i = matchedReadIdx + 1; i < currentHistory.length; i++) {
              const h = currentHistory[i]
              if (h && !h.fromMe) incomingAfter++
            }
            nextUnread = Math.min(currentUnread, incomingAfter)
          } else {
            // Si el waMsgId no figura en chatHistory, verificar contra el timestamp del último entrante
            let lastIncomingTs = 0
            for (let i = currentHistory.length - 1; i >= 0; i--) {
              const h = currentHistory[i]
              if (h && !h.fromMe) {
                lastIncomingTs = Number(h.timestampMillis || 0)
                break
              }
            }
            if (lastIncomingTs > 0 && latestReadAtMillis > 0 && latestReadAtMillis + 5_000 < lastIncomingTs) {
              // El recibo corresponde a un mensaje anterior a un mensaje nuevo más reciente
              return
            }
            nextUnread = 0
          }

          if (nextUnread < currentUnread) {
            tx.set(targetDocRef, { unreadCount: nextUnread }, { merge: true })
          }
        })
      }
    }
  }

  private async markChatsReadFromRemoteDevice(session: ManagedSession, remoteJids: string[]) {
    const db = ensureAdminDb()
    if (!db || remoteJids.length === 0) return

    const colRef = db
      .collection('businesses')
      .doc(toSafeFirestoreDocId(session.businessId))
      .collection('whatsappPending')

    const uniqueJids = Array.from(new Set(remoteJids))
    for (const remoteJid of uniqueJids) {
      try {
        const docIds = await this.resolveConversationDocIdsForJid(session, colRef, remoteJid)
        for (const docId of docIds) {
          const docRef = colRef.doc(docId)
          const docSnap = await docRef.get()
          if (!docSnap.exists) continue
          const data = docSnap.data() || {}
          if (typeof data.unreadCount === 'number' && data.unreadCount > 0) {
            await docRef.set({ unreadCount: 0 }, { merge: true })
          }
        }
      } catch {
        // Ignorar errores transitorios de sincronización de lectura
      }
    }
  }

  private async handleUpsertedMessage(
    session: ManagedSession,
    msg: proto.IWebMessageInfo,
    upsertType: 'notify' | 'append' = 'notify'
  ) {
    const remoteJid = msg.key?.remoteJid || ''
    if (
      !remoteJid ||
      remoteJid === 'status@broadcast' ||
      remoteJid.endsWith('@g.us') ||
      remoteJid.endsWith('@newsletter') ||
      remoteJid.endsWith('@broadcast')
    ) {
      return
    }

    const rawTsEarly = Number(msg.messageTimestamp || 0)
    const msgMillisEarly =
      rawTsEarly > 0 ? (rawTsEarly < 10_000_000_000 ? rawTsEarly * 1000 : rawTsEarly) : Date.now()
    // Evitar reabrir chats viejos si WhatsApp sincroniza mensajes históricos en modo 'append'
    if (upsertType === 'append' && Date.now() - msgMillisEarly > 15 * 60 * 1000) {
      return
    }

    const isLid = remoteJid.endsWith('@lid')
    const altParticipant =
      (msg.key as any)?.remoteJidAlt ||
      (msg.key as any)?.senderPn ||
      (msg as any)?.senderPn ||
      msg.participant ||
      ''
    let phoneSource = remoteJid.endsWith('@s.whatsapp.net')
      ? remoteJid.split('@')[0]
      : altParticipant.includes('@s.whatsapp.net')
        ? altParticipant.split('@')[0]
        : remoteJid.split('@')[0]

    if (isLid && !altParticipant.includes('@s.whatsapp.net')) {
      const mappedPhone = await this.resolvePhoneFromLid(session.businessId, remoteJid)
      if (mappedPhone) {
        phoneSource = mappedPhone
      } else {
        try {
          const pnJid = await (session.socket as any)?.signalRepository?.lidMapping?.getPNForLID?.(remoteJid)
          if (typeof pnJid === 'string' && pnJid.includes('@')) {
            const resolvedPn = pnJid.split('@')[0]?.split(':')[0] || ''
            if (resolvedPn) phoneSource = resolvedPn
          }
        } catch {
          // Ignorar
        }
      }
    }

    let normPhone = normalizeEcuadorPhone(phoneSource)
    if (normPhone.length < 9) {
      console.warn(
        `[Baileys] Mensaje descartado (teléfono < 9 dígitos) business=${session.businessId} jid=${remoteJid} phoneSource=${phoneSource} norm=${normPhone}`
      )
      return
    }
    if (session.excludedPhones.has(normPhone)) {
      console.log(
        `[Baileys] Mensaje ignorado (teléfono excluido) business=${session.businessId} phone=${normPhone}`
      )
      return
    }

    // 0. Manejar reacciones entrantes/salientes si llegaran por messages.upsert
    const reactionMsg = msg.message?.reactionMessage
    if (reactionMsg?.key?.id) {
      await this.handleIncomingReaction(
        session,
        remoteJid,
        String(reactionMsg.key.id).trim(),
        String(reactionMsg.text || '').trim(),
        Boolean(msg.key?.fromMe)
      )
      if (Boolean(msg.key?.fromMe) && Math.abs(Date.now() - msgMillisEarly) < 15 * 60 * 1000) {
        await this.pauseChatForHumanIntervention(session, remoteJid, normPhone)
      }
      return
    }

    const { text, locationLink, mediaUrl, mediaType, fileName } =
      await extractRichMessageContent(session, msg, this.logger)
    if (!text) {
      const msgKeys = Object.keys(msg.message || {}).filter(
        (k) => k !== 'messageContextInfo' && k !== 'senderKeyDistributionMessage'
      )
      const isPureProtocol =
        msgKeys.length === 1 && (msgKeys[0] === 'protocolMessage' || msgKeys[0] === 'encReactionMessage')
      if (
        Boolean(msg.key?.fromMe) &&
        !isPureProtocol &&
        msgKeys.length > 0 &&
        !session.sentByBridgeMsgIds.has(msg.key?.id || '') &&
        Math.abs(Date.now() - msgMillisEarly) < 15 * 60 * 1000
      ) {
        await this.pauseChatForHumanIntervention(session, remoteJid, normPhone)
      }
      if (!isPureProtocol) {
        console.warn(
          `[Baileys] Mensaje sin texto extraíble business=${session.businessId} jid=${remoteJid} phone=${normPhone} fromMe=${Boolean(msg.key?.fromMe)} type=${upsertType} stubType=${msg.messageStubType ?? '-'} keys=${msgKeys.join(',') || 'empty'}`
        )
      }
      return
    }
    const { quotedText, quotedMessageId, quotedFromMe, isStoryReply } =
      extractQuotedContextFromMessage(msg, [
        session.socket?.user?.id,
        (session.socket?.user as any)?.lid,
      ])

    const msgId = msg.key?.id || `msg_${Date.now()}`
    if (session.sentByBridgeMsgIds.has(msgId)) return

    const rawTs = Number(msg.messageTimestamp || 0)
    const msgMillis = rawTs > 0 ? (rawTs < 10_000_000_000 ? rawTs * 1000 : rawTs) : Date.now()
    const fromMe = Boolean(msg.key?.fromMe)

    // Interceptar comandos de entrenamiento por WhatsApp (#aprender, #corregir, #reglas, #borrar, #global)
    // Solo en mensajes recientes (tiempo real) y enviados por un teléfono autorizado o en el chat consigo mismo (Tú).
    if (
      session.businessId !== ADMIN_WHATSAPP_SESSION_ID &&
      upsertType === 'notify' &&
      Date.now() - msgMillis < 2 * 60 * 1000 &&
      looksLikeTrainingCommand(text)
    ) {
      const connectedPhone = session.state.connectedPhone || ''
      const isSelfChat =
        fromMe &&
        Boolean(connectedPhone) &&
        trainerPhoneMatchKey(normPhone) === trainerPhoneMatchKey(connectedPhone)

      if (!fromMe || isSelfChat) {
        try {
          const trainResult = await tryHandleStoreWhatsAppTrainingCommand({
            businessId: session.businessId,
            senderPhone: normPhone,
            senderName: String(msg.pushName || '').trim() || undefined,
            text,
            isSelfChat,
          })
          if (trainResult.handled) {
            if (trainResult.reply && session.socket && session.state.status === 'connected') {
              const sent = await session.socket.sendMessage(remoteJid, {
                text: trainResult.reply,
              })
              const sentId = sent?.key?.id
              if (sentId) {
                session.sentByBridgeMsgIds.add(sentId)
                setTimeout(() => session.sentByBridgeMsgIds.delete(sentId), 60_000)
              }
            }
            console.log(
              `[Baileys] Comando de entrenamiento IA procesado business=${session.businessId} phone=${normPhone} self=${isSelfChat}`
            )
            return
          }
        } catch (trainErr) {
          console.warn('[Baileys] Error procesando comando de entrenamiento IA:', trainErr)
        }
      }
    }

    const db = ensureAdminDb()
    if (!db) return

    const colRef = db
      .collection('businesses')
      .doc(toSafeFirestoreDocId(session.businessId))
      .collection('whatsappPending')

    const pushName = String(msg.pushName || '').trim()

    // Resolver el documento existente en whatsappPending (unificando con el formato phone:09... de Android o con whatsappJid)
    let docId = `phone:${normPhone}`
    let existing: Record<string, any> | null = null

    const colonSnap = await colRef.doc(`phone:${normPhone}`).get()
    if (colonSnap.exists) {
      docId = colonSnap.id
      existing = colonSnap.data() || {}
    } else {
      const underscoreSnap = await colRef.doc(`phone_${normPhone}`).get()
      if (underscoreSnap.exists) {
        docId = underscoreSnap.id
        existing = underscoreSnap.data() || {}
      } else if (isLid && isWhatsAppLidDigits(normPhone)) {
        // Solo si el @lid NO pudo resolverse a un teléfono real, buscar si ya existe una conversación
        // con exactamente el mismo whatsappJid (NUNCA hacer match por pushName para evitar cruzar chats entre personas distintas).
        const recentSnap = await colRef.orderBy('timestampMillis', 'desc').limit(30).get()
        const matchedDoc = recentSnap.docs.find((d) => {
          const data = d.data() || {}
          return data.whatsappJid === remoteJid
        })
        if (matchedDoc) {
          const candidateData = matchedDoc.data() || {}
          const existingPhone = normalizeEcuadorPhone(candidateData.phone || candidateData.rawPhone)
          let conflictWithOtherLid = false
          if (existingPhone.length >= 9 && !isWhatsAppLidDigits(existingPhone)) {
            const expectedLid = await this.resolveLidFromPhone(session.businessId, existingPhone)
            if (expectedLid && expectedLid !== remoteJid) {
              conflictWithOtherLid = true
            }
          }
          if (!conflictWithOtherLid) {
            docId = matchedDoc.id
            existing = candidateData
            if (existingPhone.length >= 9 && !isWhatsAppLidDigits(existingPhone)) {
              normPhone = existingPhone
            }
          }
        }
      }
    }

    const convId = existing?.id || `phone:${normPhone}`
    const docRef = colRef.doc(docId)

    // Si se resolvió un @lid a su número real (09...) — o si este mensaje llegó por @s.whatsapp.net
    // pero el primer mensaje del cliente se había guardado bajo un documento huérfano phone:<lid> —
    // unificar historial y borrar el duplicado.
    if (!isWhatsAppLidDigits(normPhone)) {
      let lidDigits = ''
      if (isLid) {
        lidDigits = remoteJid.split('@')[0].split(':')[0].replace(/\D/g, '')
      } else if (altParticipant.endsWith('@lid')) {
        lidDigits = altParticipant.split('@')[0].split(':')[0].replace(/\D/g, '')
      } else {
        const mappedLid = await this.resolveLidFromPhone(session.businessId, normPhone)
        if (mappedLid) {
          lidDigits = mappedLid.split('@')[0].split(':')[0].replace(/\D/g, '')
        }
      }

      if (lidDigits) {
        const orphanIds = [`phone_${lidDigits}`, `phone:${lidDigits}`].filter((id) => id !== docId)
        for (const orphanId of orphanIds) {
          try {
            const orphanRef = colRef.doc(orphanId)
            const orphanSnap = await orphanRef.get()
            if (orphanSnap.exists) {
              const orphanData = orphanSnap.data() || {}
              if (existing) {
                const mergedHistory = [
                  ...(Array.isArray(existing.chatHistory) ? existing.chatHistory : []),
                  ...(Array.isArray(orphanData.chatHistory) ? orphanData.chatHistory : []),
                ]
                  .filter((item, idx, arr) =>
                    item?.id ? arr.findIndex((x) => x?.id === item.id) === idx : true
                  )
                  .sort((a, b) => Number(a?.timestampMillis || 0) - Number(b?.timestampMillis || 0))
                  .slice(-MAX_CHAT_HISTORY)
                existing.chatHistory = mergedHistory
                if (!existing.detectedLocationLink && orphanData.detectedLocationLink) {
                  existing.detectedLocationLink = orphanData.detectedLocationLink
                }
              } else {
                existing = orphanData
              }
              await orphanRef.delete()
            }
          } catch {
            // Ignorar error limpiando duplicado
          }
        }
      }
    }

    if (fromMe) {
      this.cancelPendingAiDebounce(session, docId)
      if (normPhone) {
        this.cancelPendingAiDebounce(session, `phone:${normPhone}`)
        this.cancelPendingAiDebounce(session, `phone_${normPhone}`)
      }
      if (session.businessId === ADMIN_WHATSAPP_SESSION_ID) {
        const adminCancelKey = normalizeEcuadorPhone(normPhone) || remoteJid
        const pendingAdminBatch = this.adminDebounceBuffers.get(adminCancelKey)
        if (pendingAdminBatch) {
          clearTimeout(pendingAdminBatch.timer)
          this.adminDebounceBuffers.delete(adminCancelKey)
        }
        this.adminInFlightBatches.delete(adminCancelKey)
        this.adminLatestGeneration.set(
          adminCancelKey,
          (this.adminLatestGeneration.get(adminCancelKey) || 0) + 1
        )
      }
      const hasBusinessForPause = Boolean(session.businessId)
      const aiCfgForPause = hasBusinessForPause
        ? await getAiAgentConfig(toSafeFirestoreDocId(session.businessId)).catch(() => null)
        : null
      const pauseMinutes = Number(aiCfgForPause?.pauseOnHumanReplyMinutes || 0)
      const pauseNowMs = Date.now()
      const isRecentHumanMessage = Math.abs(pauseNowMs - msgMillis) < 15 * 60 * 1000
      const effectiveHumanTs = isRecentHumanMessage ? Math.max(msgMillis, pauseNowMs) : msgMillis

      const bufferedOutgoingStatus = session.pendingStatusByWaMsgId.get(msgId)
      const initialOutgoingStatus: MessageDeliveryStatus =
        maxDeliveryStatus(
          mapWaStatusToDeliveryStatus((msg as any)?.status) || 'sent',
          bufferedOutgoingStatus
        ) || 'sent'
      rememberWaMsgIdDoc(session, msgId, docId)

      if (!existing) {
        // Conversación iniciada por la tienda desde el celular (notify o append reciente):
        // registrar el mensaje humano (en estado 'closed' para no ensuciar la bandeja) para que
        // la pausa automática de Iris (pauseOnHumanReplyMinutes) funcione cuando el contacto responda.
        if (!isRecentHumanMessage) return
        const firstOutgoingEntry = {
          id: msgId,
          waMsgId: msgId,
          text,
          timestampMillis: effectiveHumanTs,
          fromMe: true,
          source: 'whatsapp',
          deliveryStatus: initialOutgoingStatus,
          ...(mediaUrl ? { mediaUrl } : {}),
          ...(mediaType ? { mediaType } : {}),
          ...(fileName ? { fileName } : {}),
          ...(quotedText ? { quotedText } : {}),
          ...(quotedMessageId ? { quotedMessageId } : {}),
          ...(typeof quotedFromMe === 'boolean' ? { quotedFromMe } : {}),
          ...(isStoryReply ? { isStoryReply: true } : {}),
        }
        recordBaileysHistoryEntry(session, docId, firstOutgoingEntry)
        await docRef
          .set(
            {
              id: convId,
              whatsappJid: remoteJid,
              phone: normPhone,
              rawPhone: normPhone,
              displayName: '',
              effectiveName: `Cliente (${normPhone})`,
              status: 'closed',
              closedAtMillis: effectiveHumanTs,
              chatHistory: [firstOutgoingEntry],
              sentReplies: [{ id: msgId, text, timestampMillis: effectiveHumanTs, source: 'whatsapp' }],
              lastMessage: text,
              timestampMillis: effectiveHumanTs,
              canReplyDirectly: true,
              unreadCount: 0,
              ...(pauseMinutes > 0
                ? {
                    aiPaused: true,
                    aiPausedUntilMillis: pauseNowMs + pauseMinutes * 60_000,
                    aiPausedAtMillis: pauseNowMs,
                    aiPausedBy: 'human_reply',
                  }
                : {}),
            },
            { merge: true }
          )
          .catch((err) => console.warn('[Baileys] No se pudo registrar mensaje saliente inicial:', err))
        return
      }
      const outgoingFromPhoneEntry: Record<string, any> = {
        id: msgId,
        waMsgId: msgId,
        text,
        timestampMillis: effectiveHumanTs,
        fromMe: true,
        source: 'whatsapp',
        deliveryStatus: initialOutgoingStatus,
        ...(mediaUrl ? { mediaUrl } : {}),
        ...(mediaType ? { mediaType } : {}),
        ...(fileName ? { fileName } : {}),
        ...(quotedText ? { quotedText } : {}),
        ...(quotedMessageId ? { quotedMessageId } : {}),
        ...(typeof quotedFromMe === 'boolean' ? { quotedFromMe } : {}),
        ...(isStoryReply ? { isStoryReply: true } : {}),
      }
      await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(docRef)
        const freshData = freshSnap.exists ? freshSnap.data() || {} : existing || {}
        const currentReplies: any[] = Array.isArray(freshData.sentReplies) ? freshData.sentReplies : []
        const currentHistory: any[] = Array.isArray(freshData.chatHistory) ? freshData.chatHistory : []
        if (quotedMessageId && typeof outgoingFromPhoneEntry.quotedFromMe !== 'boolean') {
          const matchedQuoted = currentHistory.find(
            (h) => h?.id === quotedMessageId || h?.waMsgId === quotedMessageId
          )
          if (matchedQuoted && typeof matchedQuoted.fromMe === 'boolean') {
            outgoingFromPhoneEntry.quotedFromMe = matchedQuoted.fromMe
          }
        }
        if (
          currentReplies.some((r) => r?.id === msgId) ||
          currentHistory.some(
            (h) =>
              h?.id === msgId ||
              h?.waMsgId === msgId ||
              (h?.fromMe === true &&
                h?.source !== 'ai_agent' &&
                h?.source !== 'auto_reply' &&
                h?.text === text &&
                Math.abs(Number(h?.timestampMillis || 0) - msgMillis) < 20_000)
          )
        ) {
          return
        }
        recordBaileysHistoryEntry(session, docId, outgoingFromPhoneEntry)
        const nextReplies = [
          ...currentReplies,
          {
            id: msgId,
            text,
            timestampMillis: effectiveHumanTs,
            source: 'whatsapp',
          },
        ].slice(-MAX_RECENT_MESSAGES)
        const nextHistory = mergeWithBaileysRichHistory(session, docId, [
          ...currentHistory.filter((h) => h?.id !== msgId),
          outgoingFromPhoneEntry,
        ])
        const keepIndefiniteAdminPause =
          freshData?.aiPaused === true &&
          !Number(freshData?.aiPausedUntilMillis || 0) &&
          freshData?.aiPausedBy === 'whatsapp_admin_bot'
        tx.set(
          docRef,
          {
            whatsappJid: remoteJid,
            sentReplies: nextReplies,
            chatHistory: nextHistory,
            lastMessage: text,
            timestampMillis: Math.max(Number(freshData.timestampMillis || 0), effectiveHumanTs),
            canReplyDirectly: true,
            ...(isRecentHumanMessage ? { unreadCount: 0 } : {}),
            ...(pauseMinutes > 0 && isRecentHumanMessage && !keepIndefiniteAdminPause
              ? {
                  aiPaused: true,
                  aiPausedUntilMillis: pauseNowMs + pauseMinutes * 60_000,
                  aiPausedAtMillis: pauseNowMs,
                  aiPausedBy: 'human_reply',
                }
              : {}),
          },
          { merge: true }
        )
      })
      void this.fetchAndStoreProfilePictureForJid({
        session,
        docRef,
        docId,
        candidateJids: [remoteJid, ecuadorPhoneToJid(normPhone, null)],
        existingData: existing,
      }).catch(() => {})
      return
    }
    const prevRecent: string[] = Array.isArray(existing?.recentMessages)
      ? existing.recentMessages
      : []
    const nextRecent =
      prevRecent[prevRecent.length - 1] === text
        ? prevRecent
        : [...prevRecent, text].slice(-MAX_RECENT_MESSAGES)

    let fuddiClientId = String(existing?.fuddiClientId || '').trim()
    let fuddiClientName = String(existing?.fuddiClientName || '').trim()
    let fuddiClientEmail = String(existing?.fuddiClientEmail || '').trim()
    let fuddiClientNotes = String(existing?.fuddiClientNotes || '').trim()
    let isRegisteredClient = Boolean(existing?.isRegisteredClient && fuddiClientId)

    if (fuddiClientId) {
      try {
        const clientSnap = await db.collection('clients').doc(fuddiClientId).get()
        if (clientSnap.exists) {
          const cData = clientSnap.data() || {}
          const freshName = String(cData.nombres || '').trim()
          const freshEmail = String(cData.email || '').trim()
          const freshNotes = String(cData.notas || '').trim()
          if (freshName) fuddiClientName = freshName
          if (freshEmail) fuddiClientEmail = freshEmail
          if (freshNotes) fuddiClientNotes = freshNotes
          isRegisteredClient = true
        }
      } catch {
        // Mantener datos previos si falla la consulta
      }
    } else {
      const client = await this.lookupClientByPhone(normPhone)
      if (client) {
        fuddiClientId = client.id
        fuddiClientName = client.nombres || fuddiClientName
        fuddiClientEmail = client.email || fuddiClientEmail
        fuddiClientNotes = client.notas || fuddiClientNotes
        isRegisteredClient = true
      }
    }

    const displayName = fuddiClientName || pushName || String(existing?.displayName || '').trim()
    const effectiveName = displayName || `Cliente (${normPhone})`
    const prevStatus = existing?.status || 'pending'
    const nowMillis = Date.now()

    let nextStatus: 'pending' | 'confirmed' | 'closed' = 'pending'
    let reopenedAtMillis: number | null = existing?.reopenedAtMillis || null
    let closedAtMillis: number | null = existing?.closedAtMillis || null
    let resolvedAtMillis: number | null = existing?.resolvedAtMillis || null

    if (
      prevStatus === 'confirmed' &&
      existing?.confirmedAtMillis &&
      isSameLocalDay(Number(existing.confirmedAtMillis), nowMillis)
    ) {
      nextStatus = 'confirmed'
    } else if (prevStatus === 'closed') {
      nextStatus = 'pending'
      reopenedAtMillis = Math.max(nowMillis, msgMillis)
      closedAtMillis = null
      resolvedAtMillis = null
    }

    // Limpiar timer de presencia "Escribiendo..." al recibir el mensaje real del contacto
    const prevPresenceTimer = session.presenceClearTimers.get(docId)
    if (prevPresenceTimer) {
      clearTimeout(prevPresenceTimer)
      session.presenceClearTimers.delete(docId)
    }

    const newBaileysEntry: Record<string, any> = {
      id: msgId,
      text,
      timestampMillis: Math.max(nowMillis, msgMillis),
      fromMe: false,
      source: 'baileys',
      ...(mediaUrl ? { mediaUrl } : {}),
      ...(mediaType ? { mediaType } : {}),
      ...(fileName ? { fileName } : {}),
      ...(quotedText ? { quotedText } : {}),
      ...(quotedMessageId ? { quotedMessageId } : {}),
      ...(typeof quotedFromMe === 'boolean' ? { quotedFromMe } : {}),
      ...(isStoryReply ? { isStoryReply: true } : {}),
    }

    const mergedOrphanHistory: any[] = Array.isArray(existing?.chatHistory) ? existing.chatHistory : []
    const nextHistory = await db.runTransaction(async (tx) => {
      const freshSnap = await tx.get(docRef)
      const freshData = freshSnap.exists ? freshSnap.data() || {} : {}
      const freshHistory: any[] = Array.isArray(freshData.chatHistory) ? freshData.chatHistory : []
      // Combinar historial fresco de Firestore con cualquier historial heredado de un documento huérfano @lid
      const baseHistory = freshSnap.exists
        ? [
            ...mergedOrphanHistory.filter((oh) => !freshHistory.some((fh) => fh?.id && fh.id === oh?.id)),
            ...freshHistory,
          ]
        : mergedOrphanHistory

      if (quotedMessageId && typeof newBaileysEntry.quotedFromMe !== 'boolean') {
        const matchedQuoted = baseHistory.find(
          (h) => h?.id === quotedMessageId || h?.waMsgId === quotedMessageId
        )
        if (matchedQuoted && typeof matchedQuoted.fromMe === 'boolean') {
          newBaileysEntry.quotedFromMe = matchedQuoted.fromMe
        }
      }
      recordBaileysHistoryEntry(session, docId, newBaileysEntry)
      rememberWaMsgIdDoc(session, msgId, docId)

      const alreadyHasMsg = baseHistory.some((h) => h?.id === msgId)
      const txNextHistory = mergeWithBaileysRichHistory(session, docId, [
        ...baseHistory.filter((h) => h?.id !== msgId),
        newBaileysEntry,
      ])

      const freshRecent: string[] = Array.isArray(freshData.recentMessages)
        ? freshData.recentMessages
        : prevRecent
      const txNextRecent =
        freshRecent[freshRecent.length - 1] === text
          ? freshRecent
          : [...freshRecent, text].slice(-MAX_RECENT_MESSAGES)
      const freshUnread = typeof freshData.unreadCount === 'number' ? freshData.unreadCount : 0

      tx.set(
        docRef,
        {
          id: convId,
          whatsappJid: remoteJid,
          phone: normPhone,
          rawPhone: normPhone,
          displayName,
          effectiveName,
          fuddiClientId,
          fuddiClientName,
          fuddiClientEmail,
          fuddiClientNotes,
          isRegisteredClient,
          lastMessage: text,
          recentMessages: txNextRecent,
          chatHistory: txNextHistory,
          detectedLocationLink: locationLink || freshData.detectedLocationLink || existing?.detectedLocationLink || null,
          timestampMillis: Math.max(Number(freshData.timestampMillis || 0), nowMillis, msgMillis),
          unreadCount: alreadyHasMsg ? freshUnread : freshUnread + 1,
          sourcePackage: 'baileys',
          canReplyDirectly: true,
          status: nextStatus,
          reopenedAtMillis,
          closedAtMillis,
          resolvedAtMillis,
          contactPresence: null,
          contactPresenceUpdatedAtMillis: null,
        },
        { merge: true }
      )
      return txNextHistory
    })
    console.log(
      `[Baileys] Mensaje entrante guardado business=${session.businessId} doc=${docId} phone=${normPhone} media=${mediaType || 'text'}`
    )

    void this.fetchAndStoreProfilePictureForJid({
      session,
      docRef,
      docId,
      candidateJids: [remoteJid, ecuadorPhoneToJid(normPhone, null)],
      existingData: existing,
    }).catch(() => {})

    // La sesión del Administrador tiene su propio asistente (handleAdminIncomingMessage):
    // no ejecutar comprobantes, mensajes automáticos ni el Agente de pedidos de tiendas.
    if (session.businessId === ADMIN_WHATSAPP_SESSION_ID) {
      return {
        docId,
        normPhone,
        text,
        mediaUrl: mediaUrl || undefined,
        mediaType: mediaType || undefined,
        msgId,
        quotedText: quotedText || undefined,
        fromMe,
      }
    }

    // Evaluar mensajes automáticos, validador de comprobantes y Agente de IA de forma secuencial:
    // Si ya se envió un mensaje automático fijo (ej. Bienvenida), omitir el Agente de IA en este mensaje para ahorrar cuota y evitar doble respuesta.
    void (async () => {
      let receiptValidationNote: string | undefined
      let effectiveIncomingText = text

      if (mediaType === 'image' && mediaUrl) {
        try {
          const receiptRes = await processChatImageReceiptForBusiness({
            businessId: session.businessId,
            docId,
            imageUrl: mediaUrl,
            channel: 'whatsapp',
            customerPhone: normPhone,
            customerClientId: fuddiClientId || undefined,
            existingPreorderState: existing?.preorderState || null,
          })
          if (receiptRes?.chatContextNote) {
            receiptValidationNote = receiptRes.chatContextNote
          }
        } catch (err) {
          console.warn('[Baileys] Error validando comprobante de imagen:', err)
        }
      } else if (mediaType === 'audio' && mediaUrl) {
        try {
          const transRes = await processChatAudioTranscriptionForBusiness({
            businessId: session.businessId,
            docId,
            audioUrl: mediaUrl,
            messageId: msgId,
          })
          if (transRes?.transcription?.text) {
            effectiveIncomingText = `[Nota de voz transcrita]: ${transRes.transcription.text}`
            recordBaileysHistoryEntry(session, docId, {
              ...newBaileysEntry,
              audioTranscription: transRes.transcription,
            })
          }
        } catch (err) {
          console.warn('[Baileys] Error transcribiendo audio:', err)
        }
      }

      let sentStaticAutoReply = false
      try {
        sentStaticAutoReply = await this.processAutoRepliesForIncomingMessage(
          session,
          docRef,
          docId,
          normPhone,
          remoteJid,
          existing || {}
        )
      } catch (err) {
        console.warn('[Baileys] Error evaluando mensajes automáticos:', err)
      }

      if (sentStaticAutoReply) {
        this.cancelPendingAiDebounce(session, docId)
        return
      }

      // Esperar unos segundos (debounce) para agrupar varios mensajes cortos consecutivos del cliente
      // antes de leer el historial completo y responder una sola vez con todo el contexto.
      // Solo pasar nombre verificado de Fuddi (nunca el pushName/nick de WhatsApp).
      this.scheduleAiAutoReplyWithDebounce({
        session,
        docRef,
        docId,
        normPhone,
        remoteJid,
        fallbackExisting: existing || {},
        fallbackHistory: nextHistory,
        fallbackIncomingText: effectiveIncomingText,
        customerName: fuddiClientName || undefined,
        customerClientId: fuddiClientId,
        receiptValidationNote,
      })
    })()
  }

  private async pauseChatForHumanIntervention(
    session: ManagedSession,
    remoteJid: string,
    normPhone: string,
    docIdHint?: string
  ) {
    if (!session.businessId || session.businessId === ADMIN_WHATSAPP_SESSION_ID) return

    const candidateIds = Array.from(
      new Set(
        [
          String(docIdHint || '').trim(),
          normPhone ? `phone:${normPhone}` : '',
          normPhone ? `phone_${normPhone}` : '',
        ].filter(Boolean)
      )
    )
    for (const id of candidateIds) {
      this.cancelPendingAiDebounce(session, id)
    }

    const aiCfg = await getAiAgentConfig(session.businessId).catch(() => null)
    const pauseMinutes = Number(aiCfg?.pauseOnHumanReplyMinutes || 0)
    if (!Number.isFinite(pauseMinutes) || pauseMinutes <= 0) return

    const db = ensureAdminDb()
    if (!db || candidateIds.length === 0) return

    const colRef = db
      .collection('businesses')
      .doc(toSafeFirestoreDocId(session.businessId))
      .collection('whatsappPending')

    let targetRef: FirebaseFirestore.DocumentReference | null = null
    for (const id of candidateIds) {
      const ref = colRef.doc(id)
      const snap = await ref.get().catch(() => null)
      if (snap?.exists) {
        targetRef = ref
        break
      }
    }

    if (!targetRef && remoteJid.endsWith('@lid')) {
      const recentSnap = await colRef.orderBy('timestampMillis', 'desc').limit(30).get().catch(() => null)
      const matched = recentSnap?.docs.find((d) => (d.data() || {}).whatsappJid === remoteJid)
      if (matched) targetRef = matched.ref
    }

    if (!targetRef) return

    const nowMs = Date.now()
    await db
      .runTransaction(async (tx) => {
        const snap = await tx.get(targetRef!)
        if (!snap.exists) return
        const freshData = snap.data() || {}
        const keepIndefiniteAdminPause =
          freshData?.aiPaused === true &&
          !Number(freshData?.aiPausedUntilMillis || 0) &&
          freshData?.aiPausedBy === 'whatsapp_admin_bot'
        if (keepIndefiniteAdminPause) return
        tx.set(
          targetRef!,
          {
            aiPaused: true,
            aiPausedUntilMillis: nowMs + pauseMinutes * 60_000,
            aiPausedAtMillis: nowMs,
            aiPausedBy: 'human_reply',
          },
          { merge: true }
        )
      })
      .catch(() => {})
  }

  private cancelPendingAiDebounce(session: ManagedSession, docId: string) {
    const nextGen = (session.aiLatestGeneration.get(docId) || 0) + 1
    session.aiLatestGeneration.set(docId, nextGen)
    const existingTimer = session.aiDebounceTimers.get(docId)
    if (existingTimer) {
      clearTimeout(existingTimer)
      session.aiDebounceTimers.delete(docId)
    }
    const existingDelay = session.aiDelayTimers.get(docId)
    if (existingDelay) {
      clearTimeout(existingDelay.timer)
      session.aiDelayTimers.delete(docId)
      existingDelay.resolve()
    }
    session.aiPendingReceiptNotes.delete(docId)
  }

  private waitCancellableAiDelay(
    session: ManagedSession,
    docId: string,
    delayMs: number
  ): Promise<void> {
    if (delayMs <= 0) return Promise.resolve()
    const prevDelay = session.aiDelayTimers.get(docId)
    if (prevDelay) {
      clearTimeout(prevDelay.timer)
      session.aiDelayTimers.delete(docId)
      prevDelay.resolve()
    }
    return new Promise((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        session.aiDelayTimers.delete(docId)
        resolve()
      }
      const timer = setTimeout(done, delayMs)
      session.aiDelayTimers.set(docId, { timer, resolve: done })
    })
  }

  private scheduleAiAutoReplyWithDebounce(params: {
    session: ManagedSession
    docRef: FirebaseFirestore.DocumentReference
    docId: string
    normPhone: string
    remoteJid: string
    fallbackExisting: Record<string, any>
    fallbackHistory: any[]
    fallbackIncomingText: string
    customerName?: string
    customerClientId?: string
    receiptValidationNote?: string
  }) {
    const {
      session,
      docRef,
      docId,
      normPhone,
      remoteJid,
      fallbackExisting,
      fallbackHistory,
      fallbackIncomingText,
      customerName,
      customerClientId,
      receiptValidationNote,
    } = params

    if (receiptValidationNote) {
      const prevNote = session.aiPendingReceiptNotes.get(docId)
      session.aiPendingReceiptNotes.set(
        docId,
        prevNote ? `${prevNote}\n${receiptValidationNote}` : receiptValidationNote
      )
    }

    // Invalidar cualquier espera (debounce o replyDelaySeconds) o generación en vuelo anterior
    // para que un nuevo mensaje del cliente reinicie el conteo y nunca se envíen 2 respuestas paralelas.
    const generation = (session.aiLatestGeneration.get(docId) || 0) + 1
    session.aiLatestGeneration.set(docId, generation)

    const prevTimer = session.aiDebounceTimers.get(docId)
    if (prevTimer) {
      clearTimeout(prevTimer)
    }
    const prevDelay = session.aiDelayTimers.get(docId)
    if (prevDelay) {
      clearTimeout(prevDelay.timer)
      session.aiDelayTimers.delete(docId)
      prevDelay.resolve()
    }

    const timer = setTimeout(() => {
      session.aiDebounceTimers.delete(docId)
      const pendingReceiptNote = session.aiPendingReceiptNotes.get(docId)
      session.aiPendingReceiptNotes.delete(docId)

      void (async () => {
        try {
          if (session.aiLatestGeneration.get(docId) !== generation) return

          // Si hay una generación previa aún llamando a la IA, esperar a que termine antes de evaluar
          const prevInFlight = session.aiInFlightPromises.get(docId)
          if (prevInFlight) {
            await prevInFlight.catch(() => {})
            if (session.aiLatestGeneration.get(docId) !== generation) return
          }

          const freshSnap = await docRef.get().catch(() => null)
          const freshData = freshSnap?.exists ? freshSnap.data() || {} : fallbackExisting
          const freshHistory = Array.isArray(freshData.chatHistory)
            ? freshData.chatHistory
            : fallbackHistory

          if (freshData?.aiPaused === true) {
            const pausedUntil = Number(freshData?.aiPausedUntilMillis || 0)
            if (!pausedUntil || Date.now() < pausedUntil) return
            // La pausa temporal ya venció: reactivar automáticamente y limpiar en Firestore
            freshData.aiPaused = false
            freshData.aiPausedUntilMillis = null
            await docRef
              .set(
                {
                  aiPaused: false,
                  aiPausedUntilMillis: null,
                },
                { merge: true }
              )
              .catch(() => {})
          }

          // Si ya respondimos (humano o IA) al último mensaje, no responder otra vez
          const lastEntry = freshHistory.length > 0 ? freshHistory[freshHistory.length - 1] : null
          if (lastEntry?.fromMe) {
            return
          }

          // Reunir todos los mensajes consecutivos recientes del cliente en una sola entrada de contexto
          const trailingClientTexts: string[] = []
          for (let i = freshHistory.length - 1; i >= 0; i--) {
            const h = freshHistory[i]
            if (!h) continue
            if (h.fromMe) break
            const t =
              h.mediaType === 'audio' && h.audioTranscription?.text
                ? `[Nota de voz transcrita]: ${String(h.audioTranscription.text).trim()}`
                : String(h.text || '').trim()
            if (t) trailingClientTexts.unshift(t)
          }
          const combinedIncomingText =
            trailingClientTexts.length > 0
              ? trailingClientTexts.join('\n')
              : fallbackIncomingText

          await this.processAiAutoReplyForIncomingMessage(
            session,
            docRef,
            docId,
            normPhone,
            remoteJid,
            freshData,
            freshHistory,
            combinedIncomingText,
            generation,
            customerName,
            customerClientId,
            pendingReceiptNote
          )
        } catch (err) {
          console.warn('[Baileys] Error evaluando agente de IA (debounce):', err)
        }
      })()
    }, AI_REPLY_DEBOUNCE_MS)

    session.aiDebounceTimers.set(docId, timer)
  }

  private async sweepExpiredAiPauses(session: ManagedSession) {
    if (!session.businessId || session.businessId === ADMIN_WHATSAPP_SESSION_ID) return
    if (session.state.status !== 'connected' || !session.socket) return
    if (session.aiPauseSweepInFlight) return

    session.aiPauseSweepInFlight = true
    try {
      const db = ensureAdminDb()
      if (!db) return

      const aiConfig = await getAiAgentConfig(session.businessId).catch(() => null)
      if (!aiConfig?.enabled || aiConfig.mode !== 'auto_reply' || !aiConfig.channels.whatsapp) {
        return
      }

      const nowMs = Date.now()
      const maxStaleMs = 12 * 60 * 60 * 1000 // No revivir chats con más de 12h sin actividad del cliente
      const snap = await db
        .collection('businesses')
        .doc(toSafeFirestoreDocId(session.businessId))
        .collection('whatsappPending')
        .where('aiPaused', '==', true)
        .get()
        .catch(() => null)

      if (!snap || snap.empty) return

      for (const docSnap of snap.docs) {
        if (session.state.status !== 'connected' || !session.socket) break
        const data = (docSnap.data() || {}) as Record<string, any>
        const docId = docSnap.id
        const pausedUntil = Number(data.aiPausedUntilMillis || 0)

        // Solo procesar pausas temporales ya vencidas (nunca pausas indefinidas sin fecha)
        if (!pausedUntil || nowMs < pausedUntil) continue

        // Respetar etiquetas ignoradas (Personal, Proveedor, Delivery, etc.)
        const labelEval = evaluateChatAiPause({
          labels: data.labels,
          ignoredLabels: aiConfig.ignoredLabels,
          aiPaused: false,
        })

        // Limpiar el flag temporal en Firestore antes de invocar al agente para evitar reprocesos
        await docSnap.ref
          .set(
            {
              aiPaused: false,
              aiPausedUntilMillis: null,
              aiResumedAtMillis: nowMs,
            },
            { merge: true }
          )
          .catch(() => {})

        if (labelEval.pausedByLabel) continue
        // Si el humano ya cerró/archivó la conversación, respetar el cierre y no despertar a Iris
        if (data.status === 'closed' || data.status === 'resolved') continue

        const history: any[] = Array.isArray(data.chatHistory) ? data.chatHistory : []
        const lastEntry = history.length > 0 ? history[history.length - 1] : null
        if (!lastEntry) continue

        const lastActivityTs = Number(lastEntry.timestampMillis || data.timestampMillis || 0)
        if (!lastActivityTs || nowMs - lastActivityTs > maxStaleMs) continue

        const hasPreorderDraft = Boolean(
          data.preorderState &&
            typeof data.preorderState === 'object' &&
            ((Array.isArray(data.preorderState.items) && data.preorderState.items.length > 0) ||
              (data.preorderState.timingType === 'scheduled' &&
                Boolean(data.preorderState.scheduledDate || data.preorderState.scheduledTime)))
        )
        const wasPausedByHuman = data.aiPausedBy === 'human_reply'
        const hasAnyClientMessage = history.some((h) => h && !h.fromMe)

        // Si el último mensaje es nuestro, solo despertar para auditoría post-pausa humana
        // (verificar si el humano guardó la orden completa o falta algún dato por pedir)
        if (lastEntry.fromMe === true && !(wasPausedByHuman && (hasPreorderDraft || hasAnyClientMessage))) {
          continue
        }

        const normPhone = normalizeEcuadorPhone(data.phone || data.rawPhone || '')
        const remoteJid = String(data.whatsappJid || '').trim() || (normPhone ? ecuadorPhoneToJid(normPhone, null) : '')
        if (!remoteJid || remoteJid.endsWith('@g.us') || remoteJid === 'status@broadcast') continue

        // Reunir todos los mensajes consecutivos sin responder del cliente (si el último es del cliente)
        const trailingClientTexts: string[] = []
        if (!lastEntry.fromMe) {
          for (let i = history.length - 1; i >= 0; i--) {
            const h = history[i]
            if (!h) continue
            if (h.fromMe) break
            const t =
              h.mediaType === 'audio' && h.audioTranscription?.text
                ? `[Nota de voz transcrita]: ${String(h.audioTranscription.text).trim()}`
                : String(h.text || '').trim()
            if (t) trailingClientTexts.unshift(t)
          }
        }
        const combinedIncomingText =
          trailingClientTexts.join('\n').trim() ||
          (wasPausedByHuman ? '[Auditoría automática post-pausa tras atención humana]' : '')
        if (!combinedIncomingText) continue
        if (!wasPausedByHuman && /^\s*💟\s*sticker\s*$/i.test(combinedIncomingText)) continue

        // Evitar colisionar si ya hay un timer o ejecución en curso para este chat
        if (session.aiDebounceTimers.has(docId) || session.aiInFlightPromises.has(docId)) continue

        const generation = (session.aiLatestGeneration.get(docId) || 0) + 1
        session.aiLatestGeneration.set(docId, generation)

        console.log(
          `[Baileys] Retoma post-pausa iniciada para ${docId} (${session.businessId}): "${combinedIncomingText.slice(0, 60)}"`
        )

        const freshDataForEval = {
          ...data,
          aiPaused: false,
          aiPausedUntilMillis: null,
          aiResumedAtMillis: nowMs,
        }

        await this.processAiAutoReplyForIncomingMessage(
          session,
          docSnap.ref,
          docId,
          normPhone,
          remoteJid,
          freshDataForEval,
          history,
          combinedIncomingText,
          generation,
          String(data.fuddiClientName || '').trim() || undefined,
          String(data.fuddiClientId || '').trim() || undefined,
          undefined,
          true
        )
      }
    } catch (err) {
      console.warn('[Baileys] Error en barrido de pausas IA vencidas:', err)
    } finally {
      session.aiPauseSweepInFlight = false
    }
  }

  private isWithinAutoReplySchedule(
    daysOfWeek: number[],
    startTime: string,
    endTime: string,
    now: Date = new Date()
  ): boolean {
    const parseHHMM = (val: string): number | null => {
      const match = String(val || '').trim().match(/^(\d{1,2}):(\d{2})$/)
      if (!match) return null
      const h = parseInt(match[1], 10)
      const m = parseInt(match[2], 10)
      if (h < 0 || h > 23 || m < 0 || m > 59) return null
      return h * 60 + m
    }
    const startMin = parseHHMM(startTime)
    const endMin = parseHHMM(endTime)
    if (startMin === null || endMin === null) return false

    const { dayOfWeekIndex, hours, minutes } = getEcuadorDate(now)
    const normalizedHours = hours === 24 ? 0 : hours
    const nowMin = normalizedHours * 60 + minutes
    const activeDays = Array.isArray(daysOfWeek) && daysOfWeek.length > 0 ? daysOfWeek : [0, 1, 2, 3, 4, 5, 6]

    if (startMin <= endMin) {
      // Rango dentro del mismo día (ej. 09:00 a 18:00)
      return activeDays.includes(dayOfWeekIndex) && nowMin >= startMin && nowMin <= endMin
    } else {
      // Rango que cruza medianoche (ej. 22:00 a 08:00)
      const prevDayIndex = (dayOfWeekIndex + 6) % 7
      if (nowMin >= startMin) {
        return activeDays.includes(dayOfWeekIndex)
      }
      if (nowMin <= endMin) {
        return activeDays.includes(prevDayIndex)
      }
      return false
    }
  }

  private async processAutoRepliesForIncomingMessage(
    session: ManagedSession,
    docRef: FirebaseFirestore.DocumentReference,
    docId: string,
    normPhone: string,
    remoteJid: string,
    existingDocData: Record<string, any>
  ): Promise<boolean> {
    if (!session.businessId || session.businessId === ADMIN_WHATSAPP_SESSION_ID) return false
    if (!remoteJid || remoteJid.endsWith('@g.us') || remoteJid === 'status@broadcast') return false
    if (session.state.status !== 'connected' || !session.socket) return false

    const db = ensureAdminDb()
    if (!db) return false

    const rulesSnap = await db
      .collection('businesses')
      .doc(toSafeFirestoreDocId(session.businessId))
      .collection('whatsappAutoReplies')
      .where('enabled', '==', true)
      .get()

    if (rulesSnap.empty) return false

    const rules = rulesSnap.docs
      .map((d): Record<string, any> => ({ id: d.id, ...(d.data() as Record<string, any>) }))
      .filter((r) => String(r.message || '').trim().length > 0)
      .sort((a, b) => Number(a.order ?? a.createdAtMillis ?? 0) - Number(b.order ?? b.createdAtMillis ?? 0))

    if (rules.length === 0) return false

    const needsStoreStatus = rules.some(
      (r) => r.triggerMode === 'store_open' || r.triggerMode === 'store_closed'
    )
    let storeIsOpenCached: boolean | null = null
    if (needsStoreStatus) {
      try {
        const bizSnap = await db.collection('businesses').doc(toSafeFirestoreDocId(session.businessId)).get()
        if (bizSnap.exists) {
          storeIsOpenCached = isStoreOpen({ id: bizSnap.id, ...(bizSnap.data() as any) })
        }
      } catch (err) {
        console.warn('[Baileys] No se pudo consultar estado de tienda para auto-respuestas:', err)
      }
    }

    const now = new Date()
    const nowMs = now.getTime()
    const persistedLastSent: Record<string, number> =
      existingDocData?.autoReplyLastSent && typeof existingDocData.autoReplyLastSent === 'object'
        ? existingDocData.autoReplyLastSent
        : {}

    const sentUpdates: Record<string, number> = {}

    for (const rule of rules) {
      const mode = String(rule.triggerMode || 'always')
      if (mode === 'order_delivered') continue
      let matchesCondition = false

      if (mode === 'always') {
        matchesCondition = true
      } else if (mode === 'store_open') {
        matchesCondition = storeIsOpenCached === true
      } else if (mode === 'store_closed') {
        matchesCondition = storeIsOpenCached === false
      } else if (mode === 'schedule') {
        matchesCondition = this.isWithinAutoReplySchedule(
          Array.isArray(rule.daysOfWeek) ? rule.daysOfWeek : [0, 1, 2, 3, 4, 5, 6],
          String(rule.startTime || '00:00'),
          String(rule.endTime || '23:59'),
          now
        )
      }

      if (!matchesCondition) continue

      const cooldownHours = Math.max(0, Number(rule.cooldownHours ?? 12))
      const cooldownMs = cooldownHours * 60 * 60 * 1000
      const memKey = `${docId}::${rule.id}`
      const lastSentMs = Math.max(
        Number(persistedLastSent[rule.id] || 0),
        Number(session.autoReplyCooldowns.get(memKey) || 0)
      )

      if (cooldownMs > 0 && nowMs - lastSentMs < cooldownMs) {
        continue
      }

      // Reservar cooldown en memoria antes de enviar para evitar duplicados por mensajes en ráfaga
      session.autoReplyCooldowns.set(memKey, nowMs)

      const res = await this.sendOutgoingMessage(
        session.businessId,
        docId,
        normPhone,
        String(rule.message).trim(),
        `auto_${rule.id}_${nowMs}`
      )

      if (res.ok) {
        sentUpdates[`autoReplyLastSent.${rule.id}`] = nowMs
        console.log(
          `[Baileys] Auto-respuesta enviada business=${session.businessId} rule=${rule.id} (${rule.name || mode}) doc=${docId}`
        )
      } else {
        // Liberar reserva si falló el envío
        if (lastSentMs > 0) {
          session.autoReplyCooldowns.set(memKey, lastSentMs)
        } else {
          session.autoReplyCooldowns.delete(memKey)
        }
      }
    }

    if (Object.keys(sentUpdates).length > 0) {
      await docRef.update(sentUpdates).catch(async () => {
        const nested: Record<string, number> = {}
        for (const [k, v] of Object.entries(sentUpdates)) {
          const ruleId = k.replace(/^autoReplyLastSent\./, '')
          nested[ruleId] = v
        }
        await docRef.set({ autoReplyLastSent: nested }, { merge: true }).catch(() => {})
      })
      return true
    }
    return false
  }

  private startDeliveredOrdersWatcher(session: ManagedSession) {
    if (session.businessId === ADMIN_WHATSAPP_SESSION_ID) return
    if (session.deliveredOrdersUnsub) return

    const db = ensureAdminDb()
    if (!db) return

    const businessId = session.businessId
    let isInitialSnapshot = true

    try {
      session.deliveredOrdersUnsub = db
        .collection('orders')
        .where('businessId', '==', businessId)
        .where('status', '==', 'delivered')
        .onSnapshot(
          (snap) => {
            if (isInitialSnapshot) {
              isInitialSnapshot = false
              snap.docs.forEach((d) => session.processedDeliveredOrderIds.add(d.id))
              return
            }

            for (const change of snap.docChanges()) {
              if (change.type !== 'added' && change.type !== 'modified') continue
              const orderId = change.doc.id
              const data = change.doc.data() || {}
              if (String(data.status || '') !== 'delivered') continue

              // Evitar procesar pedidos antiguos (> 2h) si Firestore reconectó el snapshot
              const updatedMs =
                typeof data.updatedAt?.toMillis === 'function'
                  ? data.updatedAt.toMillis()
                  : typeof data.updatedAt?.seconds === 'number'
                    ? data.updatedAt.seconds * 1000
                    : typeof data.statusHistory?.deliveredAt?.toMillis === 'function'
                      ? data.statusHistory.deliveredAt.toMillis()
                      : Date.now()
              const isRecentDelivery = Date.now() - updatedMs <= 2 * 60 * 60 * 1000

              // Disparar evaluación post-orden completada de Iris (tras 90s para capturar reacción final del cliente)
              if (isRecentDelivery && !data.aiInsightEvaluatedAt && !session.processedDeliveredOrderIds.has(orderId)) {
                setTimeout(() => {
                  void getAiInsightsConfig()
                    .then((cfg) => {
                      if (cfg.enabled && cfg.evaluateOnOrderDelivered) {
                        return evaluateCompletedOrderInsight({ orderId })
                      }
                      return null
                    })
                    .catch((err) => {
                      console.warn(`[AI Insights] Error evaluando orden entregada ${orderId}:`, err)
                    })
                }, 90_000).unref?.()
              }

              if (data.ratingRequestSentAt) {
                session.processedDeliveredOrderIds.add(orderId)
                continue
              }
              if (session.processedDeliveredOrderIds.has(orderId)) continue

              if (!isRecentDelivery) {
                session.processedDeliveredOrderIds.add(orderId)
                continue
              }

              session.processedDeliveredOrderIds.add(orderId)
              void this.handleOrderDeliveredAutoMessage(session, orderId, data)
            }
          },
          (err) => {
            console.warn(`[Baileys] Error en watcher de pedidos entregados business=${businessId}:`, err?.message || err)
          }
        )
    } catch (err: any) {
      console.warn(`[Baileys] No se pudo iniciar watcher de pedidos entregados business=${businessId}:`, err?.message || err)
    }
  }

  private async handleOrderDeliveredAutoMessage(
    session: ManagedSession,
    orderId: string,
    orderData: Record<string, any>
  ) {
    const db = ensureAdminDb()
    if (!db) return

    try {
      const rulesSnap = await db
        .collection('businesses')
        .doc(toSafeFirestoreDocId(session.businessId))
        .collection('whatsappAutoReplies')
        .get()

      const rules = rulesSnap.docs
        .map((d) => ({ id: d.id, ...(d.data() || {}) }) as Record<string, any>)
        .filter(
          (r) =>
            r.enabled !== false &&
            String(r.triggerMode || '') === 'order_delivered' &&
            String(r.message || '').trim().length > 0
        )

      if (rules.length === 0) return

      const rawPhone = String(orderData.customer?.phone || '').trim()
      const normPhone = normalizeEcuadorPhone(rawPhone)
      if (!normPhone || normPhone.replace(/\D/g, '').length < 9) return
      if (session.excludedPhones.has(normPhone)) return

      const fullName = String(orderData.customer?.name || '').trim()
      const firstName =
        fullName && fullName.replace(/\D/g, '') !== normPhone.replace(/\D/g, '')
          ? fullName.split(/\s+/)[0]
          : ''
      const storeName = String(orderData.businessSnapshot?.name || '').trim()
      const baseUrl = (process.env.NEXT_PUBLIC_APP_URL || 'https://fuddi.shop').replace(/\/+$/, '')
      const orderUrl = `${baseUrl}/o/${encodeURIComponent(orderId)}`

      let anySent = false
      for (const rule of rules) {
        let finalText = String(rule.message || '').trim()
        if (firstName) {
          finalText = finalText.replace(/\{\{\s*cliente\s*\}\}/gi, firstName)
        } else {
          finalText = finalText
            .replace(/,\s*\{\{\s*cliente\s*\}\}/gi, '')
            .replace(/\s*\{\{\s*cliente\s*\}\}/gi, '')
        }
        finalText = finalText
          .replace(/\{\{\s*tienda\s*\}\}/gi, storeName || 'nuestra tienda')
          .replace(/\{\{\s*enlace_orden\s*\}\}/gi, orderUrl)

        if (!finalText.includes(orderUrl) && !/\/o\//.test(finalText)) {
          finalText = `${finalText}\n${orderUrl}`
        }

        const res = await this.sendOutgoingMessage(
          session.businessId,
          '',
          normPhone,
          finalText,
          `auto_delivered_${rule.id}_${orderId}`
        )
        if (res.ok) {
          anySent = true
          console.log(
            `[Baileys] Auto-mensaje de pedido entregado enviado business=${session.businessId} order=${orderId} phone=${normPhone}`
          )
        } else {
          console.warn(
            `[Baileys] Falló auto-mensaje de pedido entregado business=${session.businessId} order=${orderId}: ${res.error || 'error'}`
          )
        }
      }

      if (anySent) {
        await db
          .collection('orders')
          .doc(orderId)
          .update({ ratingRequestSentAt: Date.now() })
          .catch(() => {})
      }
    } catch (err) {
      console.warn(`[Baileys] Error enviando auto-mensaje de pedido entregado order=${orderId}:`, err)
    }
  }

  private async processAiAutoReplyForIncomingMessage(
    session: ManagedSession,
    docRef: FirebaseFirestore.DocumentReference,
    docId: string,
    normPhone: string,
    remoteJid: string,
    existingDocData: Record<string, any>,
    chatHistory: any[],
    incomingText: string,
    generation: number,
    customerName?: string,
    customerClientId?: string,
    receiptValidationNote?: string,
    isPostPauseFollowUp?: boolean
  ) {
    if (!session.businessId || session.businessId === ADMIN_WHATSAPP_SESSION_ID) return
    if (!remoteJid || remoteJid.endsWith('@g.us') || remoteJid === 'status@broadcast') return
    if (session.state.status !== 'connected' || !session.socket) return
    if (session.aiLatestGeneration.get(docId) !== generation) return

    const memKey = `${docId}::__ai_agent__`
    const nowMs = Date.now()
    const lastMemMs = Number(session.autoReplyCooldowns.get(memKey) || 0)

    let effectiveDocData = existingDocData
    let effectiveChatHistory = chatHistory

    const aiConfig = await getAiAgentConfig(session.businessId).catch(() => null)
    if (session.aiLatestGeneration.get(docId) !== generation) return

    const replyDelaySec = isPostPauseFollowUp ? 0 : Number(aiConfig?.replyDelaySeconds || 0)
    if (aiConfig?.enabled && aiConfig.mode === 'auto_reply' && replyDelaySec > 0) {
      await this.waitCancellableAiDelay(session, docId, replyDelaySec * 1000)
      if (session.aiLatestGeneration.get(docId) !== generation) {
        console.log(`[Baileys] Agente IA cancelado/reemplazado durante espera en ${docId}`)
        return
      }
      if (session.state.status !== 'connected' || !session.socket) {
        return
      }
      const freshSnap = await docRef.get().catch(() => null)
      if (freshSnap?.exists) {
        effectiveDocData = (freshSnap.data() || {}) as Record<string, any>
        if (Array.isArray(effectiveDocData.chatHistory)) {
          effectiveChatHistory = effectiveDocData.chatHistory
        }
      }
      const lastEntryAfterWait =
        effectiveChatHistory.length > 0
          ? effectiveChatHistory[effectiveChatHistory.length - 1]
          : null
      const repliedDuringWait =
        Boolean(lastEntryAfterWait?.fromMe) ||
        effectiveChatHistory.some(
          (m: any) => m?.fromMe === true && Number(m?.timestampMillis || 0) >= nowMs
        )
      if (repliedDuringWait) {
        console.log(
          `[Baileys] Agente IA omitido tras espera (${replyDelaySec}s): ya hubo respuesta en ${docId}`
        )
        return
      }
      const postDelayPauseEval = evaluateChatAiPause({
        labels: effectiveDocData.labels,
        ignoredLabels: aiConfig?.ignoredLabels,
        aiPaused: effectiveDocData.aiPaused === true,
        aiPausedUntilMillis: Number(effectiveDocData.aiPausedUntilMillis || 0) || null,
      })
      const postDelayHumanPause = findActiveHumanReplyInHistory({
        chatHistory: effectiveChatHistory,
        pauseOnHumanReplyMinutes: Number(aiConfig?.pauseOnHumanReplyMinutes || 0),
        aiResumedAtMillis: Number(effectiveDocData.aiResumedAtMillis || 0) || null,
      })
      if (postDelayPauseEval.isPaused || postDelayHumanPause) {
        console.log(
          `[Baileys] Agente IA omitido tras espera (${replyDelaySec}s) en ${docId}: ${
            postDelayPauseEval.pausedByLabel
              ? `etiqueta ${postDelayPauseEval.matchedPauseLabel}`
              : postDelayPauseEval.pausedByFlag
              ? 'aiPaused'
              : 'paused_by_human'
          }`
        )
        return
      }
    }

    if (session.aiLatestGeneration.get(docId) !== generation) return
    if (Date.now() - lastMemMs < 5000) return

    const runPromise = (async () => {
      if (session.aiLatestGeneration.get(docId) !== generation) return
      session.autoReplyCooldowns.set(memKey, Date.now())
      const initialLastHistoryId =
        effectiveChatHistory.length > 0
          ? String(effectiveChatHistory[effectiveChatHistory.length - 1]?.id || '')
          : ''

      const aiResult = await evaluateAndGenerateAutoAiReply({
        businessId: session.businessId,
        channel: 'whatsapp',
        conversationId: docId,
        existingDocData: effectiveDocData,
        chatHistory: effectiveChatHistory,
        incomingText,
        customerName,
        customerPhone: normPhone,
        customerClientId,
        receiptValidationNote,
        isPostPauseFollowUp,
      })

      const verifiedCustomerName =
        aiResult?.createdClient?.nombres ||
        String(effectiveDocData?.fuddiClientName || customerName || '').trim() ||
        undefined
      const verifiedCustomerClientId =
        aiResult?.createdClient?.id ||
        String(effectiveDocData?.fuddiClientId || customerClientId || '').trim() ||
        undefined
      const createdClientConvFields = aiResult?.createdClient
        ? {
            fuddiClientId: aiResult.createdClient.id,
            fuddiClientName: aiResult.createdClient.nombres,
            displayName: aiResult.createdClient.nombres,
            effectiveName: aiResult.createdClient.nombres,
            isRegisteredClient: true,
            isUnregistered: false,
          }
        : {}

      if (!aiResult?.ok || !aiResult.reply) {
        // Si en auditoría post-pausa Iris decidió no escribir ([NO_REPLY]) pero generó/completó
        // una preorden lista para guardar o corregir en silencio, sincronizar la orden en Firestore.
        if (isPostPauseFollowUp && aiResult?.error === 'post_pause_no_reply' && aiResult.preorderState === null) {
          await docRef
            .set({ ...createdClientConvFields, preorderState: null, aiOrderIssue: null }, { merge: true })
            .catch(() => {})
        } else if (isPostPauseFollowUp && aiResult?.error === 'post_pause_no_reply' && aiResult.preorderState) {
          const silentOrderRes = await createOrderFromAiPreorderDetailed({
            businessId: session.businessId,
            conversationId: docId,
            channel: 'whatsapp',
            preorderState: aiResult.preorderState,
            customerName: verifiedCustomerName,
            customerPhone: aiResult.createdClient?.celular || normPhone,
            customerClientId: verifiedCustomerClientId,
          }).catch((err) => {
            console.warn('[Baileys AI] No se pudo sincronizar orden silenciosa post-pausa:', err)
            return null
          })
          if (silentOrderRes?.orderId) {
            await docRef
              .set({ ...createdClientConvFields, preorderState: null, aiOrderIssue: null }, { merge: true })
              .catch(() => {})
          } else if (isBlockingAiOrderSkip(silentOrderRes)) {
            await docRef
              .set(
                {
                  ...createdClientConvFields,
                  preorderState: aiResult.preorderState,
                  aiOrderIssue: {
                    reason: silentOrderRes!.reason,
                    ...(silentOrderRes?.detail ? { detail: silentOrderRes.detail } : {}),
                    atMillis: Date.now(),
                  },
                },
                { merge: true }
              )
              .catch(() => {})
          } else {
            await docRef
              .set({ ...createdClientConvFields, preorderState: aiResult.preorderState }, { merge: true })
              .catch(() => {})
          }
        }
        if (lastMemMs > 0) {
          session.autoReplyCooldowns.set(memKey, lastMemMs)
        } else {
          session.autoReplyCooldowns.delete(memKey)
        }
        return
      }

      // Verificar antes de enviar que no haya llegado otro mensaje del cliente ni otra respuesta mientras la IA pensaba
      if (session.aiLatestGeneration.get(docId) !== generation) {
        console.log(
          `[Baileys] Envío IA descartado en ${docId}: llegó un mensaje nuevo o intervención humana mientras se generaba`
        )
        void updateAiAgentLogOutcome({
          businessId: session.businessId,
          logId: aiResult.logId,
          status: 'discarded',
          statusDetail: 'Llegó un mensaje nuevo o intervención humana mientras se generaba la respuesta',
        })
        return
      }

      const preSendSnap = await docRef.get().catch(() => null)
      if (preSendSnap?.exists) {
        const preSendData = (preSendSnap.data() || {}) as Record<string, any>
        const preSendHistory: any[] = Array.isArray(preSendData.chatHistory)
          ? preSendData.chatHistory
          : []
        const preSendLast =
          preSendHistory.length > 0 ? preSendHistory[preSendHistory.length - 1] : null
        const hasNewerOutgoingMessage =
          preSendLast?.fromMe === true &&
          (!isPostPauseFollowUp || String(preSendLast?.id || '') !== initialLastHistoryId)
        const preSendPauseEval = evaluateChatAiPause({
          labels: preSendData.labels,
          ignoredLabels: aiConfig?.ignoredLabels,
          aiPaused: preSendData.aiPaused === true,
          aiPausedUntilMillis: Number(preSendData.aiPausedUntilMillis || 0) || null,
        })
        const preSendHumanPause = findActiveHumanReplyInHistory({
          chatHistory: preSendHistory,
          pauseOnHumanReplyMinutes: Number(aiConfig?.pauseOnHumanReplyMinutes || 0),
          aiResumedAtMillis: Number(preSendData.aiResumedAtMillis || 0) || null,
        })
        if (hasNewerOutgoingMessage || preSendPauseEval.isPaused || preSendHumanPause) {
          const reasonDetail = preSendPauseEval.pausedByLabel
            ? `Chat etiquetado (${preSendPauseEval.matchedPauseLabel}) antes de enviar`
            : preSendPauseEval.pausedByFlag
            ? 'Iris fue pausado manualmente o por intervención humana antes de enviar'
            : preSendHumanPause
            ? 'Hubo una intervención humana reciente antes de enviar'
            : 'El último mensaje del chat ya era nuestro antes de enviar'
          console.log(`[Baileys] Envío IA omitido antes de enviar en ${docId}: ${reasonDetail}`)
          void updateAiAgentLogOutcome({
            businessId: session.businessId,
            logId: aiResult.logId,
            status: 'discarded',
            statusDetail: reasonDetail,
          })
          return
        }
      }

      // Cerrar el ciclo de preorden/orden ANTES de enviar el mensaje al cliente para que nunca
      // se envíe un falso "ya pasó a cocina" si la orden no pudo registrarse en Firestore.
      const settled = await settleAiOrderBeforeSend({
        businessId: session.businessId,
        conversationId: docId,
        channel: 'whatsapp',
        reply: aiResult.reply,
        preorderState: aiResult.preorderState,
        customerName: verifiedCustomerName,
        customerPhone: aiResult.createdClient?.celular || normPhone,
        customerClientId: verifiedCustomerClientId,
      })

      const sanitizedOutgoingReply = sanitizeOutgoingAiReply(settled.reply)
      if (!sanitizedOutgoingReply) {
        console.warn(
          `[Baileys] Envío IA bloqueado en ${docId}: centinela NO_REPLY o respuesta vacía tras limpieza`
        )
        void updateAiAgentLogOutcome({
          businessId: session.businessId,
          logId: aiResult.logId,
          status: 'discarded',
          statusDetail: 'Respuesta bloqueada: centinela NO_REPLY o vacía',
        })
        return
      }

      const sendRes = await this.sendOutgoingMessage(
        session.businessId,
        docId,
        normPhone,
        sanitizedOutgoingReply,
        `ai_${Date.now()}`
      )

      if (sendRes.ok) {
        if (!settled.handedOff && Array.isArray(aiResult.mediaToSend) && aiResult.mediaToSend.length > 0) {
          for (const media of aiResult.mediaToSend) {
            if (!media?.url) continue
            try {
              await this.sendOutgoingMessage(
                session.businessId,
                docId,
                normPhone,
                media.caption || '',
                `ai_media_${Date.now()}`,
                null,
                media.url,
                media.type || 'image'
              )
            } catch (mediaErr) {
              console.warn('[Baileys] No se pudo enviar imagen adjunta de IA:', mediaErr)
            }
          }
        }
        await docRef
          .set(
            {
              aiLastRepliedAtMillis: Date.now(),
              aiLastProvider: aiResult.provider || null,
              ...createdClientConvFields,
              ...settled.conversationUpdates,
            },
            { merge: true }
          )
          .catch(() => {})
        const handoffReason = settled.issueReason || settled.orderResult?.reason || 'unknown'
        void updateAiAgentLogOutcome({
          businessId: session.businessId,
          logId: aiResult.logId,
          status: 'sent',
          createdOrderId: settled.createdOrderId,
          ...(settled.handedOff
            ? {
                statusDetail: `Handoff por bloqueo al crear orden: ${handoffReason}${
                  settled.orderResult?.detail ? ` (${settled.orderResult.detail})` : ''
                }`,
              }
            : {}),
        })
        console.log(
          `[Baileys] Agente IA respondió business=${session.businessId} doc=${docId} provider=${aiResult.provider}${
            settled.handedOff ? ` handoff=${handoffReason}` : ''
          }`
        )
      } else {
        void updateAiAgentLogOutcome({
          businessId: session.businessId,
          logId: aiResult.logId,
          status: 'error',
          statusDetail: sendRes.error || 'Error enviando mensaje por WhatsApp',
        })
        if (lastMemMs > 0) {
          session.autoReplyCooldowns.set(memKey, lastMemMs)
        } else {
          session.autoReplyCooldowns.delete(memKey)
        }
      }
    })()

    session.aiInFlightPromises.set(docId, runPromise)
    try {
      await runPromise
    } finally {
      if (session.aiInFlightPromises.get(docId) === runPromise) {
        session.aiInFlightPromises.delete(docId)
      }
    }
  }

  /**
   * Verifica silenciosamente si un número tiene WhatsApp activo usando `socket.onWhatsApp(jid)`.
   * No envía mensajes ni revela errores fatales (fail-open).
   */
  public async checkPhoneOnWhatsApp(
    phone: string,
    preferredBusinessId?: string
  ): Promise<{
    ok: boolean
    checked: boolean
    exists: boolean | null
    jid?: string | null
    cached?: boolean
    error?: string
  }> {
    const jid = ecuadorPhoneToJid(String(phone || '').trim(), null)
    if (!jid || !jid.endsWith('@s.whatsapp.net')) {
      return { ok: false, checked: false, exists: null, error: 'Número inválido' }
    }

    const now = Date.now()
    const cached = this.waPhoneExistsCache.get(jid)
    if (cached && now - cached.checkedAt < 15 * 60_000) {
      return {
        ok: true,
        checked: true,
        exists: cached.exists,
        jid: cached.jid,
        cached: true,
      }
    }

    // Rate-limit suave global: máx. 60 consultas no cacheadas por minuto
    this.waCheckTimestamps = this.waCheckTimestamps.filter((ts) => now - ts < 60_000)
    if (this.waCheckTimestamps.length >= 60) {
      return { ok: false, checked: false, exists: null, error: 'Rate limit temporal' }
    }

    let socket: WASocket | null = null
    const cleanPref = String(preferredBusinessId || '').trim()
    if (cleanPref) {
      const prefSession = this.sessions.get(cleanPref)
      if (prefSession?.state.status === 'connected' && prefSession.socket) {
        socket = prefSession.socket
      }
    }
    if (!socket) {
      const adminSession = this.sessions.get(ADMIN_WHATSAPP_SESSION_ID)
      if (adminSession?.state.status === 'connected' && adminSession.socket) {
        socket = adminSession.socket
      }
    }
    if (!socket) {
      for (const s of this.sessions.values()) {
        if (s.state.status === 'connected' && s.socket) {
          socket = s.socket
          break
        }
      }
    }
    if (!socket) {
      try {
        const { hasExistingCreds } = await useFirestoreAuthState(ADMIN_WHATSAPP_SESSION_ID)
        if (hasExistingCreds) {
          await this.connect(ADMIN_WHATSAPP_SESSION_ID, { waitMs: 4500 })
          const adminSession = this.sessions.get(ADMIN_WHATSAPP_SESSION_ID)
          if (adminSession?.state.status === 'connected' && adminSession.socket) {
            socket = adminSession.socket
          }
        }
      } catch {
        // fail-open
      }
    }

    if (!socket) {
      return { ok: false, checked: false, exists: null, error: 'WhatsApp no conectado' }
    }

    this.waCheckTimestamps.push(now)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const results = await Promise.race([
        socket.onWhatsApp(jid),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Timeout consultando WhatsApp')), 5000)
        }),
      ])
      const first = Array.isArray(results) ? results[0] : undefined
      const exists = Boolean(first?.exists)
      const resolvedJid = first?.jid || null

      if (this.waPhoneExistsCache.size >= 2000) {
        const cutoff = Date.now() - 15 * 60_000
        for (const [key, entry] of this.waPhoneExistsCache.entries()) {
          if (entry.checkedAt < cutoff) {
            this.waPhoneExistsCache.delete(key)
          }
        }
        if (this.waPhoneExistsCache.size >= 2000) {
          const oldestKey = this.waPhoneExistsCache.keys().next().value
          if (oldestKey) this.waPhoneExistsCache.delete(oldestKey)
        }
      }

      this.waPhoneExistsCache.set(jid, {
        exists,
        jid: resolvedJid,
        checkedAt: Date.now(),
      })

      return {
        ok: true,
        checked: true,
        exists,
        jid: resolvedJid,
      }
    } catch (err: any) {
      console.warn('[Baileys] Error verificando número en onWhatsApp:', err?.message || err)
      return {
        ok: false,
        checked: false,
        exists: null,
        error: err?.message || 'Error verificando en WhatsApp',
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  public async sendOutgoingMessage(
    businessId: string,
    docId: string,
    phone: string,
    text: string,
    replyId = `baileys_${Date.now()}`,
    linkPreview?: LinkPreviewData | null,
    mediaUrl?: string | null,
    mediaType?: 'image' | 'sticker' | null,
    quotedMessage?: QuotedMessagePayload | null
  ): Promise<{ ok: boolean; error?: string }> {
    const isStickerSend = mediaType === 'sticker'
    const cleanText = isStickerSend ? '💟 Sticker' : text.trim()
    const cleanMediaUrl = String(mediaUrl || '').trim()
    if (!cleanText && !cleanMediaUrl) return { ok: false, error: 'Mensaje vacío' }
    if (cleanText.length > MAX_OUTGOING_TEXT_LENGTH) {
      return { ok: false, error: `El mensaje excede el límite de ${MAX_OUTGOING_TEXT_LENGTH} caracteres` }
    }

    const session = this.getOrCreateSession(businessId)

    // Si un humano envía un mensaje manual mientras hay una respuesta de IA en espera, cancelar el debounce
    if (!replyId.startsWith('ai_')) {
      this.cancelPendingAiDebounce(session, docId)
    }

    // Rate limit anti-ban: máximo 25 mensajes salientes por minuto por negocio
    const nowRate = Date.now()
    session.outgoingSendTimestamps = session.outgoingSendTimestamps.filter(
      (ts) => nowRate - ts < 60_000
    )
    if (session.outgoingSendTimestamps.length >= MAX_OUTGOING_PER_MINUTE) {
      return {
        ok: false,
        error: 'Límite de envío alcanzado por seguridad (máx. 25 mensajes/minuto). Intenta en unos segundos.',
      }
    }
    session.outgoingSendTimestamps.push(nowRate)

    // Si la instancia Serverless de Vercel estaba fría (o cedió el socket ante otra instancia) pero hay credenciales guardadas en Firestore, reconectar al vuelo al momento de enviar
    for (let attempt = 0; attempt < 2; attempt++) {
      if (session.state.status === 'connected' && session.socket) break
      try {
        const { hasExistingCreds } = await useFirestoreAuthState(businessId)
        if (hasExistingCreds) {
          await this.connect(businessId, { waitMs: 12000 })
        }
      } catch {
        // Ignorar
      }
      if (session.state.status !== 'connected' || !session.socket) {
        await new Promise((r) => setTimeout(r, 800))
      }
    }

    if (session.state.status !== 'connected' || !session.socket) {
      return {
        ok: false,
        error: `WhatsApp no está conectado como dispositivo vinculado (${session.state.status}: ${session.state.lastError || 'sin socket'})`,
      }
    }

    const db = ensureAdminDb()
    let docRef: FirebaseFirestore.DocumentReference | null = null
    let resolvedDocId = String(docId || '').trim()
    let existingDocExists = false
    let existingDocData: Record<string, any> = {}

    if (db) {
      const colRef = db
        .collection('businesses')
        .doc(toSafeFirestoreDocId(businessId))
        .collection('whatsappPending')

      if (resolvedDocId) {
        docRef = colRef.doc(resolvedDocId)
        try {
          const snap = await docRef.get()
          if (snap.exists) {
            existingDocExists = true
            existingDocData = snap.data() || {}
          }
        } catch {
          // Ignorar
        }
      } else {
        // Si se envía un mensaje directo sin docId (ej. al repartidor), resolver o crear su conversación por teléfono
        const normPhone = normalizeEcuadorPhone(phone)
        if (normPhone) {
          try {
            const colonSnap = await colRef.doc(`phone:${normPhone}`).get()
            if (colonSnap.exists) {
              resolvedDocId = colonSnap.id
              docRef = colonSnap.ref
              existingDocExists = true
              existingDocData = colonSnap.data() || {}
            } else {
              const underscoreSnap = await colRef.doc(`phone_${normPhone}`).get()
              if (underscoreSnap.exists) {
                resolvedDocId = underscoreSnap.id
                docRef = underscoreSnap.ref
                existingDocExists = true
                existingDocData = underscoreSnap.data() || {}
              } else {
                resolvedDocId = `phone:${normPhone}`
                docRef = colRef.doc(resolvedDocId)
              }
            }
          } catch {
            resolvedDocId = `phone:${normPhone}`
            docRef = colRef.doc(resolvedDocId)
          }
        }
      }
    }

    const rawCandidatePhone = phone || existingDocData.phone || existingDocData.rawPhone || ''
    const normCandidatePhone = normalizeEcuadorPhone(rawCandidatePhone)
    if (
      !replyId.startsWith('ai_') &&
      !replyId.startsWith('auto_') &&
      !replyId.startsWith('store_order_')
    ) {
      const cancelIds = Array.from(
        new Set(
          [
            resolvedDocId,
            String(docId || '').trim(),
            normCandidatePhone ? `phone:${normCandidatePhone}` : '',
            normCandidatePhone ? `phone_${normCandidatePhone}` : '',
          ].filter(Boolean)
        )
      )
      for (const id of cancelIds) {
        this.cancelPendingAiDebounce(session, id)
      }
    }
    let explicitJid = String(existingDocData.whatsappJid || '').trim()

    // Salvaguarda: si explicitJid es un @lid pero en whatsappAuth corresponde a OTRO teléfono distinto, descartarlo
    if (explicitJid.endsWith('@lid') && normCandidatePhone.length >= 9 && !isWhatsAppLidDigits(normCandidatePhone)) {
      const lidOwnerPhone = await this.resolvePhoneFromLid(businessId, explicitJid)
      if (lidOwnerPhone && lidOwnerPhone !== normCandidatePhone) {
        console.warn(
          `[Baileys] Descartando whatsappJid desalineado business=${businessId} doc=${resolvedDocId} phone=${normCandidatePhone} jid=${explicitJid} lidOwner=${lidOwnerPhone}`
        )
        explicitJid = ''
      }
    }

    // Si en WhatsApp Auth existe un LID mapeado para este teléfono (o viceversa), preferir el JID con sesión activa en Baileys
    if (!explicitJid) {
      if (isWhatsAppLidDigits(rawCandidatePhone)) {
        explicitJid = `${rawCandidatePhone.replace(/\D/g, '')}@lid`
      } else {
        const lidForPhone = await this.resolveLidFromPhone(businessId, rawCandidatePhone)
        if (lidForPhone) {
          explicitJid = lidForPhone
        }
      }
    }

    const jid = ecuadorPhoneToJid(rawCandidatePhone, explicitJid)
    if (!jid) return { ok: false, error: 'Número o JID de WhatsApp inválido' }

    try {
      session.processedReplyIds.add(replyId)

      // Preparar vista previa rica de enlace (OpenGraph + miniatura JPEG) si el mensaje incluye URL
      let resolvedPreview: LinkPreviewData | null = null
      if (linkPreview !== null) {
        if (linkPreview && linkPreview.url) {
          resolvedPreview = linkPreview
        } else {
          const detectedUrl = extractFirstUrlFromText(cleanText)
          if (detectedUrl) {
            resolvedPreview = await fetchLinkPreviewMetadata(detectedUrl)
          }
        }
      }

      const jpegThumbnail = resolvedPreview?.image
        ? await fetchLinkPreviewJpegThumbnail(resolvedPreview.image)
        : undefined

      let baileysMessagePayload: any
      if (cleanMediaUrl && isStickerSend) {
        let stickerMedia: Buffer | { url: string } = { url: cleanMediaUrl }
        try {
          const stkRes = await fetch(cleanMediaUrl, { signal: AbortSignal.timeout(15000) })
          if (stkRes.ok) {
            const arrBuf = await stkRes.arrayBuffer()
            if (arrBuf.byteLength > 0) {
              stickerMedia = Buffer.from(arrBuf)
            }
          }
        } catch {
          // Fallback a { url: cleanMediaUrl } si falla la descarga previa
        }
        baileysMessagePayload = {
          sticker: stickerMedia,
        }
      } else if (cleanMediaUrl) {
        let imageMedia: Buffer | { url: string } = { url: cleanMediaUrl }
        let mimetype: string | undefined
        try {
          const imgRes = await fetch(cleanMediaUrl, { signal: AbortSignal.timeout(15000) })
          if (imgRes.ok) {
            const ct = imgRes.headers.get('content-type') || ''
            if (ct.startsWith('image/')) mimetype = ct.split(';')[0].trim()
            const arrBuf = await imgRes.arrayBuffer()
            if (arrBuf.byteLength > 0) {
              imageMedia = Buffer.from(arrBuf)
            }
          }
        } catch {
          // Fallback a { url: cleanMediaUrl } si falla la descarga previa
        }
        baileysMessagePayload = {
          image: imageMedia,
          ...(mimetype ? { mimetype } : {}),
          ...(cleanText ? { caption: cleanText } : {}),
        }
      } else {
        baileysMessagePayload = {
          text: cleanText,
          ...(resolvedPreview
            ? {
                linkPreview: {
                  'canonical-url': resolvedPreview.url,
                  'matched-text':
                    resolvedPreview.matchedText ||
                    extractFirstUrlFromText(cleanText) ||
                    resolvedPreview.url,
                  title: resolvedPreview.title || resolvedPreview.siteName,
                  description: resolvedPreview.description || '',
                  ...(jpegThumbnail ? { jpegThumbnail } : {}),
                },
              }
            : {}),
        }
      }

      let sentMsg: any
      let lastSendErr: any = null

      const cleanQuotedStanzaId = String(quotedMessage?.waMsgId || quotedMessage?.id || '').trim()
      const cleanQuotedText = String(quotedMessage?.text || '').trim().slice(0, 300)
      const isSyntheticQuoteId = (id: string) =>
        !id ||
        id.startsWith('fallback-') ||
        id.startsWith('in_') ||
        id.startsWith('msg_') ||
        id.startsWith('web_') ||
        id.startsWith('android_') ||
        id.startsWith('reply_')
      const canQuoteOnWhatsApp = Boolean(quotedMessage) && !isSyntheticQuoteId(cleanQuotedStanzaId)
      const sendOptions: any = canQuoteOnWhatsApp
        ? {
            quoted: {
              key: {
                remoteJid: jid,
                id: cleanQuotedStanzaId,
                fromMe: Boolean(quotedMessage?.fromMe),
              },
              message: {
                conversation: cleanQuotedText || 'Mensaje',
              },
            },
          }
        : undefined

      for (let sendAttempt = 0; sendAttempt < 2; sendAttempt++) {
        let activeSocket = session.socket
        if (!activeSocket || session.state.status !== 'connected') {
          await this.connect(businessId, { waitMs: 12000 })
          activeSocket = session.socket
        }
        if (!activeSocket) {
          lastSendErr = new Error('Socket de WhatsApp no disponible')
          continue
        }
        try {
          sentMsg = sendOptions
            ? await activeSocket.sendMessage(jid, baileysMessagePayload, sendOptions)
            : await activeSocket.sendMessage(jid, baileysMessagePayload)
          lastSendErr = null
          break
        } catch (err: any) {
          lastSendErr = err
          const msg = String(err?.message || '').toLowerCase()
          if (
            sendAttempt === 0 &&
            (msg.includes('closed') || msg.includes('connection') || msg.includes('null'))
          ) {
            await this.connect(businessId, { waitMs: 12000 })
            continue
          }
          throw err
        }
      }

      if (lastSendErr) {
        throw lastSendErr
      }

      if (sentMsg?.key?.id) {
        session.sentByBridgeMsgIds.add(sentMsg.key.id)
      }

      if (docRef && db) {
        const nowOut = Date.now()
        const resolvedSource = replyId.startsWith('ai_')
          ? 'ai_agent'
          : replyId.startsWith('auto_')
          ? 'auto_reply'
          : 'baileys'
        const targetDocKey = resolvedDocId || docId
        const sentWaMsgId = sentMsg?.key?.id ? String(sentMsg.key.id) : ''
        if (sentWaMsgId) {
          rememberWaMsgIdDoc(session, sentWaMsgId, targetDocKey)
        }
        const bufferedStatus = sentWaMsgId ? session.pendingStatusByWaMsgId.get(sentWaMsgId) : undefined
        const initialDeliveryStatus: MessageDeliveryStatus =
          maxDeliveryStatus(
            mapWaStatusToDeliveryStatus(sentMsg?.status) || 'sent',
            bufferedStatus
          ) || 'sent'
        const outgoingEntry: Record<string, any> = {
          id: replyId,
          ...(sentWaMsgId ? { waMsgId: sentWaMsgId } : {}),
          text: cleanText,
          ...(cleanMediaUrl
            ? { mediaUrl: cleanMediaUrl, mediaType: isStickerSend ? 'sticker' : 'image' }
            : {}),
          ...(quotedMessage && cleanQuotedText
            ? {
                quotedText: cleanQuotedText,
                ...(cleanQuotedStanzaId ? { quotedMessageId: cleanQuotedStanzaId } : {}),
                quotedFromMe: Boolean(quotedMessage.fromMe),
              }
            : {}),
          timestampMillis: nowOut,
          fromMe: true,
          source: resolvedSource,
          deliveryStatus: initialDeliveryStatus,
        }
        if (resolvedPreview) {
          outgoingEntry.linkPreview = {
            url: resolvedPreview.url,
            matchedText: resolvedPreview.matchedText,
            title: resolvedPreview.title,
            description: resolvedPreview.description,
            image: resolvedPreview.image || null,
            siteName: resolvedPreview.siteName,
          }
        }
        recordBaileysHistoryEntry(session, targetDocKey, outgoingEntry)

        const normPhoneForDoc = normalizeEcuadorPhone(rawCandidatePhone)
        const isManualStoreHumanReply =
          resolvedSource === 'baileys' &&
          Boolean(session.businessId) &&
          isHumanOutgoingMessage({ fromMe: true, source: resolvedSource, id: replyId })
        if (isManualStoreHumanReply && session.businessId === ADMIN_WHATSAPP_SESSION_ID) {
          const adminCancelKey = normalizeEcuadorPhone(normPhoneForDoc || rawCandidatePhone) || jid
          const pendingAdminBatch = this.adminDebounceBuffers.get(adminCancelKey)
          if (pendingAdminBatch) {
            clearTimeout(pendingAdminBatch.timer)
            this.adminDebounceBuffers.delete(adminCancelKey)
          }
          this.adminInFlightBatches.delete(adminCancelKey)
          this.adminLatestGeneration.set(
            adminCancelKey,
            (this.adminLatestGeneration.get(adminCancelKey) || 0) + 1
          )
        }
        const aiCfgForManualPause = isManualStoreHumanReply
          ? await getAiAgentConfig(toSafeFirestoreDocId(session.businessId)).catch(() => null)
          : null
        const manualPauseMinutes = Number(aiCfgForManualPause?.pauseOnHumanReplyMinutes || 0)

        await db.runTransaction(async (tx) => {
          const freshSnap = await tx.get(docRef!)
          const freshData = freshSnap.exists ? freshSnap.data() || {} : {}
          const currentReplies: any[] = Array.isArray(freshData.sentReplies)
            ? freshData.sentReplies
            : []
          const currentHistory: any[] = Array.isArray(freshData.chatHistory)
            ? freshData.chatHistory
            : []

          const nextReplies = [
            ...currentReplies.filter((r) => r?.id !== replyId),
            {
              id: replyId,
              text: cleanText,
              timestampMillis: nowOut,
              source: resolvedSource,
            },
          ].slice(-MAX_RECENT_MESSAGES)

          const nextHistory = mergeWithBaileysRichHistory(session, targetDocKey, [
            ...currentHistory.filter((h) => h?.id !== replyId),
            outgoingEntry,
          ])

          const keepIndefiniteAdminPause =
            freshData?.aiPaused === true &&
            !Number(freshData?.aiPausedUntilMillis || 0) &&
            freshData?.aiPausedBy === 'whatsapp_admin_bot'

          const docPayload: Record<string, any> = {
            whatsappJid: jid,
            sentReplies: nextReplies,
            chatHistory: nextHistory,
            pendingReply: null,
            canReplyDirectly: true,
            lastMessage: cleanText || (cleanMediaUrl ? (isStickerSend ? '💟 Sticker' : '📷 Imagen') : ''),
            timestampMillis: Math.max(Number(freshData.timestampMillis || 0), nowOut),
            ...(resolvedSource === 'ai_agent'
              ? {
                  aiLastRepliedAtMillis: nowOut,
                }
              : {}),
            ...(isManualStoreHumanReply && manualPauseMinutes > 0 && !keepIndefiniteAdminPause
              ? {
                  aiPaused: true,
                  aiPausedUntilMillis: nowOut + manualPauseMinutes * 60_000,
                  aiPausedAtMillis: nowOut,
                  aiPausedBy: 'human_reply',
                }
              : {}),
          }
          if (!freshSnap.exists) {
            const isAutomatedOrderNotice = replyId.startsWith('store_order_')
            docPayload.id = resolvedDocId
            docPayload.phone = normPhoneForDoc || rawCandidatePhone
            docPayload.rawPhone = rawCandidatePhone
            docPayload.displayName = normPhoneForDoc || rawCandidatePhone || 'WhatsApp'
            docPayload.unreadCount = 0
            docPayload.status = isAutomatedOrderNotice ? 'closed' : 'pending'
            if (isAutomatedOrderNotice) {
              docPayload.closedAtMillis = nowOut
              docPayload.resolvedAtMillis = nowOut
            }
            docPayload.recentMessages = []
          }

          tx.set(docRef!, docPayload, { merge: true })
        })
      }

      return { ok: true }
    } catch (err: any) {
      console.error('[Baileys] Error enviando mensaje:', err)
      return { ok: false, error: err?.message || 'Error al enviar mensaje por Baileys' }
    }
  }

  public async sendReaction(
    businessId: string,
    docId: string,
    phone: string,
    messageId: string,
    targetFromMe: boolean,
    emoji: string
  ): Promise<{ ok: boolean; error?: string }> {
    const cleanMsgId = String(messageId || '').trim()
    if (!cleanMsgId) return { ok: false, error: 'messageId requerido' }

    const session = this.getOrCreateSession(businessId)

    for (let attempt = 0; attempt < 2; attempt++) {
      if (session.state.status === 'connected' && session.socket) break
      try {
        const { hasExistingCreds } = await useFirestoreAuthState(businessId)
        if (hasExistingCreds) {
          await this.connect(businessId, { waitMs: 12000 })
        }
      } catch {
        // Ignorar
      }
      if (session.state.status !== 'connected' || !session.socket) {
        await new Promise((r) => setTimeout(r, 800))
      }
    }

    if (session.state.status !== 'connected' || !session.socket) {
      return { ok: false, error: 'WhatsApp no está conectado como dispositivo vinculado' }
    }

    const db = ensureAdminDb()
    let docRef: FirebaseFirestore.DocumentReference | null = null
    let resolvedDocId = String(docId || '').trim()
    let existingDocExists = false
    let existingDocData: Record<string, any> = {}

    if (db) {
      const colRef = db
        .collection('businesses')
        .doc(toSafeFirestoreDocId(businessId))
        .collection('whatsappPending')

      if (resolvedDocId) {
        docRef = colRef.doc(resolvedDocId)
        try {
          const snap = await docRef.get()
          if (snap.exists) {
            existingDocExists = true
            existingDocData = snap.data() || {}
          }
        } catch {
          // Ignorar
        }
      } else {
        // Si se envía un mensaje directo sin docId (ej. al repartidor), resolver o crear su conversación por teléfono
        const normPhone = normalizeEcuadorPhone(phone)
        if (normPhone) {
          try {
            const colonSnap = await colRef.doc(`phone:${normPhone}`).get()
            if (colonSnap.exists) {
              resolvedDocId = colonSnap.id
              docRef = colonSnap.ref
              existingDocExists = true
              existingDocData = colonSnap.data() || {}
            } else {
              const underscoreSnap = await colRef.doc(`phone_${normPhone}`).get()
              if (underscoreSnap.exists) {
                resolvedDocId = underscoreSnap.id
                docRef = underscoreSnap.ref
                existingDocExists = true
                existingDocData = underscoreSnap.data() || {}
              } else {
                resolvedDocId = `phone:${normPhone}`
                docRef = colRef.doc(resolvedDocId)
              }
            }
          } catch {
            resolvedDocId = `phone:${normPhone}`
            docRef = colRef.doc(resolvedDocId)
          }
        }
      }
    }

    const rawCandidatePhone = phone || existingDocData.phone || existingDocData.rawPhone || ''
    let explicitJid = String(existingDocData.whatsappJid || '').trim()
    if (!explicitJid) {
      if (isWhatsAppLidDigits(rawCandidatePhone)) {
        explicitJid = `${rawCandidatePhone.replace(/\D/g, '')}@lid`
      } else {
        const lidForPhone = await this.resolveLidFromPhone(businessId, rawCandidatePhone)
        if (lidForPhone) {
          explicitJid = lidForPhone
        }
      }
    }

    const jid = ecuadorPhoneToJid(rawCandidatePhone, explicitJid)
    if (!jid) return { ok: false, error: 'Número o JID de WhatsApp inválido' }

    const currentHistory: any[] = Array.isArray(existingDocData.chatHistory)
      ? existingDocData.chatHistory
      : []
    const matchedEntry = currentHistory.find(
      (h) => h?.id === cleanMsgId || h?.waMsgId === cleanMsgId
    )
    const waTargetId = String(matchedEntry?.waMsgId || cleanMsgId).trim()
    const cleanEmoji = String(emoji || '').trim()

    try {
      const activeSocket = session.socket
      if (!activeSocket) return { ok: false, error: 'Socket de WhatsApp no disponible' }

      const sentReact = await activeSocket.sendMessage(jid, {
        react: {
          text: cleanEmoji,
          key: {
            remoteJid: jid,
            fromMe: Boolean(targetFromMe),
            id: waTargetId,
          },
        },
      })
      if (sentReact?.key?.id) {
        session.sentByBridgeMsgIds.add(sentReact.key.id)
      }

      if (docRef && currentHistory.length > 0) {
        const nextHistory = currentHistory.map((h) => {
          if (h?.id !== cleanMsgId && h?.waMsgId !== cleanMsgId) return h
          const prevReactions: Array<{ emoji: string; fromMe: boolean }> = Array.isArray(h.reactions)
            ? h.reactions
            : []
          const filtered = prevReactions.filter((r) => !r?.fromMe)
          const nextReactions = cleanEmoji
            ? [...filtered, { emoji: cleanEmoji, fromMe: true }]
            : filtered
          const updatedEntry = { ...h, reactions: nextReactions }
          recordBaileysHistoryEntry(session, docId, updatedEntry)
          return updatedEntry
        })
        await docRef.set({ chatHistory: nextHistory }, { merge: true })
      }

      return { ok: true }
    } catch (err: any) {
      console.error('[Baileys] Error enviando reacción:', err)
      return { ok: false, error: err?.message || 'Error al enviar reacción' }
    }
  }

  public async markConversationAsRead(
    businessId: string,
    docId: string,
    phone: string,
    messageIds?: string[]
  ): Promise<{ ok: boolean; markedCount?: number; error?: string }> {
    const db = ensureAdminDb()
    let docRef: FirebaseFirestore.DocumentReference | null = null
    let existingDocData: Record<string, any> = {}

    if (db && docId) {
      docRef = db
        .collection('businesses')
        .doc(toSafeFirestoreDocId(businessId))
        .collection('whatsappPending')
        .doc(docId)
      try {
        const snap = await docRef.get()
        if (snap.exists) {
          existingDocData = snap.data() || {}
        }
        await docRef.set({ unreadCount: 0 }, { merge: true })
      } catch {
        // Ignorar error de lectura/escritura parcial
      }
    }

    const session = this.getOrCreateSession(businessId)
    if (session.state.status !== 'connected' || !session.socket) {
      return { ok: true, markedCount: 0 }
    }

    const rawCandidatePhone = phone || existingDocData.phone || existingDocData.rawPhone || ''
    let explicitJid = String(existingDocData.whatsappJid || '').trim()
    if (!explicitJid) {
      if (isWhatsAppLidDigits(rawCandidatePhone)) {
        explicitJid = `${rawCandidatePhone.replace(/\D/g, '')}@lid`
      } else {
        const lidForPhone = await this.resolveLidFromPhone(businessId, rawCandidatePhone)
        if (lidForPhone) {
          explicitJid = lidForPhone
        }
      }
    }

    const jid = ecuadorPhoneToJid(rawCandidatePhone, explicitJid)
    if (!jid) return { ok: true, markedCount: 0 }

    const idSet = new Set<string>()
    const isSyntheticId = (id: string) =>
      !id ||
      id.startsWith('in_') ||
      id.startsWith('msg_') ||
      id.startsWith('web_') ||
      id.startsWith('android_') ||
      id.startsWith('reply_')

    if (Array.isArray(messageIds)) {
      for (const rawId of messageIds) {
        const clean = String(rawId || '').trim()
        if (clean && !isSyntheticId(clean)) {
          idSet.add(clean)
        }
      }
    }

    const currentHistory: any[] = Array.isArray(existingDocData.chatHistory)
      ? existingDocData.chatHistory
      : []
    for (let i = currentHistory.length - 1; i >= 0 && idSet.size < 20; i--) {
      const h = currentHistory[i]
      if (!h || h.fromMe) continue
      const candidate = String(h.waMsgId || h.id || '').trim()
      if (candidate && !isSyntheticId(candidate)) {
        idSet.add(candidate)
      }
    }

    const keys = Array.from(idSet).map((id) => ({
      remoteJid: jid,
      id,
      fromMe: false,
    }))

    if (keys.length === 0) {
      return { ok: true, markedCount: 0 }
    }

    try {
      const activeSocket = session.socket
      if (!activeSocket) return { ok: true, markedCount: 0 }

      // Enviar únicamente confirmación de lectura (recibo estándar de mensajería) a WhatsApp.
      // IMPORTANTE: No usar activeSocket.chatModify({ markRead: true }) porque escribe parches en
      // w:sync:app:state (LTHash) que, con syncFullHistory: false, provocan SyncdFatalError y cierran
      // la sesión de los teléfonos compañeros vinculados (iOS/Android Companion Mode).
      await activeSocket.readMessages(keys)

      // Aprovechar la apertura del chat para suscribirse a la presencia ("Escribiendo...") del contacto
      const lastSubAt = session.subscribedPresenceJids.get(jid) || 0
      if (Date.now() - lastSubAt > 4 * 60 * 1000) {
        session.subscribedPresenceJids.set(jid, Date.now())
        activeSocket.presenceSubscribe(jid).catch(() => {})
      }

      return { ok: true, markedCount: keys.length }
    } catch (err: any) {
      console.warn('[Baileys] Error marcando mensajes como leídos:', err?.message || err)
      return { ok: false, error: err?.message || 'Error al marcar como leído' }
    }
  }

  public async subscribeContactPresence(
    businessId: string,
    docId: string,
    phone: string
  ): Promise<{ ok: boolean }> {
    const session = this.getOrCreateSession(businessId)
    if (session.state.status !== 'connected' || !session.socket) {
      return { ok: false }
    }

    const db = ensureAdminDb()
    let existingDocData: Record<string, any> = {}
    if (db && docId) {
      try {
        const snap = await db
          .collection('businesses')
          .doc(toSafeFirestoreDocId(businessId))
          .collection('whatsappPending')
          .doc(docId)
          .get()
        if (snap.exists) {
          existingDocData = snap.data() || {}
        }
      } catch {
        // Ignorar
      }
    }

    const rawCandidatePhone = phone || existingDocData.phone || existingDocData.rawPhone || ''
    let explicitJid = String(existingDocData.whatsappJid || '').trim()
    if (!explicitJid) {
      if (isWhatsAppLidDigits(rawCandidatePhone)) {
        explicitJid = `${rawCandidatePhone.replace(/\D/g, '')}@lid`
      } else {
        const lidForPhone = await this.resolveLidFromPhone(businessId, rawCandidatePhone)
        if (lidForPhone) {
          explicitJid = lidForPhone
        }
      }
    }

    const jid = ecuadorPhoneToJid(rawCandidatePhone, explicitJid)
    if (!jid) return { ok: false }

    const lastSubAt = session.subscribedPresenceJids.get(jid) || 0
    if (Date.now() - lastSubAt < 4 * 60 * 1000) {
      return { ok: true }
    }

    session.subscribedPresenceJids.set(jid, Date.now())
    try {
      await session.socket.presenceSubscribe(jid)
      return { ok: true }
    } catch {
      return { ok: false }
    }
  }

  private async handlePresenceUpdate(
    session: ManagedSession,
    update: { id?: string; presences?: Record<string, { lastKnownPresence?: string; lastSeen?: number }> }
  ): Promise<void> {
    const remoteJid = String(update?.id || '').trim()
    if (
      !remoteJid ||
      remoteJid === 'status@broadcast' ||
      remoteJid.endsWith('@g.us') ||
      remoteJid.endsWith('@newsletter') ||
      remoteJid.endsWith('@broadcast')
    ) {
      return
    }

    const presencesObj = update?.presences || {}
    const values = Object.values(presencesObj)
    if (values.length === 0) return

    let nextPresence: 'composing' | 'recording' | null = null
    for (const p of values) {
      const state = p?.lastKnownPresence
      if (state === 'composing') {
        nextPresence = 'composing'
        break
      }
      if (state === 'recording') {
        nextPresence = 'recording'
        break
      }
    }

    const db = ensureAdminDb()
    if (!db) return

    let normPhone = ''
    if (remoteJid.endsWith('@lid')) {
      const resolvedPhone = await this.resolvePhoneFromLid(session.businessId, remoteJid)
      normPhone = resolvedPhone || normalizeEcuadorPhone(remoteJid)
    } else {
      normPhone = normalizeEcuadorPhone(remoteJid)
    }
    if (!normPhone) return

    const colRef = db
      .collection('businesses')
      .doc(toSafeFirestoreDocId(session.businessId))
      .collection('whatsappPending')

    let docRef: FirebaseFirestore.DocumentReference | null = null
    let existingData: Record<string, any> | null = null

    const colonSnap = await colRef.doc(`phone:${normPhone}`).get()
    if (colonSnap.exists) {
      docRef = colonSnap.ref
      existingData = colonSnap.data() || {}
    } else {
      const underscoreSnap = await colRef.doc(`phone_${normPhone}`).get()
      if (underscoreSnap.exists) {
        docRef = underscoreSnap.ref
        existingData = underscoreSnap.data() || {}
      }
    }

    if (!docRef || !existingData) return

    const docId = docRef.id
    const prevTimer = session.presenceClearTimers.get(docId)
    if (prevTimer) {
      clearTimeout(prevTimer)
      session.presenceClearTimers.delete(docId)
    }

    if (nextPresence) {
      const nowMs = Date.now()
      await docRef
        .set(
          {
            contactPresence: nextPresence,
            contactPresenceUpdatedAtMillis: nowMs,
          },
          { merge: true }
        )
        .catch(() => {})

      const clearTimer = setTimeout(() => {
        session.presenceClearTimers.delete(docId)
        void docRef!
          .set(
            {
              contactPresence: null,
              contactPresenceUpdatedAtMillis: null,
            },
            { merge: true }
          )
          .catch(() => {})
      }, 25_000)
      session.presenceClearTimers.set(docId, clearTimer)
    } else if (existingData.contactPresence) {
      await docRef
        .set(
          {
            contactPresence: null,
            contactPresenceUpdatedAtMillis: null,
          },
          { merge: true }
        )
        .catch(() => {})
    }
  }

  private normalizeStatusRecipientJid(raw?: string | null): string | null {
    const clean = String(raw || '').trim()
    if (!clean) return null
    if (
      clean === 'status@broadcast' ||
      clean.endsWith('@broadcast') ||
      clean.endsWith('@g.us') ||
      clean.endsWith('@newsletter')
    ) {
      return null
    }
    if (clean.endsWith('@s.whatsapp.net')) {
      const base = clean.split('@')[0].split(':')[0].replace(/\D/g, '')
      return base.length >= 9 ? `${base}@s.whatsapp.net` : null
    }
    if (clean.endsWith('@lid')) {
      return null
    }
    const intl = ecuadorPhoneToIntlDigits(clean)
    return intl && intl.length >= 9 ? `${intl}@s.whatsapp.net` : null
  }

  private recordKnownContactJids(session: ManagedSession, rawJids: string[]) {
    let added = 0
    for (const raw of rawJids) {
      const normalized = this.normalizeStatusRecipientJid(raw)
      if (!normalized) continue
      if (!session.knownContactJids.has(normalized)) {
        session.knownContactJids.add(normalized)
        added++
      }
      if (session.knownContactJids.size >= 800) break
    }
    if (added === 0) return

    if (session.contactsPersistTimer) {
      clearTimeout(session.contactsPersistTimer)
    }
    session.contactsPersistTimer = setTimeout(() => {
      session.contactsPersistTimer = null
      const db = ensureAdminDb()
      if (!db || session.businessId === ADMIN_WHATSAPP_SESSION_ID) return
      const list = Array.from(session.knownContactJids).slice(0, 800)
      void db
        .collection('businesses')
        .doc(toSafeFirestoreDocId(session.businessId))
        .collection('whatsappConnection')
        .doc('contacts')
        .set(
          {
            jids: list,
            updatedAtMillis: Date.now(),
          },
          { merge: true }
        )
        .catch(() => {
          // Ignorar error de persistencia secundaria
        })
    }, 3000)
  }

  private async collectStatusRecipientJids(
    session: ManagedSession,
    activeSocket: WASocket
  ): Promise<string[]> {
    // Mantener la lista acotada a contactos reales recientes de WhatsApp (con sesión Signal activa)
    // para que sendMessage('status@broadcast') reciba ACK real del servidor en pocos segundos
    // sin atascarse en USync/pre-keys con números inexistentes o sin WhatsApp.
    const MAX_STATUS_RECIPIENTS = 12
    const jidSet = new Set<string>()

    const addIfAllowed = (raw?: string | null) => {
      if (jidSet.size >= MAX_STATUS_RECIPIENTS) return
      const normalized = this.normalizeStatusRecipientJid(raw)
      if (!normalized) return
      const normPhone = normalizeEcuadorPhone(normalized.split('@')[0])
      if (normPhone && session.excludedPhones.has(normPhone)) return
      jidSet.add(normalized)
    }

    // 1. Incluir siempre primero el propio JID de la tienda para que el estado aparezca en su teléfono principal
    const meRawId = String(activeSocket?.user?.id || session.state.connectedPhone || '').trim()
    const ownJid = this.normalizeStatusRecipientJid(meRawId)
    if (ownJid) {
      jidSet.add(ownJid)
    }

    const db = ensureAdminDb()
    if (db) {
      try {
        const [pendingSnap, contactsSnap] = await Promise.all([
          db
            .collection('businesses')
            .doc(toSafeFirestoreDocId(session.businessId))
            .collection('whatsappPending')
            .limit(80)
            .get()
            .catch(() => null),
          db
            .collection('businesses')
            .doc(toSafeFirestoreDocId(session.businessId))
            .collection('whatsappConnection')
            .doc('contacts')
            .get()
            .catch(() => null),
        ])

        // 2. Priorizar conversaciones reales recientes de WhatsApp (ya tienen sesión Signal)
        if (pendingSnap && !pendingSnap.empty) {
          const sortedPending = [...pendingSnap.docs].sort((a, b) => {
            const ta = Number(a.data()?.timestampMillis || a.data()?.lastMessageAtMillis || a.data()?.updatedAtMillis || 0)
            const tb = Number(b.data()?.timestampMillis || b.data()?.lastMessageAtMillis || b.data()?.updatedAtMillis || 0)
            return tb - ta
          })
          for (const docSnap of sortedPending) {
            const d = docSnap.data() || {}
            addIfAllowed(d.whatsappJid || d.phone || d.rawPhone || '')
          }
        }

        // 3. Contactos sincronizados en memoria desde Baileys
        for (const jid of session.knownContactJids) {
          addIfAllowed(jid)
        }

        // 4. Contactos persistidos de WhatsApp
        if (contactsSnap?.exists) {
          const savedJids = contactsSnap.data()?.jids
          if (Array.isArray(savedJids)) {
            for (const jid of savedJids) addIfAllowed(String(jid || ''))
          }
        }
      } catch (err) {
        console.warn('[Baileys] Error recolectando destinatarios de estado:', err)
        for (const jid of session.knownContactJids) {
          addIfAllowed(jid)
        }
      }
    } else {
      for (const jid of session.knownContactJids) {
        addIfAllowed(jid)
      }
    }

    return Array.from(jidSet)
  }

  public async publishStatus(
    businessId: string,
    params: {
      text: string
      url?: string
      linkPreview?: LinkPreviewData | null
      backgroundColor?: string
      font?: number
    }
  ): Promise<{
    ok: boolean
    pending?: boolean
    messageId?: string | null
    recipientsCount?: number
    linkPreview?: LinkPreviewData | null
    error?: string
  }> {
    const cleanText = String(params.text || '').trim()
    if (!cleanText) {
      return { ok: false, error: 'El texto del estado no puede estar vacío' }
    }
    if (cleanText.length > 700) {
      return { ok: false, error: 'El estado no puede superar los 700 caracteres' }
    }

    const session = this.getOrCreateSession(businessId)

    // Rate limit básico
    const now = Date.now()
    session.outgoingSendTimestamps = session.outgoingSendTimestamps.filter((t) => now - t < 60_000)
    if (session.outgoingSendTimestamps.length >= MAX_OUTGOING_PER_MINUTE) {
      return { ok: false, error: 'Límite de envíos por minuto alcanzado. Espera unos segundos.' }
    }
    session.outgoingSendTimestamps.push(now)

    if (session.state.status !== 'connected' || !session.socket) {
      const { hasExistingCreds } = await useFirestoreAuthState(businessId)
      if (hasExistingCreds) {
        await this.connect(businessId, { waitMs: 12000 })
      }
    }

    if (session.state.status !== 'connected' || !session.socket) {
      return {
        ok: false,
        error: 'El WhatsApp de la tienda no está conectado. Vincula tu WhatsApp primero.',
      }
    }

    try {
      const targetUrl = String(params.url || extractFirstUrlFromText(cleanText) || '').trim()

      // Resolver metatags OpenGraph + miniatura JPEG para vista previa enriquecida en el estado
      let resolvedPreview: LinkPreviewData | null = null
      if (params.linkPreview !== null) {
        if (params.linkPreview && params.linkPreview.url) {
          resolvedPreview = params.linkPreview
        } else if (targetUrl) {
          resolvedPreview = await fetchLinkPreviewMetadata(targetUrl)
        }
      }

      const jpegThumbnail = resolvedPreview?.image
        ? await fetchLinkPreviewJpegThumbnail(resolvedPreview.image, 320)
        : undefined
      const highResJpeg = resolvedPreview?.image
        ? await fetchLinkPreviewJpegThumbnail(resolvedPreview.image, 800)
        : undefined

      const matchedText =
        resolvedPreview?.matchedText ||
        extractFirstUrlFromText(cleanText) ||
        targetUrl ||
        resolvedPreview?.url ||
        ''

      let highQualityThumbnail: any = undefined
      if (highResJpeg && session.socket) {
        try {
          const baileys = await loadBaileys()
          const uploaded = await baileys.prepareWAMessageMedia(
            { image: highResJpeg },
            { upload: session.socket.waUploadToServer }
          )
          if (uploaded?.imageMessage) {
            highQualityThumbnail = uploaded.imageMessage
          }
        } catch (hqErr) {
          console.warn('[Baileys] No se pudo subir highQualityThumbnail para estado:', hqErr)
        }
      }

      console.log(
        `[Baileys] Status preview business=${businessId} img=${resolvedPreview?.image || 'none'} hasThumb=${Boolean(jpegThumbnail)} hasHQ=${Boolean(highQualityThumbnail)}`
      )

      const baileysStatusPayload: any = {
        text: cleanText,
        ...(resolvedPreview
          ? {
              linkPreview: {
                'canonical-url': resolvedPreview.url || targetUrl,
                'matched-text': matchedText,
                title: resolvedPreview.title || resolvedPreview.siteName,
                description: resolvedPreview.description || '',
                ...(resolvedPreview.image ? { originalThumbnailUrl: resolvedPreview.image } : {}),
                ...(jpegThumbnail ? { jpegThumbnail } : {}),
                ...(highQualityThumbnail ? { highQualityThumbnail } : {}),
              },
            }
          : {}),
      }

      const rawBg = String(params.backgroundColor || '#1F2937').trim()
      const backgroundColor = /^#[0-9A-Fa-f]{6}$/.test(rawBg) ? rawBg : '#1F2937'
      const rawFont = Number(params.font)
      const font = Number.isInteger(rawFont) && rawFont >= 0 && rawFont <= 5 ? rawFont : 1

      let sentMsg: any
      let lastSendErr: any = null
      let statusJidList: string[] = []
      let completedInBackground = false

      for (let sendAttempt = 0; sendAttempt < 2; sendAttempt++) {
        let activeSocket = session.socket
        if (!activeSocket || session.state.status !== 'connected') {
          await this.connect(businessId, { waitMs: 12000 })
          activeSocket = session.socket
        }
        if (!activeSocket) {
          lastSendErr = new Error('Socket de WhatsApp no disponible')
          continue
        }

        statusJidList = await this.collectStatusRecipientJids(session, activeSocket)
        if (sendAttempt === 1 && statusJidList.length > 1) {
          // Segundo intento: enviar únicamente al propio JID para evitar que un contacto sin sesión Signal bloquee el estado
          statusJidList = [statusJidList[0]]
        }
        if (statusJidList.length === 0) {
          return {
            ok: false,
            error: 'No se encontraron contactos disponibles para publicar el estado.',
          }
        }

        try {
          const startedAt = Date.now()
          console.log(
            `[Baileys] Publicando estado attempt=${sendAttempt} business=${businessId} recipients=${statusJidList.length} first=${statusJidList[0]}`
          )
          const sendPromise = activeSocket.sendMessage('status@broadcast', baileysStatusPayload, {
            backgroundColor,
            font,
            statusJidList,
            broadcast: true,
          })

          // Esperar confirmación real del servidor de WhatsApp (25s por intento)
          let timeoutHandle: ReturnType<typeof setTimeout> | null = null
          const raceResult = await Promise.race([
            sendPromise.then((res) => ({ timedOut: false as const, res })),
            new Promise<{ timedOut: true }>((resolve) => {
              timeoutHandle = setTimeout(() => resolve({ timedOut: true }), 25_000)
            }),
          ])
          if (timeoutHandle) clearTimeout(timeoutHandle)

          if (raceResult.timedOut) {
            lastSendErr = new Error(
              `WhatsApp tardó demasiado en confirmar la publicación del estado (${statusJidList.length} contactos). Intenta nuevamente.`
            )
            console.error(
              `[Baileys] Timeout publicando estado attempt=${sendAttempt} business=${businessId} recipients=${statusJidList.length} elapsedMs=${Date.now() - startedAt}`
            )
            continue
          }

          sentMsg = raceResult.res
          console.log(
            `[Baileys] Estado publicado OK attempt=${sendAttempt} business=${businessId} msgId=${sentMsg?.key?.id || 'n/a'} recipients=${statusJidList.length} elapsedMs=${Date.now() - startedAt}`
          )
          lastSendErr = null
          break
        } catch (err: any) {
          lastSendErr = err
          const msg = String(err?.message || '').toLowerCase()
          if (
            sendAttempt === 0 &&
            (msg.includes('closed') || msg.includes('connection') || msg.includes('null'))
          ) {
            await this.connect(businessId, { waitMs: 12000 })
            continue
          }
          throw err
        }
      }

      if (lastSendErr) {
        throw lastSendErr
      }

      if (!completedInBackground) {
        console.log(
          `[Baileys] Estado publicado business=${businessId} msgId=${sentMsg?.key?.id || 'n/a'} recipients=${statusJidList.length} preview=${Boolean(resolvedPreview)}`
        )
      }

      return {
        ok: true,
        pending: completedInBackground || undefined,
        messageId: sentMsg?.key?.id || null,
        recipientsCount: statusJidList.length,
        linkPreview: resolvedPreview,
      }
    } catch (err: any) {
      console.error('[Baileys] Error publicando estado:', err)
      return {
        ok: false,
        error: err?.message || 'Error al publicar el estado en WhatsApp',
      }
    }
  }

  public getActiveSessionsSummary(): Array<{
    businessId: string
    status: BaileysConnectionStatus
    connectedPhone: string | null
    connectedName: string | null
    lastError: string | null
    updatedAtMillis: number
  }> {
    return Array.from(this.sessions.values()).map((s) => ({
      businessId: s.businessId,
      status: s.state.status,
      connectedPhone: s.state.connectedPhone,
      connectedName: s.state.connectedName,
      lastError: s.state.lastError,
      updatedAtMillis: s.state.updatedAtMillis,
    }))
  }

  private notifiedStoreOrderKeys = new Set<string>()
  private followedUpStoreOrderIds = new Set<string>()
  private storeOrderFollowUpTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private lastStoreIncomingAtByPhone = new Map<string, number>()
  private pendingFollowUpOrdersByPhone = new Map<string, Set<string>>()

  private buildStoreOrderWhatsAppMessage(
    orderData: Record<string, any>,
    orderId: string,
    businessData: Record<string, any>
  ): string {
    const businessName = String(businessData?.name || orderData?.businessName || 'Tienda').trim()
    const timingType = orderData?.timing?.type === 'scheduled' ? 'Programado' : 'Inmediato'
    const timingIcon = timingType === 'Inmediato' ? '⚡' : '⏰'
    const scheduledTime = String(orderData?.timing?.scheduledTime || '').trim()
    let timingLabel = `${timingIcon} Inmediato`
    if (timingType === 'Programado') {
      const scheduledDateObj = parseAnyOrderDate(
        orderData?.timing?.scheduledDate,
        scheduledTime || null
      )
      const timeSuffix = scheduledTime ? ` a las ${scheduledTime}` : ''
      if (scheduledDateObj) {
        const now = new Date()
        const todayKey = formatEcuadorDateKey(now)
        const tomorrowKey = formatEcuadorDateKey(new Date(now.getTime() + 24 * 60 * 60 * 1000))
        const scheduledKey = formatEcuadorDateKey(scheduledDateObj)
        if (scheduledKey === todayKey) {
          timingLabel = `${timingIcon} Hoy${timeSuffix}`
        } else if (scheduledKey === tomorrowKey) {
          timingLabel = `${timingIcon} Mañana${timeSuffix}`
        } else {
          const [, monthNum, dayNum] = scheduledKey.split('-').map(Number)
          const months = [
            'Enero',
            'Febrero',
            'Marzo',
            'Abril',
            'Mayo',
            'Junio',
            'Julio',
            'Agosto',
            'Septiembre',
            'Octubre',
            'Noviembre',
            'Diciembre',
          ]
          timingLabel = `${timingIcon} ${dayNum} de ${months[(monthNum || 1) - 1]}${timeSuffix}`
        }
      } else {
        timingLabel = scheduledTime
          ? `${timingIcon} Programado (${scheduledTime})`
          : `${timingIcon} Programado`
      }
    }

    const customerName = String(orderData?.customer?.name || 'No especificado').trim()
    const customerPhone = String(orderData?.customer?.phone || '').trim()

    const isPickup = orderData?.delivery?.type === 'pickup'
    const deliverySector = String(
      orderData?.delivery?.sector || orderData?.delivery?.zoneName || ''
    ).trim()
    const deliveryRef = String(
      orderData?.delivery?.references ||
        orderData?.delivery?.reference ||
        orderData?.delivery?.address ||
        ''
    ).trim()

    let mapsLink = ''
    const latlong = String(orderData?.delivery?.latlong || '').trim()
    if (latlong && latlong.includes(',')) {
      const [lat, lng] = latlong.split(',').map((s) => s.trim())
      if (lat && lng) {
        mapsLink = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`
      }
    }

    const items: any[] = Array.isArray(orderData?.items) ? orderData.items : []
    const currentBizId = String(businessData?.id || '').trim()
    const primaryBizId = String(orderData?.businessId || '').trim()

    // Detectar si el pedido es compartido (involucra productos de más de una tienda)
    const involvedBizIds = Array.from(
      new Set(
        [
          primaryBizId,
          ...(Array.isArray(orderData?.businessIds) ? orderData.businessIds : []),
          ...items.map((it) => String(it?.originalBusinessId || primaryBizId || '').trim()),
        ].filter(Boolean)
      )
    )
    const isSharedOrder =
      involvedBizIds.length > 1 || (Boolean(currentBizId) && Boolean(primaryBizId) && currentBizId !== primaryBizId)

    // Si es pedido compartido, filtrar solo los ítems que corresponden a esta tienda
    const matchedStoreItems = isSharedOrder && currentBizId
      ? items.filter((it) => {
          const itemBizId = String(it?.originalBusinessId || primaryBizId || '').trim()
          return itemBizId === currentBizId
        })
      : items
    const itemsForMessage = matchedStoreItems.length > 0 ? matchedStoreItems : items

    // Resolver nombres de las otras tiendas involucradas para contexto claro
    const otherStoreNames = isSharedOrder
      ? Array.from(
          new Set(
            [
              ...(currentBizId !== primaryBizId && orderData?.businessSnapshot?.name
                ? [String(orderData.businessSnapshot.name).trim()]
                : []),
              ...items
                .filter((it) => {
                  const itemBizId = String(it?.originalBusinessId || primaryBizId || '').trim()
                  return itemBizId && itemBizId !== currentBizId
                })
                .map((it) => String(it?.originalBusinessName || '').trim())
                .filter(Boolean),
            ].filter(Boolean)
          )
        )
      : []

    const groupedItems: Record<string, any[]> = {}
    for (const item of itemsForMessage) {
      const pName = String(item?.name || item?.productName || 'Producto').trim()
      if (!groupedItems[pName]) groupedItems[pName] = []
      groupedItems[pName].push(item)
    }

    const itemLines: string[] = []
    for (const [productName, group] of Object.entries(groupedItems)) {
      const hasVariants = group.some((it) => String(it?.variant || '').trim() !== '')
      if (hasVariants) {
        itemLines.push(`*${productName}*`)
        for (const it of group) {
          const qty = Number(it?.quantity) || 1
          const vName = String(it?.variant || productName).trim()
          itemLines.push(`( ${qty} ) ${vName}`)
        }
      } else {
        for (const it of group) {
          const qty = Number(it?.quantity) || 1
          itemLines.push(`( ${qty} ) ${productName}`)
        }
      }
    }

    const subtotal =
      !isSharedOrder && typeof orderData?.subtotal === 'number'
        ? orderData.subtotal
        : itemsForMessage.reduce(
            (sum, it) => sum + (Number(it?.price) || 0) * (Number(it?.quantity) || 1),
            0
          )
    const commissionAmount =
      !isSharedOrder && typeof orderData?.totalCommission === 'number'
        ? orderData.totalCommission
        : !isSharedOrder && typeof orderData?.commissionTotal === 'number'
          ? orderData.commissionTotal
          : itemsForMessage.reduce(
              (sum, it) => sum + (Number(it?.commission) || 0) * (Number(it?.quantity) || 1),
              0
            )
    const storeSubtotal =
      itemsForMessage.length > 0
        ? itemsForMessage.reduce((sum, it) => {
            const unitStore =
              it?.storeReceives !== undefined
                ? Number(it.storeReceives)
                : it?.basePrice !== undefined
                  ? Number(it.basePrice)
                  : (Number(it?.price) || 0) - (Number(it?.commission) || 0)
            return sum + unitStore * (Number(it?.quantity) || 1)
          }, 0)
        : Math.max(0, subtotal - commissionAmount)

    const deliveryCost = Number(
      orderData?.delivery?.deliveryCost ?? orderData?.deliveryCost ?? 0
    )
    const creditUsed = Number(orderData?.creditUsed || 0)
    const total =
      typeof orderData?.total === 'number'
        ? orderData.total
        : Math.max(0, subtotal + deliveryCost - creditUsed)

    const paymentMethod = String(orderData?.payment?.method || 'cash').toLowerCase()
    const paymentMethodText =
      paymentMethod === 'cash'
        ? '💵 Efectivo'
        : paymentMethod === 'transfer'
          ? '🏦 Transferencia'
          : paymentMethod === 'mixed'
            ? '💳 Mixto'
            : '💳 Pago'

    const lines: string[] = []
    lines.push(`🛵 *[${businessName}]* ¡Tienes un nuevo pedido!`)
    lines.push(`${timingLabel}`)
    if (isSharedOrder) {
      const partnerSuffix = otherStoreNames.length > 0 ? ` con ${otherStoreNames.join(', ')}` : ''
      lines.push(`🤝 *Pedido compartido${partnerSuffix}* (mismo envío)`)
    }
    lines.push('')
    lines.push(`👤 *Cliente:* ${customerName}`)
    lines.push(`📱 *WhatsApp:* ${customerPhone || 'No registrado'}`)
    lines.push('')
    lines.push('*Datos de entrega*')
    if (isPickup) {
      lines.push('🏪 Retiro en tienda')
    } else {
      if (deliveryRef) lines.push(`📝 Referencia: ${deliveryRef}`)
      if (mapsLink) lines.push(`🗺️ Mapa: ${mapsLink}`)
    }

    if (itemLines.length > 0) {
      lines.push('')
      lines.push(isSharedOrder ? '*Tus productos a preparar*' : '*Detalles del pedido*')
      lines.push(...itemLines)
    }

    lines.push('')
    lines.push('*Detalles del pago*')
    if (isSharedOrder) {
      lines.push(`Tu pedido: $${storeSubtotal.toFixed(2)}`)
      if (commissionAmount > 0) {
        lines.push(`Comisión (tu parte): $${commissionAmount.toFixed(2)}`)
      }
      if (currentBizId === primaryBizId) {
        lines.push(`Delivery: $${deliveryCost.toFixed(2)}`)
        if (creditUsed > 0) {
          lines.push(`🎁 Crédito aplicado: -$${creditUsed.toFixed(2)}`)
        }
        if (paymentMethod === 'cash') {
          lines.push(`💰 *Total a cobrar al cliente (ambas tiendas): $${total.toFixed(2)}*`)
          lines.push('💵 Efectivo')
        } else if (paymentMethod === 'transfer') {
          lines.push('🏦 Transferencia')
        } else if (paymentMethod === 'mixed') {
          const rawCashAmount = Number(orderData?.payment?.cashAmount)
          const rawTransferAmount = Number(orderData?.payment?.transferAmount)
          const pendingCash =
            Number.isFinite(rawCashAmount) && rawCashAmount > 0
              ? rawCashAmount
              : Number.isFinite(rawTransferAmount) && rawTransferAmount > 0
                ? Math.max(0, total - rawTransferAmount)
                : 0
          lines.push('')
          lines.push('*Pago Mixto*')
          lines.push(`Pendiente de cobro: $${pendingCash.toFixed(2)}`)
        } else {
          lines.push(`${paymentMethodText}`)
        }
      } else {
        lines.push(`Método de pago del cliente: ${paymentMethodText}`)
        lines.push('📦 El repartidor retira tu parte junto con el resto del pedido.')
      }
    } else {
      lines.push(`Pedido: $${storeSubtotal.toFixed(2)}`)
      if (commissionAmount > 0) {
        lines.push(`Comisión: $${commissionAmount.toFixed(2)}`)
      }
      lines.push(`Delivery: $${deliveryCost.toFixed(2)}`)
      if (creditUsed > 0) {
        lines.push(`🎁 Crédito aplicado: -$${creditUsed.toFixed(2)}`)
      }
      if (paymentMethod === 'cash') {
        lines.push(`💰 *Valor a cobrar: $${total.toFixed(2)}*`)
        lines.push('💵 Efectivo')
      } else if (paymentMethod === 'transfer') {
        lines.push('🏦 Transferencia')
      } else if (paymentMethod === 'mixed') {
        const rawCashAmount = Number(orderData?.payment?.cashAmount)
        const rawTransferAmount = Number(orderData?.payment?.transferAmount)
        const pendingCash =
          Number.isFinite(rawCashAmount) && rawCashAmount > 0
            ? rawCashAmount
            : Number.isFinite(rawTransferAmount) && rawTransferAmount > 0
              ? Math.max(0, total - rawTransferAmount)
              : 0
        lines.push('')
        lines.push('*Pago Mixto*')
        lines.push(`Pendiente de cobro: $${pendingCash.toFixed(2)}`)
      } else {
        lines.push(`${paymentMethodText}`)
      }
    }

    lines.push('')
    lines.push('👉 Gestionar en Fuddi: https://fuddi.shop/business/dashboard')

    return lines.join('\n')
  }

  /**
   * Procesa mensajes entrantes al WhatsApp del Administrador (__fuddi_admin__) enviados por dueños o
   * teléfonos registrados de tiendas, respondiendo consultas sobre pedidos, ventas y productos con IA.
   * Soporta texto, notas de voz (transcripción automática), imágenes (análisis visual + URL reusable)
   * y agrupa ráfagas rápidas (ej. foto + nota de voz) con debounce antes de responder.
   */
  private async handleAdminIncomingMessage(
    session: ManagedSession,
    sock: WASocket,
    msg: proto.IWebMessageInfo,
    savedMeta?: {
      docId: string
      normPhone: string
      text: string
      mediaUrl?: string
      mediaType?: string
      msgId: string
      quotedText?: string
      fromMe: boolean
    }
  ): Promise<void> {
    if (!msg?.key || msg.key.fromMe) return

    const remoteJid = String(msg.key.remoteJid || '').trim()
    if (
      !remoteJid ||
      remoteJid.endsWith('@g.us') ||
      remoteJid === 'status@broadcast' ||
      remoteJid.endsWith('@broadcast') ||
      remoteJid.endsWith('@newsletter')
    ) {
      return
    }

    const msgId = String(msg.key.id || '').trim()
    if (msgId) {
      if (this.processedAdminMsgIds.has(msgId)) return
      this.processedAdminMsgIds.add(msgId)
      if (this.processedAdminMsgIds.size > 400) {
        const first = this.processedAdminMsgIds.values().next().value
        if (first) this.processedAdminMsgIds.delete(first)
      }
    }

    // Extraer texto del mensaje (soportando efímeros y respuestas citadas)
    const unwrapMessage = (raw: any): any => {
      let cur = raw
      for (let i = 0; i < 4 && cur; i++) {
        if (cur.ephemeralMessage?.message) cur = cur.ephemeralMessage.message
        else if (cur.viewOnceMessage?.message) cur = cur.viewOnceMessage.message
        else if (cur.viewOnceMessageV2?.message) cur = cur.viewOnceMessageV2.message
        else if (cur.documentWithCaptionMessage?.message) cur = cur.documentWithCaptionMessage.message
        else break
      }
      return cur
    }

    const inner = unwrapMessage(msg.message)
    const rawCaptionOrText = String(
      inner?.conversation ||
        inner?.extendedTextMessage?.text ||
        inner?.imageMessage?.caption ||
        inner?.videoMessage?.caption ||
        inner?.documentMessage?.caption ||
        ''
    ).trim()

    const mediaType = savedMeta?.mediaType || (inner?.audioMessage ? 'audio' : inner?.imageMessage ? 'image' : undefined)
    const mediaUrl = savedMeta?.mediaUrl || ''
    const hasProcessableAudio = mediaType === 'audio' && Boolean(mediaUrl)
    const hasProcessableImage = mediaType === 'image' && Boolean(mediaUrl)

    if (!rawCaptionOrText && !hasProcessableAudio && !hasProcessableImage) return

    const contextInfo =
      inner?.extendedTextMessage?.contextInfo ||
      inner?.imageMessage?.contextInfo ||
      inner?.videoMessage?.contextInfo ||
      inner?.documentMessage?.contextInfo ||
      inner?.audioMessage?.contextInfo ||
      null
    const quotedRaw = contextInfo?.quotedMessage ? unwrapMessage(contextInfo.quotedMessage) : null
    const quotedText = String(
      savedMeta?.quotedText ||
        quotedRaw?.conversation ||
        quotedRaw?.extendedTextMessage?.text ||
        quotedRaw?.imageMessage?.caption ||
        quotedRaw?.videoMessage?.caption ||
        quotedRaw?.documentMessage?.caption ||
        ''
    ).trim()

    // Resolver teléfono real del remitente (soportando @s.whatsapp.net y @lid de Baileys v7)
    const remoteJidAlt = String((msg.key as any)?.remoteJidAlt || '').trim()
    let rawPhone = savedMeta?.normPhone || ''
    if (!rawPhone) {
      if (remoteJidAlt && remoteJidAlt.endsWith('@s.whatsapp.net')) {
        rawPhone = remoteJidAlt.split('@')[0]?.split(':')[0] || ''
      } else if (remoteJid.endsWith('@s.whatsapp.net')) {
        rawPhone = remoteJid.split('@')[0]?.split(':')[0] || ''
      } else if (remoteJid.endsWith('@lid')) {
        const lidDigits = remoteJid.split('@')[0]?.split(':')[0] || ''
        const resolvedFromLid = await this.resolvePhoneFromLid(session.businessId, lidDigits)
        if (resolvedFromLid) {
          rawPhone = resolvedFromLid
        } else {
          try {
            const pnJid = await (sock as any)?.signalRepository?.lidMapping?.getPNForLID?.(remoteJid)
            if (typeof pnJid === 'string' && pnJid.includes('@')) {
              rawPhone = pnJid.split('@')[0]?.split(':')[0] || ''
            }
          } catch {
            // Ignorar
          }
        }
      }
    }

    const lidFallback = remoteJid.endsWith('@lid')
      ? remoteJid.split('@')[0]?.split(':')[0]?.replace(/\D/g, '') || ''
      : ''
    const senderPhone = normalizeEcuadorPhone(rawPhone) || rawPhone.replace(/\D/g, '')
    if ((!senderPhone || senderPhone.length < 9) && (!lidFallback || lidFallback.length < 6)) {
      return
    }

    // Registrar que este teléfono respondió por WhatsApp Admin para cancelar seguimientos de "sin respuesta"
    const incomingPhoneKey = normalizeEcuadorPhone(senderPhone).slice(-9)
    if (incomingPhoneKey.length >= 9) {
      const repliedAt = Date.now()
      this.lastStoreIncomingAtByPhone.set(incomingPhoneKey, repliedAt)
      const pendingOrders = this.pendingFollowUpOrdersByPhone.get(incomingPhoneKey)
      if (pendingOrders && pendingOrders.size > 0) {
        const dbReply = ensureAdminDb()
        for (const pendingOrderId of Array.from(pendingOrders)) {
          const t = this.storeOrderFollowUpTimers.get(pendingOrderId)
          if (t) {
            clearTimeout(t)
            this.storeOrderFollowUpTimers.delete(pendingOrderId)
          }
          this.followedUpStoreOrderIds.add(pendingOrderId)
          if (dbReply) {
            void dbReply
              .collection('orders')
              .doc(pendingOrderId)
              .update({ whatsappStoreRepliedAt: repliedAt })
              .catch(() => {})
          }
        }
        this.pendingFollowUpOrdersByPhone.delete(incomingPhoneKey)
      }
    }

    // Procesar contenido multimedia (audio -> transcripción; imagen -> análisis visual + URL)
    let pieceText = rawCaptionOrText
    let attachedImage: AdminAttachedImage | null = null
    let isCaptionlessImage = false

    if (hasProcessableAudio) {
      const adminSafeBizId = toSafeFirestoreDocId(session.businessId)
      const targetDocId = savedMeta?.docId || `phone:${senderPhone || lidFallback}`
      let transcriptText = ''
      try {
        const transRes = await processChatAudioTranscriptionForBusiness({
          businessId: adminSafeBizId,
          docId: targetDocId,
          audioUrl: mediaUrl,
          messageId: msgId || savedMeta?.msgId,
        })
        transcriptText = String(transRes?.transcription?.text || '').trim()
      } catch (err) {
        console.warn('[Baileys Admin Assistant] Error transcribiendo audio en buzón:', err)
      }
      if (!transcriptText) {
        try {
          const direct = await transcribeAudioFromUrl(mediaUrl)
          transcriptText = String(direct?.text || '').trim()
        } catch {
          // Ignorar
        }
      }
      pieceText = transcriptText
        ? `[Nota de voz transcrita]: ${transcriptText}`
        : '[El usuario envió una nota de voz que no se pudo transcribir claramente]'
      console.log(
        `[Baileys Admin Assistant] Audio procesado de ${senderPhone || lidFallback}: ${transcriptText ? `"${transcriptText.slice(0, 100)}"` : 'sin transcripción'}`
      )
    } else if (hasProcessableImage) {
      isCaptionlessImage = !rawCaptionOrText
      let analysisSummary = 'Imagen recibida (no se pudo analizar visualmente en este momento).'
      let isProductPhoto = false
      try {
        const analysis = await analyzeAdminWhatsAppImage({
          imageUrl: mediaUrl,
          caption: rawCaptionOrText || undefined,
        })
        if (analysis?.summary) {
          analysisSummary = analysis.summary
          isProductPhoto = analysis.isProductPhoto
        }
      } catch (err) {
        console.warn('[Baileys Admin Assistant] Error analizando imagen:', err)
      }
      attachedImage = {
        url: mediaUrl,
        summary: analysisSummary,
        isProductPhoto,
      }
      pieceText = [
        `[Imagen enviada por el usuario | URL_IMAGEN: ${mediaUrl}]`,
        `Análisis de la imagen: ${analysisSummary}`,
        rawCaptionOrText
          ? `Texto adjunto del usuario: ${rawCaptionOrText}`
          : '(Imagen enviada sin texto adicional)',
      ].join('\n')
      console.log(
        `[Baileys Admin Assistant] Imagen analizada de ${senderPhone || lidFallback} (fotoProducto=${isProductPhoto}): ${analysisSummary.slice(0, 120)}`
      )
    }

    if (!pieceText) return

    // Agrupar mensajes rápidos consecutivos (ej. foto sin texto seguida de nota de voz o mensajes cortos)
    const bufferKey = normalizeEcuadorPhone(senderPhone || lidFallback) || remoteJid
    const nextGeneration = (this.adminLatestGeneration.get(bufferKey) || 0) + 1
    this.adminLatestGeneration.set(bufferKey, nextGeneration)

    const existingBatch = this.adminDebounceBuffers.get(bufferKey)
    let carriedItems: Array<{ text: string; isCaptionlessImage?: boolean }> = []
    let carriedImages: AdminAttachedImage[] = []
    let carriedQuotedText: string | undefined

    if (existingBatch) {
      clearTimeout(existingBatch.timer)
      existingBatch.sock = sock
      existingBatch.remoteJid = remoteJid
      existingBatch.generation = nextGeneration
      if (msg.pushName && !existingBatch.senderName) {
        existingBatch.senderName = String(msg.pushName).trim()
      }
      if (quotedText && !existingBatch.quotedText) {
        existingBatch.quotedText = quotedText
      }
      existingBatch.items.push({ text: pieceText, isCaptionlessImage })
      if (attachedImage) {
        existingBatch.attachedImages.push(attachedImage)
      }
    } else {
      const inFlight = this.adminInFlightBatches.get(bufferKey)
      if (inFlight) {
        this.adminInFlightBatches.delete(bufferKey)
        carriedItems = [...inFlight.items]
        carriedImages = [...inFlight.attachedImages]
        carriedQuotedText = inFlight.quotedText
        console.log(
          `[Baileys Admin Assistant] Fusionando ${carriedItems.length} mensaje(s) en vuelo con nuevo mensaje de ${senderPhone || lidFallback}`
        )
      }
    }

    const batch = existingBatch || {
      timer: null as unknown as ReturnType<typeof setTimeout>,
      session,
      sock,
      remoteJid,
      senderPhone,
      lidFallback,
      senderName: typeof msg.pushName === 'string' ? msg.pushName.trim() : undefined,
      quotedText: quotedText || carriedQuotedText || undefined,
      items: [...carriedItems, { text: pieceText, isCaptionlessImage }],
      attachedImages: [...carriedImages, ...(attachedImage ? [attachedImage] : [])],
      generation: nextGeneration,
    }

    // Si solo ha llegado una imagen sin texto, esperar 10s por si la tienda está grabando una nota de voz o escribiendo instrucciones
    const onlyCaptionlessImages = batch.items.every((it) => it.isCaptionlessImage)
    const debounceMs = onlyCaptionlessImages ? 10_000 : 8_000

    batch.timer = setTimeout(() => {
      void this.flushAdminIncomingBatch(bufferKey)
    }, debounceMs)

    this.adminDebounceBuffers.set(bufferKey, batch)
  }

  private async flushAdminIncomingBatch(bufferKey: string): Promise<void> {
    const batch = this.adminDebounceBuffers.get(bufferKey)
    if (!batch) return
    this.adminDebounceBuffers.delete(bufferKey)

    const { session, sock, remoteJid, senderPhone, lidFallback, senderName, quotedText, items, attachedImages, generation } =
      batch
    const combinedText = items
      .map((i) => i.text)
      .filter(Boolean)
      .join('\n\n')
      .trim()
    if (!combinedText) return

    const clearInFlightIfCurrent = () => {
      const current = this.adminInFlightBatches.get(bufferKey)
      if (current && current.generation === generation) {
        this.adminInFlightBatches.delete(bufferKey)
      }
    }

    this.adminInFlightBatches.set(bufferKey, {
      generation,
      items: [...items],
      attachedImages: [...attachedImages],
      quotedText,
    })

    const pickSavedContactName = (...candidates: Array<unknown>): string | undefined => {
      for (const candidate of candidates) {
        const val = typeof candidate === 'string' ? candidate.trim() : ''
        if (!val) continue
        const digitsOnly = val.replace(/[\s+\-()]/g, '')
        if (/^\d{7,}$/.test(digitsOnly)) continue
        if (/^(?:cliente|desconocido|usuario)$/i.test(val)) continue
        return val
      }
      return undefined
    }

    let resolvedSenderName = senderName

    // Respetar la pausa del agente configurada desde /admin/messages (aiPaused en la conversación)
    // o si el contacto fue excluido del buzón. Además preferir el nombre guardado en Firestore sobre pushName.
    try {
      const db = ensureAdminDb()
      const pausedKey = normalizeEcuadorPhone(senderPhone || lidFallback)
      if (db && pausedKey) {
        if (session.excludedPhones.has(pausedKey)) {
          clearInFlightIfCurrent()
          return
        }
        const adminSafeId = toSafeFirestoreDocId(session.businessId)
        const colRef = db
          .collection('businesses')
          .doc(adminSafeId)
          .collection('whatsappPending')
        const [colonSnap, underscoreSnap, adminAiCfg] = await Promise.all([
          colRef.doc(`phone:${pausedKey}`).get(),
          colRef.doc(`phone_${pausedKey}`).get(),
          getAiAgentConfig(adminSafeId).catch(() => null),
        ])
        const colonData = colonSnap.data()
        const underscoreData = underscoreSnap.data()
        resolvedSenderName =
          pickSavedContactName(
            colonData?.fuddiClientName,
            underscoreData?.fuddiClientName,
            colonData?.effectiveName,
            underscoreData?.effectiveName,
            colonData?.displayName,
            underscoreData?.displayName
          ) || senderName
        const adminPauseMinutes = Number(adminAiCfg?.pauseOnHumanReplyMinutes || 0)
        const adminIgnoredLabels = Array.isArray(adminAiCfg?.ignoredLabels)
          ? adminAiCfg.ignoredLabels
          : []
        const colonPaused = evaluateChatAiPause({
          labels: colonData?.labels,
          ignoredLabels: adminIgnoredLabels,
          aiPaused: colonData?.aiPaused === true,
          aiPausedUntilMillis:
            typeof colonData?.aiPausedUntilMillis === 'number' ? colonData.aiPausedUntilMillis : null,
        })
        const underscorePaused = evaluateChatAiPause({
          labels: underscoreData?.labels,
          ignoredLabels: adminIgnoredLabels,
          aiPaused: underscoreData?.aiPaused === true,
          aiPausedUntilMillis:
            typeof underscoreData?.aiPausedUntilMillis === 'number' ? underscoreData.aiPausedUntilMillis : null,
        })
        const colonHumanPause = findActiveHumanReplyInHistory({
          chatHistory: Array.isArray(colonData?.chatHistory) ? colonData.chatHistory : [],
          pauseOnHumanReplyMinutes: adminPauseMinutes,
          aiResumedAtMillis:
            typeof colonData?.aiResumedAtMillis === 'number' ? colonData.aiResumedAtMillis : null,
        })
        const underscoreHumanPause = findActiveHumanReplyInHistory({
          chatHistory: Array.isArray(underscoreData?.chatHistory) ? underscoreData.chatHistory : [],
          pauseOnHumanReplyMinutes: adminPauseMinutes,
          aiResumedAtMillis:
            typeof underscoreData?.aiResumedAtMillis === 'number' ? underscoreData.aiResumedAtMillis : null,
        })
        if (
          colonPaused.isPaused ||
          underscorePaused.isPaused ||
          colonHumanPause ||
          underscoreHumanPause
        ) {
          const pauseReason =
            colonPaused.pausedByLabel || underscorePaused.pausedByLabel
              ? `label (${colonPaused.matchedPauseLabel || underscorePaused.matchedPauseLabel})`
              : colonPaused.pausedByFlag || underscorePaused.pausedByFlag
                ? 'aiPaused'
                : `human_reply (${adminPauseMinutes}m)`
          console.log(
            `[Baileys Admin Assistant] Agente pausado para ${pausedKey} (motivo=${pauseReason}), no se responde`
          )
          clearInFlightIfCurrent()
          return
        }
      }
    } catch {
      // Ignorar errores transitorios: continuar con el asistente
    }

    if (this.adminLatestGeneration.get(bufferKey) !== generation) {
      console.log(
        `[Baileys Admin Assistant] Lote descartado para ${senderPhone || lidFallback}: llegó un mensaje nuevo antes de consultar la IA`
      )
      return
    }

    const result = await handleAdminWhatsAppStoreInquiry({
      senderPhone,
      senderIdFallback: lidFallback || undefined,
      senderName: resolvedSenderName,
      incomingText: combinedText,
      quotedText: quotedText || undefined,
      attachedImages: attachedImages.length > 0 ? attachedImages : undefined,
      skipCooldown: true,
    })

    if (this.adminLatestGeneration.get(bufferKey) !== generation) {
      console.log(
        `[Baileys Admin Assistant] Respuesta descartada para ${senderPhone || lidFallback}: llegó un mensaje nuevo mientras se generaba`
      )
      return
    }

    if (!result.handled || !result.reply) {
      if (
        result.senderType !== 'customer' &&
        String(result.reason || '').includes('No se pudo generar respuesta con IA') &&
        session.socket === sock
      ) {
        const fallbackText =
          '⚠️ Tuve un problema temporal al consultar la IA. Por favor intenta enviarme el mensaje de nuevo en unos segundos.'
        try {
          const fbRes = await this.sendOutgoingMessage(
            session.businessId,
            '',
            senderPhone || lidFallback,
            fallbackText,
            `ai_admin_err_${Date.now()}`
          )
          if (!fbRes.ok) {
            await sock.sendMessage(remoteJid, { text: fallbackText })
          }
        } catch (fbErr) {
          console.warn('[Baileys Admin Assistant] Error enviando aviso de fallo temporal:', fbErr)
        }
      }
      clearInFlightIfCurrent()
      return
    }

    if (session.socket !== sock) {
      clearInFlightIfCurrent()
      return
    }
    if (this.adminLatestGeneration.get(bufferKey) !== generation) {
      console.log(
        `[Baileys Admin Assistant] Respuesta descartada para ${senderPhone || lidFallback}: llegó un mensaje nuevo mientras se generaba`
      )
      return
    }

    try {
      await sock.sendPresenceUpdate('composing', remoteJid).catch(() => {})
      const sendRes = await this.sendOutgoingMessage(
        session.businessId,
        '',
        senderPhone || lidFallback,
        result.reply,
        `ai_admin_${Date.now()}`
      )
      if (!sendRes.ok) {
        await sock.sendMessage(remoteJid, { text: result.reply })
      }
      clearInFlightIfCurrent()
      await sock.sendPresenceUpdate('paused', remoteJid).catch(() => {})
      console.log(
        `[Baileys Admin Assistant] Respondido a ${senderPhone || lidFallback} (tipo=${result.senderType || 'store'}, tiendas=${(result.matchedBusinesses || []).join(', ') || 'ninguna'}) vía ${result.provider || '-'}/${result.model || '-'}`
      )
    } catch (sendErr) {
      clearInFlightIfCurrent()
      console.warn('[Baileys Admin Assistant] Error enviando respuesta por WhatsApp:', sendErr)
    }
  }

  /**
   * Envía la notificación de nuevo pedido a la tienda desde el WhatsApp vinculado del Administrador (__fuddi_admin__),
   * replicando el flujo del bot de Telegram para tiendas.
   */
  public async notifyStoreNewOrderViaAdminWhatsApp(params: {
    businessId: string
    orderId: string
    orderData?: Record<string, any>
  }): Promise<{ ok: boolean; sentTo?: string[]; skippedReason?: string; error?: string }> {
    const businessId = String(params.businessId || '').trim()
    const orderId = String(params.orderId || '').trim()
    if (!businessId || !orderId) {
      return { ok: false, error: 'businessId y orderId son requeridos' }
    }

    const dedupKey = `${businessId}:${orderId}`
    if (this.notifiedStoreOrderKeys.has(dedupKey)) {
      return { ok: true, skippedReason: 'already_notified_in_memory' }
    }

    const db = ensureAdminDb()
    if (!db) {
      return { ok: false, error: 'Firestore Admin no disponible' }
    }

    const autoMessagesCfg = await getStoreAutoMessagesConfig()
    if (autoMessagesCfg.newOrder.enabled === false) {
      return { ok: true, skippedReason: 'disabled_globally' }
    }

    try {
      const [bizSnap, orderSnap] = await Promise.all([
        db.collection('businesses').doc(toSafeFirestoreDocId(businessId)).get(),
        db.collection('orders').doc(orderId).get(),
      ])

      if (!bizSnap.exists) {
        return { ok: false, skippedReason: 'business_not_found' }
      }

      const businessData = { id: bizSnap.id, ...(bizSnap.data() || {}) } as Record<string, any>
      const orderData = {
        ...(params.orderData || {}),
        ...(orderSnap.exists ? orderSnap.data() || {} : {}),
      } as Record<string, any>

      const safeBizKey = toSafeFirestoreDocId(businessId)
      const notifiedByBusiness =
        orderData.whatsappStoreNotifiedByBusiness &&
        typeof orderData.whatsappStoreNotifiedByBusiness === 'object'
          ? orderData.whatsappStoreNotifiedByBusiness
          : null

      const alreadyNotifiedThisStore = notifiedByBusiness
        ? Boolean(notifiedByBusiness[safeBizKey] || notifiedByBusiness[businessId])
        : Boolean(orderData.whatsappStoreNotifiedAt && String(orderData.businessId || '') === businessId)

      if (alreadyNotifiedThisStore) {
        this.notifiedStoreOrderKeys.add(dedupKey)
        return { ok: true, skippedReason: 'already_notified_in_firestore' }
      }

      if (orderData.status === 'borrador') {
        return { ok: false, skippedReason: 'borrador' }
      }

      const isPartnerStoreInSharedOrder =
        Boolean(orderData.businessId) && String(orderData.businessId) !== businessId
      const notifyManual =
        businessData.notificationSettings?.telegramOrderManual === true ||
        businessData.notificationSettings?.whatsappOrderManual === true
      if (orderData.createdByAdmin && !notifyManual && !isPartnerStoreInSharedOrder) {
        return { ok: false, skippedReason: 'created_by_admin' }
      }

      if (businessData.notificationSettings?.whatsappStoreOrderNotification === false) {
        return { ok: false, skippedReason: 'disabled_by_store' }
      }

      const candidatePhones: string[] = Array.isArray(businessData.whatsappNotificationPhones)
        ? businessData.whatsappNotificationPhones
            .map((p: any) => String(p || '').trim())
            .filter(Boolean)
        : []

      if (candidatePhones.length === 0) {
        const primaryPhone = String(businessData.whatsapp || businessData.phone || '').trim()
        if (primaryPhone) candidatePhones.push(primaryPhone)
      }

      const validPhones = Array.from(
        new Set(
          candidatePhones
            .map((p) => normalizeEcuadorPhone(p))
            .filter((p) => p.replace(/\D/g, '').length >= 9)
        )
      )

      if (validPhones.length === 0) {
        return { ok: false, skippedReason: 'no_store_phone' }
      }

      this.notifiedStoreOrderKeys.add(dedupKey)
      const messageText = this.buildStoreOrderWhatsAppMessage(orderData, orderId, businessData)
      const sentTo: string[] = []
      let lastError = ''

      for (const targetPhone of validPhones) {
        const res = await this.sendOutgoingMessage(
          ADMIN_WHATSAPP_SESSION_ID,
          '',
          targetPhone,
          messageText,
          `admin_store_order_${orderId}_${Date.now()}`,
          null
        )
        if (res.ok) {
          sentTo.push(targetPhone)
          recordAdminAssistantOutgoingMessage(targetPhone, messageText)
        } else if (res.error) {
          lastError = res.error
        }
      }

      if (sentTo.length > 0) {
        const notifiedAt = Date.now()
        if (orderSnap.exists) {
          const { FieldValue } = await import('firebase-admin/firestore')
          await orderSnap.ref
            .update({
              whatsappStoreNotifiedAt: notifiedAt,
              whatsappStoreNotifiedPhones: FieldValue.arrayUnion(...sentTo),
              [`whatsappStoreNotifiedByBusiness.${safeBizKey}`]: {
                notifiedAt,
                phones: sentTo,
              },
            })
            .catch(() => {})
        }
        if (autoMessagesCfg.newOrder.followUpEnabled !== false) {
          this.scheduleStoreOrderFollowUp(
            orderId,
            sentTo,
            notifiedAt,
            businessId,
            autoMessagesCfg.newOrder.followUpMinutes
          )
        }
        console.log(
          `[Baileys Admin] Notificación de orden #${orderId} enviada a tienda ${businessData.name || businessId} (${sentTo.join(', ')})`
        )
        return { ok: true, sentTo }
      }

      this.notifiedStoreOrderKeys.delete(dedupKey)
      return {
        ok: false,
        error: lastError || 'No se pudo enviar la notificación desde el WhatsApp Administrador',
      }
    } catch (err: any) {
      this.notifiedStoreOrderKeys.delete(dedupKey)
      console.error(`[Baileys Admin] Error notificando orden #${orderId} a tienda:`, err)
      return { ok: false, error: err?.message || 'Error interno al notificar a la tienda' }
    }
  }

  /**
   * Programa el seguimiento automático a los 7 minutos si la tienda no ha respondido
   * ni aceptado el pedido desde Android, Web, email o WhatsApp.
   */
  private scheduleStoreOrderFollowUp(
    orderId: string,
    sentTo: string[],
    notifiedAt: number,
    businessId?: string,
    followUpMinutes = 7
  ): void {
    const FOLLOWUP_DELAY_MS = Math.max(2, Math.min(30, followUpMinutes || 7)) * 60 * 1000
    const safeBizKey = businessId ? toSafeFirestoreDocId(businessId) : ''
    const followUpKey = safeBizKey ? `${orderId}:${safeBizKey}` : orderId
    if (this.followedUpStoreOrderIds.has(followUpKey)) return

    for (const phone of sentTo) {
      const key = normalizeEcuadorPhone(phone).slice(-9)
      if (key.length < 9) continue
      let set = this.pendingFollowUpOrdersByPhone.get(key)
      if (!set) {
        set = new Set<string>()
        this.pendingFollowUpOrdersByPhone.set(key, set)
      }
      set.add(orderId)
    }

    const existing = this.storeOrderFollowUpTimers.get(followUpKey)
    if (existing) clearTimeout(existing)

    const delay = Math.max(1000, notifiedAt + FOLLOWUP_DELAY_MS - Date.now())
    const timer = setTimeout(() => {
      this.storeOrderFollowUpTimers.delete(followUpKey)
      void this.checkAndSendStoreOrderFollowUp(orderId, businessId)
    }, delay)
    this.storeOrderFollowUpTimers.set(followUpKey, timer)
  }

  /**
   * Barrido periódico de respaldo (cada 60s) para asegurar que pedidos notificados hace ≥7 min
   * reciban seguimiento incluso si el proceso se reinició antes de que disparara el setTimeout.
   */
  private async sweepPendingStoreOrderFollowUps(): Promise<void> {
    const db = ensureAdminDb()
    if (!db) return
    const adminSession = this.sessions.get(ADMIN_WHATSAPP_SESSION_ID)
    if (!adminSession || adminSession.state.status !== 'connected') return

    const autoMessagesCfg = await getStoreAutoMessagesConfig()
    if (autoMessagesCfg.newOrder.enabled === false || autoMessagesCfg.newOrder.followUpEnabled === false) {
      return
    }

    const now = Date.now()
    const FOLLOWUP_DELAY_MS = Math.max(2, Math.min(30, autoMessagesCfg.newOrder.followUpMinutes || 7)) * 60 * 1000
    const MAX_AGE_MS = 60 * 60 * 1000
    const sinceDate = new Date(now - MAX_AGE_MS)

    try {
      const snap = await db
        .collection('orders')
        .where('createdAt', '>=', sinceDate)
        .get()

      for (const docSnap of snap.docs) {
        const data = docSnap.data() || {}
        const status = String(data.status || '').trim().toLowerCase()
        if (status !== 'pending') continue

        const byBiz =
          data.whatsappStoreNotifiedByBusiness &&
          typeof data.whatsappStoreNotifiedByBusiness === 'object'
            ? (data.whatsappStoreNotifiedByBusiness as Record<string, any>)
            : null

        if (byBiz && Object.keys(byBiz).length > 0) {
          for (const [bizKey, entry] of Object.entries(byBiz)) {
            const followUpKey = `${docSnap.id}:${bizKey}`
            if (this.followedUpStoreOrderIds.has(followUpKey)) continue
            const notifiedAt = Number(entry?.notifiedAt || 0)
            if (!notifiedAt || entry?.followUpSentAt || entry?.repliedAt) continue
            if (now - notifiedAt >= FOLLOWUP_DELAY_MS && now - notifiedAt <= MAX_AGE_MS) {
              await this.checkAndSendStoreOrderFollowUp(docSnap.id, bizKey)
            }
          }
          continue
        }

        if (this.followedUpStoreOrderIds.has(docSnap.id)) continue
        const notifiedAt = Number(data.whatsappStoreNotifiedAt || 0)
        if (!notifiedAt || data.whatsappStoreFollowUpSentAt || data.whatsappStoreRepliedAt) continue
        if (now - notifiedAt >= FOLLOWUP_DELAY_MS && now - notifiedAt <= MAX_AGE_MS) {
          await this.checkAndSendStoreOrderFollowUp(docSnap.id)
        }
      }
    } catch (err) {
      console.warn('[Baileys Admin] Error en barrido de seguimiento de 7 min:', err)
    }
  }

  /**
   * Verifica en Firestore que el pedido siga pendiente (sin aceptación en Android/Web/WhatsApp)
   * y sin respuesta de la tienda tras 7 minutos; si es así, envía un mensaje de seguimiento.
   */
  private async checkAndSendStoreOrderFollowUp(orderId: string, businessId?: string): Promise<void> {
    const safeBizKey = businessId ? toSafeFirestoreDocId(businessId) : ''
    const followUpKey = safeBizKey ? `${orderId}:${safeBizKey}` : orderId
    if (this.followedUpStoreOrderIds.has(followUpKey)) return
    const db = ensureAdminDb()
    if (!db) return

    const autoMessagesCfg = await getStoreAutoMessagesConfig()
    if (autoMessagesCfg.newOrder.enabled === false || autoMessagesCfg.newOrder.followUpEnabled === false) {
      return
    }

    const FOLLOWUP_DELAY_MS = Math.max(2, Math.min(30, autoMessagesCfg.newOrder.followUpMinutes || 7)) * 60 * 1000
    const MAX_AGE_MS = 60 * 60 * 1000

    try {
      const orderRef = db.collection('orders').doc(orderId)
      const orderSnap = await orderRef.get()
      if (!orderSnap.exists) {
        this.followedUpStoreOrderIds.add(followUpKey)
        return
      }

      const data = orderSnap.data() || {}
      const status = String(data.status || '').trim().toLowerCase()
      const hist = (data.statusHistory || {}) as Record<string, any>

      // 1. Verificar que NO haya sido aceptado/gestionado desde Android, Web, email o WhatsApp
      const alreadyHandled =
        status !== 'pending' ||
        Boolean(
          hist.confirmedAt ||
            hist.preparingAt ||
            hist.readyAt ||
            hist.on_wayAt ||
            hist.onWayAt ||
            hist.deliveredAt ||
            hist.cancelledAt ||
            data.deliveredAt
        )
      if (alreadyHandled) {
        this.followedUpStoreOrderIds.add(followUpKey)
        return
      }

      const byBizEntry =
        safeBizKey &&
        data.whatsappStoreNotifiedByBusiness &&
        typeof data.whatsappStoreNotifiedByBusiness === 'object'
          ? (data.whatsappStoreNotifiedByBusiness[safeBizKey] ||
              (businessId ? data.whatsappStoreNotifiedByBusiness[businessId] : null))
          : null

      // 2. Verificar que no se haya enviado seguimiento previo ni haya respuesta registrada para esta tienda
      if (byBizEntry) {
        if (byBizEntry.followUpSentAt || byBizEntry.repliedAt) {
          this.followedUpStoreOrderIds.add(followUpKey)
          return
        }
      } else if (data.whatsappStoreFollowUpSentAt || data.whatsappStoreRepliedAt) {
        this.followedUpStoreOrderIds.add(followUpKey)
        return
      }

      const notifiedAt = Number(byBizEntry?.notifiedAt || data.whatsappStoreNotifiedAt || 0)
      const now = Date.now()
      if (!notifiedAt || now - notifiedAt < FOLLOWUP_DELAY_MS - 2000 || now - notifiedAt > MAX_AGE_MS) {
        return
      }

      const rawPhones = byBizEntry?.phones ?? data.whatsappStoreNotifiedPhones
      const notifiedPhones: string[] = Array.isArray(rawPhones)
        ? rawPhones.map((p: any) => String(p || '').trim()).filter(Boolean)
        : []
      if (notifiedPhones.length === 0) {
        this.followedUpStoreOrderIds.add(followUpKey)
        return
      }

      // 3. Verificar en memoria que ninguno de los teléfonos de esta tienda haya respondido tras notifiedAt
      for (const phone of notifiedPhones) {
        const key = normalizeEcuadorPhone(phone).slice(-9)
        const lastIncoming = key.length >= 9 ? this.lastStoreIncomingAtByPhone.get(key) || 0 : 0
        if (lastIncoming > notifiedAt) {
          this.followedUpStoreOrderIds.add(followUpKey)
          return
        }
      }

      // Marcar antes de enviar para evitar duplicados concurrentes
      this.followedUpStoreOrderIds.add(followUpKey)

      const targetBizIdForName = businessId || data.businessId
      let businessName = String(!businessId ? data.businessName || '' : '').trim()
      if (!businessName && targetBizIdForName) {
        const bizSnap = await db
          .collection('businesses')
          .doc(toSafeFirestoreDocId(String(targetBizIdForName)))
          .get()
          .catch(() => null)
        businessName = String(bizSnap?.data()?.name || 'Tienda').trim()
      }

      const customerName = String(data.customer?.name || 'el cliente').trim()
      const followUpTemplate =
        autoMessagesCfg.newOrder.followUpTemplate ||
        '¿Me podrías confirmar el pedido de *{{customerName}}*?'
      const followUpText = followUpTemplate
        .replace(/\{\{customerName\}\}/g, customerName)
        .replace(/\{\{storeName\}\}/g, businessName)

      let sentAny = false
      for (const targetPhone of notifiedPhones) {
        const res = await this.sendOutgoingMessage(
          ADMIN_WHATSAPP_SESSION_ID,
          '',
          targetPhone,
          followUpText,
          `admin_store_followup_${orderId}_${safeBizKey || 'main'}_${Date.now()}`,
          null
        )
        if (res.ok) {
          sentAny = true
          recordAdminAssistantOutgoingMessage(targetPhone, followUpText)
        }
        const key = normalizeEcuadorPhone(targetPhone).slice(-9)
        if (key.length >= 9) {
          this.pendingFollowUpOrdersByPhone.get(key)?.delete(orderId)
        }
      }

      if (sentAny) {
        const sentAt = Date.now()
        const updatePayload: Record<string, any> = {
          whatsappStoreFollowUpSentAt: sentAt,
        }
        if (safeBizKey) {
          updatePayload[`whatsappStoreNotifiedByBusiness.${safeBizKey}.followUpSentAt`] = sentAt
        }
        await orderRef.update(updatePayload).catch(() => {})
        console.log(`[Baileys Admin] Seguimiento de 7 min enviado para orden #${orderId} (${businessName})`)
      } else {
        this.followedUpStoreOrderIds.delete(followUpKey)
      }
    } catch (err) {
      console.warn(`[Baileys Admin] Error verificando seguimiento de 7 min para orden #${orderId}:`, err)
    }
  }

  public async autoConnectRegisteredBusinesses(): Promise<string[]> {
    const db = ensureAdminDb()
    if (!db) {
      console.warn('[Baileys Worker] Firebase Admin no disponible para auto-conexión')
      return []
    }
    const connectedIds: string[] = []
    try {
      const businessesSnap = await db.collection('businesses').select().get()
      const adminSafeId = toSafeFirestoreDocId(ADMIN_WHATSAPP_SESSION_ID)
      const candidateIds = Array.from(
        new Set([
          ADMIN_WHATSAPP_SESSION_ID,
          ...businessesSnap.docs.map((d) => d.id).filter((id) => id !== adminSafeId),
        ])
      )
      for (const businessId of candidateIds) {
        try {
          const { hasExistingCreds } = await useFirestoreAuthState(businessId)
          if (hasExistingCreds) {
            console.log(`[Baileys Worker] Auto-conectando business=${businessId}...`)
            connectedIds.push(businessId)
            void this.connect(businessId, { waitMs: 0 })
          }
        } catch (err) {
          console.warn(`[Baileys Worker] Error verificando creds de ${businessId}:`, err)
        }
      }
    } catch (err) {
      console.error('[Baileys Worker] Error listando businesses para auto-conexión:', err)
    }
    return connectedIds
  }

  public async reconnectIdleSessions(): Promise<void> {
    for (const session of this.sessions.values()) {
      if (
        session.state.status === 'disconnected' &&
        !session.isConnecting &&
        !session.manualDisconnect &&
        session.state.lastError !== 'Sesión cerrada desde el teléfono' &&
        session.state.lastError !== 'Conflict (440)' &&
        !(session.state.lastError || '').startsWith('Sesión rechazada')
      ) {
        try {
          const { hasExistingCreds } = await useFirestoreAuthState(session.businessId)
          if (hasExistingCreds) {
            console.log(
              `[Baileys Worker] Watchdog reconectando business=${session.businessId} (lastError=${session.state.lastError || 'none'})`
            )
            void this.connect(session.businessId, { waitMs: 0 })
          }
        } catch {
          // Ignorar error transitorio
        }
      }
    }
  }
}

const globalForBaileys = globalThis as unknown as {
  __fuddiBaileysManager?: WhatsAppBaileysManager
}

export function getWhatsAppBaileysManager(): WhatsAppBaileysManager {
  const existing = globalForBaileys.__fuddiBaileysManager
  if (!existing || existing.version !== MANAGER_VERSION) {
    if (existing) {
      try {
        if ((existing as any).sessions) {
          for (const s of (existing as any).sessions.values()) {
            s.manualDisconnect = true
            try {
              if (s.reconnectTimer) clearTimeout(s.reconnectTimer)
            } catch {}
            try {
              s.firestoreUnsub?.()
            } catch {}
            try {
              s.excludedUnsub?.()
              s.adminOrdersUnsub?.()
              if (s.adminFollowUpInterval) {
                clearInterval(s.adminFollowUpInterval)
                s.adminFollowUpInterval = null
              }
              if (s.aiPauseSweepInterval) {
                clearInterval(s.aiPauseSweepInterval)
                s.aiPauseSweepInterval = null
              }
              s.deliveredOrdersUnsub?.()
            } catch {}
            try {
              s.socket?.ev?.removeAllListeners?.('connection.update')
              s.socket?.ev?.removeAllListeners?.('messages.upsert')
              s.socket?.ev?.removeAllListeners?.('messages.update')
              s.socket?.ev?.removeAllListeners?.('messages.reaction')
              s.socket?.ev?.removeAllListeners?.('chats.update')
              s.socket?.ev?.removeAllListeners?.('creds.update')
            } catch {}
            try {
              s.socket?.end?.(undefined)
            } catch {}
          }
        }
        if (typeof existing.shutdownForUpgrade === 'function') {
          existing.shutdownForUpgrade()
        }
      } catch {
        // Ignorar errores al limpiar instancia previa
      }
    }
    globalForBaileys.__fuddiBaileysManager = new WhatsAppBaileysManager()
  }
  return globalForBaileys.__fuddiBaileysManager!
}

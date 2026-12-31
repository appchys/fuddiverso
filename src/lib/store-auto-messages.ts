import { FieldValue } from 'firebase-admin/firestore'
import { ensureAdminDb } from '@/lib/firebase-admin'
import { recordAdminAssistantOutgoingMessage } from '@/lib/store-assistant-agent'
import { isStoreManuallyClosedForRestOfToday } from '@/lib/store-utils'

const ADMIN_WHATSAPP_SESSION_ID = '__fuddi_admin__'

const CONFIG_COLLECTION = 'appSettings'
const CONFIG_DOC_ID = 'storeAutoMessages'
const LOGS_COLLECTION = 'storeAutoMessageLogs'

export const DEFAULT_ORDER_FOLLOWUP_TEMPLATE =
  '¿Me podrías confirmar el pedido de *{{customerName}}*?'

export const DEFAULT_OPENING_MENU_TEMPLATE = [
  '¡Hola *{{storeName}}*! 👋',
  'Tu horario de apertura de hoy es a las *{{openingTime}}*. ¿Ya estás lista para atender?',
  '',
  '✅ *Platos disponibles ({{availableCount}}):*',
  '{{availableList}}',
  '',
  '🚫 *Platos ocultos ({{hiddenCount}}):*',
  '{{hiddenList}}',
  '',
  '¿Deseas hacer alguna modificación antes de abrir (ocultar, volver a mostrar platos o cambiar disponibilidad)? Solo escríbeme por aquí y lo actualizo al instante.',
].join('\n')

export interface NewOrderAutoMessageConfig {
  enabled: boolean
  followUpEnabled: boolean
  followUpMinutes: number
  followUpTemplate: string
}

export interface OpeningMenuCheckAutoMessageConfig {
  enabled: boolean
  onlyFeatured: boolean
  minutesBeforeOpening: number
  template: string
  includeVariants: boolean
  maxItemsPerSection: number
}

export interface StoreAutoMessagesConfig {
  newOrder: NewOrderAutoMessageConfig
  openingMenuCheck: OpeningMenuCheckAutoMessageConfig
  updatedAtMillis?: number
}

export const DEFAULT_STORE_AUTO_MESSAGES_CONFIG: StoreAutoMessagesConfig = {
  newOrder: {
    enabled: true,
    followUpEnabled: true,
    followUpMinutes: 7,
    followUpTemplate: DEFAULT_ORDER_FOLLOWUP_TEMPLATE,
  },
  openingMenuCheck: {
    enabled: true,
    onlyFeatured: true,
    minutesBeforeOpening: 15,
    template: DEFAULT_OPENING_MENU_TEMPLATE,
    includeVariants: true,
    maxItemsPerSection: 30,
  },
}

export interface StoreAutoMessageLogItem {
  id: string
  ruleId: 'openingMenuCheck' | 'newOrder'
  businessId: string
  businessName: string
  dateKey: string
  trigger: 'auto' | 'manual' | 'test'
  status: 'sent' | 'failed' | 'skipped'
  phones: string[]
  availableCount?: number
  hiddenCount?: number
  messagePreview?: string
  error?: string | null
  sentAtMillis: number
}

export interface StoreProductMenuSummary {
  availableItems: string[]
  hiddenItems: string[]
  availableCount: number
  hiddenCount: number
}

export interface FeaturedStoreOpeningStatus {
  businessId: string
  name: string
  username: string
  isFeatured: boolean
  isHidden: boolean
  isActive: boolean
  phones: string[]
  todayIsOpen: boolean
  openingTime: string | null
  closingTime: string | null
  scheduledSendTime: string | null
  availableCount: number
  hiddenCount: number
  todayLog: StoreAutoMessageLogItem | null
}

let cachedConfig: { config: StoreAutoMessagesConfig; fetchedAt: number } | null = null
const CONFIG_CACHE_TTL_MS = 60_000

export function sanitizeStoreAutoMessagesConfig(
  raw?: Record<string, any> | null
): StoreAutoMessagesConfig {
  const data = raw || {}
  const rawNewOrder =
    data.newOrder && typeof data.newOrder === 'object' ? data.newOrder : {}
  const rawOpening =
    data.openingMenuCheck && typeof data.openingMenuCheck === 'object'
      ? data.openingMenuCheck
      : {}

  const followUpMinutesRaw = Number(rawNewOrder.followUpMinutes)
  const followUpMinutes = Number.isFinite(followUpMinutesRaw)
    ? Math.max(2, Math.min(30, Math.round(followUpMinutesRaw)))
    : DEFAULT_STORE_AUTO_MESSAGES_CONFIG.newOrder.followUpMinutes

  const minutesBeforeRaw = Number(rawOpening.minutesBeforeOpening)
  const minutesBeforeOpening = Number.isFinite(minutesBeforeRaw)
    ? Math.max(0, Math.min(120, Math.round(minutesBeforeRaw)))
    : DEFAULT_STORE_AUTO_MESSAGES_CONFIG.openingMenuCheck.minutesBeforeOpening

  const maxItemsRaw = Number(rawOpening.maxItemsPerSection)
  const maxItemsPerSection = Number.isFinite(maxItemsRaw)
    ? Math.max(5, Math.min(80, Math.round(maxItemsRaw)))
    : DEFAULT_STORE_AUTO_MESSAGES_CONFIG.openingMenuCheck.maxItemsPerSection

  return {
    newOrder: {
      enabled: rawNewOrder.enabled !== false,
      followUpEnabled: rawNewOrder.followUpEnabled !== false,
      followUpMinutes,
      followUpTemplate:
        typeof rawNewOrder.followUpTemplate === 'string' && rawNewOrder.followUpTemplate.trim()
          ? rawNewOrder.followUpTemplate.trim().slice(0, 600)
          : DEFAULT_ORDER_FOLLOWUP_TEMPLATE,
    },
    openingMenuCheck: {
      enabled:
        typeof rawOpening.enabled === 'boolean'
          ? rawOpening.enabled
          : DEFAULT_STORE_AUTO_MESSAGES_CONFIG.openingMenuCheck.enabled,
      onlyFeatured:
        typeof rawOpening.onlyFeatured === 'boolean'
          ? rawOpening.onlyFeatured
          : DEFAULT_STORE_AUTO_MESSAGES_CONFIG.openingMenuCheck.onlyFeatured,
      minutesBeforeOpening,
      template:
        typeof rawOpening.template === 'string' && rawOpening.template.trim()
          ? rawOpening.template.trim().slice(0, 2500)
          : DEFAULT_OPENING_MENU_TEMPLATE,
      includeVariants:
        typeof rawOpening.includeVariants === 'boolean'
          ? rawOpening.includeVariants
          : DEFAULT_STORE_AUTO_MESSAGES_CONFIG.openingMenuCheck.includeVariants,
      maxItemsPerSection,
    },
    updatedAtMillis:
      typeof data.updatedAtMillis === 'number' ? data.updatedAtMillis : undefined,
  }
}

export async function getStoreAutoMessagesConfig(
  forceRefresh = false
): Promise<StoreAutoMessagesConfig> {
  if (!forceRefresh && cachedConfig && Date.now() - cachedConfig.fetchedAt < CONFIG_CACHE_TTL_MS) {
    return cachedConfig.config
  }

  const db = ensureAdminDb()
  if (!db) {
    return DEFAULT_STORE_AUTO_MESSAGES_CONFIG
  }

  try {
    const snap = await db.collection(CONFIG_COLLECTION).doc(CONFIG_DOC_ID).get()
    const config = sanitizeStoreAutoMessagesConfig(snap.exists ? (snap.data() as any) : null)
    cachedConfig = { config, fetchedAt: Date.now() }
    return config
  } catch (err) {
    console.warn('[StoreAutoMessages] Error leyendo configuración:', err)
    return cachedConfig?.config || DEFAULT_STORE_AUTO_MESSAGES_CONFIG
  }
}

export async function saveStoreAutoMessagesConfig(
  partial: Partial<StoreAutoMessagesConfig>
): Promise<StoreAutoMessagesConfig> {
  const db = ensureAdminDb()
  if (!db) {
    throw new Error('Firebase Admin no está disponible para guardar la configuración')
  }

  const current = await getStoreAutoMessagesConfig(true)
  const merged = sanitizeStoreAutoMessagesConfig({
    newOrder: {
      ...current.newOrder,
      ...(partial.newOrder || {}),
    },
    openingMenuCheck: {
      ...current.openingMenuCheck,
      ...(partial.openingMenuCheck || {}),
    },
    updatedAtMillis: Date.now(),
  })

  await db
    .collection(CONFIG_COLLECTION)
    .doc(CONFIG_DOC_ID)
    .set(
      {
        ...merged,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    )

  cachedConfig = { config: merged, fetchedAt: Date.now() }
  return merged
}

// ============================================================================
// Utilidades de horario Ecuador (UTC-5), teléfonos y catálogo de platos
// ============================================================================

export function getEcuadorNow(nowUtc = new Date()): {
  dateKey: string
  dayEn: string
  dayEs: string
  currentMinutes: number
} {
  const ec = new Date(nowUtc.getTime() - 5 * 60 * 60 * 1000)
  const year = ec.getUTCFullYear()
  const month = String(ec.getUTCMonth() + 1).padStart(2, '0')
  const day = String(ec.getUTCDate()).padStart(2, '0')
  const dayNamesEn = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
  const dayNamesEs = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
  const dow = ec.getUTCDay()
  return {
    dateKey: `${year}-${month}-${day}`,
    dayEn: dayNamesEn[dow],
    dayEs: dayNamesEs[dow],
    currentMinutes: ec.getUTCHours() * 60 + ec.getUTCMinutes(),
  }
}

function normalizeTextSimple(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
}

export function getTodayScheduleForBusiness(
  schedule: any,
  nowUtc = new Date()
): { isOpen: boolean; open: string | null; close: string | null; openMinutes: number | null } {
  if (!schedule || typeof schedule !== 'object') {
    return { isOpen: false, open: null, close: null, openMinutes: null }
  }

  const { dayEn, dayEs } = getEcuadorNow(nowUtc)
  const dayEsNorm = normalizeTextSimple(dayEs)
  const keys = Object.keys(schedule)
  const matchedKey = keys.find((k) => {
    const norm = normalizeTextSimple(k)
    return norm === dayEn || norm === dayEsNorm
  })

  if (!matchedKey) {
    return { isOpen: false, open: null, close: null, openMinutes: null }
  }

  const entry = schedule[matchedKey]
  if (!entry || entry.isOpen !== true || !entry.open) {
    return { isOpen: false, open: null, close: null, openMinutes: null }
  }

  const openClean = String(entry.open || '').trim()
  const closeClean = String(entry.close || '').trim() || null
  const parts = openClean.split(':')
  let openMinutes: number | null = null
  if (parts.length >= 2) {
    const h = parseInt(parts[0], 10)
    const m = parseInt(parts[1], 10)
    if (Number.isFinite(h) && Number.isFinite(m) && h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      openMinutes = h * 60 + m
    }
  }

  return {
    isOpen: openMinutes !== null,
    open: openClean || null,
    close: closeClean,
    openMinutes,
  }
}

export function formatMinutesToHHMM(totalMinutes: number): string {
  const clamped = ((totalMinutes % 1440) + 1440) % 1440
  const h = Math.floor(clamped / 60)
  const m = clamped % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

export function normalizeEcuadorPhone(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('593') && digits.length >= 11) return '0' + digits.slice(3)
  if (digits.startsWith('9') && digits.length === 9) return '0' + digits
  return digits
}

export function resolveStoreWhatsAppPhones(businessData: Record<string, any>): string[] {
  const candidates: string[] = Array.isArray(businessData.whatsappNotificationPhones)
    ? businessData.whatsappNotificationPhones
        .map((p: any) => String(p || '').trim())
        .filter(Boolean)
    : []

  if (candidates.length === 0) {
    const fallback = String(businessData.whatsapp || businessData.phone || '').trim()
    if (fallback) candidates.push(fallback)
  }

  return Array.from(
    new Set(
      candidates
        .map((p) => normalizeEcuadorPhone(p))
        .filter((p) => p.replace(/\D/g, '').length >= 9)
    )
  )
}

export async function getStoreProductMenuSummary(
  businessId: string,
  includeVariants = true
): Promise<StoreProductMenuSummary> {
  const db = ensureAdminDb()
  if (!db) {
    return { availableItems: [], hiddenItems: [], availableCount: 0, hiddenCount: 0 }
  }

  const snap = await db.collection('products').where('businessId', '==', businessId).get()

  const docsSorted = snap.docs
    .map((d) => ({ id: d.id, ...(d.data() || {}) } as Record<string, any>))
    .sort((a, b) => {
      const orderA = typeof a.order === 'number' ? a.order : Number.MAX_SAFE_INTEGER
      const orderB = typeof b.order === 'number' ? b.order : Number.MAX_SAFE_INTEGER
      if (orderA !== orderB) return orderA - orderB
      return String(a.name || '').localeCompare(String(b.name || ''), 'es')
    })

  const availableItems: string[] = []
  const hiddenItems: string[] = []

  for (const p of docsSorted) {
    const name = String(p.name || '').trim()
    if (!name) continue

    const isManuallyHidden =
      p.isAvailable === false ||
      p.isAvailable === 'false' ||
      p.isActive === false ||
      p.hidden === true ||
      (Boolean(p.autoHideByStock) && p.isStockAvailable === false)

    const rawVariants: any[] = Array.isArray(p.variants) ? p.variants : []

    if (isManuallyHidden) {
      hiddenItems.push(name)
      continue
    }

    if (rawVariants.length > 0 && includeVariants) {
      const availVars: string[] = []
      const hiddenVars: string[] = []
      for (const v of rawVariants) {
        const vName = String(v?.name || '').trim()
        if (!vName) continue
        const vHidden =
          v?.isAvailable === false ||
          v?.isAvailable === 'false' ||
          (Boolean(p.autoHideByStock || v?.autoHideByStock) && v?.isStockAvailable === false)
        if (vHidden) hiddenVars.push(vName)
        else availVars.push(vName)
      }

      if (availVars.length === 0 && hiddenVars.length > 0) {
        hiddenItems.push(name)
      } else {
        availableItems.push(name)
        for (const hv of hiddenVars) {
          hiddenItems.push(`${name} (${hv})`)
        }
      }
      continue
    }

    availableItems.push(name)
  }

  return {
    availableItems,
    hiddenItems,
    availableCount: availableItems.length,
    hiddenCount: hiddenItems.length,
  }
}

export function renderOpeningMenuCheckMessage(params: {
  template: string
  storeName: string
  openingTime: string
  summary: StoreProductMenuSummary
  maxItemsPerSection?: number
}): string {
  const maxItems = Math.max(5, Math.min(80, params.maxItemsPerSection || 30))

  const formatList = (items: string[], emptyText: string) => {
    if (items.length === 0) return emptyText
    const shown = items.slice(0, maxItems).map((item) => `• ${item}`)
    if (items.length > maxItems) {
      shown.push(`• ...y ${items.length - maxItems} más`)
    }
    return shown.join('\n')
  }

  const availableList = formatList(params.summary.availableItems, '• Ninguno por ahora')
  const hiddenList = formatList(params.summary.hiddenItems, '• Ninguno oculto')

  return (params.template || DEFAULT_OPENING_MENU_TEMPLATE)
    .replace(/\{\{storeName\}\}/g, params.storeName || 'Tienda')
    .replace(/\{\{openingTime\}\}/g, params.openingTime || 'tu hora de apertura')
    .replace(/\{\{availableCount\}\}/g, String(params.summary.availableCount))
    .replace(/\{\{hiddenCount\}\}/g, String(params.summary.hiddenCount))
    .replace(/\{\{availableList\}\}/g, availableList)
    .replace(/\{\{hiddenList\}\}/g, hiddenList)
}

export async function previewOpeningMenuCheckForBusiness(
  businessId: string,
  overrideConfig?: Partial<OpeningMenuCheckAutoMessageConfig>
): Promise<{
  ok: boolean
  businessName?: string
  openingTime?: string
  phones?: string[]
  summary?: StoreProductMenuSummary
  messageText?: string
  error?: string
}> {
  const db = ensureAdminDb()
  if (!db) return { ok: false, error: 'Firebase Admin no está disponible' }

  const [config, bizSnap] = await Promise.all([
    getStoreAutoMessagesConfig(),
    db.collection('businesses').doc(businessId).get(),
  ])

  if (!bizSnap.exists) {
    return { ok: false, error: 'Tienda no encontrada' }
  }

  const bizData = { id: bizSnap.id, ...(bizSnap.data() || {}) } as Record<string, any>
  const openingCfg = {
    ...config.openingMenuCheck,
    ...(overrideConfig || {}),
  }
  const todaySched = getTodayScheduleForBusiness(bizData.schedule)
  const summary = await getStoreProductMenuSummary(businessId, openingCfg.includeVariants)
  const openingTime = todaySched.open || 'tu hora de apertura'
  const messageText = renderOpeningMenuCheckMessage({
    template: openingCfg.template,
    storeName: String(bizData.name || 'Tienda').trim(),
    openingTime,
    summary,
    maxItemsPerSection: openingCfg.maxItemsPerSection,
  })

  return {
    ok: true,
    businessName: String(bizData.name || 'Tienda').trim(),
    openingTime,
    phones: resolveStoreWhatsAppPhones(bizData),
    summary,
    messageText,
  }
}

export async function sendOpeningMenuCheckToBusiness(params: {
  businessId: string
  trigger: 'auto' | 'manual' | 'test'
  testPhone?: string
  force?: boolean
}): Promise<{
  ok: boolean
  businessId: string
  businessName?: string
  sentTo?: string[]
  skippedReason?: string
  messageText?: string
  error?: string
}> {
  const db = ensureAdminDb()
  if (!db) {
    return { ok: false, businessId: params.businessId, error: 'Firestore Admin no disponible' }
  }

  const { dateKey } = getEcuadorNow()
  const [config, bizSnap] = await Promise.all([
    getStoreAutoMessagesConfig(params.trigger !== 'auto'),
    db.collection('businesses').doc(params.businessId).get(),
  ])

  if (!bizSnap.exists) {
    return { ok: false, businessId: params.businessId, error: 'Tienda no encontrada' }
  }

  const bizData = { id: bizSnap.id, ...(bizSnap.data() || {}) } as Record<string, any>
  const businessName = String(bizData.name || params.businessId).trim()
  const autoLogDocId = `openingMenuCheck_${dateKey}_${params.businessId}`

  if (params.trigger === 'auto' && !params.force) {
    const existingSnap = await db.collection(LOGS_COLLECTION).doc(autoLogDocId).get()
    if (existingSnap.exists && existingSnap.data()?.status === 'sent') {
      return {
        ok: true,
        businessId: params.businessId,
        businessName,
        skippedReason: 'already_sent_today',
      }
    }
  }

  const targetPhones = params.testPhone
    ? [normalizeEcuadorPhone(params.testPhone)].filter((p) => p.replace(/\D/g, '').length >= 9)
    : resolveStoreWhatsAppPhones(bizData)

  if (targetPhones.length === 0) {
    return {
      ok: false,
      businessId: params.businessId,
      businessName,
      skippedReason: 'no_store_phone',
      error: params.testPhone
        ? 'El número de prueba no es válido'
        : `La tienda "${businessName}" no tiene un número de WhatsApp configurado`,
    }
  }

  const openingCfg = config.openingMenuCheck
  const todaySched = getTodayScheduleForBusiness(bizData.schedule)
  const summary = await getStoreProductMenuSummary(params.businessId, openingCfg.includeVariants)
  const openingTime = todaySched.open || 'tu hora de apertura'

  const messageText = renderOpeningMenuCheckMessage({
    template: openingCfg.template,
    storeName: businessName,
    openingTime,
    summary,
    maxItemsPerSection: openingCfg.maxItemsPerSection,
  })

  const { getWhatsAppBaileysManager } = await import('@/lib/whatsapp-baileys-manager')
  const manager = getWhatsAppBaileysManager()
  const sentTo: string[] = []
  let lastError = ''

  for (const targetPhone of targetPhones) {
    const res = await manager.sendOutgoingMessage(
      ADMIN_WHATSAPP_SESSION_ID,
      '',
      targetPhone,
      messageText,
      `admin_opening_check_${params.businessId}_${Date.now()}`,
      null
    )
    if (res.ok) {
      sentTo.push(targetPhone)
      if (params.trigger !== 'test') {
        recordAdminAssistantOutgoingMessage(targetPhone, messageText)
      }
    } else if (res.error) {
      lastError = res.error
    }
  }

  const sentAtMillis = Date.now()
  const logPayload: Omit<StoreAutoMessageLogItem, 'id'> = {
    ruleId: 'openingMenuCheck',
    businessId: params.businessId,
    businessName,
    dateKey,
    trigger: params.trigger,
    status: sentTo.length > 0 ? 'sent' : 'failed',
    phones: sentTo.length > 0 ? sentTo : targetPhones,
    availableCount: summary.availableCount,
    hiddenCount: summary.hiddenCount,
    messagePreview: messageText.slice(0, 600),
    error: sentTo.length > 0 ? null : lastError || 'No se pudo enviar por WhatsApp Admin',
    sentAtMillis,
  }

  try {
    if (params.trigger === 'auto' || (params.trigger === 'manual' && sentTo.length > 0)) {
      await db
        .collection(LOGS_COLLECTION)
        .doc(autoLogDocId)
        .set(
          {
            ...logPayload,
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        )
    } else {
      await db.collection(LOGS_COLLECTION).add({
        ...logPayload,
        createdAt: FieldValue.serverTimestamp(),
      })
    }
  } catch (logErr) {
    console.warn('[StoreAutoMessages] Error guardando log de envío:', logErr)
  }

  if (sentTo.length === 0) {
    return {
      ok: false,
      businessId: params.businessId,
      businessName,
      error: lastError || 'No se pudo enviar el mensaje desde el WhatsApp Admin (¿está conectado?)',
    }
  }

  console.log(
    `[StoreAutoMessages] Mensaje de apertura/menú (${params.trigger}) enviado a ${businessName} (${sentTo.join(', ')})`
  )

  return {
    ok: true,
    businessId: params.businessId,
    businessName,
    sentTo,
    messageText,
  }
}

// ============================================================================
// Despachador periódico (corre en whatsapp-worker/server.ts cada 2 min)
// ============================================================================

let processingOpeningTick = false

export async function runOpeningMenuCheckTick(options?: {
  forceAllToday?: boolean
}): Promise<{
  checked: number
  sent: number
  skipped: number
  failed: number
  details: Array<{ businessId: string; name: string; status: string; reason?: string }>
}> {
  if (processingOpeningTick) {
    return { checked: 0, sent: 0, skipped: 0, failed: 0, details: [] }
  }

  const db = ensureAdminDb()
  if (!db) {
    return { checked: 0, sent: 0, skipped: 0, failed: 0, details: [] }
  }

  processingOpeningTick = true
  const details: Array<{ businessId: string; name: string; status: string; reason?: string }> = []
  let checked = 0
  let sent = 0
  let skipped = 0
  let failed = 0

  try {
    const config = await getStoreAutoMessagesConfig()
    const openingCfg = config.openingMenuCheck

    if (!openingCfg.enabled && !options?.forceAllToday) {
      return { checked: 0, sent: 0, skipped: 0, failed: 0, details: [] }
    }

    const { getWhatsAppBaileysManager } = await import('@/lib/whatsapp-baileys-manager')
    const manager = getWhatsAppBaileysManager()
    const adminState = await manager.getStateAsync(ADMIN_WHATSAPP_SESSION_ID, 0)
    if (adminState.status !== 'connected') {
      return { checked: 0, sent: 0, skipped: 0, failed: 0, details: [] }
    }

    const nowUtc = new Date()
    const { dateKey, currentMinutes } = getEcuadorNow(nowUtc)

    const [bizSnap, todayLogsSnap] = await Promise.all([
      db.collection('businesses').get(),
      db.collection(LOGS_COLLECTION).where('dateKey', '==', dateKey).get(),
    ])

    const sentBusinessIdsToday = new Set<string>()
    for (const d of todayLogsSnap.docs) {
      const data = d.data() || {}
      if (data.ruleId === 'openingMenuCheck' && data.status === 'sent' && data.businessId) {
        sentBusinessIdsToday.add(String(data.businessId))
      }
    }

    for (const docSnap of bizSnap.docs) {
      const bizId = docSnap.id
      if (bizId === 'fuddi_admin' || bizId === ADMIN_WHATSAPP_SESSION_ID) continue

      const bizData = docSnap.data() || {}
      if (bizData.isActive === false || bizData.isHidden === true) continue
      if (openingCfg.onlyFeatured && bizData.isFeatured !== true) continue

      checked++
      const name = String(bizData.name || bizId).trim()

      if (sentBusinessIdsToday.has(bizId)) {
        skipped++
        details.push({ businessId: bizId, name, status: 'skipped', reason: 'Ya enviado hoy' })
        continue
      }

      const todaySched = getTodayScheduleForBusiness(bizData.schedule, nowUtc)
      if (!todaySched.isOpen || todaySched.openMinutes === null) {
        skipped++
        details.push({ businessId: bizId, name, status: 'skipped', reason: 'No abre hoy' })
        continue
      }

      if (
        !options?.forceAllToday &&
        isStoreManuallyClosedForRestOfToday({ id: bizId, ...(bizData as any) }, nowUtc)
      ) {
        skipped++
        details.push({
          businessId: bizId,
          name,
          status: 'skipped',
          reason: 'Cerrada manualmente por hoy',
        })
        continue
      }

      if (!options?.forceAllToday) {
        const targetSendMinute = todaySched.openMinutes - openingCfg.minutesBeforeOpening
        // Ventana válida: desde (apertura - minutesBeforeOpening) hasta (apertura + 30 min)
        if (currentMinutes < targetSendMinute) {
          skipped++
          details.push({
            businessId: bizId,
            name,
            status: 'skipped',
            reason: `Aún no es hora (envío programado ${formatMinutesToHHMM(targetSendMinute)})`,
          })
          continue
        }
        if (currentMinutes > todaySched.openMinutes + 30) {
          skipped++
          details.push({
            businessId: bizId,
            name,
            status: 'skipped',
            reason: `Ventana de apertura ya pasó (${todaySched.open})`,
          })
          continue
        }
      }

      const res = await sendOpeningMenuCheckToBusiness({
        businessId: bizId,
        trigger: options?.forceAllToday ? 'manual' : 'auto',
      })

      if (res.ok && !res.skippedReason) {
        sent++
        details.push({ businessId: bizId, name, status: 'sent' })
      } else if (res.skippedReason) {
        skipped++
        details.push({ businessId: bizId, name, status: 'skipped', reason: res.skippedReason })
      } else {
        failed++
        details.push({
          businessId: bizId,
          name,
          status: 'failed',
          reason: res.error || 'Error enviando',
        })
      }
    }
  } catch (err) {
    console.error('[StoreAutoMessages] Error en tick de apertura/menú:', err)
  } finally {
    processingOpeningTick = false
  }

  return { checked, sent, skipped, failed, details }
}

// ============================================================================
// Datos de estado para el panel /admin
// ============================================================================

export async function getStoreAutoMessagesDashboardData(): Promise<{
  config: StoreAutoMessagesConfig
  todayDateKey: string
  featuredStores: FeaturedStoreOpeningStatus[]
  recentLogs: StoreAutoMessageLogItem[]
}> {
  const db = ensureAdminDb()
  const config = await getStoreAutoMessagesConfig(true)
  const { dateKey } = getEcuadorNow()

  if (!db) {
    return {
      config,
      todayDateKey: dateKey,
      featuredStores: [],
      recentLogs: [],
    }
  }

  const [bizSnap, todayLogsSnap, recentLogsSnap] = await Promise.all([
    db.collection('businesses').get(),
    db.collection(LOGS_COLLECTION).where('dateKey', '==', dateKey).get(),
    db.collection(LOGS_COLLECTION).orderBy('sentAtMillis', 'desc').limit(30).get().catch(async () => {
      return db.collection(LOGS_COLLECTION).limit(30).get()
    }),
  ])

  const todayLogByBiz = new Map<string, StoreAutoMessageLogItem>()
  for (const d of todayLogsSnap.docs) {
    const data = d.data() || {}
    if (data.ruleId !== 'openingMenuCheck' || !data.businessId) continue
    const item: StoreAutoMessageLogItem = {
      id: d.id,
      ruleId: 'openingMenuCheck',
      businessId: String(data.businessId),
      businessName: String(data.businessName || ''),
      dateKey: String(data.dateKey || dateKey),
      trigger: data.trigger === 'manual' || data.trigger === 'test' ? data.trigger : 'auto',
      status: data.status === 'failed' || data.status === 'skipped' ? data.status : 'sent',
      phones: Array.isArray(data.phones) ? data.phones.map(String) : [],
      availableCount: typeof data.availableCount === 'number' ? data.availableCount : undefined,
      hiddenCount: typeof data.hiddenCount === 'number' ? data.hiddenCount : undefined,
      messagePreview: typeof data.messagePreview === 'string' ? data.messagePreview : undefined,
      error: typeof data.error === 'string' ? data.error : null,
      sentAtMillis: Number(data.sentAtMillis || 0),
    }
    const existing = todayLogByBiz.get(item.businessId)
    if (!existing || item.sentAtMillis > existing.sentAtMillis) {
      todayLogByBiz.set(item.businessId, item)
    }
  }

  const candidateDocs = bizSnap.docs.filter((d) => {
    if (d.id === 'fuddi_admin' || d.id === ADMIN_WHATSAPP_SESSION_ID) return false
    const data = d.data() || {}
    if (data.isActive === false) return false
    return config.openingMenuCheck.onlyFeatured ? data.isFeatured === true : true
  })

  const featuredStores: FeaturedStoreOpeningStatus[] = await Promise.all(
    candidateDocs.map(async (docSnap) => {
      const data = docSnap.data() || {}
      const todaySched = getTodayScheduleForBusiness(data.schedule)
      const summary = await getStoreProductMenuSummary(
        docSnap.id,
        config.openingMenuCheck.includeVariants
      )
      const scheduledSendTime =
        todaySched.isOpen && todaySched.openMinutes !== null
          ? formatMinutesToHHMM(
              todaySched.openMinutes - config.openingMenuCheck.minutesBeforeOpening
            )
          : null

      return {
        businessId: docSnap.id,
        name: String(data.name || docSnap.id).trim(),
        username: String(data.username || '').trim(),
        isFeatured: data.isFeatured === true,
        isHidden: data.isHidden === true,
        isActive: data.isActive !== false,
        phones: resolveStoreWhatsAppPhones(data),
        todayIsOpen: todaySched.isOpen,
        openingTime: todaySched.open,
        closingTime: todaySched.close,
        scheduledSendTime,
        availableCount: summary.availableCount,
        hiddenCount: summary.hiddenCount,
        todayLog: todayLogByBiz.get(docSnap.id) || null,
      }
    })
  )

  featuredStores.sort((a, b) => {
    if (a.todayIsOpen !== b.todayIsOpen) return a.todayIsOpen ? -1 : 1
    if (a.openingTime && b.openingTime && a.openingTime !== b.openingTime) {
      return a.openingTime.localeCompare(b.openingTime)
    }
    return a.name.localeCompare(b.name, 'es')
  })

  const recentLogs: StoreAutoMessageLogItem[] = recentLogsSnap.docs
    .map((d) => {
      const data = d.data() || {}
      return {
        id: d.id,
        ruleId: data.ruleId === 'newOrder' ? 'newOrder' : 'openingMenuCheck',
        businessId: String(data.businessId || ''),
        businessName: String(data.businessName || ''),
        dateKey: String(data.dateKey || ''),
        trigger: data.trigger === 'manual' || data.trigger === 'test' ? data.trigger : 'auto',
        status: data.status === 'failed' || data.status === 'skipped' ? data.status : 'sent',
        phones: Array.isArray(data.phones) ? data.phones.map(String) : [],
        availableCount: typeof data.availableCount === 'number' ? data.availableCount : undefined,
        hiddenCount: typeof data.hiddenCount === 'number' ? data.hiddenCount : undefined,
        messagePreview: typeof data.messagePreview === 'string' ? data.messagePreview : undefined,
        error: typeof data.error === 'string' ? data.error : null,
        sentAtMillis: Number(data.sentAtMillis || 0),
      } as StoreAutoMessageLogItem
    })
    .sort((a, b) => b.sentAtMillis - a.sentAtMillis)

  return {
    config,
    todayDateKey: dateKey,
    featuredStores,
    recentLogs,
  }
}

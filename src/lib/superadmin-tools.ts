import { FieldValue, Timestamp } from 'firebase-admin/firestore'
import { ensureAdminDb } from '@/lib/firebase-admin'
import {
  getGlobalAiAgentConfig,
  sanitizeIrisReadPermissions,
  saveGlobalAiAgentConfig,
  validateIrisPermissionCollection,
  type IrisReadPermission,
  type IrisReadPermissionScope,
} from '@/lib/ai-chat-agent'
import {
  cancelScheduledWhatsAppMessage,
  createScheduledWhatsAppMessage,
  formatEcuadorDateTime,
  listPendingScheduledWhatsAppMessages,
  parseEcuadorDateTime,
} from '@/lib/scheduled-whatsapp-messages'
import {
  TimingStatsAccumulator,
  extractOrderStatusTimestamps,
  formatMetricInline,
  formatMinutesLabel,
  parseAnyTimestamp,
} from '@/lib/order-timing-metrics'
import {
  applyAiReportProposals,
  formatDailyReportForWhatsApp,
  generateDailyAiReport,
  getDailyAiReport,
  listConversationInsights,
} from '@/lib/ai-agent-insights'

// ============================================================================
// Herramientas avanzadas del Asistente SUPER-ADMIN por WhatsApp
// - Lectura libre (con lista blanca) de Firestore
// - Escrituras genéricas con confirmación obligatoria (SÍ / NO)
// - Envío de mensajes de WhatsApp
// - Automejora: editar sus propias instrucciones y las reglas base de Iris con historial
// ============================================================================

/** Colecciones raíz que se pueden LEER. Se excluyen las que guardan credenciales o tokens. */
const READABLE_ROOT_COLLECTIONS = new Set([
  'businesses',
  'orders',
  'clients',
  'products',
  'deliveries',
  'ubicaciones',
  'coverageZones',
  'coverageGroups',
  'userCredits',
  'userQRProgress',
  'walletTransactions',
  'referralLinks',
  'settlements',
  'deliverySettlements',
  'expenses',
  'printJobs',
  'ingredientStockMovements',
  'ingredientLibrary',
  'clientNotifications',
  'notifications',
  'visits',
  'restaurant_requests',
  'qrCodes',
  'checkoutProgress',
  'appSettings',
  'whatsAppTemplates',
  'whatsappAutoReplies',
  'telegramTemplates',
  'telegramBroadcasts',
  'scheduledWhatsAppMessages',
  'aiConversationInsights',
  'aiDailyReports',
  'aiStoreCloseAudits',
])

/** Colecciones raíz que se pueden CREAR / EDITAR (siempre con confirmación). */
const WRITABLE_ROOT_COLLECTIONS = new Set([
  'businesses',
  'orders',
  'clients',
  'products',
  'deliveries',
  'ubicaciones',
  'coverageZones',
  'coverageGroups',
  'expenses',
])

/** Subcolecciones permitidas bajo un documento (businesses/{id}/<sub>). */
const READABLE_SUBCOLLECTIONS = new Set(['whatsappPending', 'aiAgentConfig', 'ingredientLibrary'])
const WRITABLE_SUBCOLLECTIONS = new Set(['whatsappPending'])

const FORBIDDEN_SEGMENTS = new Set([
  'whatsappAuth',
  'magic_links',
  'instagramConnection',
  'instagramAccountsIndex',
  'whatsappConnection',
  'googleContactsIntegrations',
  'debug_logs',
])

/** Campos que nunca se pueden escribir (seguridad de cuentas y permisos). */
const FORBIDDEN_WRITE_FIELDS = new Set([
  'ownerId',
  'uid',
  'adminEmails',
  'administrators',
  'email',
  'password',
  'passwordHash',
  'businessId_owner',
])
const FORBIDDEN_FIELD_PATTERN = /(token|secret|password|creds|apikey|api_key|privatekey)/i

/** Campos sensibles que se ocultan al LEER. */
const HIDDEN_READ_FIELD_PATTERN = /(token|secret|password|creds|apikey|api_key|privatekey|accessKey)/i

type PathCheck = { ok: true; segments: string[] } | { ok: false; error: string }

function checkCollectionPath(path: string, mode: 'read' | 'write'): PathCheck {
  const segments = String(path || '')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
  if (segments.length === 0 || segments.length % 2 === 0) {
    return { ok: false, error: `Ruta de colección inválida "${path}" (ej. "orders" o "businesses/ID/whatsappPending")` }
  }
  if (segments.some((s) => FORBIDDEN_SEGMENTS.has(s))) {
    return {
      ok: false,
      error: `La colección "${path}" guarda credenciales/tokens y está bloqueada por seguridad`,
    }
  }
  const root = segments[0]
  const rootSet = mode === 'read' ? READABLE_ROOT_COLLECTIONS : WRITABLE_ROOT_COLLECTIONS
  if (!rootSet.has(root)) {
    return {
      ok: false,
      error:
        mode === 'read'
          ? `No tengo permiso de lectura sobre la colección "${root}"`
          : `No tengo permiso para escribir en "${root}". Solo puedo escribir en: ${Array.from(WRITABLE_ROOT_COLLECTIONS).join(', ')}`,
    }
  }
  if (segments.length >= 3) {
    if (root !== 'businesses' || segments.length > 3) {
      return { ok: false, error: `Subcolección no permitida: "${path}"` }
    }
    const sub = segments[2]
    const subSet = mode === 'read' ? READABLE_SUBCOLLECTIONS : WRITABLE_SUBCOLLECTIONS
    if (!subSet.has(sub)) {
      return { ok: false, error: `Subcolección "${sub}" no permitida para ${mode === 'read' ? 'lectura' : 'escritura'}` }
    }
  }
  return { ok: true, segments }
}

/** Convierte valores especiales del JSON del modelo a tipos de Firestore. */
function reviveValue(value: any): any {
  if (Array.isArray(value)) return value.map(reviveValue)
  if (value && typeof value === 'object') {
    if (typeof value.__date === 'string') {
      const d = new Date(value.__date)
      return Number.isNaN(d.getTime()) ? value.__date : Timestamp.fromDate(d)
    }
    if (value.__serverTimestamp === true) return FieldValue.serverTimestamp()
    if (value.__delete === true) return FieldValue.delete()
    if (typeof value.__increment === 'number') return FieldValue.increment(value.__increment)
    const out: Record<string, any> = {}
    for (const [k, v] of Object.entries(value)) out[k] = reviveValue(v)
    return out
  }
  return value
}

function serializeForModel(value: any, depth = 0): any {
  if (value === null || value === undefined) return value
  if (value instanceof Timestamp) return value.toDate().toISOString()
  if (value instanceof Date) return value.toISOString()
  if (typeof value?.toDate === 'function') {
    try {
      return value.toDate().toISOString()
    } catch {
      return String(value)
    }
  }
  if (depth > 5) return '[…]'
  if (Array.isArray(value)) {
    const arr = value.slice(0, 30).map((v) => serializeForModel(v, depth + 1))
    if (value.length > 30) arr.push(`[+${value.length - 30} más]`)
    return arr
  }
  if (typeof value === 'object') {
    const out: Record<string, any> = {}
    for (const [k, v] of Object.entries(value)) {
      if (HIDDEN_READ_FIELD_PATTERN.test(k)) continue
      if (k === 'chatHistory' && Array.isArray(v)) {
        out[k] = serializeForModel(v.slice(-8), depth + 1)
        continue
      }
      out[k] = serializeForModel(v, depth + 1)
    }
    return out
  }
  if (typeof value === 'string' && value.length > 600) return value.slice(0, 600) + '…'
  return value
}

function pickFields(data: Record<string, any>, fields?: string[]): Record<string, any> {
  if (!Array.isArray(fields) || fields.length === 0) return data
  const out: Record<string, any> = {}
  for (const f of fields.slice(0, 40)) {
    const parts = String(f).split('.')
    let cur: any = data
    for (const p of parts) cur = cur?.[p]
    if (cur !== undefined) out[f] = cur
  }
  return out
}

function checkWriteFields(updates: Record<string, any>): string | null {
  for (const key of Object.keys(updates || {})) {
    const top = key.split('.')[0]
    if (FORBIDDEN_WRITE_FIELDS.has(top) || FORBIDDEN_FIELD_PATTERN.test(key)) {
      return `El campo "${key}" está protegido (permisos/credenciales) y no se puede modificar desde WhatsApp`
    }
  }
  return null
}

// ============================================================================
// Tipos de acciones
// ============================================================================

const VALID_OPS = new Set(['==', '!=', '<', '<=', '>', '>=', 'array-contains', 'in', 'array-contains-any', 'not-in'])

export type SuperAdminReadAction =
  | {
      type: 'query_documents'
      collection: string
      where?: Array<[string, string, any]>
      orderBy?: { field: string; direction?: 'asc' | 'desc' }
      limit?: number
      fields?: string[]
    }
  | { type: 'get_document'; collection: string; docId: string; fields?: string[] }
  | { type: 'count_documents'; collection: string; where?: Array<[string, string, any]> }
  | { type: 'list_capabilities' }
  | { type: 'list_scheduled_messages' }
  | {
      type: 'get_order_timing_stats'
      businessId?: string
      fromDate?: string
      toDate?: string
      includeOrderDetails?: boolean
    }
  | {
      type: 'get_iris_daily_insights'
      dateKey?: string
      businessId?: string
      generateIfMissing?: boolean
    }
  | { type: 'list_iris_read_permissions' }

export type SuperAdminWriteAction =
  | { type: 'update_document'; collection: string; docId: string; updates: Record<string, any> }
  | { type: 'create_document'; collection: string; data: Record<string, any>; docId?: string }
  | { type: 'send_whatsapp_message'; phone: string; text: string; fromBusinessId?: string }
  | {
      type: 'schedule_whatsapp_message'
      target: string
      text: string
      sendAtIso: string
      fromBusinessId?: string
      notifyMe?: boolean
    }
  | { type: 'cancel_scheduled_message'; messageId: string }
  | { type: 'update_assistant_instructions'; mode: 'append' | 'replace'; text: string }
  | { type: 'revert_assistant_instructions' }
  | {
      type: 'update_iris_global_prompt'
      field: 'baseRules' | 'extraGlobalInstructions'
      mode: 'append' | 'replace'
      text: string
    }
  | { type: 'revert_iris_global_prompt'; field: 'baseRules' | 'extraGlobalInstructions' }
  | {
      type: 'apply_iris_proposals'
      dateKey?: string
      proposalIds: string[] | 'all'
      decision: 'approve' | 'reject'
    }
  | {
      type: 'grant_iris_read_permission'
      collection: string
      allowedFields?: string[]
      scope: IrisReadPermissionScope
      description?: string
      maxLimit?: number
      enabled?: boolean
    }
  | {
      type: 'revoke_iris_read_permission'
      collectionOrId: string
    }

export const SUPERADMIN_READ_TYPES = new Set([
  'query_documents',
  'get_document',
  'count_documents',
  'list_capabilities',
  'list_scheduled_messages',
  'get_order_timing_stats',
  'get_iris_daily_insights',
  'list_iris_read_permissions',
])
export const SUPERADMIN_WRITE_TYPES = new Set([
  'update_document',
  'create_document',
  'send_whatsapp_message',
  'schedule_whatsapp_message',
  'cancel_scheduled_message',
  'update_assistant_instructions',
  'revert_assistant_instructions',
  'update_iris_global_prompt',
  'revert_iris_global_prompt',
  'apply_iris_proposals',
  'grant_iris_read_permission',
  'revoke_iris_read_permission',
])

// ============================================================================
// Ejecución de lecturas
// ============================================================================

function applyWhere(
  ref: FirebaseFirestore.Query,
  where?: Array<[string, string, any]>
): FirebaseFirestore.Query | string {
  let q = ref
  for (const clause of (Array.isArray(where) ? where : []).slice(0, 6)) {
    if (!Array.isArray(clause) || clause.length !== 3) return 'Cada filtro where debe ser [campo, operador, valor]'
    const [field, op, val] = clause
    if (!VALID_OPS.has(String(op))) return `Operador no soportado: ${op}`
    q = q.where(String(field), op as FirebaseFirestore.WhereFilterOp, reviveValue(val))
  }
  return q
}

export const CAPABILITIES_TEXT = [
  'PUEDO LEER: ' + Array.from(READABLE_ROOT_COLLECTIONS).join(', ') + ' y businesses/{id}/whatsappPending.',
  'PUEDO ESCRIBIR (con tu confirmación): ' + Array.from(WRITABLE_ROOT_COLLECTIONS).join(', ') + ' y businesses/{id}/whatsappPending.',
  'PUEDO GESTIONAR A IRIS (con tu confirmación): editar reglas globales, aprobar propuestas del resumen diario, y otorgar o revocar permisos dinámicos de lectura a Iris sobre colecciones y campos seguros de Firestore (con aislamiento por tienda o cliente).',
  'PUEDO ANALIZAR IMÁGENES Y CAPTURAS: puedo ver y leer imágenes o capturas de pantalla enviadas por WhatsApp (chats, errores, comprobantes, menús, fotos de productos) como contexto para investigar o responder.',
  'NO PUEDO: borrar documentos de negocio, dar acceso a Iris a credenciales/tokens/finanzas privadas, cambiar dueños/permisos/correos de cuentas, crear usuarios de Firebase Auth, subir imágenes nuevas a Storage por cuenta propia, mover dinero real, ni cambiar el código o desplegar la app.',
].join('\n')

function toEcuadorDateKey(d: Date): string {
  const shifted = new Date(d.getTime() - 5 * 60 * 60 * 1000)
  const y = shifted.getUTCFullYear()
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const day = String(shifted.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function toEcuadorTimeBucket(d: Date): string {
  const shifted = new Date(d.getTime() - 5 * 60 * 60 * 1000)
  const h = shifted.getUTCHours()
  if (h >= 6 && h < 12) return 'Mañana (06:00-11:59)'
  if (h >= 12 && h < 16) return 'Almuerzo (12:00-15:59)'
  if (h >= 16 && h < 19) return 'Tarde (16:00-18:59)'
  if (h >= 19) return 'Noche (19:00-23:59)'
  return 'Madrugada (00:00-05:59)'
}

function toEcuadorShortStamp(d: Date): string {
  const shifted = new Date(d.getTime() - 5 * 60 * 60 * 1000)
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const day = String(shifted.getUTCDate()).padStart(2, '0')
  const hh = String(shifted.getUTCHours()).padStart(2, '0')
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0')
  return `${day}/${m} ${hh}:${mm}`
}

async function executeOrderTimingStats(
  db: FirebaseFirestore.Firestore,
  action: Extract<SuperAdminReadAction, { type: 'get_order_timing_stats' }>
): Promise<string> {
  const now = new Date()
  const defaultTo = toEcuadorDateKey(now)
  const defaultFrom = toEcuadorDateKey(new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000))

  const dateRegex = /^\d{4}-\d{2}-\d{2}$/
  const fromDate = action.fromDate && dateRegex.test(action.fromDate.trim()) ? action.fromDate.trim() : defaultFrom
  const toDate = action.toDate && dateRegex.test(action.toDate.trim()) ? action.toDate.trim() : defaultTo
  const startDate = new Date(`${fromDate}T00:00:00-05:00`)
  const endDate = new Date(`${toDate}T23:59:59.999-05:00`)

  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    return 'ERROR: Formato de fecha inválido. Usa YYYY-MM-DD (ej. "2026-12-01").'
  }
  if (startDate.getTime() > endDate.getTime()) {
    return `ERROR: fromDate (${fromDate}) es posterior a toDate (${toDate}).`
  }

  const businessId = String(action.businessId || '').trim()
  const rangeDays = Math.max(1, Math.round((endDate.getTime() - startDate.getTime()) / (24 * 60 * 60 * 1000)))

  const snap = businessId
    ? await db.collection('orders').where('businessId', '==', businessId).get()
    : await db
        .collection('orders')
        .where('createdAt', '>=', startDate)
        .where('createdAt', '<=', endDate)
        .get()

  // Resolver nombres de tiendas si es consulta global o para titular la tienda filtrada
  const bizNames = new Map<string, string>()
  if (businessId) {
    const bSnap = await db.collection('businesses').doc(businessId).get().catch(() => null)
    if (bSnap?.exists) {
      bizNames.set(businessId, String(bSnap.data()?.name || businessId))
    }
  } else {
    const bSnap = await db.collection('businesses').get().catch(() => null)
    if (bSnap) {
      for (const doc of bSnap.docs) {
        bizNames.set(doc.id, String(doc.data()?.name || doc.id))
      }
    }
  }

  const overall = new TimingStatsAccumulator()
  const byBiz = new Map<string, { name: string; acc: TimingStatsAccumulator }>()
  const bySlot = new Map<string, TimingStatsAccumulator>()
  const byDay = new Map<string, TimingStatsAccumulator>()

  interface OrderSample {
    prepMin: number
    totalMin: number | null
    when: string
    customer: string
    bizName: string
    items: string
    source: string
  }
  const prepSamples: OrderSample[] = []

  for (const docSnap of snap.docs) {
    const d = docSnap.data() || {}
    const status = String(d.status || 'pending').trim().toLowerCase()
    if (status === 'cancelled' || status === 'borrador') continue

    const ts = extractOrderStatusTimestamps(d)
    const refDate =
      (d.timing?.type === 'scheduled' ? parseAnyTimestamp(d.timing?.scheduledDate) : null) ||
      ts.createdAt ||
      ts.pendingAt
    if (!refDate) continue

    const ms = refDate.getTime()
    if (ms < startDate.getTime() || ms > endDate.getTime()) continue

    const durations = overall.add(d)

    const bId = String(d.businessId || '').trim() || 'sin_tienda'
    const bName = String(d.businessName || '').trim() || bizNames.get(bId) || bId
    if (!businessId) {
      let entry = byBiz.get(bId)
      if (!entry) {
        entry = { name: bName, acc: new TimingStatsAccumulator() }
        byBiz.set(bId, entry)
      }
      entry.acc.add(d)
    }

    const slotDate = ts.preparingAt || refDate
    const slot = toEcuadorTimeBucket(slotDate)
    let slotAcc = bySlot.get(slot)
    if (!slotAcc) {
      slotAcc = new TimingStatsAccumulator()
      bySlot.set(slot, slotAcc)
    }
    slotAcc.add(d)

    if (rangeDays <= 14) {
      const dayKey = toEcuadorDateKey(refDate)
      let dayAcc = byDay.get(dayKey)
      if (!dayAcc) {
        dayAcc = new TimingStatsAccumulator()
        byDay.set(dayKey, dayAcc)
      }
      dayAcc.add(d)
    }

    if (action.includeOrderDetails && durations.preparationMin !== null) {
      const itemsArr = Array.isArray(d.items) ? d.items : []
      const itemsStr = itemsArr
        .slice(0, 2)
        .map((it: any) => `${Number(it?.quantity || 1)}x ${String(it?.name || it?.product?.name || 'Item').trim()}`)
        .join(', ')
        .concat(itemsArr.length > 2 ? ` +${itemsArr.length - 2}` : '')
      prepSamples.push({
        prepMin: durations.preparationMin,
        totalMin: durations.totalCycleMin,
        when: toEcuadorShortStamp(ts.preparingAt || refDate),
        customer: String(d.customer?.name || 'Cliente').trim(),
        bizName: bName,
        items: itemsStr,
        source: durations.preparationSource === 'preparing_to_ready' ? 'prep→listo' : 'prep→camino',
      })
    }
  }

  const report = overall.buildReport()
  const scopeLabel = businessId ? `Tienda: ${bizNames.get(businessId) || businessId}` : 'TODAS LAS TIENDAS'
  const out: string[] = [
    `[ANÁLISIS DE TIEMPOS DE PEDIDOS | ${scopeLabel} | ${fromDate} al ${toDate}]`,
    `- Pedidos válidos analizados: ${report.totalOrders}`,
    `- Con datos de preparación válidos: ${report.ordersWithPrepData} (${report.ordersWithExactReadyData} con preparing→ready exacto)`,
    `- Preparación (preparing → ready/on_way): ${formatMetricInline(report.preparation)}${report.preparation ? ` | p90: ${formatMinutesLabel(report.preparation.p90Min)}` : ''}`,
    `- Espera hasta iniciar preparación (inmediatos): ${formatMetricInline(report.waitToPrepare)}`,
    `- Espera de repartidor (ready → on_way): ${formatMetricInline(report.readyToDispatch)}`,
    `- Entrega en ruta (on_way → delivered): ${formatMetricInline(report.deliveryRoute)}`,
    `- Ciclo total puerta a puerta (inmediatos): ${formatMetricInline(report.totalCycle)}`,
  ]

  if (!businessId && byBiz.size > 0) {
    const bizRows = Array.from(byBiz.entries())
      .map(([id, { name, acc }]) => ({ id, name, rep: acc.buildReport() }))
      .filter((r) => r.rep.totalOrders > 0)
      .sort((a, b) => (b.rep.preparation?.count || 0) - (a.rep.preparation?.count || 0) || b.rep.totalOrders - a.rep.totalOrders)
      .slice(0, 20)

    out.push('', 'Desglose por tienda:')
    for (const r of bizRows) {
      const prepStr = r.rep.preparation
        ? `Prep prom ${formatMinutesLabel(r.rep.preparation.avgMin)} (mediana ${formatMinutesLabel(r.rep.preparation.medianMin)}, n=${r.rep.preparation.count})`
        : 'Sin datos de preparación'
      const totalStr = r.rep.totalCycle
        ? ` | Total prom ${formatMinutesLabel(r.rep.totalCycle.avgMin)} (n=${r.rep.totalCycle.count})`
        : ''
      out.push(`- ${r.name} (${r.rep.totalOrders} pedidos): ${prepStr}${totalStr}`)
    }
  }

  const slotOrder = [
    'Mañana (06:00-11:59)',
    'Almuerzo (12:00-15:59)',
    'Tarde (16:00-18:59)',
    'Noche (19:00-23:59)',
    'Madrugada (00:00-05:59)',
  ]
  const slotLines = slotOrder
    .map((slot) => {
      const rep = bySlot.get(slot)?.buildReport()
      if (!rep || !rep.preparation) return null
      return `- ${slot}: Prep prom ${formatMinutesLabel(rep.preparation.avgMin)} (mediana ${formatMinutesLabel(rep.preparation.medianMin)}, n=${rep.preparation.count})`
    })
    .filter((l): l is string => Boolean(l))

  if (slotLines.length > 0) {
    out.push('', 'Por franja horaria:', ...slotLines)
  }

  if (rangeDays <= 14 && byDay.size > 0) {
    const dayLines = Array.from(byDay.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([dayKey, acc]) => {
        const rep = acc.buildReport()
        if (!rep.preparation) return `- ${dayKey}: ${rep.totalOrders} pedidos (sin datos de preparación)`
        return `- ${dayKey}: Prep prom ${formatMinutesLabel(rep.preparation.avgMin)} (n=${rep.preparation.count} de ${rep.totalOrders} pedidos)`
      })
    out.push('', 'Evolución diaria:', ...dayLines)
  }

  if (action.includeOrderDetails && prepSamples.length > 0) {
    const sorted = prepSamples.slice().sort((a, b) => b.prepMin - a.prepMin)
    const slowest = sorted.slice(0, 5)
    const fastest = sorted.slice(-5).reverse()
    out.push('', 'Pedidos más lentos en preparación:')
    for (const s of slowest) {
      out.push(
        `- ${s.when} | ${!businessId ? `${s.bizName} | ` : ''}${s.customer}: ${formatMinutesLabel(s.prepMin)} (${s.source})${s.totalMin !== null ? `, total ${formatMinutesLabel(s.totalMin)}` : ''}${s.items ? ` | ${s.items}` : ''}`
      )
    }
    if (sorted.length > 5) {
      out.push('', 'Pedidos más rápidos en preparación:')
      for (const s of fastest) {
        out.push(
          `- ${s.when} | ${!businessId ? `${s.bizName} | ` : ''}${s.customer}: ${formatMinutesLabel(s.prepMin)} (${s.source})${s.items ? ` | ${s.items}` : ''}`
        )
      }
    }
  }

  return out.join('\n').slice(0, 9000)
}

export async function executeSuperAdminRead(action: SuperAdminReadAction): Promise<string> {
  const db = ensureAdminDb()
  if (!db) return 'ERROR: base de datos no disponible'

  try {
    if (action.type === 'list_capabilities') return CAPABILITIES_TEXT

    if (action.type === 'list_scheduled_messages') {
      const list = await listPendingScheduledWhatsAppMessages(25)
      if (list.length === 0) return 'No hay mensajes programados pendientes.'
      return list
        .map(
          (m, idx) =>
            `${idx + 1}. [SCHED:${m.id}] Para: ${m.recipientName ? `${m.recipientName} (${m.phone})` : m.phone} | Cuándo: ${formatEcuadorDateTime(m.sendAtMillis)} | Desde: ${m.fromBusinessId === '__fuddi_admin__' ? 'WhatsApp Admin' : m.fromBusinessId} | Texto: "${m.text.slice(0, 140)}"`
        )
        .join('\n')
    }

    if (action.type === 'list_iris_read_permissions') {
      const cfg = await getGlobalAiAgentConfig(true)
      const perms = Array.isArray(cfg.readPermissions) ? cfg.readPermissions : []
      if (perms.length === 0) {
        return 'Iris no tiene permisos dinámicos de lectura adicionales configurados todavía (solo usa su contexto base de tienda, catálogo, cliente y chat).'
      }
      return [
        `Permisos dinámicos de lectura de Iris (${perms.length}):`,
        ...perms.map(
          (p, i) =>
            `${i + 1}. [${p.enabled ? 'ACTIVO' : 'INACTIVO'}] ${p.collection} | alcance: ${p.scope} | campos: ${p.allowedFields.length > 0 ? p.allowedFields.join(', ') : '(todos los públicos)'} | máx ${p.maxLimit}${p.description ? ` — ${p.description}` : ''}`
        ),
      ].join('\n')
    }

    if (action.type === 'get_order_timing_stats') {
      return await executeOrderTimingStats(db, action)
    }

    if (action.type === 'get_iris_daily_insights') {
      const targetDate =
        action.dateKey && /^\d{4}-\d{2}-\d{2}$/.test(action.dateKey.trim())
          ? action.dateKey.trim()
          : toEcuadorDateKey(new Date())
      let report = await getDailyAiReport(targetDate)
      if (!report && action.generateIfMissing !== false) {
        const gen = await generateDailyAiReport({
          dateKey: targetDate,
          runPendingEvaluations: true,
          sendWhatsApp: false,
        })
        report = gen.report || null
      }
      const items = await listConversationInsights({
        dateKey: targetDate,
        businessId: action.businessId,
        limit: 30,
      })
      const header = report
        ? formatDailyReportForWhatsApp(report)
        : `(Aún no hay resumen consolidado para ${targetDate})`
      const itemLines = items.slice(0, 15).map((it, idx) => {
        if (it.type === 'completed_order') {
          return `${idx + 1}. [ORDEN COMPLETADA | ${it.storeName}] ${it.customerName} ($${it.orderTotal.toFixed(2)}) | Score ${it.attentionScore}/5 | Rapidez: ${it.speedRating} (${it.avgAgentResponseSeconds ?? '?'}s) | Satisfacción: ${it.satisfactionRating} | Bien: ${it.whatWentWell.join('; ')} | Ayudó a buscar: ${it.searchHelpers.join('; ') || 'N/A'}`
        }
        return `${idx + 1}. [SIN VENTA | ${it.storeName}] ${it.customerName} | Etapa: ${it.dropOffStage} | Motivo: ${it.dropOffReason} | Mejorar: ${it.whatToImprove.join('; ') || 'N/A'} | Info faltante: ${it.missingInformation.join('; ') || 'Ninguna'}`
      })
      return `${header}\n\n[DETALLE DE CONVERSACIONES EVALUADAS (${items.length})]\n${itemLines.join('\n') || '(Sin registros todavía)'}`.slice(
        0,
        9000
      )
    }

    const check = checkCollectionPath((action as any).collection, 'read')
    if (!check.ok) return `ERROR: ${check.error}`
    const colRef = db.collection(check.segments.join('/'))

    if (action.type === 'get_document') {
      const docId = String(action.docId || '').trim()
      if (!docId) return 'ERROR: docId requerido'
      const snap = await colRef.doc(docId).get()
      if (!snap.exists) return `No existe el documento ${action.collection}/${docId}`
      const data = pickFields(snap.data() || {}, action.fields)
      return JSON.stringify({ id: snap.id, ...serializeForModel(data) }).slice(0, 7000)
    }

    if (action.type === 'count_documents') {
      const q = applyWhere(colRef, action.where)
      if (typeof q === 'string') return `ERROR: ${q}`
      const agg = await q.count().get()
      return `Conteo en ${action.collection}: ${agg.data().count}`
    }

    if (action.type === 'query_documents') {
      let q = applyWhere(colRef, action.where)
      if (typeof q === 'string') return `ERROR: ${q}`
      if (action.orderBy?.field) {
        q = q.orderBy(action.orderBy.field, action.orderBy.direction === 'asc' ? 'asc' : 'desc')
      }
      const limit = Math.max(1, Math.min(Number(action.limit) || 15, 40))
      const snap = await q.limit(limit).get()
      const rows = snap.docs.map((d) => ({
        id: d.id,
        ...serializeForModel(pickFields(d.data() || {}, action.fields)),
      }))
      const json = JSON.stringify(rows)
      return `${rows.length} documento(s) en ${action.collection}:\n${
        json.length > 9000 ? json.slice(0, 9000) + '… [recortado: usa "fields" o un "limit" menor]' : json
      }`
    }

    return 'ERROR: tipo de lectura desconocido'
  } catch (err: any) {
    const msg = String(err?.message || err)
    if (msg.includes('index')) {
      return `ERROR: Firestore requiere un índice compuesto para esa combinación de filtros/orden. Prueba con menos filtros o sin orderBy. (${msg.slice(0, 200)})`
    }
    return `ERROR: ${msg.slice(0, 300)}`
  }
}

// ============================================================================
// Descripción legible de escrituras (para pedir confirmación)
// ============================================================================

export function describeWriteAction(action: SuperAdminWriteAction): string {
  switch (action.type) {
    case 'update_document':
      return `✏️ Editar *${action.collection}/${action.docId}*:\n${Object.entries(action.updates || {})
        .map(([k, v]) => `   • ${k} → ${JSON.stringify(v).slice(0, 150)}`)
        .join('\n')}`
    case 'create_document':
      return `➕ Crear documento en *${action.collection}*${action.docId ? ` (id ${action.docId})` : ''}:\n   ${JSON.stringify(
        action.data || {}
      ).slice(0, 500)}`
    case 'send_whatsapp_message':
      return `💬 Enviar WhatsApp a *${action.phone}*${
        action.fromBusinessId ? ` desde la tienda ${action.fromBusinessId}` : ' desde el WhatsApp Admin'
      }:\n   "${String(action.text || '').slice(0, 400)}"`
    case 'schedule_whatsapp_message': {
      const parsed = parseEcuadorDateTime(action.sendAtIso)
      const whenLabel = parsed ? formatEcuadorDateTime(parsed.millis) : action.sendAtIso
      return `⏰ Programar WhatsApp para *${action.target}* el *${whenLabel}*${
        action.fromBusinessId ? ` (desde tienda ${action.fromBusinessId})` : ' (desde WhatsApp Admin)'
      }:\n   "${String(action.text || '').slice(0, 400)}"`
    }
    case 'cancel_scheduled_message':
      return `🗑️ Cancelar mensaje programado *${action.messageId}*`
    case 'update_assistant_instructions':
      return `🧠 ${action.mode === 'replace' ? 'Reemplazar' : 'Agregar a'} mis propias instrucciones:\n   "${String(
        action.text || ''
      ).slice(0, 600)}"`
    case 'revert_assistant_instructions':
      return '↩️ Restaurar mis instrucciones a la versión anterior'
    case 'update_iris_global_prompt':
      return `🌐 ${action.mode === 'replace' ? 'Reemplazar' : 'Agregar a'} ${
        action.field === 'baseRules' ? 'las *reglas base globales* de Iris' : 'las *instrucciones generales* de Iris'
      }:\n   "${String(action.text || '').slice(0, 600)}"`
    case 'revert_iris_global_prompt':
      return `↩️ Restaurar ${action.field === 'baseRules' ? 'las reglas base' : 'las instrucciones generales'} de Iris a la versión anterior`
    case 'apply_iris_proposals': {
      const targetLabel =
        action.proposalIds === 'all'
          ? 'TODAS las propuestas pendientes'
          : action.proposalIds.join(', ')
      return `🚀 ${action.decision === 'reject' ? 'Descartar' : 'Aprobar y aplicar'} propuestas del resumen de Iris (${targetLabel})${action.dateKey ? ` del ${action.dateKey}` : ''}`
    }
    case 'grant_iris_read_permission': {
      const fieldsDesc =
        Array.isArray(action.allowedFields) && action.allowedFields.length > 0
          ? action.allowedFields.join(', ')
          : 'todos los campos públicos (sin datos sensibles)'
      return `🔓 Dar permiso de lectura a Iris sobre *${action.collection}* (alcance: ${action.scope || 'business'} | campos: ${fieldsDesc})${action.description ? `\n   Uso: "${action.description}"` : ''}`
    }
    case 'revoke_iris_read_permission':
      return `🔒 Revocar permiso de lectura de Iris sobre *${action.collectionOrId}*`
    default:
      return `Acción ${(action as any)?.type}`
  }
}

// ============================================================================
// Historial para deshacer (automejora)
// ============================================================================

const HISTORY_DOC = 'aiSelfImprovementHistory'
type HistoryKey = 'assistantInstructions' | 'irisBaseRules' | 'irisExtraGlobalInstructions'

async function pushHistory(key: HistoryKey, previousValue: string): Promise<void> {
  const db = ensureAdminDb()
  if (!db) return
  const ref = db.collection('appSettings').doc(HISTORY_DOC)
  const snap = await ref.get()
  const list: Array<{ value: string; savedAtMillis: number }> = Array.isArray(snap.data()?.[key])
    ? snap.data()![key]
    : []
  list.push({ value: previousValue, savedAtMillis: Date.now() })
  await ref.set({ [key]: list.slice(-20) }, { merge: true })
}

async function popHistory(key: HistoryKey): Promise<string | null> {
  const db = ensureAdminDb()
  if (!db) return null
  const ref = db.collection('appSettings').doc(HISTORY_DOC)
  const snap = await ref.get()
  const list: Array<{ value: string; savedAtMillis: number }> = Array.isArray(snap.data()?.[key])
    ? snap.data()![key]
    : []
  const last = list.pop()
  if (!last) return null
  await ref.set({ [key]: list }, { merge: true })
  return String(last.value ?? '')
}

// ============================================================================
// Ejecución de escrituras (solo tras confirmación)
// ============================================================================

export async function executeSuperAdminWrite(
  action: SuperAdminWriteAction,
  deps: {
    senderPhone?: string
    getAssistantInstructions: () => Promise<string>
    saveAssistantInstructions: (text: string) => Promise<void>
  }
): Promise<{ ok: boolean; summary: string }> {
  const db = ensureAdminDb()
  if (!db) return { ok: false, summary: 'Base de datos no disponible' }

  try {
    if (action.type === 'update_document') {
      const check = checkCollectionPath(action.collection, 'write')
      if (!check.ok) return { ok: false, summary: check.error }
      const docId = String(action.docId || '').trim()
      if (!docId) return { ok: false, summary: 'docId requerido' }
      if (!action.updates || typeof action.updates !== 'object' || Object.keys(action.updates).length === 0) {
        return { ok: false, summary: 'Sin cambios para aplicar' }
      }
      const fieldErr = checkWriteFields(action.updates)
      if (fieldErr) return { ok: false, summary: fieldErr }
      const ref = db.collection(check.segments.join('/')).doc(docId)
      const snap = await ref.get()
      if (!snap.exists) return { ok: false, summary: `No existe ${action.collection}/${docId}` }
      const extraStatusHistory: Record<string, any> = {}
      if (action.collection === 'orders' && typeof action.updates.status === 'string') {
        const st = action.updates.status.trim().toLowerCase()
        const validOrderStatuses = new Set([
          'borrador',
          'pending',
          'confirmed',
          'preparing',
          'ready',
          'on_way',
          'delivered',
          'cancelled',
        ])
        if (validOrderStatuses.has(st)) {
          const histField = `statusHistory.${st}At`
          if (!(histField in action.updates)) {
            extraStatusHistory[histField] = FieldValue.serverTimestamp()
          }
          if (st === 'delivered' && !('deliveredAt' in action.updates)) {
            extraStatusHistory.deliveredAt = FieldValue.serverTimestamp()
          }
        }
      }
      await ref.update({
        ...reviveValue(action.updates),
        ...extraStatusHistory,
        updatedAt: FieldValue.serverTimestamp(),
      })
      return { ok: true, summary: `${action.collection}/${docId} actualizado (${Object.keys(action.updates).join(', ')})` }
    }

    if (action.type === 'create_document') {
      const check = checkCollectionPath(action.collection, 'write')
      if (!check.ok) return { ok: false, summary: check.error }
      if (!action.data || typeof action.data !== 'object') return { ok: false, summary: 'data requerido' }
      const fieldErr = checkWriteFields(action.data)
      if (fieldErr) return { ok: false, summary: fieldErr }
      const col = db.collection(check.segments.join('/'))
      const payload = {
        ...reviveValue(action.data),
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        createdBy: 'whatsapp_superadmin_bot',
      }
      if (action.docId) {
        const ref = col.doc(String(action.docId))
        if ((await ref.get()).exists) return { ok: false, summary: `Ya existe ${action.collection}/${action.docId}` }
        await ref.set(payload)
        return { ok: true, summary: `Creado ${action.collection}/${action.docId}` }
      }
      const ref = await col.add(payload)
      return { ok: true, summary: `Creado ${action.collection}/${ref.id}` }
    }

    if (action.type === 'send_whatsapp_message') {
      const text = String(action.text || '').trim()
      const phone = String(action.phone || '').trim()
      if (!text || phone.replace(/\D/g, '').length < 9) {
        return { ok: false, summary: 'Teléfono o mensaje inválido' }
      }
      const mod = await import('@/lib/whatsapp-baileys-manager')
      const sessionId = String(action.fromBusinessId || '').trim() || mod.ADMIN_WHATSAPP_SESSION_ID
      const res = await mod
        .getWhatsAppBaileysManager()
        .sendOutgoingMessage(sessionId, '', phone, text, `superadmin_${Date.now()}`)
      return res.ok
        ? { ok: true, summary: `Mensaje enviado a ${phone}` }
        : { ok: false, summary: `No se pudo enviar a ${phone}: ${res.error || 'error desconocido'}` }
    }

    if (action.type === 'schedule_whatsapp_message') {
      return await createScheduledWhatsAppMessage({
        target: String(action.target || '').trim(),
        text: String(action.text || '').trim(),
        sendAtIso: String(action.sendAtIso || '').trim(),
        fromBusinessId: action.fromBusinessId,
        createdByPhone: deps.senderPhone,
        notifySenderOnSent: Boolean(action.notifyMe),
      })
    }

    if (action.type === 'cancel_scheduled_message') {
      return await cancelScheduledWhatsAppMessage(String(action.messageId || '').trim())
    }

    if (action.type === 'update_assistant_instructions') {
      const text = String(action.text || '').trim()
      if (!text) return { ok: false, summary: 'Texto vacío' }
      const current = await deps.getAssistantInstructions()
      const next = action.mode === 'replace' ? text : [current, text].filter(Boolean).join('\n')
      if (next.length > 3000) {
        return { ok: false, summary: `Mis instrucciones quedarían en ${next.length} caracteres (máx. 3000). Pídeme resumirlas o reemplazarlas.` }
      }
      await pushHistory('assistantInstructions', current)
      await deps.saveAssistantInstructions(next)
      return { ok: true, summary: 'Mis instrucciones fueron actualizadas (puedes pedirme deshacerlo)' }
    }

    if (action.type === 'revert_assistant_instructions') {
      const prev = await popHistory('assistantInstructions')
      if (prev === null) return { ok: false, summary: 'No hay versiones anteriores de mis instrucciones' }
      await deps.saveAssistantInstructions(prev)
      return { ok: true, summary: 'Mis instrucciones volvieron a la versión anterior' }
    }

    if (action.type === 'update_iris_global_prompt' || action.type === 'revert_iris_global_prompt') {
      const field = action.field === 'extraGlobalInstructions' ? 'extraGlobalInstructions' : 'baseRules'
      const histKey: HistoryKey = field === 'baseRules' ? 'irisBaseRules' : 'irisExtraGlobalInstructions'
      const maxLen = field === 'baseRules' ? 6000 : 4000
      const cfg = await getGlobalAiAgentConfig(true)
      const current = String(cfg[field] || '')

      if (action.type === 'revert_iris_global_prompt') {
        const prev = await popHistory(histKey)
        if (prev === null) return { ok: false, summary: 'No hay versiones anteriores guardadas' }
        await saveGlobalAiAgentConfig({ [field]: prev })
        return { ok: true, summary: `Se restauró la versión anterior de ${field} de Iris` }
      }

      const text = String(action.text || '').trim()
      if (!text) return { ok: false, summary: 'Texto vacío' }
      const next = action.mode === 'replace' ? text : [current, text].filter(Boolean).join('\n')
      if (next.length > maxLen) {
        return { ok: false, summary: `Quedaría en ${next.length} caracteres (máx. ${maxLen}).` }
      }
      await pushHistory(histKey, current)
      await saveGlobalAiAgentConfig({ [field]: next })
      return { ok: true, summary: `${field === 'baseRules' ? 'Reglas base' : 'Instrucciones generales'} de Iris actualizadas para todas las tiendas` }
    }

    if (action.type === 'apply_iris_proposals') {
      const res = await applyAiReportProposals({
        dateKey: action.dateKey,
        proposalIds: action.proposalIds,
        action: action.decision === 'reject' ? 'reject' : 'approve',
        actorLabel: 'Super-Admin WhatsApp',
        actorPhone: deps.senderPhone,
      })
      if (!res.ok && res.applied.length === 0) {
        return { ok: false, summary: res.error || 'No se pudieron aplicar las propuestas' }
      }
      return {
        ok: true,
        summary: res.applied.map((a) => a.summary).join(' | '),
      }
    }

    if (action.type === 'grant_iris_read_permission') {
      const colCheck = validateIrisPermissionCollection(String(action.collection || ''))
      if (!colCheck.ok) {
        return { ok: false, summary: 'error' in colCheck ? colCheck.error : 'Colección no permitida' }
      }
      const cfg = await getGlobalAiAgentConfig(true)
      const currentPerms = Array.isArray(cfg.readPermissions) ? [...cfg.readPermissions] : []
      const nowMs = Date.now()
      const idx = currentPerms.findIndex(
        (p) => p.collection.toLowerCase() === colCheck.normalized.toLowerCase()
      )
      const candidate: IrisReadPermission = {
        id: idx >= 0 ? currentPerms[idx].id : `perm_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
        collection: colCheck.normalized,
        allowedFields: Array.isArray(action.allowedFields) ? action.allowedFields : [],
        scope: action.scope || 'business',
        description: String(action.description || '').trim(),
        maxLimit: Number(action.maxLimit) || 10,
        enabled: action.enabled !== false,
        createdAtMillis: idx >= 0 ? currentPerms[idx].createdAtMillis : nowMs,
        updatedAtMillis: nowMs,
      }
      const nextRaw =
        idx >= 0
          ? currentPerms.map((p, i) => (i === idx ? candidate : p))
          : [...currentPerms, candidate]
      const sanitized = sanitizeIrisReadPermissions(nextRaw, 25)
      const saved = await saveGlobalAiAgentConfig({ readPermissions: sanitized })
      const finalPerm = saved.readPermissions.find(
        (p) => p.collection.toLowerCase() === colCheck.normalized.toLowerCase()
      )
      return {
        ok: true,
        summary: `Permiso de lectura para Iris ${idx >= 0 ? 'actualizado' : 'otorgado'} en "${finalPerm?.collection || colCheck.normalized}" (alcance: ${finalPerm?.scope || candidate.scope}, campos: ${finalPerm && finalPerm.allowedFields.length > 0 ? finalPerm.allowedFields.join(', ') : 'públicos'})`,
      }
    }

    if (action.type === 'revoke_iris_read_permission') {
      const needle = String(action.collectionOrId || '').trim().toLowerCase()
      if (!needle) return { ok: false, summary: 'Indica la colección o ID del permiso a revocar' }
      const cfg = await getGlobalAiAgentConfig(true)
      const currentPerms = Array.isArray(cfg.readPermissions) ? [...cfg.readPermissions] : []
      const nextPerms = currentPerms.filter(
        (p) => p.id.toLowerCase() !== needle && p.collection.toLowerCase() !== needle
      )
      if (nextPerms.length === currentPerms.length) {
        return { ok: false, summary: `No encontré un permiso de Iris para "${action.collectionOrId}"` }
      }
      await saveGlobalAiAgentConfig({ readPermissions: nextPerms })
      return {
        ok: true,
        summary: `Permiso de lectura de Iris revocado para "${action.collectionOrId}"`,
      }
    }

    return { ok: false, summary: `Acción no soportada: ${(action as any)?.type}` }
  } catch (err: any) {
    return { ok: false, summary: String(err?.message || err).slice(0, 300) }
  }
}

// ============================================================================
// Confirmaciones pendientes (por teléfono del super-admin)
// ============================================================================

interface PendingConfirmation {
  actions: SuperAdminWriteAction[]
  createdAt: number
}

const pendingByPhone = new Map<string, PendingConfirmation>()
const PENDING_TTL_MS = 15 * 60 * 1000

export function setPendingConfirmation(phoneKey: string, actions: SuperAdminWriteAction[]): void {
  pendingByPhone.set(phoneKey, { actions, createdAt: Date.now() })
}

export function takePendingConfirmation(phoneKey: string): PendingConfirmation | null {
  const p = pendingByPhone.get(phoneKey)
  pendingByPhone.delete(phoneKey)
  if (!p || Date.now() - p.createdAt > PENDING_TTL_MS) return null
  return p
}

export function hasPendingConfirmation(phoneKey: string): boolean {
  const p = pendingByPhone.get(phoneKey)
  return Boolean(p && Date.now() - p.createdAt <= PENDING_TTL_MS)
}

export function isAffirmative(text: string): boolean {
  return /^\s*(s[ií]+|sip|dale|ok(ay)?|confirm[oa]r?|hazlo|procede|adelante|yes|de una|listo)\b/i.test(text)
}

export function isNegative(text: string): boolean {
  return /^\s*(no+|cancela(r)?|olv[ií]dalo|mejor no|detente|para)\b/i.test(text)
}

// ============================================================================
// Bloque de prompt para el super-admin
// ============================================================================

export function buildSuperAdminToolsPrompt(startIndex: number): string {
  let n = startIndex
  const lines = [
    '',
    'HERRAMIENTAS AVANZADAS DE SUPER-ADMIN (acceso a casi toda la base de datos de Fuddi):',
    `${n++}. Consultar documentos (lectura libre). Los resultados te llegan en un mensaje [RESULTADO_HERRAMIENTAS] y luego respondes al usuario:`,
    '   {"type":"query_documents","collection":"orders","where":[["businessId","==","ID"],["status","==","delivered"]],"orderBy":{"field":"createdAt","direction":"desc"},"limit":15,"fields":["status","total","customer.name"]}',
    '   Fechas: usa {"__date":"2026-12-01T00:00:00-05:00"} como valor. Subcolecciones: "businesses/ID/whatsappPending".',
    `${n++}. Leer un documento: {"type":"get_document","collection":"products","docId":"ID","fields":["name","price"]}`,
    `${n++}. Contar: {"type":"count_documents","collection":"clients","where":[["celular","==","0999999999"]]}`,
    `${n++}. Ver qué puedes y qué no puedes hacer: {"type":"list_capabilities"}`,
    `${n++}. Editar cualquier campo de un documento: {"type":"update_document","collection":"products","docId":"ID","updates":{"price":4.5,"description":"..."}}`,
    '   Usa notación de puntos para campos anidados ("schedule.monday.open"). Valores especiales: {"__delete":true}, {"__increment":1}, {"__serverTimestamp":true}.',
    `${n++}. Crear documento (productos, pedidos manuales, repartidores, clientes, zonas, gastos): {"type":"create_document","collection":"products","data":{...}}`,
    '   ANTES de crear o editar estructuras complejas (productos con variantes, pedidos, horarios, zonas de envío) consulta primero un documento existente del mismo tipo con get_document/query_documents para copiar EXACTAMENTE su estructura y nombres de campos.',
    `${n++}. Enviar WhatsApp AHORA: {"type":"send_whatsapp_message","phone":"0991234567","text":"...","fromBusinessId":"ID_TIENDA (opcional; si se omite sale del WhatsApp Admin)"}`,
    `${n++}. Programar envío de WhatsApp para una fecha/hora futura (hora Ecuador -05:00): {"type":"schedule_whatsapp_message","target":"0991234567 o nombre de tienda/cliente","text":"...","sendAtIso":"2026-12-05T09:00:00-05:00","fromBusinessId":"opcional","notifyMe":false}`,
    '   Usa la fecha y hora actual de Ecuador indicada arriba para calcular el sendAtIso exacto. Si el usuario dice "avísame cuando salga", pon "notifyMe":true.',
    `${n++}. Analizar tiempos reales de preparación, espera y entrega (lectura inmediata con cálculos exactos desde statusHistory):`,
    '   {"type":"get_order_timing_stats","businessId":"ID_TIENDA (opcional; omítelo para comparar todas las tiendas)","fromDate":"YYYY-MM-DD (opcional, default últimos 30 días)","toDate":"YYYY-MM-DD (opcional, default hoy)","includeOrderDetails":true}',
    '   Úsala siempre que pregunten por tiempo promedio/mediana de preparación, comparativa entre tiendas, evolución diaria, franjas horarias o pedidos más lentos/rápidos.',
    `${n++}. Ver mensajes programados pendientes (lectura inmediata): {"type":"list_scheduled_messages"}`,
    `${n++}. Cancelar un mensaje programado (usa el ID de [SCHED:ID]): {"type":"cancel_scheduled_message","messageId":"ID"}`,
    `${n++}. AUTOMEJORA — editar tus propias instrucciones: {"type":"update_assistant_instructions","mode":"append","text":"..."} (mode "replace" para reescribirlas). Deshacer: {"type":"revert_assistant_instructions"}`,
    `${n++}. Editar el prompt global de Iris (todas las tiendas): {"type":"update_iris_global_prompt","field":"baseRules|extraGlobalInstructions","mode":"append|replace","text":"..."}. Deshacer: {"type":"revert_iris_global_prompt","field":"baseRules"}`,
    `${n++}. Consultar o generar el Resumen Diario de Aprendizaje de Iris (órdenes completadas: qué salió bien, rapidez, satisfacción; conversaciones sin venta: qué mejorar, qué info faltó; estrategias y propuestas P1..Pn): {"type":"get_iris_daily_insights","dateKey":"YYYY-MM-DD (opcional, default hoy)","businessId":"opcional","generateIfMissing":true}`,
    `${n++}. Aprobar o descartar propuestas del Resumen Diario de Iris (reglas aprendidas y avisos automatizados a tiendas): {"type":"apply_iris_proposals","dateKey":"YYYY-MM-DD (opcional)","proposalIds":["P1","P2"] o "all","decision":"approve|reject"}`,
    `${n++}. Ver qué permisos dinámicos de lectura de Firestore tiene Iris actualmente (lectura inmediata): {"type":"list_iris_read_permissions"}`,
    `${n++}. Dar o actualizar permiso de lectura a Iris sobre una colección/subcolección y campos específicos (siempre con aislamiento seguro): {"type":"grant_iris_read_permission","collection":"qrCodes o userCredits o businesses/{businessId}/ingredientLibrary","allowedFields":["campo1","campo2"],"scope":"business|client|public_global","description":"Cuándo y para qué usarla","maxLimit":10}`,
    '   Alcances: "business" (filtra solo datos de la tienda actual), "client" (filtra solo datos del cliente actual que escribe), "public_global" (colecciones globales no sensibles). Colecciones de credenciales, tokens, gastos o liquidaciones están bloqueadas por seguridad.',
    `${n++}. Revocar permiso de lectura de Iris: {"type":"revoke_iris_read_permission","collectionOrId":"nombre de colección o ID"}`,
    '',
    'REGLAS DE LAS HERRAMIENTAS AVANZADAS:',
    '- Las lecturas se ejecutan al instante. Si necesitas datos que no están en el contexto, CONSULTA primero (emite solo las acciones de lectura, sin texto de respuesta final) y responde cuando recibas [RESULTADO_HERRAMIENTAS]. Nunca inventes datos.',
    '- TODAS las escrituras avanzadas (editar/crear documentos, enviar WhatsApp, automejora) NO se ejecutan de inmediato: el sistema le mostrará al super-admin un resumen y esperará su "SÍ". Por eso, en tu texto di "Te dejo listo el cambio para confirmar", NUNCA "ya lo hice".',
    '- Si una herramienta devuelve ERROR o algo no está permitido, EXPLICA el porqué con claridad (permiso bloqueado por seguridad, falta un índice de Firestore, no existe el documento, no está programado, etc.) y qué alternativa hay.',
    '- AUTOMEJORA: si el super-admin te corrige o detectas que respondiste mal, propón una mejora concreta a tus instrucciones (o a las reglas de Iris) con la acción correspondiente; quedará pendiente de su confirmación.',
    '',
    'LÍMITES REALES DEL SISTEMA (explícalos si te piden algo fuera de esto):',
    CAPABILITIES_TEXT,
  ]
  return lines.join('\n')
}

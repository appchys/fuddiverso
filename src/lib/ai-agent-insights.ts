import { FieldValue, Timestamp } from 'firebase-admin/firestore'
import { ensureAdminDb } from '@/lib/firebase-admin'
import {
  getGlobalAiAgentConfig,
  runTextCompletionWithProviders,
  type AiProviderId,
} from '@/lib/ai-chat-agent'
import {
  getEcuadorDateKey,
  getEcuadorTimeLabel,
  type AiAgentLogEntry,
} from '@/lib/ai-agent-logs'
import {
  addGlobalLearnedRule,
  addStoreLearnedRule,
  normalizeTrainerPhoneDigits,
  removeGlobalLearnedRule,
  removeStoreLearnedRule,
  trainerPhoneMatchKey,
} from '@/lib/ai-agent-trainer'
import {
  createScheduledWhatsAppMessage,
  formatEcuadorDateTime,
} from '@/lib/scheduled-whatsapp-messages'
import {
  VISIT_SOURCES,
  VISIT_SOURCE_ORDER,
  normalizeVisitSource,
  type VisitSource,
} from '@/lib/visit-source'

// ============================================================================
// Tipos y modelos del Sistema de Evaluación y Aprendizaje Continuo de Iris
// ============================================================================

export type InsightSpeedRating = 'fast' | 'normal' | 'slow'
export type InsightSatisfactionRating = 'high' | 'medium' | 'low'

export type UnsoldDropOffStage =
  | 'greeting_or_browse'
  | 'product_inquiry'
  | 'price_or_stock'
  | 'delivery_or_coverage'
  | 'payment_or_confirmation'
  | 'store_closed'
  | 'agent_confusion'
  | 'other'

export type MissingInfoOwner = 'store' | 'global_agent' | 'none'

export interface AiInsightsConfig {
  enabled: boolean
  evaluateOnOrderDelivered: boolean
  evaluateUnsoldAfterClose: boolean
  closeGraceMinutes: number
  dailySummaryTime: string // HH:mm en America/Guayaquil (ej. "21:00")
  sendDailyWhatsAppSummary: boolean
  sendCriticalAlertsImmediately: boolean
  storeOutreachDefaultTime: string // HH:mm en America/Guayaquil (ej. "09:30")
  recipientPhones: string[]
  provider: AiProviderId
  updatedAtMillis?: number
}

export const DEFAULT_AI_INSIGHTS_CONFIG: AiInsightsConfig = {
  enabled: true,
  evaluateOnOrderDelivered: true,
  evaluateUnsoldAfterClose: true,
  closeGraceMinutes: 30,
  dailySummaryTime: '21:00',
  sendDailyWhatsAppSummary: true,
  sendCriticalAlertsImmediately: true,
  storeOutreachDefaultTime: '09:30',
  recipientPhones: [],
  provider: 'auto',
}

export interface AppliedCardImprovement {
  id: string
  originalText: string
  learnedRuleText: string
  ruleId: string
  scope: 'store' | 'global'
  isCustom?: boolean
  appliedAtMillis: number
}

export interface CompletedOrderInsight {
  id: string
  type: 'completed_order'
  dateKey: string
  createdAtMillis: number
  businessId: string
  storeName: string
  orderId: string
  orderTotal: number
  orderItemsSummary: string
  conversationId: string
  channel: 'whatsapp' | 'instagram'
  customerName: string
  customerPhone?: string
  chatLabels?: string[]
  // Métricas objetivas de rapidez y fluidez
  orderCreatedByAi: boolean
  humanInterventionRequired: boolean
  customerMessageCount: number
  agentMessageCount: number
  aiMessageCount: number
  avgAgentResponseSeconds: number | null
  maxAgentResponseSeconds: number | null
  timeToOrderMinutes: number | null
  totalDeliveryMinutes: number | null
  // Evaluación cualitativa con IA
  whatWentWell: string[]
  searchHelpers: string[]
  speedRating: InsightSpeedRating
  speedNotes: string
  satisfactionRating: InsightSatisfactionRating
  satisfactionNotes: string
  attentionScore: number // 1 a 5
  frictionPoints: string[]
  appliedImprovements?: AppliedCardImprovement[]
  criticalError: boolean
  criticalErrorDetail?: string
  suggestedFixRule?: string
  suggestedFixScope?: 'global' | 'store'
  provider?: string
  model?: string
}

export interface UnsoldConversationInsight {
  id: string
  type: 'unsold_conversation'
  dateKey: string
  createdAtMillis: number
  businessId: string
  storeName: string
  conversationId: string
  channel: 'whatsapp' | 'instagram'
  customerName: string
  customerPhone?: string
  chatLabels?: string[]
  hadCancelledOrder: boolean
  customerMessageCount: number
  agentMessageCount: number
  aiMessageCount: number
  avgAgentResponseSeconds: number | null
  // Análisis de no-venta con IA
  customerIntentSummary: string
  dropOffStage: UnsoldDropOffStage
  dropOffReason: string
  whatToImprove: string[]
  appliedImprovements?: AppliedCardImprovement[]
  missingInformation: string[]
  missingInfoOwner: MissingInfoOwner
  suggestedStoreMessage?: string
  agentMistake: boolean
  agentMistakeDetail?: string
  criticalError: boolean
  suggestedRule?: string
  suggestedRuleScope?: 'global' | 'store'
  provider?: string
  model?: string
}

export type AiConversationInsight = CompletedOrderInsight | UnsoldConversationInsight

export type AiProposalType = 'global_rule' | 'store_rule' | 'store_message'
export type AiProposalStatus = 'pending' | 'approved' | 'rejected'

export interface AiImprovementProposal {
  id: string // ej. "P1", "P2"...
  type: AiProposalType
  status: AiProposalStatus
  title: string
  rationale: string
  businessId?: string
  storeName?: string
  ruleText?: string
  messageText?: string
  targetPhone?: string
  appliedAtMillis?: number
  appliedBy?: string
  appliedSummary?: string
  createdRuleId?: string
  scheduledMessageId?: string
}

export interface StoreDailyInsightBreakdown {
  businessId: string
  storeName: string
  completedOrders: number
  unsoldConversations: number
  avgScore: number | null
  missingInfoItems: string[]
}

export interface AiDailyInsightsMetrics {
  completedOrdersAnalyzed: number
  unsoldConversationsAnalyzed: number
  totalEvaluatedConversations: number
  conversionRatePercent: number
  ordersCreatedDirectlyByAi: number
  humanInterventionOrders: number
  avgAttentionScore: number | null
  avgAgentResponseSeconds: number | null
  avgTimeToOrderMinutes: number | null
  satisfactionBreakdown: {
    high: number
    medium: number
    low: number
  }
  speedBreakdown: {
    fast: number
    normal: number
    slow: number
  }
  dropOffByStage: Record<string, number>
  agentMistakesCount: number
  criticalErrorsCount: number
  totalAiLogsToday: number
  byStore: StoreDailyInsightBreakdown[]
}

export interface StoreDailyVisitsItem {
  businessId: string
  storeName: string
  totalVisits: number
  sources: Partial<Record<VisitSource, number>>
}

export interface AiDailyVisitsReport {
  totalVisits: number
  trackedVisits: number
  bySource: Partial<Record<VisitSource, number>>
  byStore: StoreDailyVisitsItem[]
}

export interface AiDailyReport {
  dateKey: string
  generatedAtMillis: number
  updatedAtMillis: number
  metrics: AiDailyInsightsMetrics
  visitsReport?: AiDailyVisitsReport
  executiveSummary: string
  topWins: string[]
  topImprovements: string[]
  missingInfoHighlights: string[]
  strategies: string[]
  proposals: AiImprovementProposal[]
  whatsappSummarySentAtMillis?: number | null
  whatsappRecipients?: string[]
  provider?: string
  model?: string
}

// ============================================================================
// Colecciones y constantes
// ============================================================================

const INSIGHTS_CONFIG_DOC = 'aiAgentInsights'
const INSIGHTS_COLLECTION = 'aiConversationInsights'
const DAILY_REPORTS_COLLECTION = 'aiDailyReports'
const STORE_CLOSE_AUDITS_COLLECTION = 'aiStoreCloseAudits'
const DEFAULT_SUPERADMIN_PHONE = '0990815097'
const ADMIN_SESSION_ID = '__fuddi_admin__'

let cachedInsightsConfig: { config: AiInsightsConfig; fetchedAt: number } | null = null
const CONFIG_CACHE_TTL_MS = 60_000

// ============================================================================
// Utilidades de fechas, teléfonos y sanitización
// ============================================================================

function cleanStr(val: unknown, maxLen: number): string {
  return String(val ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLen)
}

function cleanMultiline(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen)
}

function cleanStringArray(raw: unknown, maxItems = 6, maxLen = 260): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    const s = cleanStr(item, maxLen)
    if (s) out.push(s)
    if (out.length >= maxItems) break
  }
  return out
}

const NON_CUSTOMER_CHAT_LABELS = new Set([
  'delivery',
  'repartidor',
  'motorizado',
  'proveedor',
  'proveedores',
  'personal',
])

function extractChatLabels(convData?: Record<string, any> | null, logs?: AiAgentLogEntry[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const addRaw = (raw: unknown) => {
    const s = cleanStr(raw, 40)
    if (!s) return
    const k = s.toLowerCase()
    if (seen.has(k)) return
    seen.add(k)
    out.push(s)
  }
  if (Array.isArray(convData?.labels)) {
    convData!.labels.forEach(addRaw)
  }
  if (Array.isArray(logs)) {
    for (const l of logs) {
      if (Array.isArray(l.contextSnapshot?.chatLabels)) {
        l.contextSnapshot.chatLabels.forEach(addRaw)
      }
    }
  }
  return out.slice(0, 10)
}

function parseHHMM(raw: unknown, fallback: string): string {
  const s = String(raw || '').trim()
  const m = s.match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return fallback
  const hh = Number(m[1])
  const mm = Number(m[2])
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return fallback
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map((n) => parseInt(n, 10))
  if (Number.isNaN(h) || Number.isNaN(m)) return 21 * 60
  return h * 60 + m
}

function getEcuadorClockParts(now: Date = new Date()): {
  dateKey: string
  hour: number
  minute: number
  minutesOfDay: number
  dayOfWeek: number
} {
  const dateKey = getEcuadorDateKey(now)
  const timeLabel = getEcuadorTimeLabel(now)
  const [hourStr, minStr] = timeLabel.split(':')
  const hour = parseInt(hourStr || '0', 10) || 0
  const minute = parseInt(minStr || '0', 10) || 0
  const ecDate = new Date(now.toLocaleString('en-US', { timeZone: 'America/Guayaquil' }))
  return {
    dateKey,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
    dayOfWeek: ecDate.getDay(),
  }
}

function toMillis(val: any): number | null {
  if (!val) return null
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val > 1e12 ? val : val * 1000
  }
  if (val instanceof Timestamp) return val.toMillis()
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.getTime()
  if (typeof val?.toMillis === 'function') {
    try {
      return val.toMillis()
    } catch {
      return null
    }
  }
  if (typeof val?.seconds === 'number') return val.seconds * 1000
  if (typeof val?._seconds === 'number') return val._seconds * 1000
  if (typeof val === 'string') {
    const d = new Date(val)
    return Number.isNaN(d.getTime()) ? null : d.getTime()
  }
  return null
}

function safeDocIdPart(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 90)
}

function getEcuadorDayBoundsMillis(dateKey: string): { startMs: number; endMs: number } {
  const [y, m, d] = dateKey.split('-').map((n) => parseInt(n, 10))
  if (!y || !m || !d) {
    const now = Date.now()
    return { startMs: now - 24 * 3600 * 1000, endMs: now }
  }
  // Ecuador es UTC-5 fijo todo el año
  const startMs = Date.UTC(y, m - 1, d, 5, 0, 0, 0)
  const endMs = Date.UTC(y, m - 1, d + 1, 4, 59, 59, 999)
  return { startMs, endMs }
}

function extractJsonObject(rawText: string): Record<string, any> | null {
  if (!rawText) return null
  const cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim()
  try {
    const direct = JSON.parse(cleaned)
    if (direct && typeof direct === 'object') return direct
  } catch {
    // intentar extraer bloque {...}
  }
  const match = cleaned.match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    const parsed = JSON.parse(match[0])
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

// ============================================================================
// Configuración de Insights
// ============================================================================

const VALID_PROVIDERS: AiProviderId[] = [
  'auto',
  'gemini',
  'groq',
  'mistral',
  'openrouter',
  'moonshot',
]

export function sanitizeAiInsightsConfig(raw?: Record<string, any> | null): AiInsightsConfig {
  const data = raw || {}
  const graceRaw = Number(data.closeGraceMinutes)
  const closeGraceMinutes = Number.isFinite(graceRaw)
    ? Math.max(5, Math.min(180, Math.round(graceRaw)))
    : DEFAULT_AI_INSIGHTS_CONFIG.closeGraceMinutes

  const phones: string[] = []
  const seenKeys = new Set<string>()
  if (Array.isArray(data.recipientPhones)) {
    for (const p of data.recipientPhones) {
      const norm = normalizeTrainerPhoneDigits(String(p || ''))
      const key = trainerPhoneMatchKey(norm)
      if (key.length >= 9 && !seenKeys.has(key)) {
        seenKeys.add(key)
        phones.push(norm)
      }
      if (phones.length >= 10) break
    }
  }

  const provider = VALID_PROVIDERS.includes(data.provider)
    ? (data.provider as AiProviderId)
    : DEFAULT_AI_INSIGHTS_CONFIG.provider

  return {
    enabled: data.enabled !== false,
    evaluateOnOrderDelivered: data.evaluateOnOrderDelivered !== false,
    evaluateUnsoldAfterClose: data.evaluateUnsoldAfterClose !== false,
    closeGraceMinutes,
    dailySummaryTime: parseHHMM(
      data.dailySummaryTime,
      DEFAULT_AI_INSIGHTS_CONFIG.dailySummaryTime
    ),
    sendDailyWhatsAppSummary: data.sendDailyWhatsAppSummary !== false,
    sendCriticalAlertsImmediately: data.sendCriticalAlertsImmediately !== false,
    storeOutreachDefaultTime: parseHHMM(
      data.storeOutreachDefaultTime,
      DEFAULT_AI_INSIGHTS_CONFIG.storeOutreachDefaultTime
    ),
    recipientPhones: phones,
    provider,
    updatedAtMillis: typeof data.updatedAtMillis === 'number' ? data.updatedAtMillis : undefined,
  }
}

export async function getAiInsightsConfig(bypassCache = false): Promise<AiInsightsConfig> {
  if (
    !bypassCache &&
    cachedInsightsConfig &&
    Date.now() - cachedInsightsConfig.fetchedAt < CONFIG_CACHE_TTL_MS
  ) {
    return cachedInsightsConfig.config
  }

  const db = ensureAdminDb()
  if (!db) return { ...DEFAULT_AI_INSIGHTS_CONFIG }

  try {
    const snap = await db.collection('appSettings').doc(INSIGHTS_CONFIG_DOC).get()
    const config = snap.exists
      ? sanitizeAiInsightsConfig(snap.data() || {})
      : { ...DEFAULT_AI_INSIGHTS_CONFIG }
    cachedInsightsConfig = { config, fetchedAt: Date.now() }
    return config
  } catch (err) {
    console.warn('[AI Insights] Error leyendo configuración:', err)
    return { ...DEFAULT_AI_INSIGHTS_CONFIG }
  }
}

export async function saveAiInsightsConfig(
  partial: Partial<AiInsightsConfig>
): Promise<AiInsightsConfig> {
  const db = ensureAdminDb()
  if (!db) throw new Error('Base de datos no disponible')

  const current = await getAiInsightsConfig(true)
  const merged = sanitizeAiInsightsConfig({
    ...current,
    ...partial,
    updatedAtMillis: Date.now(),
  })

  await db.collection('appSettings').doc(INSIGHTS_CONFIG_DOC).set(merged, { merge: true })
  cachedInsightsConfig = { config: merged, fetchedAt: Date.now() }
  return merged
}

/**
 * Resuelve los teléfonos de Super-Admin que deben recibir los resúmenes diarios y alertas.
 */
export async function resolveInsightRecipientPhones(
  config?: AiInsightsConfig
): Promise<string[]> {
  const cfg = config || (await getAiInsightsConfig())
  const seen = new Set<string>()
  const out: string[] = []

  const addCandidate = (raw: string) => {
    const norm = normalizeTrainerPhoneDigits(raw)
    const key = trainerPhoneMatchKey(norm)
    if (key.length >= 9 && !seen.has(key)) {
      seen.add(key)
      out.push(norm)
    }
  }

  if (cfg.recipientPhones.length > 0) {
    cfg.recipientPhones.forEach(addCandidate)
  } else {
    addCandidate(DEFAULT_SUPERADMIN_PHONE)
    const envPhones = String(process.env.FUDDI_ADMIN_PHONES || '').trim()
    if (envPhones) {
      envPhones.split(/[,;\n]+/).forEach(addCandidate)
    }
    const globalCfg = await getGlobalAiAgentConfig().catch(() => null)
    if (globalCfg?.globalTrainerPhones) {
      globalCfg.globalTrainerPhones.forEach(addCandidate)
    }
  }

  if (out.length === 0) addCandidate(DEFAULT_SUPERADMIN_PHONE)
  return out
}

// ============================================================================
// Despacho de WhatsApp al Super-Admin (directo en worker o vía cola programada)
// ============================================================================

async function deliverAdminWhatsAppNotification(params: {
  phones: string[]
  text: string
  tag: string
}): Promise<{ sentCount: number; queuedCount: number }> {
  let sentCount = 0
  let queuedCount = 0
  const cleanText = cleanMultiline(params.text, 3900)
  if (!cleanText || params.phones.length === 0) return { sentCount: 0, queuedCount: 0 }

  let directManager: any = null
  let adminSessionConnected = false
  try {
    const waMod = await import('@/lib/whatsapp-baileys-manager')
    directManager = waMod.getWhatsAppBaileysManager()
    const st = await directManager.getStateAsync(ADMIN_SESSION_ID, 0).catch(() => null)
    adminSessionConnected = st?.status === 'connected'
  } catch {
    directManager = null
  }

  let recordMemoryFn: ((phone: string, content: string) => void) | null = null
  try {
    const saMod = await import('@/lib/store-assistant-agent')
    recordMemoryFn = saMod.recordAdminAssistantOutgoingMessage
  } catch {
    recordMemoryFn = null
  }

  for (const phone of params.phones) {
    let deliveredDirect = false
    if (directManager && adminSessionConnected) {
      try {
        const res = await directManager.sendOutgoingMessage(
          ADMIN_SESSION_ID,
          '',
          phone,
          cleanText,
          `${params.tag}_${Date.now()}`
        )
        if (res?.ok) {
          deliveredDirect = true
          sentCount += 1
          recordMemoryFn?.(phone, cleanText)
        }
      } catch {
        deliveredDirect = false
      }
    }

    if (!deliveredDirect) {
      // Encolar con fecha inmediata para que el whatsapp-worker en GCP lo envíe en <=30s
      const sendIso = new Date(Date.now() + 5_000).toISOString()
      const schedRes = await createScheduledWhatsAppMessage({
        target: phone,
        text: cleanText,
        sendAtIso: sendIso,
        fromBusinessId: ADMIN_SESSION_ID,
      }).catch(() => ({ ok: false }))
      if (schedRes.ok) {
        queuedCount += 1
      }
    }
  }

  return { sentCount, queuedCount }
}

// ============================================================================
// Extracción de métricas y transcripción de conversación
// ============================================================================

interface NormalizedTranscriptTurn {
  fromMe: boolean
  isAi: boolean
  text: string
  timestampMillis: number | null
  timeLabel: string
}

interface ConversationMetricsAndTranscript {
  turns: NormalizedTranscriptTurn[]
  transcriptText: string
  customerMessageCount: number
  agentMessageCount: number
  aiMessageCount: number
  humanMessageCount: number
  avgAgentResponseSeconds: number | null
  maxAgentResponseSeconds: number | null
  firstCustomerMsgAtMillis: number | null
  lastMsgAtMillis: number | null
}

function buildConversationTranscriptForWindow(params: {
  chatHistory: any[]
  aiLogs: AiAgentLogEntry[]
  windowStartMs: number
  windowEndMs: number
}): ConversationMetricsAndTranscript {
  const rawHistory = Array.isArray(params.chatHistory) ? params.chatHistory : []
  const turns: NormalizedTranscriptTurn[] = []

  for (const msg of rawHistory) {
    if (!msg || typeof msg !== 'object') continue
    const ts = toMillis(msg.timestampMillis ?? msg.timestamp ?? msg.createdAt)
    if (ts !== null && (ts < params.windowStartMs || ts > params.windowEndMs)) {
      continue
    }
    const mediaLabel = msg.mediaType ? `[${String(msg.mediaType)}]` : ''
    const rawText = String(msg.text || msg.body || msg.caption || mediaLabel || '').trim()
    if (!rawText) continue
    // Ignorar stickers puros sin texto
    if (String(msg.mediaType || '').toLowerCase() === 'sticker' && !msg.text) continue

    const fromMe = Boolean(msg.fromMe)
    const src = String(msg.source || '').toLowerCase()
    const isAi =
      fromMe &&
      (msg.sentByAi === true ||
        src.includes('ai') ||
        src.includes('iris') ||
        String(msg.replyId || '').startsWith('ai_'))

    turns.push({
      fromMe,
      isAi,
      text: cleanStr(rawText, 380),
      timestampMillis: ts,
      timeLabel: ts ? getEcuadorTimeLabel(new Date(ts)) : String(msg.time || ''),
    })
  }

  // Si chatHistory tenía pocos mensajes (por rotación), complementar con aiAgentLogs de ese día
  if (turns.length === 0 && params.aiLogs.length > 0) {
    const sortedLogs = [...params.aiLogs].sort(
      (a, b) => (a.timestampMillis || 0) - (b.timestampMillis || 0)
    )
    for (const l of sortedLogs) {
      if (l.incomingText) {
        turns.push({
          fromMe: false,
          isAi: false,
          text: cleanStr(l.incomingText, 380),
          timestampMillis: l.timestampMillis ? l.timestampMillis - (l.durationMs || 2000) : null,
          timeLabel: l.timeLabel || '',
        })
      }
      if (l.reply && (l.status === 'sent' || l.status === 'generated')) {
        turns.push({
          fromMe: true,
          isAi: true,
          text: cleanStr(l.reply, 380),
          timestampMillis: l.timestampMillis || null,
          timeLabel: l.timeLabel || '',
        })
      }
    }
  }

  turns.sort((a, b) => (a.timestampMillis || 0) - (b.timestampMillis || 0))

  let customerMessageCount = 0
  let agentMessageCount = 0
  let aiMessageCount = 0
  let humanMessageCount = 0
  let firstCustomerMsgAtMillis: number | null = null
  let lastMsgAtMillis: number | null = null

  const responseDeltasSec: number[] = []
  let pendingCustomerTs: number | null = null

  for (const t of turns) {
    if (t.timestampMillis) {
      lastMsgAtMillis = t.timestampMillis
    }
    if (!t.fromMe) {
      customerMessageCount += 1
      if (firstCustomerMsgAtMillis === null && t.timestampMillis) {
        firstCustomerMsgAtMillis = t.timestampMillis
      }
      if (pendingCustomerTs === null && t.timestampMillis) {
        pendingCustomerTs = t.timestampMillis
      }
    } else {
      agentMessageCount += 1
      if (t.isAi) aiMessageCount += 1
      else humanMessageCount += 1

      if (pendingCustomerTs !== null && t.timestampMillis && t.timestampMillis >= pendingCustomerTs) {
        const deltaSec = Math.round((t.timestampMillis - pendingCustomerTs) / 1000)
        // Considerar deltas dentro de una conversación activa (<= 30 min)
        if (deltaSec >= 0 && deltaSec <= 1800) {
          responseDeltasSec.push(deltaSec)
        }
        pendingCustomerTs = null
      }
    }
  }

  // Si hay logs de Iris pero en chatHistory no venía el flag sentByAi, reflejar participación de Iris
  const sentAiLogs = params.aiLogs.filter((l) => l.status === 'sent' || l.status === 'generated')
  if (aiMessageCount === 0 && sentAiLogs.length > 0) {
    aiMessageCount = Math.min(agentMessageCount || sentAiLogs.length, sentAiLogs.length)
    humanMessageCount = Math.max(0, agentMessageCount - aiMessageCount)
  }

  if (responseDeltasSec.length === 0 && sentAiLogs.length > 0) {
    for (const l of sentAiLogs) {
      if (l.durationMs > 0) {
        responseDeltasSec.push(Math.max(1, Math.round(l.durationMs / 1000)))
      }
    }
  }

  const avgAgentResponseSeconds =
    responseDeltasSec.length > 0
      ? Math.round(responseDeltasSec.reduce((a, b) => a + b, 0) / responseDeltasSec.length)
      : null
  const maxAgentResponseSeconds =
    responseDeltasSec.length > 0 ? Math.max(...responseDeltasSec) : null

  const slicedTurns = turns.slice(-28)
  const transcriptLines = slicedTurns.map((t) => {
    const who = !t.fromMe ? 'Cliente' : t.isAi ? 'Iris (IA)' : 'Tienda (Humano)'
    const timePrefix = t.timeLabel ? `[${t.timeLabel}] ` : ''
    return `${timePrefix}${who}: ${t.text}`
  })

  return {
    turns,
    transcriptText: transcriptLines.join('\n'),
    customerMessageCount,
    agentMessageCount,
    aiMessageCount,
    humanMessageCount,
    avgAgentResponseSeconds,
    maxAgentResponseSeconds,
    firstCustomerMsgAtMillis,
    lastMsgAtMillis,
  }
}

// ============================================================================
// 1. Evaluación cuando una orden se completa (status === 'delivered')
// ============================================================================

export async function evaluateCompletedOrderInsight(params: {
  orderId: string
  force?: boolean
}): Promise<{
  ok: boolean
  skipped?: boolean
  reason?: string
  insight?: CompletedOrderInsight
}> {
  const db = ensureAdminDb()
  if (!db || !params.orderId) {
    return { ok: false, reason: 'db_unavailable' }
  }

  const config = await getAiInsightsConfig()
  if (!config.enabled && !params.force) {
    return { ok: true, skipped: true, reason: 'insights_disabled' }
  }

  const insightDocId = `order_${safeDocIdPart(params.orderId)}`
  const insightRef = db.collection(INSIGHTS_COLLECTION).doc(insightDocId)

  if (!params.force) {
    const existing = await insightRef.get()
    if (existing.exists) {
      return {
        ok: true,
        skipped: true,
        reason: 'already_evaluated',
        insight: existing.data() as CompletedOrderInsight,
      }
    }
  }

  const orderSnap = await db.collection('orders').doc(params.orderId).get()
  if (!orderSnap.exists) {
    return { ok: false, reason: 'order_not_found' }
  }

  const order = orderSnap.data() || {}
  const status = String(order.status || '').trim().toLowerCase()
  if (status !== 'delivered' && !params.force) {
    return { ok: true, skipped: true, reason: `order_status_${status}` }
  }

  const businessId = String(order.businessId || order.businessSnapshot?.id || '').trim()
  if (!businessId) {
    return { ok: false, reason: 'missing_business_id' }
  }

  const orderCreatedMs = toMillis(order.createdAt) || Date.now()
  const orderDeliveredMs =
    toMillis(order.deliveredAt) ||
    toMillis(order.statusHistory?.deliveredAt) ||
    toMillis(order.updatedAt) ||
    Date.now()
  const dateKey = getEcuadorDateKey(new Date(orderCreatedMs))
  const { startMs: dayStartMs, endMs: dayEndMs } = getEcuadorDayBoundsMillis(dateKey)

  let storeName = cleanStr(order.businessSnapshot?.name || order.businessName || '', 120)
  if (!storeName) {
    const bizSnap = await db.collection('businesses').doc(businessId).get().catch(() => null)
    storeName = cleanStr(bizSnap?.data()?.name || businessId, 120)
  }

  const customerPhone = cleanStr(order.customer?.phone || order.customerPhone || '', 40)
  const customerPhoneKey = trainerPhoneMatchKey(customerPhone)
  const customerName = cleanStr(order.customer?.name || 'Cliente', 120)

  // Localizar la conversación de WhatsApp / Instagram asociada
  const pendingCol = db.collection('businesses').doc(businessId).collection('whatsappPending')
  let convId = cleanStr(order.aiAgent?.conversationId || '', 160)
  let convData: Record<string, any> | null = null

  if (convId) {
    const directConv = await pendingCol.doc(convId).get().catch(() => null)
    if (directConv?.exists) {
      convData = directConv.data() || {}
    }
  }

  if (!convData) {
    const byOrderSnap = await pendingCol
      .where('confirmedOrderId', '==', params.orderId)
      .limit(1)
      .get()
      .catch(() => null)
    if (byOrderSnap && !byOrderSnap.empty) {
      convId = byOrderSnap.docs[0].id
      convData = byOrderSnap.docs[0].data() || {}
    }
  }

  if (!convData && customerPhoneKey.length >= 9) {
    const allConvs = await pendingCol.limit(150).get().catch(() => null)
    if (allConvs) {
      for (const docItem of allConvs.docs) {
        const d = docItem.data() || {}
        const pKey = trainerPhoneMatchKey(String(d.phone || d.rawPhone || ''))
        if (pKey === customerPhoneKey) {
          convId = docItem.id
          convData = d
          break
        }
      }
    }
  }

  // Cargar logs de Iris del día para esa conversación o teléfono
  const logsSnap = await db
    .collection('businesses')
    .doc(businessId)
    .collection('aiAgentLogs')
    .where('dateKey', '==', dateKey)
    .get()
    .catch(() => null)

  const matchingLogs: AiAgentLogEntry[] = (logsSnap?.docs || [])
    .map((d) => ({ id: d.id, ...(d.data() as any) }) as AiAgentLogEntry)
    .filter((l) => {
      if (convId && l.conversationId === convId) return true
      if (customerPhoneKey.length >= 9 && trainerPhoneMatchKey(l.customerPhone || '') === customerPhoneKey) {
        return true
      }
      return false
    })

  const windowEndMs = Math.max(dayEndMs, orderDeliveredMs + 30 * 60 * 1000)
  const transcript = buildConversationTranscriptForWindow({
    chatHistory: convData?.chatHistory || [],
    aiLogs: matchingLogs,
    windowStartMs: dayStartMs - 2 * 60 * 60 * 1000,
    windowEndMs,
  })

  const orderCreatedByAi =
    order.createdBy === 'whatsapp_ai_agent' ||
    Boolean(order.aiAgent?.createdByAgent) ||
    convData?.confirmedOrderSource === 'ai_agent' ||
    Boolean(convData?.aiOrderCreated)

  // Si no hubo conversación por chat ni participación de Iris, omitir (ej. compra web pura)
  if (
    transcript.turns.length < 2 &&
    matchingLogs.length === 0 &&
    !orderCreatedByAi
  ) {
    return { ok: true, skipped: true, reason: 'no_chat_conversation' }
  }

  const itemsList: string[] = Array.isArray(order.items)
    ? order.items.map((it: any) => {
        const qty = Number(it?.quantity) || 1
        const vName = it?.variant?.name ? ` (${it.variant.name})` : ''
        return `${qty}x ${cleanStr(it?.name || it?.product?.name || 'Producto', 80)}${vName}`
      })
    : []
  const orderItemsSummary = itemsList.join(', ').slice(0, 350) || 'Pedido completado'
  const orderTotal = Number(order.total) || 0

  const timeToOrderMinutes =
    transcript.firstCustomerMsgAtMillis && orderCreatedMs >= transcript.firstCustomerMsgAtMillis
      ? Math.max(
          1,
          Math.round((orderCreatedMs - transcript.firstCustomerMsgAtMillis) / 60_000)
        )
      : null

  const totalDeliveryMinutes =
    orderDeliveredMs > orderCreatedMs
      ? Math.max(1, Math.round((orderDeliveredMs - orderCreatedMs) / 60_000))
      : null

  const channel: 'whatsapp' | 'instagram' =
    convData?.channel === 'instagram' ||
    String(convId).startsWith('ig:') ||
    matchingLogs[0]?.channel === 'instagram'
      ? 'instagram'
      : 'whatsapp'

  const humanInterventionRequired =
    transcript.humanMessageCount > 0 || !orderCreatedByAi
  const chatLabels = extractChatLabels(convData, matchingLogs)

  const systemPrompt = [
    'Eres un auditor experto en experiencia del cliente y ventas conversacionales para restaurantes en Fuddi.',
    'Analiza la siguiente conversación REAL que terminó en una ORDEN COMPLETADA (entregada al cliente).',
    'El agente de IA que atiende pedidos se llama Iris.',
    'Tu objetivo es registrar con total honestidad y precisión:',
    '1. Qué salió bien en la toma del pedido (whatWentWell).',
    '2. Qué ayudó concretamente al cliente a buscar, decidir o armar lo que quería (searchHelpers: recomendaciones, aclaración de variantes/precios, enlace al catálogo, cálculo rápido de envío, lectura de comprobante/ubicación, etc.).',
    '3. Qué tan rápida y ágil fue la atención (speedRating: "fast" | "normal" | "slow", y speedNotes breve).',
    '4. Qué tan satisfecho se notó al cliente según sus expresiones y fluidez del chat (satisfactionRating: "high" | "medium" | "low", y satisfactionNotes breve).',
    '5. Puntaje global de la atención de Iris del 1 al 5 (attentionScore).',
    '6. Si hubo alguna fricción, repetición o tropiezo aunque se haya logrado la venta (frictionPoints, puede ser [] si fue impecable).',
    '7. Solo marca criticalError: true si Iris cometió un ERROR GRAVE de atención (inventó precios/productos, dio cuentas antes de calcular envío, contradijo horario, confundió dirección o molestó seriamente al cliente). Si hubo error grave, incluye criticalErrorDetail y suggestedFixRule.',
    '',
    'Responde EXCLUSIVAMENTE con un JSON válido (sin bloques markdown):',
    '{"whatWentWell":["..."],"searchHelpers":["..."],"speedRating":"fast","speedNotes":"...","satisfactionRating":"high","satisfactionNotes":"...","attentionScore":5,"frictionPoints":[],"criticalError":false,"criticalErrorDetail":"","suggestedFixRule":"","suggestedFixScope":"store"}',
  ].join('\n')

  const userPrompt = [
    `Tienda: ${storeName}`,
    `Cliente: ${customerName}`,
    `Canal: ${channel}`,
    ...(chatLabels.length > 0 ? [`Etiquetas del chat: ${chatLabels.join(', ')}`] : []),
    `Pedido entregado: ${orderItemsSummary} | Total: $${orderTotal.toFixed(2)}`,
    `Orden creada directamente por Iris: ${orderCreatedByAi ? 'Sí' : 'No (requirió apoyo humano o checkout web)'}`,
    `Intervención humana en chat: ${transcript.humanMessageCount} mensaje(s) humano(s) vs ${transcript.aiMessageCount} de Iris`,
    `Tiempo respuesta promedio agente: ${transcript.avgAgentResponseSeconds !== null ? `${transcript.avgAgentResponseSeconds}s` : 'N/D'}`,
    `Tiempo desde primer mensaje hasta crear orden: ${timeToOrderMinutes !== null ? `${timeToOrderMinutes} min` : 'N/D'}`,
    `Tiempo total desde orden hasta entrega: ${totalDeliveryMinutes !== null ? `${totalDeliveryMinutes} min` : 'N/D'}`,
    '',
    'Transcripción del chat:',
    transcript.transcriptText || '(Conversación breve registrada en logs)',
  ].join('\n')

  const completion = await runTextCompletionWithProviders({
    provider: config.provider,
    systemPrompt,
    messages: [{ role: 'user', content: userPrompt }],
  })

  const parsed = completion.ok && completion.text ? extractJsonObject(completion.text) : null

  const speedRating: InsightSpeedRating =
    parsed?.speedRating === 'fast' || parsed?.speedRating === 'slow' || parsed?.speedRating === 'normal'
      ? parsed.speedRating
      : transcript.avgAgentResponseSeconds !== null && transcript.avgAgentResponseSeconds <= 15
        ? 'fast'
        : 'normal'

  const satisfactionRating: InsightSatisfactionRating =
    parsed?.satisfactionRating === 'high' ||
    parsed?.satisfactionRating === 'medium' ||
    parsed?.satisfactionRating === 'low'
      ? parsed.satisfactionRating
      : 'high'

  const rawScore = Number(parsed?.attentionScore)
  const attentionScore = Number.isFinite(rawScore)
    ? Math.max(1, Math.min(5, Math.round(rawScore)))
    : orderCreatedByAi
      ? 5
      : 4

  const criticalError = parsed?.criticalError === true

  const insight: CompletedOrderInsight = {
    id: insightDocId,
    type: 'completed_order',
    dateKey,
    createdAtMillis: Date.now(),
    businessId,
    storeName,
    orderId: params.orderId,
    orderTotal,
    orderItemsSummary,
    conversationId: convId || params.orderId,
    channel,
    customerName,
    ...(customerPhone ? { customerPhone } : {}),
    ...(chatLabels.length > 0 ? { chatLabels } : {}),
    orderCreatedByAi,
    humanInterventionRequired,
    customerMessageCount: transcript.customerMessageCount,
    agentMessageCount: transcript.agentMessageCount,
    aiMessageCount: transcript.aiMessageCount,
    avgAgentResponseSeconds: transcript.avgAgentResponseSeconds,
    maxAgentResponseSeconds: transcript.maxAgentResponseSeconds,
    timeToOrderMinutes,
    totalDeliveryMinutes,
    whatWentWell:
      cleanStringArray(parsed?.whatWentWell, 5, 240).length > 0
        ? cleanStringArray(parsed?.whatWentWell, 5, 240)
        : ['Se concretó y entregó el pedido correctamente.'],
    searchHelpers: cleanStringArray(parsed?.searchHelpers, 4, 240),
    speedRating,
    speedNotes:
      cleanStr(parsed?.speedNotes, 260) ||
      (transcript.avgAgentResponseSeconds !== null
        ? `Respuesta promedio en ${transcript.avgAgentResponseSeconds}s.`
        : 'Atención fluida durante el pedido.'),
    satisfactionRating,
    satisfactionNotes:
      cleanStr(parsed?.satisfactionNotes, 260) ||
      'El cliente completó su compra sin inconvenientes.',
    attentionScore,
    frictionPoints: cleanStringArray(parsed?.frictionPoints, 4, 240),
    criticalError,
    ...(criticalError && parsed?.criticalErrorDetail
      ? { criticalErrorDetail: cleanStr(parsed.criticalErrorDetail, 320) }
      : {}),
    ...(parsed?.suggestedFixRule
      ? {
          suggestedFixRule: cleanStr(parsed.suggestedFixRule, 320),
          suggestedFixScope: parsed?.suggestedFixScope === 'global' ? 'global' : 'store',
        }
      : {}),
    ...(completion.provider ? { provider: completion.provider } : {}),
    ...(completion.model ? { model: completion.model } : {}),
  }

  await insightRef.set(insight, { merge: true })
  await db
    .collection('orders')
    .doc(params.orderId)
    .update({ aiInsightEvaluatedAt: FieldValue.serverTimestamp() })
    .catch(() => {})

  if (criticalError && config.sendCriticalAlertsImmediately) {
    await maybeSendCriticalFindingAlert({
      dateKey,
      storeName,
      businessId,
      customerName,
      detail: insight.criticalErrorDetail || 'Error crítico detectado en orden entregada.',
      suggestedRule: insight.suggestedFixRule,
      scope: insight.suggestedFixScope || 'store',
      config,
    })
  }

  return { ok: true, insight }
}

// ============================================================================
// 2. Evaluación de conversaciones que NO terminaron en venta al cerrar el día
// ============================================================================

const VALID_DROPOFF_STAGES = new Set<UnsoldDropOffStage>([
  'greeting_or_browse',
  'product_inquiry',
  'price_or_stock',
  'delivery_or_coverage',
  'payment_or_confirmation',
  'store_closed',
  'agent_confusion',
  'other',
])

export async function evaluateUnsoldConversationsForBusiness(params: {
  businessId: string
  dateKey?: string
  force?: boolean
}): Promise<{
  ok: boolean
  evaluatedCount: number
  skippedCount: number
  insights: UnsoldConversationInsight[]
}> {
  const db = ensureAdminDb()
  const dateKey =
    params.dateKey && /^\d{4}-\d{2}-\d{2}$/.test(params.dateKey)
      ? params.dateKey
      : getEcuadorDateKey(new Date())

  if (!db || !params.businessId) {
    return { ok: false, evaluatedCount: 0, skippedCount: 0, insights: [] }
  }

  const config = await getAiInsightsConfig()
  if (!config.enabled && !params.force) {
    return { ok: true, evaluatedCount: 0, skippedCount: 0, insights: [] }
  }

  const bizSnap = await db.collection('businesses').doc(params.businessId).get()
  if (!bizSnap.exists) {
    return { ok: false, evaluatedCount: 0, skippedCount: 0, insights: [] }
  }
  const bizData = bizSnap.data() || {}
  const storeName = cleanStr(bizData.name || params.businessId, 120)

  // Teléfonos internos de la tienda para no evaluar chats de prueba/entrenamiento del dueño
  const storeTrainerPhoneKeys = new Set<string>([
    trainerPhoneMatchKey(DEFAULT_SUPERADMIN_PHONE),
  ])
  const rawBizPhones = [
    ...(Array.isArray(bizData.whatsappNotificationPhones) ? bizData.whatsappNotificationPhones : []),
    bizData.whatsapp,
    bizData.phone,
  ]
  for (const p of rawBizPhones) {
    const k = trainerPhoneMatchKey(String(p || ''))
    if (k.length >= 9) storeTrainerPhoneKeys.add(k)
  }

  const { startMs: dayStartMs, endMs: dayEndMs } = getEcuadorDayBoundsMillis(dateKey)

  // 1. Obtener órdenes del día de esta tienda para saber quién SÍ compró y quién canceló
  const ordersSnap = await db
    .collection('orders')
    .where('businessId', '==', params.businessId)
    .get()

  const soldConvIds = new Set<string>()
  const soldPhoneKeys = new Set<string>()
  const cancelledConvIds = new Set<string>()
  const cancelledPhoneKeys = new Set<string>()

  for (const oDoc of ordersSnap.docs) {
    const o = oDoc.data() || {}
    const createdMs = toMillis(o.createdAt)
    if (!createdMs || createdMs < dayStartMs || createdMs > dayEndMs) continue

    const st = String(o.status || '').trim().toLowerCase()
    if (st === 'borrador') continue

    const oConvId = cleanStr(o.aiAgent?.conversationId || '', 160)
    const oPhoneKey = trainerPhoneMatchKey(String(o.customer?.phone || o.customerPhone || ''))

    if (st === 'cancelled' || st === 'rechazado') {
      if (oConvId) cancelledConvIds.add(oConvId)
      if (oPhoneKey.length >= 9) cancelledPhoneKeys.add(oPhoneKey)
    } else {
      if (oConvId) soldConvIds.add(oConvId)
      if (oPhoneKey.length >= 9) soldPhoneKeys.add(oPhoneKey)
    }
  }

  // 2. Obtener logs de Iris del día en esta tienda
  const logsSnap = await db
    .collection('businesses')
    .doc(params.businessId)
    .collection('aiAgentLogs')
    .where('dateKey', '==', dateKey)
    .get()
    .catch(() => null)

  const dayLogs: AiAgentLogEntry[] = (logsSnap?.docs || []).map(
    (d) => ({ id: d.id, ...(d.data() as any) }) as AiAgentLogEntry
  )

  const logsByConv = new Map<string, AiAgentLogEntry[]>()
  for (const l of dayLogs) {
    const key = l.conversationId || (l.customerPhone ? `phone:${trainerPhoneMatchKey(l.customerPhone)}` : '')
    if (!key) continue
    const arr = logsByConv.get(key) || []
    arr.push(l)
    logsByConv.set(key, arr)
  }

  // 3. Revisar conversaciones en whatsappPending con actividad ese día
  const convsSnap = await db
    .collection('businesses')
    .doc(params.businessId)
    .collection('whatsappPending')
    .get()

  const candidateConvs: Array<{
    convId: string
    convData: Record<string, any>
    logs: AiAgentLogEntry[]
  }> = []

  const seenConvIds = new Set<string>()

  for (const cDoc of convsSnap.docs) {
    const cData = cDoc.data() || {}
    const convId = cDoc.id
    const phoneRaw = String(cData.phone || cData.rawPhone || '')
    const phoneKey = trainerPhoneMatchKey(phoneRaw)

    if (phoneKey.length >= 9 && storeTrainerPhoneKeys.has(phoneKey)) continue

    // Excluir chats etiquetados como contactos no-compradores (Delivery / Repartidor, Proveedor, Personal)
    const rawConvLabels = extractChatLabels(cData)
    if (rawConvLabels.some((lbl) => NON_CUSTOMER_CHAT_LABELS.has(lbl.toLowerCase()))) {
      continue
    }

    // ¿Terminó en venta hoy?
    if (soldConvIds.has(convId) || (phoneKey.length >= 9 && soldPhoneKeys.has(phoneKey))) {
      continue
    }
    const confirmedAt = Number(cData.confirmedAtMillis || 0)
    if (
      cData.confirmedOrderId &&
      confirmedAt >= dayStartMs &&
      confirmedAt <= dayEndMs &&
      !cancelledConvIds.has(convId)
    ) {
      continue
    }

    const matchingLogs = [
      ...(logsByConv.get(convId) || []),
      ...(phoneKey.length >= 9 ? logsByConv.get(`phone:${phoneKey}`) || [] : []),
    ]

    // Verificar si tuvo actividad en este dateKey
    const lastTs = Number(cData.timestampMillis || 0)
    const hasHistoryToday =
      (lastTs >= dayStartMs && lastTs <= dayEndMs) ||
      matchingLogs.length > 0 ||
      (Array.isArray(cData.chatHistory) &&
        cData.chatHistory.some((m: any) => {
          const ts = toMillis(m?.timestampMillis ?? m?.timestamp)
          return ts !== null && ts >= dayStartMs && ts <= dayEndMs
        }))

    if (!hasHistoryToday) continue

    seenConvIds.add(convId)
    candidateConvs.push({ convId, convData: cData, logs: matchingLogs })
  }

  let evaluatedCount = 0
  let skippedCount = 0
  const insights: UnsoldConversationInsight[] = []

  // Limitar a máximo 25 conversaciones sin venta por tienda/día para cuidar cuota de IA
  for (const cand of candidateConvs.slice(0, 25)) {
    const docId = `unsold_${safeDocIdPart(params.businessId)}_${dateKey}_${safeDocIdPart(cand.convId)}`
    const ref = db.collection(INSIGHTS_COLLECTION).doc(docId)

    if (!params.force) {
      const existing = await ref.get()
      if (existing.exists) {
        skippedCount += 1
        insights.push(existing.data() as UnsoldConversationInsight)
        continue
      }
    }

    const transcript = buildConversationTranscriptForWindow({
      chatHistory: cand.convData.chatHistory || [],
      aiLogs: cand.logs,
      windowStartMs: dayStartMs,
      windowEndMs: dayEndMs,
    })

    // Solo evaluar conversaciones donde el cliente escribió y participó Iris (o quedó sin respuesta útil)
    if (transcript.customerMessageCount === 0) {
      skippedCount += 1
      continue
    }
    if (transcript.aiMessageCount === 0 && cand.logs.length === 0) {
      skippedCount += 1
      continue
    }

    // Ignorar comandos internos tipo #aprender
    const onlyCommands = transcript.turns
      .filter((t) => !t.fromMe)
      .every((t) => /^[#/]/.test(t.text.trim()))
    if (onlyCommands) {
      skippedCount += 1
      continue
    }

    const customerPhone = cleanStr(
      cand.convData.phone || cand.convData.rawPhone || cand.logs[0]?.customerPhone || '',
      40
    )
    const phoneKey = trainerPhoneMatchKey(customerPhone)
    const customerName = cleanStr(
      cand.convData.fuddiClientName ||
        cand.convData.effectiveName ||
        cand.convData.displayName ||
        cand.logs[0]?.customerName ||
        'Cliente',
      120
    )
    const channel: 'whatsapp' | 'instagram' =
      cand.convData.channel === 'instagram' ||
      cand.convId.startsWith('ig:') ||
      cand.logs[0]?.channel === 'instagram'
        ? 'instagram'
        : 'whatsapp'

    const hadCancelledOrder =
      cancelledConvIds.has(cand.convId) ||
      (phoneKey.length >= 9 && cancelledPhoneKeys.has(phoneKey))
    const chatLabels = extractChatLabels(cand.convData, cand.logs)

    const systemPrompt = [
      'Eres un entrenador experto en ventas por WhatsApp/Instagram para restaurantes en Fuddi.',
      'Analiza la siguiente conversación REAL de hoy que NO TERMINÓ EN VENTA al cerrar la jornada.',
      'El agente de IA que atiende se llama Iris.',
      'Determina con precisión:',
      '1. customerIntentSummary: qué buscaba o quería pedir el cliente.',
      '2. dropOffStage: etapa donde se enfrió ("greeting_or_browse" | "product_inquiry" | "price_or_stock" | "delivery_or_coverage" | "payment_or_confirmation" | "store_closed" | "agent_confusion" | "other").',
      '3. dropOffReason: motivo concreto por el que no cerró la compra.',
      '4. whatToImprove: lista de mejoras concretas en las habilidades de atención o toma de pedidos de Iris (ej. hacer una pregunta de cierre suave, ofrecer alternativa en stock, pedir menos pasos a la vez, etc.). Si la tienda estaba cerrada y Iris respondió perfecto, puedes dejar [].',
      '5. missingInformation: qué información concreta faltaba para atender mejor (ej. "No estaba detallado qué incluye el combo familiar", "Producto sin stock sin sustituto claro", "Sector consultado sin tarifa definida"). Si no faltó nada, [].',
      '6. missingInfoOwner: "store" si el dato depende del dueño del restaurante (menú, ingredientes, stock, horarios, cobertura), "global_agent" si depende de cómo razona Iris en general, o "none" si no faltó información.',
      '7. suggestedStoreMessage: SOLO si missingInfoOwner === "store", redacta un mensaje corto, cálido y muy natural por WhatsApp dirigido al dueño de la tienda contándole el hallazgo de hoy y preguntándole el dato o sugiriéndole actualizarlo para no perder próximas ventas. Si no aplica, "".',
      '8. agentMistake: true si Iris cometió un error de atención (confusión, repetición molesta, dato incorrecto, freno innecesario). Si true, explica en agentMistakeDetail y sugiere una regla correctiva en suggestedRule.',
      '9. criticalError: true SOLO si el error de Iris fue grave.',
      '',
      'Responde EXCLUSIVAMENTE con un JSON válido (sin markdown):',
      '{"customerIntentSummary":"...","dropOffStage":"product_inquiry","dropOffReason":"...","whatToImprove":["..."],"missingInformation":["..."],"missingInfoOwner":"none","suggestedStoreMessage":"","agentMistake":false,"agentMistakeDetail":"","criticalError":false,"suggestedRule":"","suggestedRuleScope":"store"}',
    ].join('\n')

    const userPrompt = [
      `Tienda: ${storeName}`,
      `Fecha: ${dateKey}`,
      `Cliente: ${customerName}`,
      `Canal: ${channel}`,
      ...(chatLabels.length > 0 ? [`Etiquetas del chat: ${chatLabels.join(', ')}`] : []),
      `¿Tuvo orden cancelada?: ${hadCancelledOrder ? 'Sí' : 'No'}`,
      `Mensajes cliente: ${transcript.customerMessageCount} | Respuestas Iris: ${transcript.aiMessageCount}`,
      `Tiempo respuesta promedio: ${transcript.avgAgentResponseSeconds !== null ? `${transcript.avgAgentResponseSeconds}s` : 'N/D'}`,
      '',
      'Transcripción del chat:',
      transcript.transcriptText,
    ].join('\n')

    const completion = await runTextCompletionWithProviders({
      provider: config.provider,
      systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    })

    const parsed = completion.ok && completion.text ? extractJsonObject(completion.text) : null

    const rawStage = String(parsed?.dropOffStage || '') as UnsoldDropOffStage
    const dropOffStage: UnsoldDropOffStage = VALID_DROPOFF_STAGES.has(rawStage)
      ? rawStage
      : 'other'

    const missingInfoOwner: MissingInfoOwner =
      parsed?.missingInfoOwner === 'store' || parsed?.missingInfoOwner === 'global_agent'
        ? parsed.missingInfoOwner
        : 'none'

    const agentMistake = parsed?.agentMistake === true
    const criticalError = parsed?.criticalError === true

    const insight: UnsoldConversationInsight = {
      id: docId,
      type: 'unsold_conversation',
      dateKey,
      createdAtMillis: Date.now(),
      businessId: params.businessId,
      storeName,
      conversationId: cand.convId,
      channel,
      customerName,
      ...(customerPhone ? { customerPhone } : {}),
      ...(chatLabels.length > 0 ? { chatLabels } : {}),
      hadCancelledOrder,
      customerMessageCount: transcript.customerMessageCount,
      agentMessageCount: transcript.agentMessageCount,
      aiMessageCount: transcript.aiMessageCount,
      avgAgentResponseSeconds: transcript.avgAgentResponseSeconds,
      customerIntentSummary:
        cleanStr(parsed?.customerIntentSummary, 240) || 'Consulta general en el chat',
      dropOffStage,
      dropOffReason:
        cleanStr(parsed?.dropOffReason, 300) ||
        'El cliente dejó de responder antes de confirmar un pedido.',
      whatToImprove: cleanStringArray(parsed?.whatToImprove, 5, 240),
      missingInformation: cleanStringArray(parsed?.missingInformation, 5, 240),
      missingInfoOwner,
      ...(missingInfoOwner === 'store' && parsed?.suggestedStoreMessage
        ? { suggestedStoreMessage: cleanMultiline(parsed.suggestedStoreMessage, 700) }
        : {}),
      agentMistake,
      ...(agentMistake && parsed?.agentMistakeDetail
        ? { agentMistakeDetail: cleanStr(parsed.agentMistakeDetail, 300) }
        : {}),
      criticalError,
      ...(parsed?.suggestedRule
        ? {
            suggestedRule: cleanStr(parsed.suggestedRule, 320),
            suggestedRuleScope: parsed?.suggestedRuleScope === 'global' ? 'global' : 'store',
          }
        : {}),
      ...(completion.provider ? { provider: completion.provider } : {}),
      ...(completion.model ? { model: completion.model } : {}),
    }

    await ref.set(insight, { merge: true })
    evaluatedCount += 1
    insights.push(insight)

    if (criticalError && config.sendCriticalAlertsImmediately) {
      await maybeSendCriticalFindingAlert({
        dateKey,
        storeName,
        businessId: params.businessId,
        customerName,
        detail:
          insight.agentMistakeDetail ||
          insight.dropOffReason ||
          'Error crítico en conversación sin venta.',
        suggestedRule: insight.suggestedRule,
        scope: insight.suggestedRuleScope || 'store',
        config,
      })
    }
  }

  // Registrar marca de cierre auditado para esta tienda/día
  await db
    .collection(STORE_CLOSE_AUDITS_COLLECTION)
    .doc(`${params.businessId}_${dateKey}`)
    .set(
      {
        businessId: params.businessId,
        storeName,
        dateKey,
        evaluatedCount,
        skippedCount,
        processedAtMillis: Date.now(),
      },
      { merge: true }
    )
    .catch(() => {})

  return { ok: true, evaluatedCount, skippedCount, insights }
}

// ============================================================================
// Alerta automatizada inmediata cuando se detecta un error crítico
// ============================================================================

async function maybeSendCriticalFindingAlert(params: {
  dateKey: string
  storeName: string
  businessId: string
  customerName: string
  detail: string
  suggestedRule?: string
  scope: 'global' | 'store'
  config: AiInsightsConfig
}): Promise<void> {
  try {
    const phones = await resolveInsightRecipientPhones(params.config)
    if (phones.length === 0) return

    const lines = [
      `🚨 *Hallazgo crítico de atención (Iris)*`,
      `🏪 *Tienda:* ${params.storeName}`,
      `👤 *Cliente:* ${params.customerName}`,
      `⚠️ *Qué ocurrió:* ${params.detail}`,
    ]
    if (params.suggestedRule) {
      lines.push(
        '',
        `💡 *Corrección sugerida (${params.scope === 'global' ? 'Global' : params.storeName}):*`,
        `"${params.suggestedRule}"`,
        '',
        params.scope === 'global'
          ? `_(También quedará incluida en las propuestas de tu resumen diario para aprobar con un mensaje)_`
          : `_(Quedará incluida en tus propuestas del día para aprobar con un mensaje)_`
      )
    }

    await deliverAdminWhatsAppNotification({
      phones,
      text: lines.join('\n'),
      tag: `iris_crit_${safeDocIdPart(params.businessId)}`,
    })
  } catch (err) {
    console.warn('[AI Insights] Error enviando alerta crítica:', err)
  }
}

// ============================================================================
// Barrido completo de un día (asegura órdenes entregadas + cierres evaluados)
// ============================================================================

export async function ensureDayEvaluationsComplete(params?: {
  dateKey?: string
  businessId?: string
  force?: boolean
}): Promise<{
  dateKey: string
  ordersEvaluated: number
  unsoldEvaluated: number
}> {
  const db = ensureAdminDb()
  const dateKey =
    params?.dateKey && /^\d{4}-\d{2}-\d{2}$/.test(params.dateKey)
      ? params.dateKey
      : getEcuadorDateKey(new Date())

  if (!db) return { dateKey, ordersEvaluated: 0, unsoldEvaluated: 0 }

  const { startMs: dayStartMs, endMs: dayEndMs } = getEcuadorDayBoundsMillis(dateKey)
  let ordersEvaluated = 0
  let unsoldEvaluated = 0

  // 1. Evaluar órdenes entregadas del día que aún no tengan insight
  const deliveredSnap = params?.businessId
    ? await db
        .collection('orders')
        .where('businessId', '==', params.businessId)
        .where('status', '==', 'delivered')
        .get()
    : await db.collection('orders').where('status', '==', 'delivered').get()

  const dayDeliveredIds: string[] = []
  for (const d of deliveredSnap.docs) {
    const data = d.data() || {}
    const createdMs = toMillis(data.createdAt)
    const deliveredMs = toMillis(data.deliveredAt) || toMillis(data.statusHistory?.deliveredAt)
    const refMs = createdMs || deliveredMs
    if (refMs && refMs >= dayStartMs && refMs <= dayEndMs) {
      if (params?.force || !data.aiInsightEvaluatedAt) {
        dayDeliveredIds.push(d.id)
      }
    }
  }

  for (const orderId of dayDeliveredIds.slice(0, 35)) {
    const res = await evaluateCompletedOrderInsight({ orderId, force: params?.force })
    if (res.ok && !res.skipped && res.insight) {
      ordersEvaluated += 1
    }
  }

  // 2. Evaluar conversaciones sin venta por tienda activa
  if (params?.businessId) {
    const res = await evaluateUnsoldConversationsForBusiness({
      businessId: params.businessId,
      dateKey,
      force: params.force,
    })
    unsoldEvaluated += res.evaluatedCount
  } else {
    const bizSnap = await db.collection('businesses').get()
    for (const bDoc of bizSnap.docs) {
      const bData = bDoc.data() || {}
      if (bData.isActive === false) continue
      const res = await evaluateUnsoldConversationsForBusiness({
        businessId: bDoc.id,
        dateKey,
        force: params?.force,
      })
      unsoldEvaluated += res.evaluatedCount
    }
  }

  return { dateKey, ordersEvaluated, unsoldEvaluated }
}

// ============================================================================
// Consulta de Insights individuales y Reportes Diarios
// ============================================================================

export async function listConversationInsights(params: {
  dateKey?: string
  businessId?: string
  type?: 'completed_order' | 'unsold_conversation'
  limit?: number
}): Promise<AiConversationInsight[]> {
  const db = ensureAdminDb()
  if (!db) return []

  const dateKey =
    params.dateKey && /^\d{4}-\d{2}-\d{2}$/.test(params.dateKey)
      ? params.dateKey
      : getEcuadorDateKey(new Date())
  const max = Math.max(1, Math.min(200, Number(params.limit) || 120))

  try {
    const snap = await db
      .collection(INSIGHTS_COLLECTION)
      .where('dateKey', '==', dateKey)
      .get()

    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as any) }) as AiConversationInsight)
      .filter((item) => {
        if (params.businessId && item.businessId !== params.businessId) return false
        if (params.type && item.type !== params.type) return false
        return true
      })
      .sort((a, b) => (b.createdAtMillis || 0) - (a.createdAtMillis || 0))
      .slice(0, max)
  } catch (err) {
    console.warn('[AI Insights] Error listando insights:', err)
    return []
  }
}

export async function getDailyAiReport(dateKey?: string): Promise<AiDailyReport | null> {
  const db = ensureAdminDb()
  if (!db) return null
  const targetDate =
    dateKey && /^\d{4}-\d{2}-\d{2}$/.test(dateKey) ? dateKey : getEcuadorDateKey(new Date())

  try {
    const snap = await db.collection(DAILY_REPORTS_COLLECTION).doc(targetDate).get()
    if (!snap.exists) return null
    return snap.data() as AiDailyReport
  } catch (err) {
    console.warn('[AI Insights] Error leyendo reporte diario:', err)
    return null
  }
}

// ============================================================================
// 3. Generación del Resumen Diario + Estrategias + Mensajes Automatizados
// ============================================================================

function computeDailyMetrics(
  insights: AiConversationInsight[],
  totalAiLogsToday: number
): AiDailyInsightsMetrics {
  const completed = insights.filter(
    (i): i is CompletedOrderInsight => i.type === 'completed_order'
  )
  const unsold = insights.filter(
    (i): i is UnsoldConversationInsight => i.type === 'unsold_conversation'
  )

  const totalEvaluated = completed.length + unsold.length
  const conversionRatePercent =
    totalEvaluated > 0 ? Math.round((completed.length / totalEvaluated) * 100) : 0

  const scores = completed
    .map((c) => c.attentionScore)
    .filter((s) => typeof s === 'number' && Number.isFinite(s))
  const avgAttentionScore =
    scores.length > 0
      ? Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2))
      : null

  const respSecs = insights
    .map((i) => i.avgAgentResponseSeconds)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  const avgAgentResponseSeconds =
    respSecs.length > 0
      ? Math.round(respSecs.reduce((a, b) => a + b, 0) / respSecs.length)
      : null

  const orderMins = completed
    .map((c) => c.timeToOrderMinutes)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  const avgTimeToOrderMinutes =
    orderMins.length > 0
      ? Math.round(orderMins.reduce((a, b) => a + b, 0) / orderMins.length)
      : null

  const satisfactionBreakdown = { high: 0, medium: 0, low: 0 }
  const speedBreakdown = { fast: 0, normal: 0, slow: 0 }
  let ordersCreatedDirectlyByAi = 0
  let humanInterventionOrders = 0

  for (const c of completed) {
    satisfactionBreakdown[c.satisfactionRating] =
      (satisfactionBreakdown[c.satisfactionRating] || 0) + 1
    speedBreakdown[c.speedRating] = (speedBreakdown[c.speedRating] || 0) + 1
    if (c.orderCreatedByAi) ordersCreatedDirectlyByAi += 1
    if (c.humanInterventionRequired) humanInterventionOrders += 1
  }

  const dropOffByStage: Record<string, number> = {}
  let agentMistakesCount = 0
  let criticalErrorsCount = 0

  for (const c of completed) {
    if (c.frictionPoints.length > 0 && c.criticalError) agentMistakesCount += 1
    if (c.criticalError) criticalErrorsCount += 1
  }
  for (const u of unsold) {
    dropOffByStage[u.dropOffStage] = (dropOffByStage[u.dropOffStage] || 0) + 1
    if (u.agentMistake) agentMistakesCount += 1
    if (u.criticalError) criticalErrorsCount += 1
  }

  const storeMap = new Map<
    string,
    {
      businessId: string
      storeName: string
      completedOrders: number
      unsoldConversations: number
      scores: number[]
      missingInfo: Set<string>
    }
  >()

  for (const item of insights) {
    const entry = storeMap.get(item.businessId) || {
      businessId: item.businessId,
      storeName: item.storeName || item.businessId,
      completedOrders: 0,
      unsoldConversations: 0,
      scores: [],
      missingInfo: new Set<string>(),
    }
    if (item.type === 'completed_order') {
      entry.completedOrders += 1
      entry.scores.push(item.attentionScore)
    } else {
      entry.unsoldConversations += 1
      item.missingInformation.forEach((m) => entry.missingInfo.add(m))
    }
    storeMap.set(item.businessId, entry)
  }

  const byStore: StoreDailyInsightBreakdown[] = Array.from(storeMap.values())
    .map((s) => ({
      businessId: s.businessId,
      storeName: s.storeName,
      completedOrders: s.completedOrders,
      unsoldConversations: s.unsoldConversations,
      avgScore:
        s.scores.length > 0
          ? Number((s.scores.reduce((a, b) => a + b, 0) / s.scores.length).toFixed(2))
          : null,
      missingInfoItems: Array.from(s.missingInfo).slice(0, 6),
    }))
    .sort(
      (a, b) =>
        b.completedOrders + b.unsoldConversations - (a.completedOrders + a.unsoldConversations)
    )

  return {
    completedOrdersAnalyzed: completed.length,
    unsoldConversationsAnalyzed: unsold.length,
    totalEvaluatedConversations: totalEvaluated,
    conversionRatePercent,
    ordersCreatedDirectlyByAi,
    humanInterventionOrders,
    avgAttentionScore,
    avgAgentResponseSeconds,
    avgTimeToOrderMinutes,
    satisfactionBreakdown,
    speedBreakdown,
    dropOffByStage,
    agentMistakesCount,
    criticalErrorsCount,
    totalAiLogsToday,
    byStore,
  }
}

async function loadDailyVisitsReport(
  db: FirebaseFirestore.Firestore,
  dateKey: string,
  bizNameById: Map<string, string>
): Promise<AiDailyVisitsReport> {
  const bySource: Partial<Record<VisitSource, number>> = {}
  const storeMap = new Map<string, StoreDailyVisitsItem>()
  let totalVisits = 0
  let trackedVisits = 0

  const addDailyDoc = (docSnap: FirebaseFirestore.DocumentSnapshot, fallbackBizId?: string) => {
    if (!docSnap.exists) return
    const data = docSnap.data() || {}
    const bizId = fallbackBizId || docSnap.ref.parent.parent?.id
    if (!bizId) return
    const count = typeof data.count === 'number' ? data.count : parseInt(String(data.count || 0), 10) || 0
    if (count <= 0) return

    totalVisits += count
    let item = storeMap.get(bizId)
    if (!item) {
      item = {
        businessId: bizId,
        storeName: bizNameById.get(bizId) || bizId,
        totalVisits: 0,
        sources: {},
      }
      storeMap.set(bizId, item)
    }
    item.totalVisits += count

    const rawSources = data.sources && typeof data.sources === 'object' ? data.sources : null
    let rowTracked = 0
    if (rawSources) {
      for (const [rawKey, rawVal] of Object.entries(rawSources)) {
        const val = typeof rawVal === 'number' ? rawVal : parseInt(String(rawVal || 0), 10) || 0
        if (val <= 0) continue
        const srcKey = normalizeVisitSource(rawKey) || 'other'
        item.sources[srcKey] = (item.sources[srcKey] || 0) + val
        bySource[srcKey] = (bySource[srcKey] || 0) + val
        rowTracked += val
      }
    }
    trackedVisits += Math.min(rowTracked, count)
  }

  try {
    const cgSnap = await db.collectionGroup('daily').where('date', '==', dateKey).get()
    cgSnap.forEach((d) => addDailyDoc(d))
  } catch {
    const bizIds = Array.from(bizNameById.keys())
    const BATCH = 25
    for (let i = 0; i < bizIds.length; i += BATCH) {
      const chunk = bizIds.slice(i, i + BATCH)
      const docs = await Promise.all(
        chunk.map((bizId) =>
          db.collection('visits').doc(bizId).collection('daily').doc(dateKey).get().catch(() => null)
        )
      )
      docs.forEach((d, idx) => {
        if (d) addDailyDoc(d, chunk[idx])
      })
    }
  }

  const byStore = Array.from(storeMap.values()).sort((a, b) => b.totalVisits - a.totalVisits)
  return { totalVisits, trackedVisits, bySource, byStore }
}

export async function generateDailyAiReport(params?: {
  dateKey?: string
  runPendingEvaluations?: boolean
  forceReevaluateAll?: boolean
  sendWhatsApp?: boolean
}): Promise<{ ok: boolean; report?: AiDailyReport; whatsappSent?: boolean; error?: string }> {
  const db = ensureAdminDb()
  if (!db) return { ok: false, error: 'Base de datos no disponible' }

  const dateKey =
    params?.dateKey && /^\d{4}-\d{2}-\d{2}$/.test(params.dateKey)
      ? params.dateKey
      : getEcuadorDateKey(new Date())

  const config = await getAiInsightsConfig()

  if (params?.runPendingEvaluations !== false) {
    await ensureDayEvaluationsComplete({
      dateKey,
      force: params?.forceReevaluateAll,
    })
  }

  const insights = await listConversationInsights({ dateKey, limit: 200 })

  // Contar total de logs del día en todas las tiendas activas
  let totalAiLogsToday = 0
  const bizNameById = new Map<string, string>()
  try {
    const bizSnap = await db.collection('businesses').get()
    for (const bDoc of bizSnap.docs) {
      const bData = bDoc.data() || {}
      bizNameById.set(bDoc.id, cleanStr(bData.name || bDoc.id, 120))
      if (bData.isActive === false) continue
      const cSnap = await bDoc.ref
        .collection('aiAgentLogs')
        .where('dateKey', '==', dateKey)
        .count()
        .get()
        .catch(() => null)
      totalAiLogsToday += Number(cSnap?.data()?.count || 0)
    }
  } catch {
    // silencioso
  }

  const metrics = computeDailyMetrics(insights, totalAiLogsToday)
  const visitsReport = await loadDailyVisitsReport(db, dateKey, bizNameById).catch(() => ({
    totalVisits: 0,
    trackedVisits: 0,
    bySource: {},
    byStore: [],
  }))
  const existingReport = await getDailyAiReport(dateKey)
  const preservedProposals = (existingReport?.proposals || []).filter(
    (p) => p.status === 'approved'
  )

  const completed = insights.filter(
    (i): i is CompletedOrderInsight => i.type === 'completed_order'
  )
  const unsold = insights.filter(
    (i): i is UnsoldConversationInsight => i.type === 'unsold_conversation'
  )

  let executiveSummary = ''
  let topWins: string[] = []
  let topImprovements: string[] = []
  let missingInfoHighlights: string[] = []
  let strategies: string[] = []
  let newProposals: AiImprovementProposal[] = []
  let usedProvider: string | undefined
  let usedModel: string | undefined

  if (insights.length === 0) {
    executiveSummary =
      totalAiLogsToday > 0
        ? `Hoy (${dateKey}) Iris registró ${totalAiLogsToday} respuesta(s), sin órdenes entregadas vinculadas a chat ni conversaciones cerradas pendientes de auditar hasta el momento.`
        : `Hoy (${dateKey}) no se registraron conversaciones atendidas por Iris para auditar.`
  } else {
    const completedDigest = completed.slice(0, 20).map((c, idx) => {
      return [
        `${idx + 1}. [VENTA][Tienda:${c.storeName} (ID:${c.businessId})] Cliente: ${c.customerName} | $${c.orderTotal.toFixed(2)} | Score:${c.attentionScore}/5 | Rapidez:${c.speedRating} (${c.avgAgentResponseSeconds ?? '?'}s, cierre en ${c.timeToOrderMinutes ?? '?'}m) | Satisfacción:${c.satisfactionRating}`,
        `   Bien: ${c.whatWentWell.join('; ')}`,
        c.searchHelpers.length ? `   Ayudó a elegir: ${c.searchHelpers.join('; ')}` : '',
        c.frictionPoints.length ? `   Fricción: ${c.frictionPoints.join('; ')}` : '',
        c.suggestedFixRule ? `   Regla sugerida: ${c.suggestedFixRule}` : '',
      ]
        .filter(Boolean)
        .join('\n')
    })

    const unsoldDigest = unsold.slice(0, 25).map((u, idx) => {
      return [
        `${idx + 1}. [SIN_VENTA][Tienda:${u.storeName} (ID:${u.businessId})] Cliente: ${u.customerName} | Etapa:${u.dropOffStage} | ErrorIris:${u.agentMistake ? 'SÍ' : 'No'}`,
        `   Buscaba: ${u.customerIntentSummary} -> No compró porque: ${u.dropOffReason}`,
        u.whatToImprove.length ? `   Mejorar: ${u.whatToImprove.join('; ')}` : '',
        u.missingInformation.length
          ? `   Info faltante (${u.missingInfoOwner}): ${u.missingInformation.join('; ')}`
          : '',
        u.suggestedStoreMessage ? `   Borrador mensaje tienda: "${u.suggestedStoreMessage}"` : '',
        u.suggestedRule ? `   Regla sugerida: "${u.suggestedRule}"` : '',
      ]
        .filter(Boolean)
        .join('\n')
    })

    const globalConfig = await getGlobalAiAgentConfig()
    const currentGlobalRulesList =
      globalConfig.globalLearnedRules.length > 0
        ? globalConfig.globalLearnedRules.map((r) => `- ${r.rule}`).join('\n')
        : '(Ninguna todavía)'

    const systemPrompt = [
      'Eres el Director de Entrenamiento y Calidad Conversacional de Fuddi.',
      'Cada noche entregas al fundador (Super-Admin) el resumen ejecutivo de cómo atendió pedidos Iris (el agente de IA por WhatsApp/Instagram) y propones estrategias accionables para hacerla cada día más hábil, rápida, persuasiva y libre de errores.',
      '',
      'Con base en las evaluaciones reales del día, genera un JSON con:',
      '- "executiveSummary": resumen cálido, directo y claro (2 a 4 oraciones) del desempeño del día.',
      '- "topWins": 2 a 4 puntos de lo que salió muy bien hoy (qué ayudó a los clientes a elegir, rapidez, satisfacción).',
      '- "topImprovements": 2 a 4 puntos concretos a mejorar según las conversaciones sin venta o fricciones.',
      '- "missingInfoHighlights": lista de datos que hicieron falta hoy en las tiendas o en Iris ([] si no faltó nada).',
      '- "strategies": 2 a 4 estrategias prácticas para elevar la habilidad de toma de pedidos de Iris.',
      '- "proposals": hasta 5 propuestas ACCIONABLES listas para que el fundador las apruebe con 1 clic o un mensaje. Cada propuesta debe ser uno de estos 3 tipos:',
      '   1) {"type":"global_rule","title":"...","rationale":"...","ruleText":"Instrucción clara y accionable (máx 250 chars) que aplica a TODAS las tiendas"}',
      '   2) {"type":"store_rule","businessId":"ID_EXACTO_DE_TIENDA","storeName":"...","title":"...","rationale":"...","ruleText":"Instrucción clara para esa tienda"}',
      '   3) {"type":"store_message","businessId":"ID_EXACTO_DE_TIENDA","storeName":"...","title":"...","rationale":"...","messageText":"Mensaje corto, cálido y natural por WhatsApp para el dueño de esa tienda comunicándole el hallazgo o preguntándole la info que faltó hoy"}',
      'IMPORTANTE: No propongas reglas que ya existan idénticas en las reglas globales actuales, ni inventes IDs de tiendas que no estén en el reporte. Si no hace falta ninguna propuesta de algún tipo, incluye solo las realmente valiosas.',
      '',
      'Responde EXCLUSIVAMENTE con JSON válido sin bloques markdown:',
      '{"executiveSummary":"...","topWins":["..."],"topImprovements":["..."],"missingInfoHighlights":["..."],"strategies":["..."],"proposals":[]}',
    ].join('\n')

    const userPrompt = [
      `Fecha: ${dateKey}`,
      `Métricas del día: ${metrics.completedOrdersAnalyzed} órdenes completadas con chat | ${metrics.unsoldConversationsAnalyzed} conversaciones sin venta | Conversión chat: ${metrics.conversionRatePercent}% | Score promedio: ${metrics.avgAttentionScore ?? 'N/D'}/5 | Respuesta promedio: ${metrics.avgAgentResponseSeconds ?? 'N/D'}s | Tiempo medio hasta orden: ${metrics.avgTimeToOrderMinutes ?? 'N/D'} min | Errores de Iris: ${metrics.agentMistakesCount}`,
      '',
      'Reglas globales ya aprendidas actualmente por Iris:',
      currentGlobalRulesList,
      '',
      '=== ÓRDENES COMPLETADAS HOY ===',
      completedDigest.join('\n\n') || '(Ninguna hoy)',
      '',
      '=== CONVERSACIONES SIN VENTA HOY ===',
      unsoldDigest.join('\n\n') || '(Ninguna hoy)',
    ].join('\n')

    const completion = await runTextCompletionWithProviders({
      provider: config.provider,
      systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    })

    usedProvider = completion.provider
    usedModel = completion.model
    const parsed = completion.ok && completion.text ? extractJsonObject(completion.text) : null

    executiveSummary =
      cleanMultiline(parsed?.executiveSummary, 800) ||
      `Hoy Iris participó en ${metrics.totalEvaluatedConversations} conversación(es) evaluadas: ${metrics.completedOrdersAnalyzed} terminaron en orden entregada (${metrics.conversionRatePercent}% de conversión) y ${metrics.unsoldConversationsAnalyzed} quedaron sin venta.`

    topWins = cleanStringArray(parsed?.topWins, 5, 260)
    topImprovements = cleanStringArray(parsed?.topImprovements, 5, 260)
    missingInfoHighlights = cleanStringArray(parsed?.missingInfoHighlights, 5, 260)
    strategies = cleanStringArray(parsed?.strategies, 5, 300)

    const rawProposals = Array.isArray(parsed?.proposals) ? parsed!.proposals : []
    let nextIdx = preservedProposals.length + 1

    for (const rawP of rawProposals.slice(0, 6)) {
      if (!rawP || typeof rawP !== 'object') continue
      const pType: AiProposalType | null =
        rawP.type === 'global_rule' || rawP.type === 'store_rule' || rawP.type === 'store_message'
          ? rawP.type
          : null
      if (!pType) continue

      const bizId = cleanStr(rawP.businessId || '', 120)
      if ((pType === 'store_rule' || pType === 'store_message') && (!bizId || !bizNameById.has(bizId))) {
        continue
      }

      const ruleText = cleanStr(rawP.ruleText || '', 380)
      const messageText = cleanMultiline(rawP.messageText || '', 900)
      if ((pType === 'global_rule' || pType === 'store_rule') && ruleText.length < 8) continue
      if (pType === 'store_message' && messageText.length < 12) continue

      const id = `P${nextIdx++}`
      newProposals.push({
        id,
        type: pType,
        status: 'pending',
        title:
          cleanStr(rawP.title, 140) ||
          (pType === 'global_rule'
            ? 'Nueva regla global para Iris'
            : pType === 'store_rule'
              ? `Regla para ${bizNameById.get(bizId) || 'tienda'}`
              : `Mensaje de hallazgo para ${bizNameById.get(bizId) || 'tienda'}`),
        rationale: cleanStr(rawP.rationale, 280) || 'Basado en las conversaciones de hoy.',
        ...(bizId ? { businessId: bizId, storeName: bizNameById.get(bizId) || cleanStr(rawP.storeName, 120) } : {}),
        ...(ruleText ? { ruleText } : {}),
        ...(messageText ? { messageText } : {}),
      })
    }
  }

  const nowMs = Date.now()
  const report: AiDailyReport = {
    dateKey,
    generatedAtMillis: existingReport?.generatedAtMillis || nowMs,
    updatedAtMillis: nowMs,
    metrics,
    visitsReport,
    executiveSummary,
    topWins,
    topImprovements,
    missingInfoHighlights,
    strategies,
    proposals: [...preservedProposals, ...newProposals],
    whatsappSummarySentAtMillis: existingReport?.whatsappSummarySentAtMillis || null,
    whatsappRecipients: existingReport?.whatsappRecipients || [],
    ...(usedProvider ? { provider: usedProvider } : {}),
    ...(usedModel ? { model: usedModel } : {}),
  }

  await db.collection(DAILY_REPORTS_COLLECTION).doc(dateKey).set(report)

  let whatsappSent = false
  if (params?.sendWhatsApp) {
    const sendRes = await sendDailyAiReportViaWhatsApp(dateKey)
    whatsappSent = sendRes.ok
    if (sendRes.report) {
      return { ok: true, report: sendRes.report, whatsappSent }
    }
  }

  return { ok: true, report, whatsappSent }
}

/**
 * Formatea el reporte diario de Iris en un mensaje ejecutivo y accionable para WhatsApp.
 */
export function formatDailyReportForWhatsApp(report: AiDailyReport): string {
  const m = report.metrics
  const lines: string[] = [
    `🧠 *Resumen Diario de Iris · ${report.dateKey}*`,
    '',
    `📊 *Métricas del día:*`,
    `• Conversaciones evaluadas: *${m.totalEvaluatedConversations}* (${m.totalAiLogsToday} resp. IA)`,
    `• Órdenes completadas con chat: *${m.completedOrdersAnalyzed}* (${m.conversionRatePercent}% conversión)`,
    `• Sin venta al cierre: *${m.unsoldConversationsAnalyzed}*`,
  ]

  const timingParts: string[] = []
  if (m.avgAgentResponseSeconds !== null) timingParts.push(`resp. ~${m.avgAgentResponseSeconds}s`)
  if (m.avgTimeToOrderMinutes !== null) timingParts.push(`cierre ~${m.avgTimeToOrderMinutes} min`)
  if (m.avgAttentionScore !== null) timingParts.push(`calidad ${m.avgAttentionScore}/5`)
  if (timingParts.length > 0) {
    lines.push(`• Velocidad y calidad: ${timingParts.join(' · ')}`)
  }
  if (m.completedOrdersAnalyzed > 0) {
    lines.push(
      `• Satisfacción percibida: 😊 Alta ${m.satisfactionBreakdown.high} · 🙂 Media ${m.satisfactionBreakdown.medium} · 😕 Baja ${m.satisfactionBreakdown.low}`
    )
  }
  if (m.agentMistakesCount > 0) {
    lines.push(`• Tropiezos/errores detectados: *${m.agentMistakesCount}*`)
  }

  if (report.visitsReport) {
    const vr = report.visitsReport
    const formatSourcesInline = (sourcesMap: Partial<Record<VisitSource, number>>, limit = 4) =>
      VISIT_SOURCE_ORDER
        .map((src) => ({ src, count: sourcesMap[src] || 0 }))
        .filter((x) => x.count > 0)
        .sort((a, b) => b.count - a.count)
        .slice(0, limit)
        .map((x) => `${VISIT_SOURCES[x.src].shortLabel} ${x.count}`)
        .join(', ')

    lines.push('', '👀 *Visitas por tienda y origen:*')
    if (vr.totalVisits === 0) {
      lines.push('• Sin visitas registradas hoy.')
    } else {
      const globalBreakdown = formatSourcesInline(vr.bySource, 6)
      lines.push(
        `• Total hoy: *${vr.totalVisits}* visitas${globalBreakdown ? ` (${globalBreakdown})` : ''}`
      )
      for (const st of vr.byStore.slice(0, 12)) {
        const srcText = formatSourcesInline(st.sources, 4)
        lines.push(`• *${st.storeName}*: ${st.totalVisits}${srcText ? ` (${srcText})` : ''}`)
      }
      if (vr.byStore.length > 12) {
        lines.push(`• _+${vr.byStore.length - 12} tienda(s) más en /admin/dashboard_`)
      }
    }
  }

  if (report.executiveSummary) {
    lines.push('', report.executiveSummary)
  }

  if (report.topWins.length > 0) {
    lines.push('', '✅ *Lo que salió bien y ayudó a vender:*')
    report.topWins.slice(0, 3).forEach((w) => lines.push(`• ${w}`))
  }

  if (report.topImprovements.length > 0) {
    lines.push('', '🔧 *Qué mejorar de los chats sin venta:*')
    report.topImprovements.slice(0, 3).forEach((imp) => lines.push(`• ${imp}`))
  }

  if (report.missingInfoHighlights.length > 0) {
    lines.push('', '❓ *Información que hizo falta hoy:*')
    report.missingInfoHighlights.slice(0, 3).forEach((mi) => lines.push(`• ${mi}`))
  }

  if (report.strategies.length > 0) {
    lines.push('', '🎯 *Estrategias sugeridas:*')
    report.strategies.slice(0, 3).forEach((st) => lines.push(`• ${st}`))
  }

  const pendingProposals = report.proposals.filter((p) => p.status === 'pending')
  if (pendingProposals.length > 0) {
    lines.push('', '🚀 *Propuestas listas para aplicar:*')
    for (const p of pendingProposals) {
      if (p.type === 'global_rule') {
        lines.push(`*[${p.id}]* 🌐 _Regla Global:_ "${p.ruleText}"`)
      } else if (p.type === 'store_rule') {
        lines.push(`*[${p.id}]* 🏪 _Regla ${p.storeName}:_ "${p.ruleText}"`)
      } else if (p.type === 'store_message') {
        lines.push(
          `*[${p.id}]* 💬 _Aviso automático a ${p.storeName}:_ "${cleanStr(p.messageText, 180)}"`
        )
      }
    }
    lines.push(
      '',
      '👉 Responde *#aprobar todo* o *#aprobar P1, P2* para aplicarlas ahora (o revísalas en `/admin/messages?tab=iris`).'
    )
  }

  return lines.join('\n').slice(0, 3850)
}

export async function sendDailyAiReportViaWhatsApp(
  dateKey?: string
): Promise<{ ok: boolean; sentCount: number; queuedCount: number; report?: AiDailyReport; error?: string }> {
  const db = ensureAdminDb()
  if (!db) return { ok: false, sentCount: 0, queuedCount: 0, error: 'Base de datos no disponible' }

  const targetDate =
    dateKey && /^\d{4}-\d{2}-\d{2}$/.test(dateKey) ? dateKey : getEcuadorDateKey(new Date())

  let report = await getDailyAiReport(targetDate)
  if (!report) {
    const gen = await generateDailyAiReport({ dateKey: targetDate, sendWhatsApp: false })
    if (!gen.ok || !gen.report) {
      return {
        ok: false,
        sentCount: 0,
        queuedCount: 0,
        error: gen.error || 'No se pudo generar el reporte diario',
      }
    }
    report = gen.report
  }

  const config = await getAiInsightsConfig()
  const phones = await resolveInsightRecipientPhones(config)
  if (phones.length === 0) {
    return { ok: false, sentCount: 0, queuedCount: 0, error: 'No hay teléfonos destinatarios configurados' }
  }

  const text = formatDailyReportForWhatsApp(report)
  const { sentCount, queuedCount } = await deliverAdminWhatsAppNotification({
    phones,
    text,
    tag: `iris_daily_${targetDate}`,
  })

  if (sentCount + queuedCount > 0) {
    const nowMs = Date.now()
    report = {
      ...report,
      whatsappSummarySentAtMillis: nowMs,
      whatsappRecipients: phones,
      updatedAtMillis: nowMs,
    }
    await db.collection(DAILY_REPORTS_COLLECTION).doc(targetDate).set(
      {
        whatsappSummarySentAtMillis: nowMs,
        whatsappRecipients: phones,
        updatedAtMillis: nowMs,
      },
      { merge: true }
    )
    return { ok: true, sentCount, queuedCount, report }
  }

  return {
    ok: false,
    sentCount: 0,
    queuedCount: 0,
    error: 'No se pudo enviar ni programar el resumen por WhatsApp',
  }
}

// ============================================================================
// 4. Aprobación / Rechazo de Propuestas (Web + WhatsApp Super-Admin)
// ============================================================================

function computeNextOutreachIso(defaultHHMM: string, sendNow = false): string {
  if (sendNow) {
    return new Date(Date.now() + 10_000).toISOString()
  }
  const clock = getEcuadorClockParts(new Date())
  // Si estamos en horario laboral amigable (08:30 a 20:30), programar en 1 minuto
  if (clock.minutesOfDay >= 8 * 60 + 30 && clock.minutesOfDay <= 20 * 60 + 30) {
    return new Date(Date.now() + 60_000).toISOString()
  }

  // Si es de noche o madrugada, programar para las `defaultHHMM` (ej. 09:30)
  const [targetH, targetM] = parseHHMM(defaultHHMM, '09:30')
    .split(':')
    .map((n) => parseInt(n, 10))
  const [y, m, d] = clock.dateKey.split('-').map((n) => parseInt(n, 10))
  const addDay = clock.minutesOfDay > 20 * 60 + 30 ? 1 : 0
  // Construir UTC equivalente a HH:mm en Ecuador (-05:00)
  const targetUtc = new Date(Date.UTC(y, m - 1, d + addDay, targetH + 5, targetM, 0, 0))
  if (targetUtc.getTime() <= Date.now() + 60_000) {
    return new Date(Date.now() + 60_000).toISOString()
  }
  return targetUtc.toISOString()
}

export async function applyAiReportProposals(params: {
  dateKey?: string
  proposalIds: string[] | 'all'
  action: 'approve' | 'reject'
  actorLabel?: string
  actorPhone?: string
  overrideText?: string
  sendStoreMessagesNow?: boolean
}): Promise<{
  ok: boolean
  dateKey: string
  applied: Array<{ id: string; ok: boolean; summary: string }>
  report?: AiDailyReport
  error?: string
}> {
  const db = ensureAdminDb()
  if (!db) {
    return { ok: false, dateKey: '', applied: [], error: 'Base de datos no disponible' }
  }

  // Si no se especifica dateKey, buscar el reporte más reciente (hoy o ayer) que tenga propuestas pendientes
  let targetDate =
    params.dateKey && /^\d{4}-\d{2}-\d{2}$/.test(params.dateKey) ? params.dateKey : ''
  let report: AiDailyReport | null = null

  if (targetDate) {
    report = await getDailyAiReport(targetDate)
  } else {
    const todayKey = getEcuadorDateKey(new Date())
    const yesterdayKey = getEcuadorDateKey(new Date(Date.now() - 24 * 3600 * 1000))
    const todayReport = await getDailyAiReport(todayKey)
    if (todayReport && todayReport.proposals.some((p) => p.status === 'pending')) {
      targetDate = todayKey
      report = todayReport
    } else {
      const yReport = await getDailyAiReport(yesterdayKey)
      if (yReport && yReport.proposals.length > 0) {
        targetDate = yesterdayKey
        report = yReport
      } else if (todayReport) {
        targetDate = todayKey
        report = todayReport
      }
    }
  }

  if (!report || !targetDate) {
    return {
      ok: false,
      dateKey: targetDate || getEcuadorDateKey(new Date()),
      applied: [],
      error: 'No encontré un resumen diario con propuestas para aplicar.',
    }
  }

  const config = await getAiInsightsConfig()
  const rawIdList: string[] =
    params.proposalIds === 'all'
      ? report.proposals.filter((p) => p.status === 'pending').map((p) => p.id.toUpperCase())
      : params.proposalIds.map((id: string) => {
          const clean = String(id || '').trim().toUpperCase()
          return /^\d+$/.test(clean) ? `P${clean}` : clean
        })
  const wantedSet = new Set<string>(rawIdList)

  if (wantedSet.size === 0) {
    return {
      ok: false,
      dateKey: targetDate,
      applied: [],
      report,
      error: 'No hay propuestas pendientes seleccionadas.',
    }
  }

  const applied: Array<{ id: string; ok: boolean; summary: string }> = []
  const nextProposals: AiImprovementProposal[] = []

  for (const prop of report.proposals) {
    if (!wantedSet.has(prop.id.toUpperCase())) {
      nextProposals.push(prop)
      continue
    }

    if (prop.status === 'approved' && params.action === 'approve') {
      applied.push({
        id: prop.id,
        ok: true,
        summary: `[${prop.id}] Ya estaba aprobada (${prop.appliedSummary || prop.title})`,
      })
      nextProposals.push(prop)
      continue
    }

    if (params.action === 'reject') {
      const updated: AiImprovementProposal = {
        ...prop,
        status: 'rejected',
        appliedAtMillis: Date.now(),
        appliedBy: params.actorLabel || 'Super-Admin',
        appliedSummary: 'Descartada',
      }
      nextProposals.push(updated)
      applied.push({ id: prop.id, ok: true, summary: `[${prop.id}] Propuesta descartada` })
      continue
    }

    // Acción: approve
    const customText = params.overrideText ? params.overrideText.trim() : ''

    if (prop.type === 'global_rule') {
      const ruleText = customText || prop.ruleText || ''
      const res = await addGlobalLearnedRule({
        rawInstruction: ruleText,
        source: params.actorPhone ? 'whatsapp_admin' : 'web',
        addedByPhone: params.actorPhone,
        addedByName: params.actorLabel || 'Aprendizaje Diario Iris',
      })
      if (res.ok && res.rule) {
        const summary = `Regla global aprendida: "${res.rule.rule}"`
        nextProposals.push({
          ...prop,
          ruleText: res.rule.rule,
          status: 'approved',
          appliedAtMillis: Date.now(),
          appliedBy: params.actorLabel || 'Super-Admin',
          appliedSummary: summary,
          createdRuleId: res.rule.id,
        })
        applied.push({ id: prop.id, ok: true, summary: `[${prop.id}] 🌐 ${summary}` })
      } else {
        nextProposals.push(prop)
        applied.push({
          id: prop.id,
          ok: false,
          summary: `[${prop.id}] Error guardando regla global: ${res.error || 'falló'}`,
        })
      }
      continue
    }

    if (prop.type === 'store_rule') {
      const ruleText = customText || prop.ruleText || ''
      const bizId = prop.businessId || ''
      if (!bizId) {
        nextProposals.push(prop)
        applied.push({ id: prop.id, ok: false, summary: `[${prop.id}] Falta ID de tienda` })
        continue
      }
      const res = await addStoreLearnedRule({
        businessId: bizId,
        rawInstruction: ruleText,
        source: params.actorPhone ? 'whatsapp_admin' : 'web',
        addedByPhone: params.actorPhone,
        addedByName: params.actorLabel || 'Aprendizaje Diario Iris',
      })
      if (res.ok && res.rule) {
        const summary = `Regla guardada en ${prop.storeName || bizId}: "${res.rule.rule}"`
        nextProposals.push({
          ...prop,
          ruleText: res.rule.rule,
          status: 'approved',
          appliedAtMillis: Date.now(),
          appliedBy: params.actorLabel || 'Super-Admin',
          appliedSummary: summary,
          createdRuleId: res.rule.id,
        })
        applied.push({ id: prop.id, ok: true, summary: `[${prop.id}] 🏪 ${summary}` })
      } else {
        nextProposals.push(prop)
        applied.push({
          id: prop.id,
          ok: false,
          summary: `[${prop.id}] Error guardando regla en tienda: ${res.error || 'falló'}`,
        })
      }
      continue
    }

    if (prop.type === 'store_message') {
      const msgText = customText || prop.messageText || ''
      const target = prop.targetPhone || prop.storeName || prop.businessId || ''
      const sendAtIso = computeNextOutreachIso(
        config.storeOutreachDefaultTime,
        Boolean(params.sendStoreMessagesNow)
      )
      const schedRes = await createScheduledWhatsAppMessage({
        target,
        text: msgText,
        sendAtIso,
        fromBusinessId: ADMIN_SESSION_ID,
        createdByPhone: params.actorPhone || DEFAULT_SUPERADMIN_PHONE,
        notifySenderOnSent: true,
      })
      if (schedRes.ok) {
        const whenStr = formatEcuadorDateTime(new Date(sendAtIso).getTime())
        const summary = `Mensaje automatizado para ${prop.storeName || target} programado (${whenStr})`
        nextProposals.push({
          ...prop,
          messageText: msgText,
          status: 'approved',
          appliedAtMillis: Date.now(),
          appliedBy: params.actorLabel || 'Super-Admin',
          appliedSummary: summary,
          scheduledMessageId: schedRes.id,
        })
        applied.push({ id: prop.id, ok: true, summary: `[${prop.id}] 💬 ${summary}` })
      } else {
        nextProposals.push(prop)
        applied.push({
          id: prop.id,
          ok: false,
          summary: `[${prop.id}] No se pudo programar aviso a ${prop.storeName || target}: ${schedRes.summary}`,
        })
      }
      continue
    }

    nextProposals.push(prop)
  }

  const updatedReport: AiDailyReport = {
    ...report,
    proposals: nextProposals,
    updatedAtMillis: Date.now(),
  }

  await db.collection(DAILY_REPORTS_COLLECTION).doc(targetDate).set(updatedReport)

  return {
    ok: applied.some((a) => a.ok),
    dateKey: targetDate,
    applied,
    report: updatedReport,
  }
}

/**
 * Intercepta comandos rápidos por WhatsApp del Super-Admin para aprobar/rechazar propuestas o pedir el resumen:
 * Ej: "#aprobar todo", "#aprobar P1, P3", "#aprobar 1 y 2", "#rechazar P2", "#resumen-iris"
 */
export async function tryHandleSuperAdminInsightsCommand(params: {
  senderPhone: string
  incomingText: string
}): Promise<{ handled: boolean; reply?: string }> {
  const clean = String(params.incomingText || '').trim()
  if (!clean) return { handled: false }

  if (/^[#/]\s*(resumen-iris|resumeniris|insights-iris|reporte-iris)(?:\s+(\d{4}-\d{2}-\d{2}))?$/i.test(clean)) {
    const m = clean.match(/(\d{4}-\d{2}-\d{2})/)
    const dateKey = m ? m[1] : getEcuadorDateKey(new Date())
    const gen = await generateDailyAiReport({
      dateKey,
      runPendingEvaluations: true,
      sendWhatsApp: false,
    })
    if (!gen.ok || !gen.report) {
      return {
        handled: true,
        reply: `⚠️ No pude generar el resumen de Iris para ${dateKey}: ${gen.error || 'error'}`,
      }
    }
    return {
      handled: true,
      reply: formatDailyReportForWhatsApp(gen.report),
    }
  }

  const cmdMatch = clean.match(
    /^(?:[#/]\s*)?(aprobar|aplicar|rechazar|descartar)(?:\s+propuestas?)?\s+(todo|todas|all|(?:p?\d+[\s,y]*)+)$/i
  )
  // Para comandos sin '#' ni '/', exigir que mencionen explícitamente P1/P2 o "todo" tras #aprobar para no chocar con charla normal
  const hasPrefixOrExplicitP =
    clean.startsWith('#') ||
    clean.startsWith('/') ||
    /\bp\d+\b/i.test(clean) ||
    /^(aprobar|aplicar)\s+(todo|todas)\b/i.test(clean)

  if (!cmdMatch || !hasPrefixOrExplicitP) {
    return { handled: false }
  }

  const verb = cmdMatch[1].toLowerCase()
  const rawTargets = cmdMatch[2].trim().toLowerCase()
  const action: 'approve' | 'reject' =
    verb === 'aprobar' || verb === 'aplicar' ? 'approve' : 'reject'

  const proposalIds: string[] | 'all' =
    rawTargets === 'todo' || rawTargets === 'todas' || rawTargets === 'all'
      ? 'all'
      : Array.from(rawTargets.matchAll(/p?(\d+)/gi)).map((m) => `P${m[1]}`)

  const res = await applyAiReportProposals({
    proposalIds,
    action,
    actorLabel: 'Super-Admin WhatsApp',
    actorPhone: params.senderPhone,
  })

  if (!res.ok && res.applied.length === 0) {
    return { handled: true, reply: `⚠️ ${res.error || 'No se pudieron procesar las propuestas.'}` }
  }

  const lines = [
    `🧠 *Propuestas del Resumen de Iris (${res.dateKey}):*`,
    ...res.applied.map((a) => `${a.ok ? '✅' : '⚠️'} ${a.summary}`),
  ]
  return { handled: true, reply: lines.join('\n') }
}

// ============================================================================
// 4B. Aprobar / Agregar / Revertir mejoras directamente desde cada tarjeta
// ============================================================================

function normalizeImprovementKey(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export async function applyInsightCardImprovement(params: {
  insightId: string
  improvementText: string
  scope: 'store' | 'global'
  isCustom?: boolean
  actorLabel?: string
}): Promise<{
  ok: boolean
  insight?: AiConversationInsight
  applied?: AppliedCardImprovement
  error?: string
}> {
  const db = ensureAdminDb()
  if (!db) return { ok: false, error: 'Base de datos no disponible' }

  const insightId = String(params.insightId || '').trim()
  const cleanImprovement = cleanStr(params.improvementText, 420)
  if (!insightId || !cleanImprovement) {
    return { ok: false, error: 'Escribe la mejora o selecciona un punto válido.' }
  }

  const ref = db.collection(INSIGHTS_COLLECTION).doc(insightId)
  const snap = await ref.get()
  if (!snap.exists) {
    return { ok: false, error: 'No se encontró la tarjeta de evaluación.' }
  }

  const currentData = { id: snap.id, ...(snap.data() as any) } as AiConversationInsight
  const existingList: AppliedCardImprovement[] = Array.isArray(currentData.appliedImprovements)
    ? [...currentData.appliedImprovements]
    : []

  const normTarget = normalizeImprovementKey(cleanImprovement)
  if (!params.isCustom) {
    const already = existingList.find(
      (x) => !x.isCustom && normalizeImprovementKey(x.originalText) === normTarget
    )
    if (already) {
      return { ok: true, insight: currentData, applied: already }
    }
  }

  const ruleRes =
    params.scope === 'global'
      ? await addGlobalLearnedRule({
          rawInstruction: cleanImprovement,
          source: 'web',
          addedByName: params.actorLabel || 'Super-Admin Web',
        })
      : await addStoreLearnedRule({
          businessId: currentData.businessId,
          rawInstruction: cleanImprovement,
          source: 'web',
          addedByName: params.actorLabel || 'Super-Admin Web',
        })

  if (!ruleRes.ok || !ruleRes.rule) {
    return {
      ok: false,
      error: ruleRes.error || 'No se pudo guardar la mejora como regla de Iris.',
    }
  }

  const appliedEntry: AppliedCardImprovement = {
    id: `imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    originalText: cleanImprovement,
    learnedRuleText: ruleRes.rule.rule,
    ruleId: ruleRes.rule.id,
    scope: params.scope,
    ...(params.isCustom ? { isCustom: true } : {}),
    appliedAtMillis: Date.now(),
  }

  const nextList = [...existingList, appliedEntry]
  await ref.set({ appliedImprovements: nextList }, { merge: true })

  const updatedInsight: AiConversationInsight = {
    ...currentData,
    appliedImprovements: nextList,
  }

  return {
    ok: true,
    insight: updatedInsight,
    applied: appliedEntry,
  }
}

export async function revertInsightCardImprovement(params: {
  insightId: string
  appliedId: string
}): Promise<{
  ok: boolean
  insight?: AiConversationInsight
  error?: string
}> {
  const db = ensureAdminDb()
  if (!db) return { ok: false, error: 'Base de datos no disponible' }

  const insightId = String(params.insightId || '').trim()
  const appliedId = String(params.appliedId || '').trim()
  if (!insightId || !appliedId) {
    return { ok: false, error: 'Parámetros incompletos.' }
  }

  const ref = db.collection(INSIGHTS_COLLECTION).doc(insightId)
  const snap = await ref.get()
  if (!snap.exists) {
    return { ok: false, error: 'No se encontró la tarjeta de evaluación.' }
  }

  const currentData = { id: snap.id, ...(snap.data() as any) } as AiConversationInsight
  const existingList: AppliedCardImprovement[] = Array.isArray(currentData.appliedImprovements)
    ? [...currentData.appliedImprovements]
    : []

  const target = existingList.find((x) => x.id === appliedId)
  if (!target) {
    return { ok: true, insight: currentData }
  }

  if (target.ruleId) {
    if (target.scope === 'global') {
      await removeGlobalLearnedRule(target.ruleId).catch(() => null)
    } else if (currentData.businessId) {
      await removeStoreLearnedRule(currentData.businessId, target.ruleId).catch(() => null)
    }
  }

  const nextList = existingList.filter((x) => x.id !== appliedId)
  await ref.set({ appliedImprovements: nextList }, { merge: true })

  const updatedInsight: AiConversationInsight = {
    ...currentData,
    appliedImprovements: nextList,
  }

  return { ok: true, insight: updatedInsight }
}

// ============================================================================
// 5. Orquestador periódico para whatsapp-worker (corre cada 5 min en 2do plano)
// ============================================================================

let insightsTickRunning = false

const DAY_NAMES_EN = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
]
const DAY_NAMES_ES = [
  'domingo',
  'lunes',
  'martes',
  'miercoles',
  'jueves',
  'viernes',
  'sabado',
]

export async function runPeriodicAiInsightsTick(): Promise<void> {
  if (insightsTickRunning) return
  const db = ensureAdminDb()
  if (!db) return

  insightsTickRunning = true
  try {
    const config = await getAiInsightsConfig()
    if (!config.enabled) return

    const clock = getEcuadorClockParts(new Date())
    const currentDayEn = DAY_NAMES_EN[clock.dayOfWeek]
    const currentDayEs = DAY_NAMES_ES[clock.dayOfWeek]

    // A) Evaluar tiendas que ya cumplieron su hora de cierre + closeGraceMinutes
    if (config.evaluateUnsoldAfterClose) {
      const bizSnap = await db.collection('businesses').get()
      for (const bDoc of bizSnap.docs) {
        const biz = bDoc.data() || {}
        if (biz.isActive === false || !biz.schedule) continue

        const scheduleKeys = Object.keys(biz.schedule)
        const todayKey = scheduleKeys.find((k) => {
          const clean = k
            .toLowerCase()
            .trim()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
          return clean === currentDayEn || clean === currentDayEs
        })
        const todaySched = todayKey ? biz.schedule[todayKey] : null
        if (!todaySched || !todaySched.isOpen || !todaySched.close) continue

        const closeTimeStr = String(todaySched.close).trim().split(' ')[0]
        const closeHHMM = parseHHMM(closeTimeStr, '')
        if (!closeHHMM) continue

        const closeMins = hhmmToMinutes(closeHHMM)
        const targetAuditMins = closeMins + config.closeGraceMinutes

        // Si el cierre + gracia cae dentro del día actual (ej. <= 23:55) y ya lo alcanzamos
        if (
          targetAuditMins < 24 * 60 &&
          clock.minutesOfDay >= targetAuditMins &&
          clock.minutesOfDay <= targetAuditMins + 90
        ) {
          const auditRef = db
            .collection(STORE_CLOSE_AUDITS_COLLECTION)
            .doc(`${bDoc.id}_${clock.dateKey}`)
          const auditSnap = await auditRef.get()
          if (!auditSnap.exists) {
            console.log(
              `[AI Insights] Ejecutando auditoría post-cierre para "${biz.name || bDoc.id}" (${clock.dateKey})...`
            )
            await ensureDayEvaluationsComplete({
              dateKey: clock.dateKey,
              businessId: bDoc.id,
            })
          }
        }
      }
    }

    // B) Enviar Resumen Diario Consolidado a la hora configurada (por defecto 21:00)
    if (config.sendDailyWhatsAppSummary) {
      const summaryTargetMins = hhmmToMinutes(config.dailySummaryTime)
      if (
        clock.minutesOfDay >= summaryTargetMins &&
        clock.minutesOfDay <= Math.min(23 * 60 + 58, summaryTargetMins + 60)
      ) {
        const existingReport = await getDailyAiReport(clock.dateKey)
        if (!existingReport?.whatsappSummarySentAtMillis) {
          console.log(
            `[AI Insights] Generando y enviando Resumen Diario de Iris (${clock.dateKey}) a Super-Admin...`
          )
          await generateDailyAiReport({
            dateKey: clock.dateKey,
            runPendingEvaluations: true,
            sendWhatsApp: true,
          })
        }
      }
    }
  } catch (err) {
    console.warn('[AI Insights] Error en tick periódico:', err)
  } finally {
    insightsTickRunning = false
  }
}

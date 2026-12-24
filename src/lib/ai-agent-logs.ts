import { ensureAdminDb } from '@/lib/firebase-admin'
import type { AiProviderId } from '@/lib/ai-chat-agent'

export type AiAgentLogChannel = 'whatsapp' | 'instagram'
export type AiAgentLogSource = 'auto_reply' | 'manual_suggest' | 'test'
export type AiAgentLogStatus = 'generated' | 'sent' | 'suggested' | 'discarded' | 'error'
export type AiAgentLogReviewStatus = 'pending' | 'ok' | 'error' | 'corrected'

export interface AiAgentLogHistoryItem {
  fromMe: boolean
  text: string
  time?: string
  source?: string
}

export interface AiAgentLogContextSnapshot {
  isRegisteredClient: boolean
  savedLocationsCount: number
  hadActiveOrders: boolean
  chatLabels?: string[]
  chatStatus?: string
  antiRepetitionNotes?: string
  receiptValidationApplied: boolean
  customerContextSnippet?: string
  learnedRulesCount: number
  globalLearnedRulesCount: number
}

export interface AiAgentLogActionsTaken {
  preorderSummary?: string | null
  createdClient?: { id: string; nombres: string } | null
  createdOrderId?: string | null
  savedNewLocation?: boolean
}

export interface AiAgentLogReview {
  status: AiAgentLogReviewStatus
  feedback?: string
  correctionRuleId?: string | null
  correctionRuleText?: string | null
  correctionScope?: 'store' | 'global' | null
  reviewedAtMillis?: number
  reviewedBy?: string
}

export interface AiAgentLogEntry {
  id: string
  businessId: string
  storeName?: string
  dateKey: string // YYYY-MM-DD (America/Guayaquil)
  timestampMillis: number
  timeLabel: string // e.g. "11:42 am"
  channel: AiAgentLogChannel
  source: AiAgentLogSource
  conversationId?: string
  customerName: string
  customerPhone?: string
  customerClientId?: string
  incomingText: string
  recentHistory: AiAgentLogHistoryItem[]
  provider?: AiProviderId | string
  model?: string
  failedProviders?: string[]
  durationMs: number
  reply: string
  reasoning?: string
  status: AiAgentLogStatus
  statusDetail?: string
  contextSnapshot: AiAgentLogContextSnapshot
  actionsTaken?: AiAgentLogActionsTaken
  review: AiAgentLogReview
}

export interface AiAgentDiarySummary {
  dateKey: string
  total: number
  sent: number
  suggested: number
  discarded: number
  errors: number
  reviewedOk: number
  flaggedErrors: number
  corrected: number
  byProvider: Record<string, number>
}

export function getEcuadorDateKey(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Guayaquil',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

export function getEcuadorTimeLabel(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Guayaquil',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now)
  const hh = (parts.find((p) => p.type === 'hour')?.value || '00').replace(/^24$/, '00').padStart(2, '0')
  const mm = (parts.find((p) => p.type === 'minute')?.value || '00').padStart(2, '0')
  return `${hh}:${mm}`
}

function cleanString(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen)
}

/**
 * Registra una interacción del agente de tienda (Iris) en Firestore:
 * businesses/{businessId}/aiAgentLogs/{logId}
 */
export async function recordAiAgentLog(params: {
  businessId: string
  storeName?: string
  channel: AiAgentLogChannel
  source: AiAgentLogSource
  conversationId?: string
  customerName?: string
  customerPhone?: string
  customerClientId?: string
  incomingText: string
  recentHistory?: AiAgentLogHistoryItem[]
  provider?: string
  model?: string
  failedProviders?: string[]
  durationMs: number
  reply: string
  reasoning?: string
  status: AiAgentLogStatus
  statusDetail?: string
  contextSnapshot: AiAgentLogContextSnapshot
  actionsTaken?: AiAgentLogActionsTaken
}): Promise<string | null> {
  const db = ensureAdminDb()
  if (!db || !params.businessId) return null

  try {
    const now = new Date()
    const timestampMillis = now.getTime()
    const dateKey = getEcuadorDateKey(now)
    const timeLabel = getEcuadorTimeLabel(now)

    const colRef = db
      .collection('businesses')
      .doc(params.businessId)
      .collection('aiAgentLogs')
    const docRef = colRef.doc()

    const sanitizedHistory: AiAgentLogHistoryItem[] = Array.isArray(params.recentHistory)
      ? params.recentHistory.slice(-6).map((h) => ({
          fromMe: Boolean(h.fromMe),
          text: cleanString(h.text, 280),
          ...(h.time ? { time: cleanString(h.time, 32) } : {}),
          ...(h.source ? { source: cleanString(h.source, 32) } : {}),
        }))
      : []

    const entry: AiAgentLogEntry = {
      id: docRef.id,
      businessId: params.businessId,
      ...(params.storeName ? { storeName: cleanString(params.storeName, 120) } : {}),
      dateKey,
      timestampMillis,
      timeLabel,
      channel: params.channel,
      source: params.source,
      ...(params.conversationId ? { conversationId: cleanString(params.conversationId, 160) } : {}),
      customerName: cleanString(params.customerName || 'Cliente sin nombre', 120),
      ...(params.customerPhone ? { customerPhone: cleanString(params.customerPhone, 40) } : {}),
      ...(params.customerClientId ? { customerClientId: cleanString(params.customerClientId, 120) } : {}),
      incomingText: cleanString(params.incomingText, 1200),
      recentHistory: sanitizedHistory,
      ...(params.provider ? { provider: cleanString(params.provider, 40) } : {}),
      ...(params.model ? { model: cleanString(params.model, 100) } : {}),
      ...(Array.isArray(params.failedProviders) && params.failedProviders.length > 0
        ? { failedProviders: params.failedProviders.slice(0, 6).map((e) => cleanString(e, 200)) }
        : {}),
      durationMs: Math.max(0, Math.round(Number(params.durationMs) || 0)),
      reply: cleanString(params.reply, 2000),
      ...(params.reasoning ? { reasoning: cleanString(params.reasoning, 600) } : {}),
      status: params.status,
      ...(params.statusDetail ? { statusDetail: cleanString(params.statusDetail, 300) } : {}),
      contextSnapshot: {
        isRegisteredClient: Boolean(params.contextSnapshot?.isRegisteredClient),
        savedLocationsCount: Math.max(0, Number(params.contextSnapshot?.savedLocationsCount) || 0),
        hadActiveOrders: Boolean(params.contextSnapshot?.hadActiveOrders),
        ...(Array.isArray(params.contextSnapshot?.chatLabels) &&
        params.contextSnapshot.chatLabels.length > 0
          ? {
              chatLabels: params.contextSnapshot.chatLabels
                .map((l) => cleanString(l, 40))
                .filter(Boolean)
                .slice(0, 12),
            }
          : {}),
        ...(params.contextSnapshot?.chatStatus
          ? { chatStatus: cleanString(params.contextSnapshot.chatStatus, 32) }
          : {}),
        ...(params.contextSnapshot?.antiRepetitionNotes
          ? { antiRepetitionNotes: cleanString(params.contextSnapshot.antiRepetitionNotes, 400) }
          : {}),
        receiptValidationApplied: Boolean(params.contextSnapshot?.receiptValidationApplied),
        ...(params.contextSnapshot?.customerContextSnippet
          ? { customerContextSnippet: cleanString(params.contextSnapshot.customerContextSnippet, 900) }
          : {}),
        learnedRulesCount: Math.max(0, Number(params.contextSnapshot?.learnedRulesCount) || 0),
        globalLearnedRulesCount: Math.max(0, Number(params.contextSnapshot?.globalLearnedRulesCount) || 0),
      },
      ...(params.actionsTaken
        ? {
            actionsTaken: {
              ...(params.actionsTaken.preorderSummary
                ? { preorderSummary: cleanString(params.actionsTaken.preorderSummary, 400) }
                : {}),
              ...(params.actionsTaken.createdClient
                ? {
                    createdClient: {
                      id: cleanString(params.actionsTaken.createdClient.id, 120),
                      nombres: cleanString(params.actionsTaken.createdClient.nombres, 120),
                    },
                  }
                : {}),
              ...(params.actionsTaken.createdOrderId
                ? { createdOrderId: cleanString(params.actionsTaken.createdOrderId, 120) }
                : {}),
              ...(params.actionsTaken.savedNewLocation ? { savedNewLocation: true } : {}),
            },
          }
        : {}),
      review: {
        status: 'pending',
      },
    }

    await docRef.set(entry)
    return docRef.id
  } catch (err) {
    console.warn('[AI Agent Logs] Error guardando log:', err)
    return null
  }
}

/**
 * Actualiza el estado final de envío o la orden creada de un log existente.
 */
export async function updateAiAgentLogOutcome(params: {
  businessId: string
  logId?: string | null
  status?: AiAgentLogStatus
  statusDetail?: string
  createdOrderId?: string | null
}): Promise<void> {
  if (!params.businessId || !params.logId) return
  const db = ensureAdminDb()
  if (!db) return

  try {
    const patch: Record<string, any> = {}
    if (params.status) patch.status = params.status
    if (params.statusDetail !== undefined) {
      patch.statusDetail = cleanString(params.statusDetail, 300)
    }
    if (params.createdOrderId) {
      patch['actionsTaken.createdOrderId'] = cleanString(params.createdOrderId, 120)
    }
    if (Object.keys(patch).length === 0) return

    await db
      .collection('businesses')
      .doc(params.businessId)
      .collection('aiAgentLogs')
      .doc(params.logId)
      .update(patch)
  } catch (err) {
    console.warn('[AI Agent Logs] Error actualizando outcome del log:', err)
  }
}

/**
 * Lista los logs de Iris de un negocio para una fecha (YYYY-MM-DD Ecuador).
 * Consulta solo por dateKey para evitar requerir índices compuestos en Firestore,
 * y ordena en memoria por timestampMillis descendente.
 */
export async function listAiAgentLogs(params: {
  businessId: string
  dateKey?: string
  limit?: number
}): Promise<{ logs: AiAgentLogEntry[]; summary: AiAgentDiarySummary }> {
  const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(String(params.dateKey || ''))
    ? String(params.dateKey)
    : getEcuadorDateKey(new Date())
  const limit = Math.max(1, Math.min(200, Number(params.limit) || 100))

  const emptySummary: AiAgentDiarySummary = {
    dateKey,
    total: 0,
    sent: 0,
    suggested: 0,
    discarded: 0,
    errors: 0,
    reviewedOk: 0,
    flaggedErrors: 0,
    corrected: 0,
    byProvider: {},
  }

  const db = ensureAdminDb()
  if (!db || !params.businessId) {
    return { logs: [], summary: emptySummary }
  }

  try {
    const snap = await db
      .collection('businesses')
      .doc(params.businessId)
      .collection('aiAgentLogs')
      .where('dateKey', '==', dateKey)
      .get()

    const allLogs: AiAgentLogEntry[] = snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as any) }) as AiAgentLogEntry)
      .sort((a, b) => (Number(b.timestampMillis) || 0) - (Number(a.timestampMillis) || 0))

    const summary: AiAgentDiarySummary = { ...emptySummary, total: allLogs.length, byProvider: {} }
    for (const log of allLogs) {
      if (log.status === 'sent') summary.sent += 1
      else if (log.status === 'suggested') summary.suggested += 1
      else if (log.status === 'discarded') summary.discarded += 1
      else if (log.status === 'error') summary.errors += 1

      const rStatus = log.review?.status || 'pending'
      if (rStatus === 'ok') summary.reviewedOk += 1
      else if (rStatus === 'error') summary.flaggedErrors += 1
      else if (rStatus === 'corrected') summary.corrected += 1

      const prov = String(log.provider || 'desconocido').toLowerCase()
      summary.byProvider[prov] = (summary.byProvider[prov] || 0) + 1
    }

    return {
      logs: allLogs.slice(0, limit),
      summary,
    }
  } catch (err) {
    console.warn('[AI Agent Logs] Error listando logs:', err)
    return { logs: [], summary: emptySummary }
  }
}

/**
 * Actualiza el estado de revisión de un log (ok, error, corrected) y opcionalmente vincula la regla aprendida.
 */
export async function updateAiAgentLogReview(params: {
  businessId: string
  logId: string
  status: AiAgentLogReviewStatus
  feedback?: string
  correctionRuleId?: string | null
  correctionRuleText?: string | null
  correctionScope?: 'store' | 'global' | null
  reviewedBy?: string
}): Promise<{ ok: boolean; error?: string }> {
  const db = ensureAdminDb()
  if (!db || !params.businessId || !params.logId) {
    return { ok: false, error: 'Parámetros inválidos' }
  }

  try {
    const docRef = db
      .collection('businesses')
      .doc(params.businessId)
      .collection('aiAgentLogs')
      .doc(params.logId)
    const snap = await docRef.get()
    if (!snap.exists) {
      return { ok: false, error: 'Registro de log no encontrado' }
    }

    const reviewPayload: AiAgentLogReview = {
      status: params.status,
      reviewedAtMillis: Date.now(),
      ...(params.feedback ? { feedback: cleanString(params.feedback, 600) } : {}),
      ...(params.correctionRuleId ? { correctionRuleId: cleanString(params.correctionRuleId, 80) } : {}),
      ...(params.correctionRuleText ? { correctionRuleText: cleanString(params.correctionRuleText, 500) } : {}),
      ...(params.correctionScope ? { correctionScope: params.correctionScope } : {}),
      ...(params.reviewedBy ? { reviewedBy: cleanString(params.reviewedBy, 120) } : {}),
    }

    await docRef.set({ review: reviewPayload }, { merge: true })
    return { ok: true }
  } catch (err: any) {
    console.warn('[AI Agent Logs] Error actualizando revisión:', err)
    return { ok: false, error: err?.message || 'No se pudo actualizar el registro' }
  }
}

/**
 * Formatea un resumen compacto del diario de Iris para que el Asistente de Tienda
 * pueda revisarlo, explicar qué hizo Iris hoy y recibir correcciones del dueño.
 */
export function formatAiDiaryForAssistant(
  logs: AiAgentLogEntry[],
  summary: AiAgentDiarySummary,
  maxItems = 15
): string[] {
  const lines: string[] = []
  const providerBreakdown = Object.entries(summary.byProvider)
    .map(([p, c]) => `${p}: ${c}`)
    .join(', ')

  lines.push(
    `[DIARIO DE IRIS (${summary.dateKey}): ${summary.total} interacciones | enviadas: ${summary.sent} | descartadas: ${summary.discarded} | errores: ${summary.errors} | corregidas: ${summary.corrected}${providerBreakdown ? ` | modelos: ${providerBreakdown}` : ''}]`
  )

  if (logs.length === 0) {
    lines.push('- (Iris aún no ha registrado respuestas hoy)')
    return lines
  }

  const slice = logs.slice(0, maxItems)
  for (let i = 0; i < slice.length; i++) {
    const l = slice[i]
    const customerLabel = l.customerPhone
      ? `${l.customerName} (${l.customerPhone})`
      : l.customerName
    const modelLabel = [l.provider, l.model].filter(Boolean).join('/') || 'sin modelo'
    const statusBadge =
      l.review?.status === 'corrected'
        ? 'CORREGIDO'
        : l.review?.status === 'error'
          ? 'ERROR_REPORTADO'
          : l.status.toUpperCase()
    const clientMsg = cleanString(l.incomingText.replace(/\s+/g, ' '), 160)
    const irisReply = cleanString(l.reply.replace(/\s+/g, ' '), 180)
    const errorDetail = l.statusDetail
      ? cleanString(l.statusDetail.replace(/\s+/g, ' '), 240)
      : Array.isArray(l.failedProviders) && l.failedProviders.length > 0
        ? cleanString(l.failedProviders.join(' | ').replace(/\s+/g, ' '), 240)
        : ''
    const why = l.reasoning
      ? cleanString(l.reasoning.replace(/\s+/g, ' '), 200)
      : errorDetail || 'sin motivo registrado'
    const ctxFlags = [
      l.contextSnapshot?.isRegisteredClient ? 'registrado' : 'nuevo',
      Array.isArray(l.contextSnapshot?.chatLabels) && l.contextSnapshot.chatLabels.length > 0
        ? `etiquetas: [${l.contextSnapshot.chatLabels.join(', ')}]`
        : '',
      l.contextSnapshot?.savedLocationsCount ? `${l.contextSnapshot.savedLocationsCount} ubic. guardadas` : '',
      l.contextSnapshot?.hadActiveOrders ? 'orden activa' : '',
      l.actionsTaken?.preorderSummary ? `preorden: ${l.actionsTaken.preorderSummary}` : '',
    ]
      .filter(Boolean)
      .join(', ')

    lines.push(
      `${i + 1}. [LOG:${l.id}] ${l.timeLabel} | ${l.channel} | ${customerLabel} | IA: ${modelLabel} | ${statusBadge}`
    )
    lines.push(`   Cliente: "${clientMsg}"`)
    lines.push(`   Iris: "${irisReply || '(sin respuesta)'}"`)
    lines.push(`   Por qué: ${why}${ctxFlags ? ` | Contexto: ${ctxFlags}` : ''}`)
    if (l.review?.feedback) {
      lines.push(`   Revisión: ${l.review.feedback}${l.review.correctionRuleText ? ` -> Regla: "${l.review.correctionRuleText}"` : ''}`)
    }
  }

  return lines
}

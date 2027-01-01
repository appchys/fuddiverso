export const FUDDI_OFFICIAL_CHAT_PHONE_KEY = '995661584'

function normalizePhoneKey9(raw?: string | null): string {
  const digits = String(raw || '').replace(/\D/g, '')
  if (!digits) return ''
  return digits.length >= 9 ? digits.slice(-9) : digits
}

/**
 * Identifica el chat oficial de Fuddi (0995661584), donde el agente de IA
 * nunca debe poder activarse ni mostrar el botón de activar/pausar.
 */
export function isFuddiOfficialChat(params: {
  phone?: string | null
  rawPhone?: string | null
  docId?: string | null
  id?: string | null
  channel?: string | null
}): boolean {
  if (params.channel === 'instagram') return false
  const candidates = [
    normalizePhoneKey9(params.rawPhone),
    normalizePhoneKey9(params.phone),
    normalizePhoneKey9(params.docId),
    normalizePhoneKey9(params.id),
  ]
  return candidates.includes(FUDDI_OFFICIAL_CHAT_PHONE_KEY)
}

export interface ChatAiPauseEvaluation {
  /** True si el agente de IA está pausado en este chat por cualquier motivo */
  isPaused: boolean
  /** True si está pausado por una etiqueta (Personal o etiqueta ignorada en la config) */
  pausedByLabel: boolean
  /** Nombre original de la etiqueta que causa la pausa (ej. "Personal", "Proveedor", etc.) */
  matchedPauseLabel: string | null
  /** True si está pausado manualmente o por respuesta humana */
  pausedByFlag: boolean
}

export function normalizeAiLabel(label: unknown): string {
  return String(label || '').trim().toLowerCase()
}

/**
 * Fuente única de verdad para determinar si el agente de IA (Iris) está pausado
 * en una conversación. Usada tanto por el backend (ai-chat-agent) como por
 * la vista de lista de chats (LiveCheckoutsPanel) y la vista del chat (WhatsAppChatPreorderView).
 */
export function evaluateChatAiPause(params: {
  labels?: unknown[] | null
  ignoredLabels?: unknown[] | null
  aiPaused?: boolean | null
  aiPausedUntilMillis?: number | null
  nowMillis?: number
}): ChatAiPauseEvaluation {
  const nowMs = typeof params.nowMillis === 'number' ? params.nowMillis : Date.now()
  const rawLabels = Array.isArray(params.labels) ? params.labels : []
  const ignoredSet = new Set<string>(['personal'])

  if (Array.isArray(params.ignoredLabels)) {
    for (const lbl of params.ignoredLabels) {
      const norm = normalizeAiLabel(lbl)
      if (norm) ignoredSet.add(norm)
    }
  }

  let matchedPauseLabel: string | null = null
  for (const lbl of rawLabels) {
    const clean = String(lbl || '').trim()
    const norm = clean.toLowerCase()
    if (norm && ignoredSet.has(norm)) {
      matchedPauseLabel = clean
      break
    }
  }

  const pausedByLabel = Boolean(matchedPauseLabel)
  const untilMs = Number(params.aiPausedUntilMillis || 0)
  const pausedByFlag = Boolean(params.aiPaused) && (!untilMs || nowMs < untilMs)

  return {
    isPaused: pausedByLabel || pausedByFlag,
    pausedByLabel,
    matchedPauseLabel,
    pausedByFlag,
  }
}

export type OutgoingMessageAuthor = 'human' | 'ai_agent' | 'auto_system'

const AUTO_SYSTEM_ID_PREFIXES = [
  'auto_',
  'store_order_',
  'admin_opening_check_',
  'sched_',
  'welcome_',
  'daily_',
  'checkin_',
  'insight_',
  'superadmin_',
]

/**
 * Clasifica el autor real de un mensaje saliente (`fromMe: true`) de la tienda:
 * - `ai_agent`: enviado por Iris / Agente Admin (IA)
 * - `auto_system`: respuesta automática, reporte o notificación del sistema
 * - `human`: escrito manualmente por una persona del equipo (WhatsApp móvil/web/Android)
 */
export function classifyOutgoingMessageAuthor(
  entry?: { fromMe?: boolean; source?: unknown; id?: unknown } | null
): OutgoingMessageAuthor {
  const source = typeof entry?.source === 'string' ? entry.source.trim() : ''
  const id = typeof entry?.id === 'string' ? entry.id.trim() : ''
  if (source === 'ai_agent' || id.startsWith('ai_')) {
    return 'ai_agent'
  }
  if (
    source === 'auto_reply' ||
    AUTO_SYSTEM_ID_PREFIXES.some((prefix) => id.startsWith(prefix))
  ) {
    return 'auto_system'
  }
  return 'human'
}

/**
 * Devuelve true únicamente si la entrada es un mensaje saliente (`fromMe === true`)
 * escrito por una persona del equipo (no por Iris ni por mensajes automáticos del sistema).
 */
export function isHumanOutgoingMessage(
  entry?: { fromMe?: boolean; source?: unknown; id?: unknown } | null
): boolean {
  if (!entry || entry.fromMe !== true) return false
  return classifyOutgoingMessageAuthor(entry) === 'human'
}

export interface HumanReplyPauseMatch {
  id: string | null
  source: string | null
  timestampMillis: number
}

/**
 * Busca si existe una respuesta humana reciente en `chatHistory` que deba mantener
 * pausado al agente de IA (Iris) según `pauseOnHumanReplyMinutes` y `aiResumedAtMillis`.
 */
export function findActiveHumanReplyInHistory(params: {
  chatHistory?: unknown[] | null
  pauseOnHumanReplyMinutes?: number | null
  aiResumedAtMillis?: number | null
  nowMillis?: number
}): HumanReplyPauseMatch | null {
  const pauseMinutes = Number(params.pauseOnHumanReplyMinutes || 0)
  if (!Number.isFinite(pauseMinutes) || pauseMinutes <= 0) return null

  const history = Array.isArray(params.chatHistory) ? params.chatHistory : []
  if (history.length === 0) return null

  const nowMs = typeof params.nowMillis === 'number' ? params.nowMillis : Date.now()
  const resumedAtMs = Number(params.aiResumedAtMillis || 0)
  const pauseWindowMs = pauseMinutes * 60_000

  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i] as Record<string, any> | null | undefined
    if (!entry || entry.fromMe !== true) continue

    if (!isHumanOutgoingMessage(entry)) {
      continue
    }

    const source = typeof entry.source === 'string' ? entry.source : null
    const id = typeof entry.id === 'string' ? entry.id : null
    const ts = Number(entry.timestampMillis || 0)
    if (ts > 0 && ts > resumedAtMs && nowMs - ts < pauseWindowMs) {
      return { id, source, timestampMillis: ts }
    }
    return null
  }

  return null
}

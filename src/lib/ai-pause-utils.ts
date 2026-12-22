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

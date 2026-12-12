export const DEFAULT_AI_PAUSE_INACTIVITY_MINUTES = 30
export const DEFAULT_AI_PAUSE_INACTIVITY_MS = DEFAULT_AI_PAUSE_INACTIVITY_MINUTES * 60 * 1000

export interface AiPauseCheckInput {
  aiPaused?: boolean | null
  aiPausedAtMillis?: number | null
  aiPausedUntilMillis?: number | null
  aiPausedBy?: string | null
  timestampMillis?: number | null
  chatHistory?: Array<{ timestampMillis?: number | null }> | null
}

/**
 * Obtiene el timestamp (ms) de la última actividad registrada en una conversación.
 */
export function getConversationLastActivityMillis(doc: AiPauseCheckInput | null | undefined): number {
  if (!doc) return 0
  let last = Math.max(
    Number(doc.timestampMillis || 0),
    Number(doc.aiPausedAtMillis || 0)
  )
  if (Array.isArray(doc.chatHistory) && doc.chatHistory.length > 0) {
    for (let i = doc.chatHistory.length - 1; i >= 0; i--) {
      const ts = Number(doc.chatHistory[i]?.timestampMillis || 0)
      if (ts > 0) {
        if (ts > last) last = ts
        break
      }
    }
  }
  return Number.isFinite(last) && last > 0 ? last : 0
}

/**
 * Determina si una pausa del bot de IA ya expiró:
 * - Si tiene `aiPausedUntilMillis` explícito (p. ej. pausado por X horas desde admin bot),
 *   expira cuando `nowMs >= aiPausedUntilMillis`.
 * - Si no tiene `aiPausedUntilMillis` (pausa por intervención humana o pausa manual en el chat),
 *   expira tras `inactivityMs` (por defecto 30 minutos) sin ninguna actividad en el chat.
 */
export function isAiPauseExpired(
  doc: AiPauseCheckInput | null | undefined,
  nowMs: number = Date.now(),
  inactivityMs: number = DEFAULT_AI_PAUSE_INACTIVITY_MS
): boolean {
  if (!doc || doc.aiPaused !== true) return false

  const pausedUntil = Number(doc.aiPausedUntilMillis || 0)
  if (pausedUntil > 0) {
    return nowMs >= pausedUntil
  }

  const effectiveInactivityMs =
    Number.isFinite(inactivityMs) && inactivityMs > 0
      ? inactivityMs
      : DEFAULT_AI_PAUSE_INACTIVITY_MS

  const lastActivityMs = getConversationLastActivityMillis(doc)
  if (lastActivityMs <= 0) {
    // Documentos antiguos sin marcas de tiempo: no mantener pausados eternamente
    return true
  }

  return nowMs - lastActivityMs >= effectiveInactivityMs
}

/**
 * Indica si el bot de IA está efectivamente pausado en la conversación en el instante `nowMs`.
 */
export function isConversationAiPaused(
  doc: AiPauseCheckInput | null | undefined,
  nowMs: number = Date.now(),
  inactivityMs: number = DEFAULT_AI_PAUSE_INACTIVITY_MS
): boolean {
  if (!doc || doc.aiPaused !== true) return false
  return !isAiPauseExpired(doc, nowMs, inactivityMs)
}

/**
 * Payload estándar para pausar el bot tras intervención humana.
 */
export function buildHumanAiPausePayload(nowMs: number = Date.now()) {
  return {
    aiPaused: true,
    aiPausedAtMillis: nowMs,
    aiPausedUntilMillis: null,
    aiPausedBy: 'human',
  }
}

/**
 * Payload estándar para reactivar el bot (manual o automáticamente por inactividad).
 */
export function buildAiResumePayload() {
  return {
    aiPaused: false,
    aiPausedAtMillis: null,
    aiPausedUntilMillis: null,
    aiPausedBy: null,
  }
}

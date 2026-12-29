/**
 * Decisión determinista de confirmación de pedidos y validación única del borrador de Iris.
 *
 * Fase 2: el SISTEMA (no el modelo) decide si el cliente confirmó el pedido, a partir de hechos
 *         verificables: el último mensaje del cliente es una afirmación, el último mensaje de la tienda
 *         pidió confirmación y el borrador está completo.
 * Fase 3: todas las defensas sobre el borrador viven en un único paso (`applyPreorderGuards`).
 *
 * Este módulo es puro y no depende de Firebase para poder probarse de forma aislada.
 */

export interface PreorderLike {
  items?: unknown[]
  timingType?: string
  scheduledDate?: string
  deliveryType?: string
  selectedLocationId?: string | null
  customLocationInput?: string
  customLocationReference?: string
  paymentMethod?: string
  customerConfirmed?: boolean
  targetOrderId?: string | null
  updatedAtMillis?: number
}

export interface TurnEntryLike {
  fromMe?: boolean
  text?: string | null
}

const STRONG_AFFIRMATIVES = new Set([
  'si', 'sip', 'sii', 'siii', 'correcto', 'correcta', 'confirmo', 'confirmado', 'confirmada',
  'dale', 'ok', 'oki', 'okis', 'okay', 'okey', 'listo', 'lista', 'perfecto', 'perfecta',
  'adelante', 'vale', 'claro', 'procede', 'exacto', 'exacta', 'afirmativo', 'seguro',
])

const AFFIRMATIVE_FILLERS = new Set([
  'esta', 'bien', 'todo', 'de', 'acuerdo', 'por', 'favor', 'gracias', 'muy', 'lo', 'la', 'pasalo',
  'pasala', 'pasa', 'a', 'cocina', 'y', 'ya', 'que', 'es', 'asi', 'asi', 'nomas', 'noma', 'amigo',
  'amiga', 'porfa', 'porfavor', 'super', 'genial', 'excelente', 'bueno', 'buenisimo', 'mas', 'que',
])

const NEGATING_TOKENS = new Set([
  'no', 'cambia', 'cambiar', 'cambio', 'quita', 'quitar', 'agrega', 'agregar', 'pero', 'espera',
  'esperate', 'momento', 'momentito', 'cancela', 'cancelar', 'falta', 'error', 'mal', 'incorrecto',
  'incorrecta', 'equivocado', 'equivocada',
])

export function normalizeForMatch(text: unknown): string {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

/** ¿El mensaje del cliente es una afirmación corta (sí / correcto / confirmo / dale...)? */
export function isAffirmativeReply(rawText: unknown): boolean {
  const original = String(rawText ?? '').trim()
  if (!original || original.length > 80) return false
  if (/\?|¿/.test(original)) return false
  const normalized = normalizeForMatch(original)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized || /\d/.test(normalized)) return false
  const tokens = normalized.split(' ').filter(Boolean)
  if (tokens.length === 0 || tokens.length > 8) return false
  if (tokens.some((t) => NEGATING_TOKENS.has(t))) return false
  if (!tokens.some((t) => STRONG_AFFIRMATIVES.has(t))) return false
  return tokens.every((t) => STRONG_AFFIRMATIVES.has(t) || AFFIRMATIVE_FILLERS.has(t))
}

const PAYMENT_METHOD_FILLERS = new Set([
  'en', 'por', 'con', 'pago', 'pagar', 'pagaria', 'pago', 'de', 'el', 'la', 'favor', 'porfa',
  'porfavor', 'gracias', 'si', 'sip', 'ok', 'oki', 'dale', 'listo', 'perfecto', 'claro', 'vale',
  'sera', 'seria', 'va', 'voy', 'a', 'lo', 'hago', 'hacer', 'nomas', 'nomás',
])

/**
 * Detecta si el cliente respondió con un método de pago corto (ej. "Efectivo", "En efectivo por favor").
 * Devuelve `'cash'` | `'transfer'` | `null`.
 */
export function extractPaymentMethodConfirmation(rawText: unknown): 'cash' | 'transfer' | null {
  const original = String(rawText ?? '').trim()
  if (!original || original.length > 60) return null
  if (/\?|¿/.test(original)) return null
  const normalized = normalizeForMatch(original)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized || /\d/.test(normalized)) return null
  const tokens = normalized.split(' ').filter(Boolean)
  if (tokens.length === 0 || tokens.length > 6) return null
  if (tokens.some((t) => NEGATING_TOKENS.has(t))) return null

  const hasCash = tokens.some((t) => t === 'efectivo' || t === 'cash')
  const hasTransfer = tokens.some((t) => t === 'transferencia' || t === 'transf')
  if (hasCash === hasTransfer) return null

  const allowed = new Set([...PAYMENT_METHOD_FILLERS, 'efectivo', 'cash', 'transferencia', 'transf'])
  if (!tokens.every((t) => allowed.has(t))) return null
  return hasCash ? 'cash' : 'transfer'
}

/** ¿El texto (de la tienda) está pidiendo confirmación del pedido / preguntando si falta algo? */
export function textAsksForConfirmation(rawText: unknown): boolean {
  const original = String(rawText ?? '')
  if (!/\?/.test(original)) return false
  const normalized = normalizeForMatch(original)
  return /(?:confirm(?:as|amos|ar|o)|pasar(?:lo|la)?\s+a\s+cocina|enviar(?:lo|la)?\s+a\s+cocina|esta\s+todo\s+(?:bien|correcto)|todo\s+correcto|deseas\s+agregar|algo\s+mas|algun\s+cambio)/i.test(
    normalized
  )
}

/** ¿El texto (de la tienda) pregunta el método de pago explícitamente para confirmar/pasar a cocina? */
export function textAsksForPaymentToConfirm(rawText: unknown): boolean {
  const original = String(rawText ?? '')
  if (!/\?/.test(original)) return false
  const normalized = normalizeForMatch(original)
  const asksPayment = /(?:efectivo|transferencia|como\s+deseas\s+(?:pagar|cancelar)|metodo\s+de\s+pago|forma\s+de\s+pago)/i.test(
    normalized
  )
  const asksToPlace = /(?:pasar(?:lo|la)?\s+a\s+cocina|enviar(?:lo|la)?\s+a\s+cocina|confirm(?:as|amos|ar|o))/i.test(
    normalized
  )
  return asksPayment && asksToPlace
}

/**
 * Separa el turno final de la conversación: los mensajes del cliente posteriores al último
 * mensaje de la tienda y el texto de ese último mensaje de la tienda.
 */
export function splitTrailingTurn(history: TurnEntryLike[]): {
  customerTailText: string
  lastAssistantText: string
} {
  const tail: string[] = []
  let lastAssistantText = ''
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i]
    const text = String(entry?.text ?? '').trim()
    if (entry?.fromMe) {
      if (!text) continue
      lastAssistantText = text
      break
    }
    if (text) tail.unshift(text)
  }
  return { customerTailText: tail.join(' '), lastAssistantText }
}

export function isPreorderReadyForOrder(
  preorder: PreorderLike | null | undefined,
  opts: { pickupAllowed: boolean }
): boolean {
  if (!preorder || typeof preorder !== 'object') return false
  const hasItems = Array.isArray(preorder.items) && preorder.items.length > 0
  if (!hasItems) return false
  if (!preorder.timingType) return false
  if (preorder.timingType === 'scheduled' && !preorder.scheduledDate) return false
  if (!preorder.paymentMethod) return false
  if (preorder.deliveryType === 'pickup') return opts.pickupAllowed
  if (preorder.deliveryType === 'delivery') {
    return Boolean(
      preorder.selectedLocationId || preorder.customLocationInput || preorder.customLocationReference
    )
  }
  return false
}

export interface ConfirmationDecisionInput<T extends PreorderLike> {
  draft: T | null | undefined
  existing: T | null | undefined
  customerTurnText: string
  lastAssistantText: string
  replyText: string
  replyClaimsPlaced: boolean
  pickupAllowed: boolean
  hasActiveOrder: boolean
  nowMillis: number
  maxExistingAgeMs?: number
}

export interface ConfirmationDecision<T extends PreorderLike> {
  confirmed: boolean
  preorder?: T
  source?: 'draft' | 'existing'
  reason: string
}

/**
 * Decide, con hechos verificables y sin depender del modelo, si el cliente confirmó el pedido.
 * Caso Elvis: la tienda envió el resumen y preguntó "¿Me confirmas?", el cliente dijo "Si correcto".
 */
export function decideDeterministicConfirmation<T extends PreorderLike>(
  input: ConfirmationDecisionInput<T>
): ConfirmationDecision<T> {
  if (input.hasActiveOrder) return { confirmed: false, reason: 'ya_existe_orden_activa' }
  if (input.draft && (input.draft as PreorderLike).targetOrderId) {
    return { confirmed: false, reason: 'edicion_de_orden_existente' }
  }
  const paymentReply = extractPaymentMethodConfirmation(input.customerTurnText)
  const isCashPaymentConfirmation =
    paymentReply === 'cash' && textAsksForPaymentToConfirm(input.lastAssistantText)

  if (!isAffirmativeReply(input.customerTurnText) && !isCashPaymentConfirmation) {
    return { confirmed: false, reason: 'cliente_no_afirmo' }
  }
  if (!textAsksForConfirmation(input.lastAssistantText)) {
    return { confirmed: false, reason: 'tienda_no_pidio_confirmacion' }
  }
  if (textAsksForConfirmation(input.replyText) && !input.replyClaimsPlaced) {
    return { confirmed: false, reason: 'la_respuesta_vuelve_a_preguntar' }
  }

  const withInferredCash = (candidate: T | null | undefined): T | null | undefined => {
    if (!candidate || !isCashPaymentConfirmation || candidate.paymentMethod) return candidate
    return { ...candidate, paymentMethod: 'cash' }
  }

  const draftCandidate = withInferredCash(input.draft)
  const existingCandidate = withInferredCash(input.existing)

  const draftIsRelevant = Boolean(
    draftCandidate && Array.isArray(draftCandidate.items) && draftCandidate.items.length > 0
  )
  const maxAge = input.maxExistingAgeMs ?? 2 * 60 * 60 * 1000
  const existingIsRecent =
    Boolean(existingCandidate) &&
    Number(existingCandidate?.updatedAtMillis || 0) > 0 &&
    input.nowMillis - Number(existingCandidate?.updatedAtMillis || 0) < maxAge

  if (draftIsRelevant && isPreorderReadyForOrder(draftCandidate, { pickupAllowed: input.pickupAllowed })) {
    return {
      confirmed: true,
      preorder: draftCandidate as T,
      source: 'draft',
      reason: isCashPaymentConfirmation
        ? 'pago_efectivo_con_borrador_completo'
        : 'afirmacion_con_borrador_completo',
    }
  }
  if (existingIsRecent && isPreorderReadyForOrder(existingCandidate, { pickupAllowed: input.pickupAllowed })) {
    return {
      confirmed: true,
      preorder: existingCandidate as T,
      source: 'existing',
      reason: isCashPaymentConfirmation
        ? 'pago_efectivo_con_borrador_previo_completo'
        : 'afirmacion_con_borrador_previo_completo',
    }
  }
  return { confirmed: false, reason: 'borrador_incompleto' }
}

export interface PreorderGuardsInput<T extends PreorderLike> {
  preorder: T | null | undefined
  replyText: string
  replyClaimsPlaced: boolean
  pickupAllowed: boolean
  hasActiveOrder: boolean
  hasPendingPreorder: boolean
  latestCustomerText: string
  sessionIncoming: Array<{ text?: string | null; mediaType?: string | null }>
  hasReceiptNote: boolean
  isPassiveAck: (text: string) => boolean
}

export interface PreorderGuardsResult<T extends PreorderLike> {
  preorder: T | null | undefined
  blockedReceiptOnlyGhostOrder: boolean
  notes: string[]
}

const GENERIC_MEDIA_PLACEHOLDER_RE = [
  /^📷\s*(imagen|foto)\s*enviad[ao]$/i,
  /^\[?\s*imagen\s*\]?$/i,
  /^💟\s*sticker$/i,
]

function isGenericMediaPlaceholder(raw: string): boolean {
  const t = raw.trim()
  if (!t) return true
  return GENERIC_MEDIA_PLACEHOLDER_RE.some((re) => re.test(t))
}

/**
 * Paso ÚNICO de validación del borrador (reemplaza las defensas dispersas):
 *  1. Retiro no permitido -> sin tipo de entrega.
 *  2. Si la propia respuesta aún pregunta por confirmación -> no confirmado.
 *  3. Orden activa + mensaje pasivo de cierre ("gracias", "ok") -> descartar borrador.
 *  4. Solo comprobante/imagen sin solicitud de productos -> descartar pedido fantasma.
 */
export function applyPreorderGuards<T extends PreorderLike>(
  input: PreorderGuardsInput<T>
): PreorderGuardsResult<T> {
  const notes: string[] = []
  let blockedReceiptOnlyGhostOrder = false
  if (input.preorder === null || input.preorder === undefined) {
    return { preorder: input.preorder, blockedReceiptOnlyGhostOrder, notes }
  }

  let preorder: T = { ...input.preorder }

  if (!input.pickupAllowed && preorder.deliveryType === 'pickup') {
    preorder.deliveryType = ''
    notes.push('Retiro no permitido: se limpió deliveryType')
  }

  if (preorder.customerConfirmed === true) {
    if (textAsksForConfirmation(input.replyText) && !input.replyClaimsPlaced) {
      preorder.customerConfirmed = false
      notes.push('Respuesta aún pide confirmación: customerConfirmed=false')
    }
  }

  if (input.hasActiveOrder && input.isPassiveAck(input.latestCustomerText)) {
    notes.push(`Mensaje de cierre "${input.latestCustomerText.slice(0, 40)}" con orden activa: se descartó el borrador`)
    return { preorder: undefined, blockedReceiptOnlyGhostOrder, notes }
  }

  if (!preorder.targetOrderId && !input.hasPendingPreorder) {
    const incoming = input.sessionIncoming
    const hasSubstantiveCustomerText = incoming.some((m) => {
      const txt = String(m?.text || '').trim()
      if (isGenericMediaPlaceholder(txt)) return false
      return !input.isPassiveAck(txt)
    })
    const sessionHasImageOrReceipt =
      input.hasReceiptNote || incoming.some((m) => m?.mediaType === 'image')
    if (incoming.length > 0 && !hasSubstantiveCustomerText && sessionHasImageOrReceipt) {
      notes.push('Solo comprobante/imagen sin solicitud de productos: se descartó el borrador')
      blockedReceiptOnlyGhostOrder = true
      return { preorder: undefined, blockedReceiptOnlyGhostOrder, notes }
    }
  }

  return { preorder, blockedReceiptOnlyGhostOrder, notes }
}

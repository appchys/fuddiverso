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
  scheduledTime?: string
  deliveryType?: string
  selectedLocationId?: string | null
  customLocationInput?: string
  customLocationReference?: string
  paymentMethod?: string
  selectedBank?: string
  cashAmountInput?: string
  transferAmountInput?: string
  notas?: string
  customerConfirmed?: boolean
  targetOrderId?: string | null
  isNewSeparateOrder?: boolean
  unresolvedItemsCount?: number
  stockExceededItems?: string[]
  updatedAtMillis?: number
}

export interface TurnEntryLike {
  fromMe?: boolean
  text?: string | null
}

const STRONG_AFFIRMATIVES = new Set([
  'si', 'sip', 'sii', 'siii', 'correcto', 'correcta', 'confirmo', 'confirmado', 'confirmada',
  'dale', 'ok', 'oki', 'okis', 'okay', 'okey', 'listo', 'lista', 'perfecto', 'perfecta',
  'adelante', 'vale', 'claro', 'procede', 'proceda', 'exacto', 'exacta', 'afirmativo', 'seguro',
  'deuna', 'chevere', 'bacan', 'hagale', 'envialo', 'enviala', 'envielo', 'mandalo', 'mandala',
])

const AFFIRMATIVE_FILLERS = new Set([
  'esta', 'bien', 'todo', 'de', 'acuerdo', 'por', 'favor', 'gracias', 'muy', 'lo', 'la', 'los', 'las',
  'el', 'mi', 'pedido', 'orden', 'pasalo', 'pasala', 'pasa', 'a', 'cocina', 'y', 'ya', 'que', 'es',
  'asi', 'nomas', 'noma', 'amigo', 'amiga', 'amix', 'porfa', 'porfavor', 'super', 'genial',
  'excelente', 'bueno', 'buenisimo', 'mas', 'deseo', 'quiero', 'confirmar', 'doki', 'doky',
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
    .replace(/\bde\s+una\b/g, 'deuna')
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

export interface PreorderReadinessOptions {
  pickupAllowed: boolean
  /** Si la tienda está abierta ahora, permite inferir timingType='immediate' cuando el modelo lo dejó vacío sin hora agendada */
  storeIsOpenNow?: boolean | null
  /** true cuando el cliente es NUEVO (no registrado en Fuddi) y aún no ha dado su nombre real */
  requiresCustomerName?: boolean
  /** Si selectedLocationId está presente, indica si esa ubicación guardada ya tiene referencia */
  savedLocationHasReference?: boolean
  /** Nombres de zonas de cobertura de la tienda para no aceptar un simple nombre de sector ("Belén") como referencia */
  zoneNames?: string[]
}

/**
 * Extrae únicamente texto descriptivo de un campo de ubicación, eliminando prefijos automáticos
 * de WhatsApp ("📍 Ubicación enviada:"), enlaces de Google Maps y coordenadas GPS.
 */
export function extractPlainLocationText(rawInput?: string | null): string {
  const clean = String(rawInput || '').trim()
  if (!clean) return ''
  const withoutNoise = clean
    .replace(/📍?\s*ubicaci[oó]n(?:\s+en\s+tiempo\s+real)?\s+enviada\s*:?/gi, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/-?\d{1,2}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}/g, '')
    .replace(/^[\s,.\-–—:|]+|[\s,.\-–—:|]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return withoutNoise
}

/**
 * Combina una ubicación/referencia base con una referencia adicional sin duplicar texto.
 */
export function mergeLocationReferenceText(baseText?: string | null, extraRef?: string | null): string {
  const base = String(baseText || '').trim()
  const extra = String(extraRef || '').trim()
  if (!base) return extra.slice(0, 220)
  if (!extra) return base.slice(0, 220)

  const normBase = normalizeForMatch(base).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()
  const normExtra = normalizeForMatch(extra).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!normBase) return extra.slice(0, 220)
  if (!normExtra) return base.slice(0, 220)

  if (normExtra.includes(normBase)) return extra.slice(0, 220)
  if (normBase.includes(normExtra)) return base.slice(0, 220)
  return `${base} - ${extra}`.slice(0, 220)
}

const SELF_SUFFICIENT_LANDMARK_RE =
  /\b(estadio|los\s+daulis|municipio|municipalidad|palacio\s+municipal)\b/

const KNOWN_PUBLIC_LANDMARK_RE =
  /\b(shopping|terminal(?:\s+terrestre)?|centro\s+medico|centro\s+de\s+salud|subcentro|clinica|dispensario|iess|destacamento|cte|hospital|colegio|escuela|unidad\s+educativa|iglesia|parroquia|catedral|canchon|parque|registro\s+civil|bomberos|upc)\b/

const DESCRIPTIVE_REFERENCE_CUE_RE =
  /\b(casa|edificio|villa|mz|manzana|solar|lote|piso|dpto|departamento|bloque|calle|avenida|av|callejon|pasaje|entrada|porton|puerta|reja|esquina|esquinera|frente|diagonal|atras|detras|lado|junto|cerca|pasando|antes|entrando|virando|vira|cuadra|local|tienda|bazar|farmacia|peluqueria|salon|lubricadora|mecanica|taller|ferreteria|panaderia|cyber|hotel|hostal|gasolinera|primax|terpel|tia|aki|coral|fybeca|economica|mercado|malecon|puente|semaforo|redondel|garita|conjunto|blanco|blanca|negro|negra|gris|azul|verde|amarillo|amarilla|rojo|roja|rosado|rosada|celeste|naranja|cafe|crema|beige|ladrillo|cemento|madera|pisos|planta|consultorio|oficina|muebleria|gimnasio|crossfit|comedor|restaurante|donde)\b/

const BARE_SECTOR_TOKENS = new Set([
  'de', 'del', 'la', 'las', 'el', 'los', 'en', 'por', 'a', 'al', 'y', 'o',
  'san', 'santa', 'sector', 'barrio', 'ciudadela', 'cdla', 'urbanizacion', 'urb', 'etapa',
  'daule', 'cabecera', 'cantonal', 'guayaquil', 'aurora', 'belen', 'yolita', 'alamos',
  'marianita', 'marianitas', 'banife', 'patria', 'nueva', 'maravillas', 'limonal', 'lojas',
  'magro', 'centro', 'norte', 'sur', 'este', 'oeste', 'club', 'joya', 'matices', 'recinto',
])

/**
 * Evalúa si una ubicación NUEVA de delivery incluye una referencia o descripción real para el repartidor
 * (no solo un pin GPS vacío ni únicamente el nombre genérico del barrio/sector como "Belén" o "Daule").
 */
export function hasDescriptiveLocationReference(params: {
  customLocationInput?: string | null
  customLocationReference?: string | null
  zoneNames?: string[]
}): boolean {
  const combined = mergeLocationReferenceText(
    extractPlainLocationText(params.customLocationInput),
    extractPlainLocationText(params.customLocationReference)
  )
  if (!combined || combined.length < 3) return false

  const norm = normalizeForMatch(combined)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!norm) return false

  if (SELF_SUFFICIENT_LANDMARK_RE.test(norm)) return true

  const tokens = norm.split(' ').filter(Boolean)
  if (KNOWN_PUBLIC_LANDMARK_RE.test(norm)) {
    return tokens.length >= 2
  }

  if (DESCRIPTIVE_REFERENCE_CUE_RE.test(norm)) {
    return true
  }

  const sectorTokens = new Set<string>(BARE_SECTOR_TOKENS)
  if (Array.isArray(params.zoneNames)) {
    for (const zName of params.zoneNames) {
      const zNorm = normalizeForMatch(zName)
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(' ')
        .filter((w) => w.length >= 2)
      for (const w of zNorm) sectorTokens.add(w)
    }
  }

  const nonSectorTokens = tokens.filter(
    (t) => !/^(?:\d+|i|ii|iii|iv|v)$/.test(t) && !sectorTokens.has(t)
  )
  if (nonSectorTokens.length === 0) {
    return false
  }

  return tokens.length >= 2 && combined.length >= 6
}

const INVALID_CUSTOMER_NAME_EXACT = new Set([
  'cliente', 'usuario', 'usuaria', 'sin nombre', 'desconocido', 'desconocida',
  'nombre del cliente', 'nombre_del_cliente', 'null', 'undefined', 'none', 'na', 'n a',
  'amigo', 'amiga', 'amix', 'ami', 'jefe', 'bro', 'hola', 'buenas', 'buenos dias',
  'buenas tardes', 'buenas noches', 'efectivo', 'transferencia', 'listo', 'correcto',
  'confirmo', 'gracias', 'quiero', 'delivery', 'domicilio', 'retiro', 'jr', 'sr', 'sra',
])

const NAME_PARTICLES = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'san', 'santa'])

function formatProperCustomerName(raw: string): string {
  const words = raw.trim().split(/\s+/).filter(Boolean)
  return words
    .map((w, idx) => {
      const low = w.toLowerCase()
      if (idx > 0 && NAME_PARTICLES.has(low)) return low
      // Si la palabra está toda en minúsculas o toda en mayúsculas, capitalizar su inicial
      if (w === low || w === w.toUpperCase()) {
        return low.charAt(0).toUpperCase() + low.slice(1)
      }
      return w
    })
    .join(' ')
}

/**
 * Valida y limpia un nombre real de cliente proporcionado en el chat.
 * Protege contra apodos/emojis de perfil de WhatsApp ("🥰✨.", "Jr", "❤️‍🩹🧠") y contra nombres
 * que el cliente nunca escribió ni mencionó en sus propios mensajes.
 */
export function sanitizeVerifiedCustomerName(
  rawName: unknown,
  opts?: {
    chatCustomerTexts?: string[]
    unverifiedProfileName?: string | null
  }
): string | undefined {
  let cleaned = String(rawName ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/^["'«»\s]+|["'«»\s.,;:!¡?¿]+$/g, '')
    .trim()
  if (!cleaned) return undefined

  cleaned = cleaned
    .replace(/^(?:hola\s*,?\s*)?(?:mi\s+nombre\s+es|a\s+nombre\s+de|me\s+llamo|soy)\s+/i, '')
    .replace(/^["'«»\s]+|["'«»\s.,;:!¡?¿]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned || cleaned.length < 2 || cleaned.length > 80) return undefined
  if (/https?:\/\//i.test(cleaned)) return undefined
  if ((cleaned.match(/\d/g) || []).length >= 5) return undefined
  if (/NOMBRE_DEL_CLIENTE/i.test(cleaned)) return undefined

  // Extraer palabras alfabéticas reales (descartando emojis o símbolos decorativos, compatible con target ES5)
  const alphaWords =
    cleaned.match(/[A-Za-zÁÉÍÓÚÜÑáéíóúüñÀ-ÖØ-öø-ÿ]+(?:['’-][A-Za-zÁÉÍÓÚÜÑáéíóúüñÀ-ÖØ-öø-ÿ]+)*/g) || []
  if (alphaWords.length === 0) return undefined
  const alphaJoined = alphaWords.join(' ')
  const totalLetters = alphaWords.reduce((acc, w) => acc + w.length, 0)
  if (totalLetters < 3) return undefined

  const normFull = normalizeForMatch(alphaJoined).replace(/\s+/g, ' ').trim()
  if (!normFull || INVALID_CUSTOMER_NAME_EXACT.has(normFull)) return undefined

  const meaningfulTokens = normFull
    .split(' ')
    .filter((t) => t.length >= 2 && !NAME_PARTICLES.has(t) && !INVALID_CUSTOMER_NAME_EXACT.has(t))
  if (meaningfulTokens.length === 0) return undefined
  if (meaningfulTokens.length === 1 && meaningfulTokens[0].length < 3) return undefined

  // Si se proporcionan los mensajes reales del cliente en el chat, verificar que el cliente
  // realmente haya escrito o dictado ese nombre (evita que el modelo copie el pushName de WhatsApp
  // o invente un nombre nunca dicho por el cliente).
  if (Array.isArray(opts?.chatCustomerTexts)) {
    const corpusNorm = normalizeForMatch(opts!.chatCustomerTexts.join(' '))
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const corpusWords = new Set(corpusNorm.split(' ').filter(Boolean))
    const checkTokens = meaningfulTokens.filter((t) => t.length >= 3)
    const tokensToMatch = checkTokens.length > 0 ? checkTokens : meaningfulTokens
    const mentionedByCustomer = tokensToMatch.some((t) => corpusWords.has(t))
    if (!mentionedByCustomer) {
      return undefined
    }
  } else if (opts?.unverifiedProfileName) {
    const normNick = normalizeForMatch(opts.unverifiedProfileName).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()
    if (normNick && normFull === normNick) {
      return undefined
    }
  }

  return formatProperCustomerName(alphaJoined).slice(0, 80)
}

/** ¿La respuesta de la tienda ya le está pidiendo al cliente su nombre para registrar la orden? */
export function replyAsksForCustomerName(rawText: unknown): boolean {
  const original = String(rawText ?? '')
  if (!original) return false
  const norm = normalizeForMatch(original)
  return /(?:tu\s+nombre|su\s+nombre|a\s+nombre\s+de\s+quien|como\s+te\s+llamas|nombre\s+completo|nombre\s+y\s+apellido|nombre\s+para\s+(?:registrar|anotar|tu\s+pedido|la\s+orden)|regalame\s+tu\s+nombre)/i.test(
    norm
  )
}

/** ¿La respuesta de la tienda ya le está pidiendo al cliente referencias o descripción de la ubicación? */
export function replyAsksForLocationReference(rawText: unknown): boolean {
  const original = String(rawText ?? '')
  if (!original) return false
  const norm = normalizeForMatch(original)
  return /(?:referencia|color\s+de\s+(?:tu\s+|su\s+|la\s+)?casa|punto\s+(?:de\s+referencia|cercano)|como\s+es\s+(?:tu\s+|su\s+|la\s+)?casa|descripcion\s+de(?:l)?\s+(?:lugar|domicilio|ubicacion)|indica(?:me|nos)?\s+como\s+llegar)/i.test(
    norm
  )
}

/**
 * Fusiona el borrador extraído en el turno actual con el borrador previo reciente de la misma sesión,
 * evitando que el modelo pierda `items`, coordenadas GPS, referencias o método de pago al confirmar
 * (caso Valentina +593 95 929 0786 donde en "Si lo deseo" el modelo emitió customerConfirmed=true con items=[]).
 */
export function mergePreorderWithExistingSession<T extends PreorderLike = PreorderLike>(params: {
  draft: T | null | undefined
  existing: PreorderLike | null | undefined
  /** Ítems detectados determinísticamente en la sesión (ej. carrito nativo del catálogo de WhatsApp) */
  seededItems?: unknown[]
  /** Si el modelo devolvió `preorder: null` (draft=undefined) sin cancelar, conservar el borrador activo */
  preserveExistingOnUndefined?: boolean
  sessionGpsLatLong?: string | null
  hasActiveOrder: boolean
  nowMillis: number
  maxExistingAgeMs?: number
}): T | null | undefined {
  const { draft, existing, seededItems, sessionGpsLatLong, hasActiveOrder, nowMillis } = params
  // Cancelación explícita (`null`) debe limpiar el borrador
  if (draft === null) return null

  const maxAge = params.maxExistingAgeMs ?? 2 * 60 * 60 * 1000
  const existingUpdatedAt = Number(existing?.updatedAtMillis || 0)
  const canInheritFromExisting = Boolean(
    existing &&
      typeof existing === 'object' &&
      !hasActiveOrder &&
      (existingUpdatedAt <= 0 || nowMillis - existingUpdatedAt < maxAge)
  )
  const hasSeededItems = !hasActiveOrder && Array.isArray(seededItems) && seededItems.length > 0
  const cleanSessionGps = String(sessionGpsLatLong || '').replace(/\s+/g, '').trim()

  if (draft === undefined) {
    if (canInheritFromExisting && existing && params.preserveExistingOnUndefined) {
      const preserved: T = {
        ...(existing as T),
        customerConfirmed: false,
      }
      if (
        hasSeededItems &&
        (!Array.isArray(preserved.items) || preserved.items.length === 0)
      ) {
        preserved.items = [...(seededItems as unknown[])]
      }
      if (
        cleanSessionGps &&
        preserved.deliveryType === 'delivery' &&
        !preserved.selectedLocationId
      ) {
        const rawPrevInput = String(preserved.customLocationInput || '').trim()
        const prevHasCoords =
          /https?:\/\//i.test(rawPrevInput) ||
          /-?\d{1,2}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}/.test(rawPrevInput)
        if (!prevHasCoords) {
          const plainPrev = extractPlainLocationText(rawPrevInput)
          if (plainPrev) {
            preserved.customLocationReference = mergeLocationReferenceText(
              plainPrev,
              preserved.customLocationReference
            )
          }
          preserved.customLocationInput = `https://www.google.com/maps?q=${cleanSessionGps}`
        }
      }
      return preserved
    }
    if (hasSeededItems) {
      return {
        items: [...(seededItems as unknown[])],
        timingType: '',
        scheduledDate: '',
        scheduledTime: '',
        deliveryType: cleanSessionGps ? 'delivery' : '',
        selectedLocationId: null,
        customLocationInput: cleanSessionGps ? `https://www.google.com/maps?q=${cleanSessionGps}` : '',
        customLocationReference: '',
        paymentMethod: '',
        cashAmountInput: '',
        transferAmountInput: '',
        customerConfirmed: false,
        updatedAtMillis: nowMillis,
      } as unknown as T
    }
    return undefined
  }

  let merged: T = { ...draft }

  if (canInheritFromExisting && existing) {
    const draftHasItems = Array.isArray(merged.items) && merged.items.length > 0
    const existingHasItems = Array.isArray(existing.items) && existing.items.length > 0
    if (!draftHasItems && existingHasItems && Number(merged.unresolvedItemsCount || 0) === 0) {
      merged.items = [...(existing.items as unknown[])]
    }

    if (!merged.deliveryType && existing.deliveryType) {
      merged.deliveryType = existing.deliveryType
    }

    if (merged.deliveryType === 'delivery') {
      if (!merged.selectedLocationId && !merged.customLocationInput && existing.selectedLocationId) {
        merged.selectedLocationId = existing.selectedLocationId
      }
      if (!merged.selectedLocationId && !merged.customLocationInput && existing.customLocationInput) {
        merged.customLocationInput = existing.customLocationInput
      }
      // Conservar o combinar referencia descriptiva si seguimos en ubicación nueva (o la misma guardada)
      const sameLocationTarget =
        !merged.selectedLocationId ||
        !existing.selectedLocationId ||
        merged.selectedLocationId === existing.selectedLocationId
      if (sameLocationTarget && existing.customLocationReference) {
        merged.customLocationReference = mergeLocationReferenceText(
          existing.customLocationReference,
          merged.customLocationReference
        )
      }
    }

    if (!merged.timingType && existing.timingType) {
      merged.timingType = existing.timingType
      if (existing.timingType === 'scheduled') {
        if (!merged.scheduledDate && existing.scheduledDate) {
          merged.scheduledDate = existing.scheduledDate
        }
        if (!merged.scheduledTime && existing.scheduledTime) {
          merged.scheduledTime = existing.scheduledTime
        }
      }
    } else if (merged.timingType === 'scheduled') {
      if (!merged.scheduledTime && existing.scheduledTime) {
        merged.scheduledTime = existing.scheduledTime
      }
    }

    if (!merged.paymentMethod && existing.paymentMethod) {
      merged.paymentMethod = existing.paymentMethod
      if (!merged.selectedBank && existing.selectedBank) {
        merged.selectedBank = existing.selectedBank
      }
      if (!merged.cashAmountInput && existing.cashAmountInput) {
        merged.cashAmountInput = existing.cashAmountInput
      }
      if (!merged.transferAmountInput && existing.transferAmountInput) {
        merged.transferAmountInput = existing.transferAmountInput
      }
    } else if (
      (merged.paymentMethod === 'transfer' || merged.paymentMethod === 'mixed') &&
      !merged.selectedBank &&
      existing.selectedBank
    ) {
      merged.selectedBank = existing.selectedBank
    }

    if (!merged.notas && existing.notas) {
      merged.notas = existing.notas
    }
  }

  if (
    hasSeededItems &&
    (!Array.isArray(merged.items) || merged.items.length === 0) &&
    Number(merged.unresolvedItemsCount || 0) === 0
  ) {
    merged.items = [...(seededItems as unknown[])]
  }

  // Si es delivery a ubicación nueva y hay coordenadas GPS en la sesión (o en el borrador previo),
  // evitar que el texto plano de referencia en customLocationInput sobrescriba el link/coordenadas GPS.
  if (merged.deliveryType === 'delivery' && !merged.selectedLocationId) {
    const rawCustomInput = String(merged.customLocationInput || '').trim()
    const inputHasUrlOrCoords =
      /https?:\/\//i.test(rawCustomInput) ||
      /-?\d{1,2}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}/.test(rawCustomInput)
    const plainFromInput = extractPlainLocationText(rawCustomInput)

    if (plainFromInput) {
      merged.customLocationReference = mergeLocationReferenceText(
        plainFromInput,
        merged.customLocationReference
      )
    }

    if (!inputHasUrlOrCoords && cleanSessionGps) {
      merged.customLocationInput = `https://www.google.com/maps?q=${cleanSessionGps}`
    } else if (!inputHasUrlOrCoords && canInheritFromExisting && existing?.customLocationInput) {
      const prevInput = String(existing.customLocationInput || '').trim()
      if (
        /https?:\/\//i.test(prevInput) ||
        /-?\d{1,2}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}/.test(prevInput)
      ) {
        merged.customLocationInput = prevInput
      }
    }
  }

  return merged
}

export function isPreorderReadyForOrder(
  preorder: PreorderLike | null | undefined,
  opts: PreorderReadinessOptions
): boolean {
  if (!preorder || typeof preorder !== 'object') return false
  if (opts.requiresCustomerName) return false
  const hasItems = Array.isArray(preorder.items) && preorder.items.length > 0
  if (!hasItems) return false
  const effectiveTimingType =
    preorder.timingType ||
    (!preorder.scheduledTime && opts.storeIsOpenNow === true ? 'immediate' : '')
  if (!effectiveTimingType) return false
  if (effectiveTimingType === 'scheduled' && (!preorder.scheduledDate || !preorder.scheduledTime)) {
    if (!preorder.scheduledDate) return false
    if (preorder.scheduledTime !== undefined && !String(preorder.scheduledTime || '').trim()) {
      return false
    }
  }
  if (!preorder.paymentMethod) return false
  if (preorder.deliveryType === 'pickup') return opts.pickupAllowed
  if (preorder.deliveryType === 'delivery') {
    if (preorder.selectedLocationId) {
      return opts.savedLocationHasReference !== false
    }
    return hasDescriptiveLocationReference({
      customLocationInput: preorder.customLocationInput,
      customLocationReference: preorder.customLocationReference,
      zoneNames: opts.zoneNames,
    })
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
  storeIsOpenNow?: boolean | null
  requiresCustomerName?: boolean
  savedLocationHasReference?: boolean
  zoneNames?: string[]
  /** Comprobante válido recibido en este turno que cubre el total esperado del pedido */
  hasValidReceiptCoveringTotal?: boolean
  detectedReceiptBank?: string | null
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
  const isReceiptConfirmation = input.hasValidReceiptCoveringTotal === true

  if (!isReceiptConfirmation) {
    if (!isAffirmativeReply(input.customerTurnText) && !isCashPaymentConfirmation) {
      return { confirmed: false, reason: 'cliente_no_afirmo' }
    }
    if (!textAsksForConfirmation(input.lastAssistantText)) {
      return { confirmed: false, reason: 'tienda_no_pidio_confirmacion' }
    }
  }
  if (textAsksForConfirmation(input.replyText) && !input.replyClaimsPlaced) {
    return { confirmed: false, reason: 'la_respuesta_vuelve_a_preguntar' }
  }

  const withInferredDefaults = (candidate: T | null | undefined): T | null | undefined => {
    if (!candidate) return candidate
    let next: T = { ...candidate }
    if (isCashPaymentConfirmation && !next.paymentMethod) {
      next = { ...next, paymentMethod: 'cash' }
    } else if (isReceiptConfirmation) {
      if (!next.paymentMethod) {
        next = { ...next, paymentMethod: 'transfer' }
      }
      if (
        (next.paymentMethod === 'transfer' || next.paymentMethod === 'mixed') &&
        input.detectedReceiptBank &&
        !next.selectedBank
      ) {
        next = { ...next, selectedBank: input.detectedReceiptBank }
      }
    }
    if (!next.timingType && !next.scheduledTime && input.storeIsOpenNow === true) {
      next = { ...next, timingType: 'immediate' }
    }
    return next
  }

  const draftCandidate = withInferredDefaults(input.draft)
  const existingCandidate = withInferredDefaults(input.existing)

  const draftIsRelevant = Boolean(
    draftCandidate && Array.isArray(draftCandidate.items) && draftCandidate.items.length > 0
  )
  const maxAge = input.maxExistingAgeMs ?? 2 * 60 * 60 * 1000
  const existingIsRecent =
    Boolean(existingCandidate) &&
    Number(existingCandidate?.updatedAtMillis || 0) > 0 &&
    input.nowMillis - Number(existingCandidate?.updatedAtMillis || 0) < maxAge

  const readinessOpts: PreorderReadinessOptions = {
    pickupAllowed: input.pickupAllowed,
    storeIsOpenNow: input.storeIsOpenNow,
    requiresCustomerName: input.requiresCustomerName,
    savedLocationHasReference: input.savedLocationHasReference,
    zoneNames: input.zoneNames,
  }

  if (draftIsRelevant && isPreorderReadyForOrder(draftCandidate, readinessOpts)) {
    return {
      confirmed: true,
      preorder: draftCandidate as T,
      source: 'draft',
      reason: isReceiptConfirmation
        ? 'comprobante_valido_con_borrador_completo'
        : isCashPaymentConfirmation
          ? 'pago_efectivo_con_borrador_completo'
          : 'afirmacion_con_borrador_completo',
    }
  }
  if (existingIsRecent && isPreorderReadyForOrder(existingCandidate, readinessOpts)) {
    return {
      confirmed: true,
      preorder: existingCandidate as T,
      source: 'existing',
      reason: isReceiptConfirmation
        ? 'comprobante_valido_con_borrador_previo_completo'
        : isCashPaymentConfirmation
          ? 'pago_efectivo_con_borrador_previo_completo'
          : 'afirmacion_con_borrador_previo_completo',
    }
  }
  if (input.requiresCustomerName) {
    return { confirmed: false, reason: 'falta_nombre_cliente' }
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

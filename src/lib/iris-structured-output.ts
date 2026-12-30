export type IrisOutputAction = 'reply' | 'silent' | 'handoff'

export interface IrisStructuredPreorderItem {
  productId?: string
  name?: string
  productName?: string
  variantName?: string
  variant?: string
  quantity?: number
}

export interface IrisStructuredPreorder {
  hasOrderIntent?: boolean
  cancelled?: boolean
  customerConfirmed?: boolean
  updateOrderId?: string | null
  isNewSeparateOrder?: boolean
  items?: IrisStructuredPreorderItem[]
  timingType?: '' | 'immediate' | 'scheduled' | null
  scheduledDate?: string | null
  scheduledTime?: string | null
  deliveryType?: '' | 'delivery' | 'pickup' | null
  selectedLocationId?: string | null
  customLocationInput?: string | null
  customLocationReference?: string | null
  paymentMethod?: '' | 'cash' | 'transfer' | 'mixed' | null
  selectedBank?: string | null
  cashAmount?: number | string | null
  transferAmount?: number | string | null
  cashAmountInput?: string | null
  transferAmountInput?: string | null
  customerName?: string | null
  notas?: string | null
}

export interface IrisStructuredLocationLabel {
  locationId: string
  label: string
}

export interface IrisStructuredOutput {
  action: IrisOutputAction
  message: string
  preorder?: IrisStructuredPreorder | null
  reasoning?: string
  clientNote?: string | null
  locationLabels?: IrisStructuredLocationLabel[]
  sendPickupPhoto?: boolean
}

/**
 * Esquema JSON oficial para Gemini (`generationConfig.responseSchema`).
 * Garantiza que el modelo devuelva `action`, `message` y `preorder` estructurados
 * sin depender de etiquetas XML/regex frágiles.
 */
export const IRIS_GEMINI_RESPONSE_SCHEMA: Record<string, any> = {
  type: 'OBJECT',
  properties: {
    action: {
      type: 'STRING',
      enum: ['reply', 'silent', 'handoff'],
      description:
        'reply = enviar message al cliente; silent = no enviar ningún mensaje (equivale a [NO_REPLY]); handoff = derivar a un humano.',
    },
    message: {
      type: 'STRING',
      description:
        'Texto visible para el cliente en WhatsApp/Instagram. Vacío ("") cuando action="silent". Sin etiquetas XML ni JSON.',
    },
    preorder: {
      type: 'OBJECT',
      nullable: true,
      description:
        'Estado actual del pedido si hay intención de compra, confirmación o cancelación; null si no aplica.',
      properties: {
        hasOrderIntent: { type: 'BOOLEAN' },
        cancelled: { type: 'BOOLEAN' },
        customerConfirmed: { type: 'BOOLEAN' },
        updateOrderId: { type: 'STRING', nullable: true },
        isNewSeparateOrder: { type: 'BOOLEAN' },
        items: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              productId: { type: 'STRING' },
              name: { type: 'STRING' },
              variantName: { type: 'STRING' },
              quantity: { type: 'INTEGER' },
            },
          },
        },
        timingType: { type: 'STRING', nullable: true, enum: ['immediate', 'scheduled'] },
        scheduledDate: { type: 'STRING', nullable: true },
        scheduledTime: { type: 'STRING', nullable: true },
        deliveryType: { type: 'STRING', nullable: true, enum: ['delivery', 'pickup'] },
        selectedLocationId: { type: 'STRING', nullable: true },
        customLocationInput: { type: 'STRING', nullable: true },
        customLocationReference: { type: 'STRING', nullable: true },
        paymentMethod: { type: 'STRING', nullable: true, enum: ['cash', 'transfer', 'mixed'] },
        selectedBank: { type: 'STRING', nullable: true },
        cashAmount: { type: 'NUMBER', nullable: true },
        transferAmount: { type: 'NUMBER', nullable: true },
        customerName: { type: 'STRING', nullable: true },
        notas: { type: 'STRING', nullable: true },
      },
    },
    reasoning: {
      type: 'STRING',
      description: 'Resumen breve interno (1-2 frases) de tu decisión; nunca se muestra al cliente.',
    },
    clientNote: {
      type: 'STRING',
      nullable: true,
      description: 'Nota interna breve sobre el cliente solo si ocurrió algo relevante; si no, null.',
    },
    locationLabels: {
      type: 'ARRAY',
      nullable: true,
      items: {
        type: 'OBJECT',
        properties: {
          locationId: { type: 'STRING' },
          label: { type: 'STRING' },
        },
        required: ['locationId', 'label'],
      },
    },
    sendPickupPhoto: {
      type: 'BOOLEAN',
      description: 'true solo si debes adjuntar la foto de referencia del local para retiro en tienda.',
    },
  },
  required: ['action', 'message'],
}

/**
 * Instrucción limpia y autocontenida para modo de salida JSON estructurada (`responseSchema`).
 * Evita cualquier mención contradictoria a etiquetas XML legacy.
 */
export function buildIrisStructuredOutputInstructions(opts?: { extractPreorder?: boolean }): string {
  const extractPreorder = opts?.extractPreorder !== false
  const lines: string[] = [
    '',
    '=== FORMATO DE SALIDA JSON OBLIGATORIO (SISTEMA) ===',
    '- Responde SIEMPRE con un único objeto JSON válido (sin texto ni bloques fuera del JSON) con estos campos:',
    '  • "action": "reply" para responder al cliente, "silent" cuando NO debas enviar ningún mensaje al cliente, o "handoff" solo si debes derivar a un humano.',
    '  • "message": texto final para el cliente en WhatsApp/Instagram (vacío "" cuando action="silent"). NUNCA incluyas etiquetas XML, bloques JSON ni tokens internos dentro de "message".',
    '  • "preorder": objeto con el estado ACTUAL COMPLETO del pedido cuando el cliente está armando, modificando, confirmando o cancelando un pedido; o null únicamente si es una charla/consulta sin pedido nuevo ni edición en curso.',
    '  • "reasoning": explicación interna breve (1-2 frases) de qué entendiste, qué datos ya tenías y qué decidiste pedir o confirmar.',
    '  • "clientNote": nota interna breve y accionable (máx 220 chars) sobre el cliente solo si detectaste un dato útil nuevo para futuras atenciones; si no, null.',
    '  • "locationLabels": lista [{ "locationId": "ID_EXACTO_DEL_CLIENTE", "label": "Casa" }] solo cuando quede confirmado inequívocamente un alias ("mi casa", "mi trabajo") de una ubicación guardada sin etiqueta; si no, null.',
    '  • "sendPickupPhoto": true únicamente cuando aceptes un retiro en tienda (o pidan indicaciones para retirar) y la foto de referencia del local esté disponible y aún no enviada.',
  ]

  if (extractPreorder) {
    lines.push(
      '',
      'Reglas estrictas del objeto "preorder":',
      '- PERSISTENCIA ENTRE TURNOS (CRÍTICO): Mientras haya un pedido nuevo en proceso en la conversación (desde que el cliente elige productos hasta que se confirma), incluye SIEMPRE el objeto "preorder" con `hasOrderIntent: true` y TODOS los datos acumulados hasta ese momento (items, deliveryType, ubicación, timingType, paymentMethod, customerName, notas). NUNCA devuelvas `"preorder": null` ni `"items": []` en turnos intermedios (como al calcular envío, responder cuánto demora, enviar cuentas bancarias o pedir confirmación) ni en el turno de confirmación.',
      '- CONFIRMACIÓN ("customerConfirmed"): Mantén `customerConfirmed: false` mientras falten datos obligatorios (productos, entrega, referencia si la ubicación es nueva, método de pago o nombre real si es cliente nuevo) O en el mismo turno en que muestras el resumen final preguntando si confirma. Pon `customerConfirmed: true` ÚNICAMENTE cuando todos los datos obligatorios estén completos Y el cliente ya haya confirmado el resumen/total (afirmación explícita, pago en efectivo confirmado tras conocer el total, o envío de comprobante válido tras conocer el total).',
      '- CLIENTE NUEVO ("customerName"): Si el cliente figura como NUEVO (no registrado en Fuddi) y escribió/dictó su nombre real en el chat, colócalo en `customerName` (jamás inventes un nombre ni uses apodos; si aún no lo ha dicho, usa null y pídeselo antes de confirmar).',
      '- PRODUCTOS Y COMBOS ("items"): Usa siempre los `[id:...]` exactos del catálogo en `productId` y el nombre exacto de la variante en `variantName`. En combos armables por porciones (`[COMBO, mín. N opciones]`), agrega un elemento por cada opción elegida con `quantity` igual al número de porciones.',
      '- UBICACIÓN Y NOTAS: Usa `selectedLocationId` solo con un `[locId:...]` real del cliente. Para ubicaciones nuevas usa `customLocationInput` (enlace/coordenadas GPS) y `customLocationReference` (lugar principal + referencia visual exacta para el repartidor, ej. "Belén, casa blanca a 2 cuadras de..."). NUNCA mezcles dedicatorias o instrucciones de cocina en la dirección; colócalas en `notas`.',
      '- HORARIO AGENDADO: Cuando `timingType: "scheduled"`, usa `scheduledDate` ("YYYY-MM-DD" con la Fecha ISO de hoy o mañana del contexto) y `scheduledTime` en formato 24h ("HH:mm") dentro del horario de atención.',
      '- PAGO Y MIXTO: En transferencia/mixto coloca el banco detectado o indicado en `selectedBank`. En `paymentMethod: "mixed"`, coloca montos exactos en `cashAmount` y `transferAmount` cuya suma cuadre con el total (productos + envío).',
      '- MODIFICACIÓN DE ORDEN ACTIVA vs CONSULTAS: Si el cliente ya tiene una orden activa "(modificable)" y confirma un cambio real, coloca su `[orderId:...]` en `updateOrderId` con el estado final completo; usa `isNewSeparateOrder: true` solo si pide un segundo pedido aparte. Si ya tiene orden activa y solo saluda, agradece, envía comprobante o avisa de un pedido web sin pedir cambios, pon `"preorder": null`. Si cancela todo el pedido en borrador, devuelve `{"hasOrderIntent":true,"cancelled":true,"items":[]}`.'
    )
  }

  return lines.join('\n')
}

/**
 * Extrae el valor decodificado de un campo string JSON (ej. "message") aunque el objeto JSON
 * haya quedado truncado por límite de tokens antes del cierre `}`.
 */
function extractJsonStringField(jsonText: string, fieldName: string): string | null {
  const keyRe = new RegExp(`"${fieldName}"\\s*:\\s*"`, 'i')
  const match = keyRe.exec(jsonText)
  if (!match) return null

  let i = match.index + match[0].length
  let rawValue = ''
  let escaped = false
  let closed = false

  while (i < jsonText.length) {
    const ch = jsonText[i]
    if (escaped) {
      rawValue += ch
      escaped = false
      i++
      continue
    }
    if (ch === '\\') {
      rawValue += ch
      escaped = true
      i++
      continue
    }
    if (ch === '"') {
      closed = true
      break
    }
    rawValue += ch
    i++
  }

  if (!rawValue && !closed) return null
  // Si terminó justo en una barra invertida suelta por truncamiento, quitarla antes de parsear
  const safeRaw = escaped ? rawValue.slice(0, -1) : rawValue
  try {
    return JSON.parse(`"${safeRaw}"`)
  } catch {
    return safeRaw
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
  }
}

/**
 * Intenta recuperar `action` y `message` cuando el modelo emitió JSON estructurado pero
 * la respuesta se cortó antes del cierre `}` (p. ej. MAX_TOKENS).
 */
function recoverTruncatedIrisStructuredJson(unwrapped: string): IrisStructuredOutput | null {
  if (!unwrapped.startsWith('{')) return null
  if (!/"(?:action|message|preorder|reasoning)"\s*:/i.test(unwrapped)) return null

  const extractedAction = (extractJsonStringField(unwrapped, 'action') || '').trim().toLowerCase()
  const extractedMessage = extractJsonStringField(unwrapped, 'message')
  const extractedReasoning = extractJsonStringField(unwrapped, 'reasoning')

  const validAction: IrisOutputAction | null =
    extractedAction === 'reply' || extractedAction === 'silent' || extractedAction === 'handoff'
      ? extractedAction
      : extractedMessage !== null
        ? 'reply'
        : null

  if (!validAction) return null
  if (validAction !== 'silent' && (!extractedMessage || !extractedMessage.trim())) {
    return null
  }

  return {
    action: validAction,
    message: (extractedMessage || '').trim(),
    ...(extractedReasoning && extractedReasoning.trim()
      ? { reasoning: extractedReasoning.trim() }
      : {}),
    clientNote: null,
    sendPickupPhoto: /"sendPickupPhoto"\s*:\s*true/i.test(unwrapped),
  }
}

/**
 * Intenta parsear una salida estructurada JSON de Iris.
 * Devuelve `null` si el texto no es un objeto JSON estructurado (para permitir respaldo con etiquetas XML legacy).
 */
export function parseIrisStructuredJsonOutput(rawText: string): IrisStructuredOutput | null {
  const trimmed = String(rawText || '').trim()
  if (!trimmed) return null

  const unwrapped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()

  if (!unwrapped.startsWith('{')) {
    return null
  }

  let parsed: any
  try {
    parsed = JSON.parse(unwrapped)
  } catch {
    return recoverTruncatedIrisStructuredJson(unwrapped)
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }

  const rawAction = typeof parsed.action === 'string' ? parsed.action.trim().toLowerCase() : ''
  const validAction: IrisOutputAction | null =
    rawAction === 'reply' || rawAction === 'silent' || rawAction === 'handoff'
      ? rawAction
      : typeof parsed.message === 'string'
        ? 'reply'
        : null

  if (!validAction) return null

  const message = typeof parsed.message === 'string' ? parsed.message.trim() : ''
  const reasoning = typeof parsed.reasoning === 'string' ? parsed.reasoning.trim() : undefined
  const clientNote =
    typeof parsed.clientNote === 'string' && parsed.clientNote.trim()
      ? parsed.clientNote.trim()
      : null

  const locationLabels: IrisStructuredLocationLabel[] = []
  if (Array.isArray(parsed.locationLabels)) {
    for (const item of parsed.locationLabels) {
      const locationId = typeof item?.locationId === 'string' ? item.locationId.trim() : ''
      const label = typeof item?.label === 'string' ? item.label.trim() : ''
      if (locationId && label) {
        locationLabels.push({ locationId, label })
      }
    }
  }

  const preorder =
    parsed.preorder && typeof parsed.preorder === 'object' && !Array.isArray(parsed.preorder)
      ? (parsed.preorder as IrisStructuredPreorder)
      : parsed.preorder === null
        ? null
        : undefined

  return {
    action: validAction,
    message,
    ...(preorder !== undefined ? { preorder } : {}),
    ...(reasoning ? { reasoning } : {}),
    clientNote,
    ...(locationLabels.length > 0 ? { locationLabels } : {}),
    sendPickupPhoto: parsed.sendPickupPhoto === true,
  }
}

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
 * Instrucción compacta que se agrega al system prompt cuando se usa salida JSON estructurada.
 */
export function buildIrisStructuredOutputInstructions(): string {
  return [
    '',
    '=== FORMATO DE SALIDA JSON OBLIGATORIO (SISTEMA) ===',
    '- Responde SIEMPRE con un único objeto JSON válido (sin texto fuera del JSON) con estos campos:',
    '  • "action": "reply" para responder al cliente, "silent" cuando NO debas enviar mensaje (equivale a [NO_REPLY]), o "handoff" para derivar a un humano.',
    '  • "message": texto final para el cliente (vacío "" si action="silent"). NUNCA incluyas etiquetas como <PREORDER_JSON>, <REASONING>, <NO_REPLY/> ni [NO_REPLY] dentro de "message".',
    '  • "preorder": objeto con los datos del pedido (hasOrderIntent, cancelled, customerConfirmed, items, timingType ["immediate"|"scheduled"|null], scheduledDate, scheduledTime, deliveryType ["delivery"|"pickup"|null], selectedLocationId, customLocationInput, customLocationReference, paymentMethod ["cash"|"transfer"|"mixed"|null], selectedBank, cashAmount, transferAmount, customerName, notas, updateOrderId, isNewSeparateOrder) o null si no hay pedido. Usa null cuando un campo aún no se conozca.',
    '  • "reasoning": explicación interna breve (1-2 frases) de tu decisión.',
    '  • "clientNote": nota interna breve sobre el cliente o null.',
    '  • "locationLabels": lista opcional [{ "locationId": "...", "label": "..." }] o null.',
    '  • "sendPickupPhoto": true solo si corresponde enviar la foto de referencia para retiro en tienda.',
  ].join('\n')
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

  if (!unwrapped.startsWith('{') || !unwrapped.endsWith('}')) {
    return null
  }

  let parsed: any
  try {
    parsed = JSON.parse(unwrapped)
  } catch {
    return null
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

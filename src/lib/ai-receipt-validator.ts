import { FieldValue } from 'firebase-admin/firestore'
import { ensureAdminDb } from '@/lib/firebase-admin'
import { normalizeBankName, resolveMatchingBankAccount } from '@/lib/bank-utils'
import type { ChatImageCategory, ChatImageClassification, PaymentAiValidation } from '@/types'

const IMAGE_CATEGORY_LABELS: Record<ChatImageCategory, string> = {
  receipt: 'Comprobante de transferencia',
  location_reference: 'Referencia de ubicación',
  product_capture: 'Captura de producto',
  order_capture: 'Captura de orden',
  other: 'Imagen',
}

const MAX_RECEIPT_IMAGE_BYTES = 4 * 1024 * 1024

export class ChatImageAnalysisError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ChatImageAnalysisError'
  }
}

const FUDDI_OFFICIAL_ACCOUNTS = [
  {
    bankName: 'Banco Pichincha',
    accountNumber: '2203257517',
    accountHolder: 'Pedro Sánchez León',
    idNumber: '0929057636',
  },
  {
    bankName: 'Banco del Pacífico',
    accountNumber: '1063889358',
    accountHolder: 'Pedro Sánchez León',
    idNumber: '0929057636',
  },
  {
    bankName: 'Banco Guayaquil',
    accountNumber: '0030697477',
    accountHolder: 'Pedro Sánchez León',
    idNumber: '0929057636',
  },
  {
    bankName: 'Banco Produbanco',
    accountNumber: '20059842774',
    accountHolder: 'Pedro Sánchez León',
    idNumber: '0929057636',
  },
]

async function downloadImageAsBase64(
  url: string
): Promise<{ mimeType: string; base64: string } | null> {
  if (!/^https?:\/\//i.test(url)) {
    console.warn('[AI Receipt Validator] URL de imagen inválida.')
    return null
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  try {
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' })
    if (!res.ok) {
      console.warn(`[AI Receipt Validator] No se pudo descargar la imagen (HTTP ${res.status}).`)
      return null
    }
    const rawMime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
    const mimeType = rawMime.startsWith('image/') ? rawMime : 'image/jpeg'
    const len = Number(res.headers.get('content-length') || 0)
    if (len > MAX_RECEIPT_IMAGE_BYTES) {
      console.warn(`[AI Receipt Validator] Imagen excede el límite de ${MAX_RECEIPT_IMAGE_BYTES} bytes.`)
      return null
    }
    const buf = await res.arrayBuffer()
    if (buf.byteLength === 0 || buf.byteLength > MAX_RECEIPT_IMAGE_BYTES) {
      console.warn(`[AI Receipt Validator] Imagen vacía o excede el límite (${buf.byteLength} bytes).`)
      return null
    }
    return { mimeType, base64: Buffer.from(buf).toString('base64') }
  } catch (err) {
    console.warn('[AI Receipt Validator] Error descargando imagen:', err)
    return null
  } finally {
    clearTimeout(timer)
  }
}

function getValidAccountsForBusiness(bizData: Record<string, any>): Array<{
  bankName: string
  accountNumber: string
  accountHolder: string
  idNumber?: string
}> {
  if (bizData?.bankAccountMode === 'custom') {
    if (Array.isArray(bizData.bankAccounts) && bizData.bankAccounts.length > 0) {
      return bizData.bankAccounts
        .filter((a: any) => a?.accountNumber)
        .map((a: any) => ({
          bankName: String(a.bankName || '').trim(),
          accountNumber: String(a.accountNumber || '').trim(),
          accountHolder: String(a.accountHolder || '').trim(),
          idNumber: a.idNumber ? String(a.idNumber).trim() : undefined,
        }))
    }
    if (bizData.bankAccount?.accountNumber) {
      return [
        {
          bankName: String(bizData.bankAccount.bankName || '').trim(),
          accountNumber: String(bizData.bankAccount.accountNumber || '').trim(),
          accountHolder: String(bizData.bankAccount.accountHolder || '').trim(),
          idNumber: bizData.bankAccount.idNumber ? String(bizData.bankAccount.idNumber).trim() : undefined,
        },
      ]
    }
  }
  return FUDDI_OFFICIAL_ACCOUNTS
}

function normalizePhoneDigits(raw?: string): string {
  const digits = String(raw || '').replace(/\D/g, '')
  if (digits.startsWith('593') && digits.length >= 11) return '0' + digits.slice(3)
  if (digits.startsWith('9') && digits.length === 9) return '0' + digits
  return digits
}

export interface AnalyzedChatImageResult {
  classification: ChatImageClassification
  receiptValidation?: PaymentAiValidation
}

function buildReceiptGeminiThinkingConfig(model: string): Record<string, any> | undefined {
  const m = String(model || '').toLowerCase()
  if (!m || m.startsWith('gemma')) return undefined
  if (m.startsWith('gemini-2.5')) return { thinkingBudget: 0 }
  if (
    m.includes('flash-lite') ||
    m.startsWith('gemini-3-flash-preview') ||
    m.startsWith('gemini-3.6-flash')
  ) {
    return { thinkingLevel: 'minimal' }
  }
  return { thinkingLevel: 'low' }
}

export async function analyzeChatImage(params: {
  businessId: string
  imageUrl: string
  expectedAmount?: number | null
  source?: 'whatsapp' | 'instagram' | 'checkout' | 'manual'
  excludeOrderId?: string
  preloadedBizData?: Record<string, any> | null
}): Promise<AnalyzedChatImageResult | null> {
  const apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY || '').trim()
  if (!apiKey) {
    console.error('[AI Receipt Validator] Falta configurar GEMINI_API_KEY o GOOGLE_AI_API_KEY.')
    throw new ChatImageAnalysisError(
      'El análisis de imágenes no está configurado: falta la clave de Gemini.'
    )
  }
  if (!params.imageUrl) return null

  const img = await downloadImageAsBase64(params.imageUrl)
  if (!img) {
    console.error('[AI Receipt Validator] Se omitió el análisis porque no se pudo descargar la imagen.')
    throw new ChatImageAnalysisError(
      'No se pudo descargar la imagen. Verifica que siga disponible y que pese menos de 4 MB.'
    )
  }

  const db = ensureAdminDb()
  let bizData: Record<string, any> = params.preloadedBizData || {}
  if (!params.preloadedBizData && db && params.businessId) {
    const bizSnap = await db.collection('businesses').doc(params.businessId).get().catch(() => null)
    if (bizSnap?.exists) bizData = bizSnap.data() || {}
  }

  const validAccounts = getValidAccountsForBusiness(bizData)
  const accountsText = validAccounts
    .map(
      (a) =>
        `- Banco: ${a.bankName} | Cuenta: ${a.accountNumber} | Titular: ${a.accountHolder}${
          a.idNumber ? ` | CI/RUC: ${a.idNumber}` : ''
        }`
    )
    .join('\n')

  const now = new Date()
  const todayEc = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Guayaquil',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
  const todayWeekdayEc = new Intl.DateTimeFormat('es-EC', {
    timeZone: 'America/Guayaquil',
    weekday: 'long',
  }).format(now)

  const prompt = [
    'Eres un clasificador y auditor estricto de imágenes enviadas por clientes a una tienda de comida/delivery en Ecuador.',
    'Analiza la imagen adjunta y responde ÚNICAMENTE con un objeto JSON válido (sin markdown ni texto adicional).',
    '',
    'Clasifica la imagen en EXACTAMENTE una de estas categorías ("imageCategory"):',
    '1. "receipt": Comprobante o captura de transferencia bancaria / Deuna! / pago móvil.',
    '2. "location_reference": Foto de fachada de casa, edificio, calle, negocio cercano o captura de mapa/Google Maps para indicar una ubicación de entrega.',
    '3. "product_capture": Captura de pantalla o foto de un producto del catálogo, menú, plato o historia/post de Instagram/redes.',
    '4. "order_capture": Captura de pantalla del resumen/confirmación de una orden o carrito de pedido recién realizado.',
    '5. "other": Cualquier otra imagen que no encaje en las 4 anteriores.',
    '',
    `Fecha actual en Ecuador: ${todayEc} (${todayWeekdayEc})`,
    params.expectedAmount && params.expectedAmount > 0
      ? `Monto esperado si fuera transferencia: $${params.expectedAmount.toFixed(2)}`
      : 'Monto esperado si fuera transferencia: no especificado todavía.',
    'Cuentas destino válidas para esta tienda (solo aplica si imageCategory == "receipt"):',
    accountsText,
    '',
    'Devuelve exactamente este JSON:',
    '{',
    '  "imageCategory": "receipt|location_reference|product_capture|order_capture|other",',
    '  "shortSummary": "descripción muy corta en español (máx 10 palabras) de lo que se ve en la imagen",',
    '  "isReceipt": true/false,',
    '  "amount": numero_o_null,',
    '  "bankName": "nombre del banco DESTINO donde se acreditó la transferencia o app de pago (usa nombres estándar: Banco Pichincha, Banco Guayaquil, Banco del Pacífico, Produbanco, Deuna!, Banco Bolivariano, Banco Internacional, Banco del Austro, Cooperativa JEP, etc.) o null",',
    '  "originBankName": "nombre del banco desde donde salió la transferencia si es interbancaria y es distinto al banco destino, o null",',
    '  "destinationAccount": "últimos dígitos o número de cuenta destino visible o null",',
    '  "destinationHolder": "nombre del beneficiario/titular visible o null",',
    '  "referenceNumber": "número de comprobante/transacción/documento visible o null",',
    '  "dateStr": "fecha visible en el comprobante o null",',
    '  "accountMatches": true/false/null,',
    '  "isRecentDate": true/false/null,',
    '  "reasons": ["lista corta de observaciones o problemas detectados si es comprobante"]',
    '}',
    '',
    'Reglas estrictas:',
    '- Si imageCategory es "receipt", pon "isReceipt": true y completa los campos bancarios.',
    '- Si imageCategory NO es "receipt", pon "isReceipt": false y deja los campos bancarios en null.',
    '- Para "bankName", identifica el banco DESTINO donde llegó la transferencia (revisando "Banco destino", "Institución financiera destino", "Beneficiario", número de cuenta destino comparado con las cuentas válidas listadas arriba, y también logos/encabezados/colores corporativos). Si el comprobante es un pago por Deuna / Deuna!, devuelve "Deuna!". Si es una transferencia interbancaria (ej. desde Banco Guayaquil hacia la cuenta de Banco Pichincha de la tienda), pon el banco DESTINO en "bankName" ("Banco Pichincha") y el banco emisor en "originBankName" ("Banco Guayaquil"). Si no se distingue un banco destino separado, usa el banco visible del comprobante.',
    '- accountMatches debe ser true si la cuenta o el titular destino coincide con alguna de las cuentas válidas listadas arriba (incluso si el banco enmascara dígitos como ****7517); false si claramente pertenece a OTRA persona/cuenta distinta; null si el comprobante no muestra cuenta ni titular destino.',
    '- isRecentDate debe ser true si la fecha es de hoy, de ayer, O corresponde al próximo día hábil/laborable cercano (hasta 4 días hacia adelante desde hoy). MUY IMPORTANTE: en Ecuador, varios bancos emiten comprobantes hechos en sábado, domingo, viernes fuera de horario o días feriados con la fecha contable del lunes o del siguiente día laborable; eso es completamente normal y válido (pon isRecentDate: true y NO lo agregues como problema en "reasons"). Pon isRecentDate: false ÚNICAMENTE si la fecha es claramente antigua (2 o más días en el pasado, semanas o meses atrás) o una fecha futura irreal (más de 4 días adelante). Pon null si no se ve fecha.',
  ].join('\n')

  const candidateModels = Array.from(
    new Set(
      [
        (process.env.GEMINI_MODEL || '').trim(),
        'gemini-3.5-flash-lite',
        'gemini-3-flash-preview',
        'gemini-3.1-flash-lite',
        'gemini-flash-latest',
      ].filter(Boolean)
    )
  )

  let parsed: Record<string, any> | null = null
  let usedModel = ''

  for (const model of candidateModels) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`
    const thinkingConfig = buildReceiptGeminiThinkingConfig(model)

    const sendReq = async (includeThinking: boolean) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 18_000)
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  { text: prompt },
                  { inline_data: { mime_type: img.mimeType, data: img.base64 } },
                ],
              },
            ],
            generationConfig: {
              temperature: 0,
              maxOutputTokens: 512,
              responseMimeType: 'application/json',
              ...(includeThinking && thinkingConfig ? { thinkingConfig } : {}),
            },
          }),
          signal: controller.signal,
        })
        const data = await res.json().catch(() => ({}))
        return { res, data }
      } finally {
        clearTimeout(timer)
      }
    }

    try {
      let { res, data } = await sendReq(true)
      if (
        !res.ok &&
        res.status === 400 &&
        thinkingConfig &&
        /thinking/i.test(String(data?.error?.message || ''))
      ) {
        const retry = await sendReq(false)
        res = retry.res
        data = retry.data
      }

      if (!res.ok) {
        const apiError = String(data?.error?.message || '').slice(0, 300)
        console.warn(
          `[AI Receipt Validator] Gemini ${model} respondió HTTP ${res.status}${apiError ? `: ${apiError}` : '.'}`
        )
        if (res.status === 404 || res.status === 429 || res.status >= 500 || res.status === 400) continue
        break
      }

      const rawText = (data?.candidates?.[0]?.content?.parts || [])
        .map((p: any) => String(p?.text || ''))
        .join('')
        .trim()
      if (!rawText) {
        console.warn(`[AI Receipt Validator] Gemini ${model} devolvió una respuesta vacía.`)
        continue
      }

      const cleanJson = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim()
      parsed = JSON.parse(cleanJson)
      usedModel = model
      break
    } catch (err) {
      console.warn(`[AI Receipt Validator] Error con ${model}:`, err)
    }
  }

  if (!parsed) {
    console.error(
      `[AI Receipt Validator] Ningún modelo Gemini produjo una clasificación válida (${candidateModels.join(', ')}).`
    )
    throw new ChatImageAnalysisError(
      'Gemini no pudo clasificar la imagen. Revisa la clave, la cuota y los logs del servidor.'
    )
  }

  const rawCat = String(parsed.imageCategory || '').trim()
  const validCategories: ChatImageCategory[] = [
    'receipt',
    'location_reference',
    'product_capture',
    'order_capture',
    'other',
  ]
  const category: ChatImageCategory = validCategories.includes(rawCat as ChatImageCategory)
    ? (rawCat as ChatImageCategory)
    : parsed.isReceipt === true
    ? 'receipt'
    : 'other'

  const shortSummary =
    typeof parsed.shortSummary === 'string' && parsed.shortSummary.trim()
      ? parsed.shortSummary.trim().slice(0, 120)
      : undefined

  const classification: ChatImageClassification = {
    category,
    label: IMAGE_CATEGORY_LABELS[category],
    ...(shortSummary ? { summary: shortSummary } : {}),
    analyzedAtMillis: Date.now(),
    model: usedModel,
  }

  const isReceipt = category === 'receipt' || parsed.isReceipt === true
  if (!isReceipt) {
    return { classification }
  }

  const amount =
    typeof parsed.amount === 'number' && Number.isFinite(parsed.amount) && parsed.amount > 0
      ? Math.round(parsed.amount * 100) / 100
      : null
  const destinationAccount =
    typeof parsed.destinationAccount === 'string' && parsed.destinationAccount.trim()
      ? parsed.destinationAccount.trim()
      : null
  let bankName: string | null =
    typeof parsed.bankName === 'string' && parsed.bankName.trim()
      ? normalizeBankName(parsed.bankName) || null
      : null
  // Si la cuenta destino coincide exactamente con una de las cuentas válidas de la tienda,
  // priorizar el banco de esa cuenta destino (salvo que el comprobante sea explícitamente Deuna!).
  if (destinationAccount) {
    const destDigits = destinationAccount.replace(/\D/g, '')
    if (destDigits.length >= 4) {
      const suffix = destDigits.slice(-4)
      const matchedValid = validAccounts.find((a) => {
        const accDigits = String(a.accountNumber || '').replace(/\D/g, '')
        return accDigits.length >= 4 && (accDigits === destDigits || accDigits.endsWith(suffix))
      })
      if (matchedValid?.bankName) {
        const isDeunaReceipt = bankName === 'Deuna!'
        if (!isDeunaReceipt) {
          bankName = normalizeBankName(matchedValid.bankName) || matchedValid.bankName
        }
      }
    }
  }
  const destinationHolder =
    typeof parsed.destinationHolder === 'string' && parsed.destinationHolder.trim()
      ? parsed.destinationHolder.trim()
      : null
  const referenceNumber =
    typeof parsed.referenceNumber === 'string' && parsed.referenceNumber.trim()
      ? parsed.referenceNumber.trim()
      : null
  const dateStr = typeof parsed.dateStr === 'string' && parsed.dateStr.trim() ? parsed.dateStr.trim() : null
  const reasons: string[] = Array.isArray(parsed.reasons)
    ? parsed.reasons.map((r: any) => String(r || '').trim()).filter(Boolean)
    : []

  // Verificar duplicado por número de comprobante en órdenes de la tienda
  let isDuplicate = false
  if (db && params.businessId && referenceNumber && referenceNumber.length >= 4) {
    try {
      const dupSnap = await db
        .collection('orders')
        .where('businessId', '==', params.businessId)
        .where('payment.aiValidation.referenceNumber', '==', referenceNumber)
        .limit(3)
        .get()
      isDuplicate = dupSnap.docs.some((d) => d.id !== params.excludeOrderId)
      if (isDuplicate) {
        reasons.push(`Comprobante duplicado (nro. ${referenceNumber} ya registrado anteriormente).`)
      }
    } catch {
      // Si falta índice compuesto, no bloquear la validación
    }
  }

  // Evaluar estado final
  let status: 'pre_validated' | 'validating' | 'rejected' = 'pre_validated'

  if (isDuplicate) {
    status = 'rejected'
  } else if (parsed.accountMatches === false) {
    status = 'rejected'
    if (!reasons.some((r) => r.toLowerCase().includes('cuenta') || r.toLowerCase().includes('titular'))) {
      reasons.push('La cuenta o titular destino no coincide con las cuentas registradas.')
    }
  } else if (parsed.isRecentDate === false) {
    status = 'rejected'
    if (!reasons.some((r) => r.toLowerCase().includes('fecha'))) {
      reasons.push(`La fecha del comprobante (${dateStr || 'antigua'}) no es reciente.`)
    }
  } else if (amount === null || parsed.accountMatches === null) {
    status = 'validating'
    if (amount === null) reasons.push('No se pudo leer con claridad el monto del comprobante.')
    if (parsed.accountMatches === null) reasons.push('Verificar cuenta destino manualmente.')
  }

  const summaryParts: string[] = []
  if (amount !== null) summaryParts.push(`$${amount.toFixed(2)}`)
  if (bankName) summaryParts.push(bankName)
  if (referenceNumber) summaryParts.push(`Ref. ${referenceNumber}`)
  const summary =
    status === 'pre_validated'
      ? `Pre-validado por IA${summaryParts.length ? ` (${summaryParts.join(' · ')})` : ''}`
      : status === 'rejected'
      ? `Observación de IA: ${reasons[0] || 'Comprobante con inconsistencias'}`
      : `Requiere revisión manual${summaryParts.length ? ` (${summaryParts.join(' · ')})` : ''}`

  return {
    classification,
    receiptValidation: {
      status,
      isReceipt: true,
      amount,
      bankName,
      destinationAccount,
      destinationHolder,
      referenceNumber,
      dateStr,
      summary,
      reasons,
      isDuplicate,
      validatedByAi: true,
      validatedAtMillis: Date.now(),
      model: usedModel,
      source: params.source,
    },
  }
}

export async function validateTransferReceiptImage(params: {
  businessId: string
  imageUrl: string
  expectedAmount?: number | null
  source?: 'whatsapp' | 'instagram' | 'checkout' | 'manual'
  excludeOrderId?: string
}): Promise<PaymentAiValidation | null> {
  const analyzed = await analyzeChatImage(params)
  return analyzed?.receiptValidation || null
}

export interface PaymentReceiptItem {
  imageUrl: string
  amount: number | null
  bankName?: string | null
  referenceNumber?: string | null
  dateStr?: string | null
  status: 'pre_validated' | 'validating' | 'rejected'
  validatedAtMillis: number
}

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100
}

/**
 * Procesa una imagen recibida en el chat (WhatsApp o Instagram):
 * 1. Evalúa si es un comprobante de transferencia con el validador de IA.
 * 2. Soporta pagos parciales (convierte automáticamente a pago mixto con saldo en efectivo)
 *    y múltiples comprobantes (suma abonos y pasa a transferencia completa al cubrir el total).
 * 3. Vincula los comprobantes a la orden activa reciente del cliente y a la preorden en chat.
 */
export async function processChatImageReceiptForBusiness(params: {
  businessId: string
  docId: string
  imageUrl: string
  channel: 'whatsapp' | 'instagram'
  customerPhone?: string
  customerClientId?: string
  existingPreorderState?: Record<string, any> | null
}): Promise<{
  classification: ChatImageClassification
  validation: PaymentAiValidation
  linkedOrderId?: string
  chatContextNote: string
} | null> {
  const db = ensureAdminDb()
  if (!db || !params.businessId || !params.imageUrl) return null

  // Leer conversación actual para aprovechar confirmedOrderId y luego acumular comprobantes previos
  const convRef = params.docId
    ? db
        .collection('businesses')
        .doc(params.businessId)
        .collection('whatsappPending')
        .doc(params.docId)
    : null
  const convSnap = convRef ? await convRef.get().catch(() => null) : null
  const convData = convSnap?.exists ? convSnap.data() || {} : {}

  // 1. Buscar si existe una orden reciente (últimas 36 horas) sin pagar para este cliente en esta tienda
  let matchedOrderDoc: FirebaseFirestore.DocumentSnapshot | null = null
  const cleanPhone = normalizePhoneDigits(params.customerPhone)
  const cutoffMs = Date.now() - 36 * 60 * 60 * 1000

  const isEligibleOrder = (o: Record<string, any>): boolean => {
    if (o.status === 'cancelled') return false
    if (o.payment?.paymentStatus === 'paid') return false
    const method = o.payment?.method
    // Permitir vincular comprobantes a órdenes de transferencia/mixto y también a órdenes activas en efectivo
    // (p. ej. si el cliente cambia a transferencia o agrega ítems y paga una parte por transferencia -> pasa a mixto).
    if (method !== 'transfer' && method !== 'mixed') {
      if (o.status === 'delivered') return false
    }
    const createdAtMs =
      typeof o.createdAt?.toMillis === 'function'
        ? o.createdAt.toMillis()
        : typeof o.createdAt?.seconds === 'number'
        ? o.createdAt.seconds * 1000
        : Date.now()
    return createdAtMs >= cutoffMs
  }

  // Priorizar la orden confirmada vinculada directamente a esta conversación si sigue pendiente de pago
  const confirmedOrderId = String(convData?.confirmedOrderId || '').trim()
  if (confirmedOrderId) {
    try {
      const directSnap = await db.collection('orders').doc(confirmedOrderId).get()
      if (directSnap.exists) {
        const o = directSnap.data() || {}
        if (o.businessId === params.businessId && isEligibleOrder(o)) {
          matchedOrderDoc = directSnap
        }
      }
    } catch (err) {
      console.warn('[AI Receipt Validator] Error verificando confirmedOrderId:', err)
    }
  }

  if (!matchedOrderDoc) {
    try {
      const ordersSnap = await db
        .collection('orders')
        .where('businessId', '==', params.businessId)
        .orderBy('createdAt', 'desc')
        .limit(25)
        .get()

      for (const d of ordersSnap.docs) {
        const o = d.data() || {}
        if (!isEligibleOrder(o)) continue

        const orderPhone = normalizePhoneDigits(o.customer?.phone)
        const orderClientId = String(o.customer?.id || '').trim()
        const matchesClient =
          (params.customerClientId && orderClientId && orderClientId === params.customerClientId) ||
          (cleanPhone.length >= 9 && orderPhone === cleanPhone)

        if (matchesClient) {
          matchedOrderDoc = d
          break
        }
      }
    } catch (err) {
      console.warn('[AI Receipt Validator] Error buscando orden activa del cliente:', err)
    }
  }

  const bizSnapForReceipt = await db.collection('businesses').doc(params.businessId).get().catch(() => null)
  const preloadedBizData = bizSnapForReceipt?.exists ? bizSnapForReceipt.data() || {} : {}

  // Determinar monto esperado desde la orden activa o desde la preorden del chat (incluyendo envío si es delivery)
  let expectedAmount: number | null = null
  if (matchedOrderDoc) {
    const o = matchedOrderDoc.data() || {}
    if (o.payment?.method === 'mixed' && Number(o.payment?.transferAmount) > 0) {
      expectedAmount = Number(o.payment.transferAmount)
    } else if (Number(o.total) > 0) {
      expectedAmount = Number(o.total)
    }
  } else if (params.existingPreorderState) {
    const ps = params.existingPreorderState
    if (ps.paymentMethod === 'mixed' && Number(ps.transferAmountInput) > 0) {
      expectedAmount = Number(ps.transferAmountInput)
    } else if (Array.isArray(ps.items) && ps.items.length > 0) {
      const sub = ps.items.reduce(
        (acc: number, it: any) => acc + Number(it?.price || 0) * Number(it?.quantity || 1),
        0
      )
      if (sub > 0) {
        let estDeliveryFee = 0
        const isDeliveryDraft =
          ps.deliveryType === 'delivery' ||
          (ps.deliveryType !== 'pickup' &&
            Boolean(ps.selectedLocationId || ps.customLocationInput || convData?.detectedLocationLink))
        if (isDeliveryDraft) {
          const freePromo = preloadedBizData?.freeDeliveryCampaign
          const qualifiesFree =
            Boolean(freePromo?.enabled) &&
            sub >= Math.max(0, Number(freePromo?.minOrderAmount || 0))
          if (!qualifiesFree) {
            estDeliveryFee = 1.25
            if (ps.selectedLocationId) {
              const locSnap = await db
                .collection('ubicaciones')
                .doc(String(ps.selectedLocationId))
                .get()
                .catch(() => null)
              if (locSnap?.exists) {
                const locData = locSnap.data() || {}
                const rawTarifa = String(locData.tarifa ?? '').trim()
                const isLegacyOne =
                  !locData.latlong &&
                  (rawTarifa === '1' || rawTarifa === '1.0' || rawTarifa === '1.00')
                const parsedTarifa = rawTarifa ? Number(rawTarifa) : NaN
                if (!isLegacyOne && Number.isFinite(parsedTarifa) && parsedTarifa >= 0) {
                  estDeliveryFee = parsedTarifa
                }
              }
            }
          }
        }
        expectedAmount = roundMoney(sub + estDeliveryFee)
      }
    }
  }

  const analyzed = await analyzeChatImage({
    businessId: params.businessId,
    imageUrl: params.imageUrl,
    expectedAmount,
    source: params.channel,
    excludeOrderId: matchedOrderDoc?.id,
    preloadedBizData,
  })

  if (!analyzed) return null

  const { classification, receiptValidation: rawValidation } = analyzed
  const isReceipt = Boolean(rawValidation?.isReceipt)
  const validation: PaymentAiValidation | undefined = rawValidation ? { ...rawValidation } : undefined
  const resolvedBankName = validation?.bankName ? normalizeBankName(validation.bankName) : ''

  // Calcular total de la orden (o preorden) y acumular comprobantes previos válidos
  const matchedOrderData = matchedOrderDoc ? matchedOrderDoc.data() || {} : null
  const orderTotal =
    matchedOrderData && Number(matchedOrderData.total) > 0
      ? roundMoney(Number(matchedOrderData.total))
      : expectedAmount && expectedAmount > 0
        ? roundMoney(expectedAmount)
        : 0

  const buildInitialReceipts = (
    sourcePayment: any,
    sourceAttachment: any,
    targetOrderId?: string
  ): PaymentReceiptItem[] => {
    const attReceivedAt = Number(sourceAttachment?.receivedAtMillis || 0)
    const isAttachmentFresh = !attReceivedAt || Date.now() - attReceivedAt < 24 * 60 * 60 * 1000
    const attLinkedOrderId = String(sourceAttachment?.linkedOrderId || '').trim()
    const isAttachmentForSameOrder =
      !attLinkedOrderId || (Boolean(targetOrderId) && attLinkedOrderId === targetOrderId)
    const eligibleAttachment =
      sourceAttachment && isAttachmentFresh && isAttachmentForSameOrder ? sourceAttachment : null

    const rawList: any[] = Array.isArray(sourcePayment?.receipts) && sourcePayment.receipts.length > 0
      ? sourcePayment.receipts
      : Array.isArray(eligibleAttachment?.receipts) && eligibleAttachment.receipts.length > 0
        ? eligibleAttachment.receipts
        : []

    if (rawList.length > 0) {
      return rawList
        .filter((r) => r && typeof r.imageUrl === 'string' && r.imageUrl.trim())
        .map((r) => ({
          imageUrl: String(r.imageUrl).trim(),
          amount: typeof r.amount === 'number' && !isNaN(r.amount) ? roundMoney(r.amount) : null,
          bankName: r.bankName || null,
          referenceNumber: r.referenceNumber || null,
          dateStr: r.dateStr || null,
          status:
            r.status === 'pre_validated' || r.status === 'rejected' || r.status === 'validating'
              ? r.status
              : 'validating',
          validatedAtMillis: Number(r.validatedAtMillis || Date.now()),
        }))
    }

    const fallbackUrl = String(sourcePayment?.receiptImageUrl || eligibleAttachment?.imageUrl || '').trim()
    const fallbackVal = sourcePayment?.aiValidation || eligibleAttachment?.validation
    if (fallbackUrl) {
      return [
        {
          imageUrl: fallbackUrl,
          amount: typeof fallbackVal?.amount === 'number' && !isNaN(fallbackVal.amount) ? roundMoney(fallbackVal.amount) : null,
          bankName: fallbackVal?.bankName || sourcePayment?.selectedBank || null,
          referenceNumber: fallbackVal?.referenceNumber || null,
          dateStr: fallbackVal?.dateStr || null,
          status:
            fallbackVal?.status === 'pre_validated' || fallbackVal?.status === 'rejected'
              ? fallbackVal.status
              : 'validating',
          validatedAtMillis: Number(fallbackVal?.validatedAtMillis || Date.now()),
        },
      ]
    }
    return []
  }

  let updatedReceipts: PaymentReceiptItem[] = []
  let totalTransferred = 0
  let resolvedMethod: 'transfer' | 'mixed' | null = null
  let resolvedTransferAmount = 0
  let resolvedCashAmount = 0
  let paymentAdjustmentNote = ''

  if (isReceipt && validation) {
    const prevReceipts = buildInitialReceipts(
      matchedOrderData?.payment,
      convData?.receiptAttachment,
      matchedOrderDoc?.id
    )
    const newEntry: PaymentReceiptItem = {
      imageUrl: params.imageUrl,
      amount: typeof validation.amount === 'number' && !isNaN(validation.amount) ? roundMoney(validation.amount) : null,
      bankName: validation.bankName || null,
      referenceNumber: validation.referenceNumber || null,
      dateStr: validation.dateStr || null,
      status: validation.status,
      validatedAtMillis: validation.validatedAtMillis || Date.now(),
    }

    const alreadyIncluded = prevReceipts.some(
      (r) =>
        r.imageUrl === newEntry.imageUrl ||
        (newEntry.referenceNumber && r.referenceNumber && r.referenceNumber === newEntry.referenceNumber)
    )
    updatedReceipts = alreadyIncluded ? prevReceipts : [...prevReceipts, newEntry]

    const validReceipts = updatedReceipts.filter((r) => r.status !== 'rejected' && typeof r.amount === 'number' && r.amount > 0)
    totalTransferred = roundMoney(validReceipts.reduce((sum, r) => sum + Number(r.amount || 0), 0))

    if (validation.status !== 'rejected' && totalTransferred > 0) {
      const bankSummaryBit = resolvedBankName ? ` · ${resolvedBankName}` : ''
      if (orderTotal > 0 && totalTransferred + 0.05 < orderTotal) {
        resolvedMethod = 'mixed'
        resolvedTransferAmount = totalTransferred
        resolvedCashAmount = roundMoney(orderTotal - totalTransferred)
        paymentAdjustmentNote = `Pago parcial detectado: se registró como PAGO MIXTO ($${resolvedTransferAmount.toFixed(2)} transferido${resolvedBankName ? ` en ${resolvedBankName}` : ''} + $${resolvedCashAmount.toFixed(2)} pendiente en efectivo).`
        validation.summary = `Abono parcial ($${resolvedTransferAmount.toFixed(2)} transf.${bankSummaryBit} · saldo $${resolvedCashAmount.toFixed(2)} efectivo)`
      } else if (orderTotal > 0 && totalTransferred + 0.05 >= orderTotal) {
        resolvedMethod = 'transfer'
        resolvedTransferAmount = totalTransferred
        resolvedCashAmount = 0
        if (validReceipts.length > 1) {
          paymentAdjustmentNote = `Total completado sumando ${validReceipts.length} comprobantes ($${totalTransferred.toFixed(2)}). Método actualizado a TRANSFERENCIA completa.`
          validation.summary = `Total completado en ${validReceipts.length} comprobantes ($${totalTransferred.toFixed(2)}${bankSummaryBit})`
        } else {
          paymentAdjustmentNote = `Pago completo por TRANSFERENCIA ($${totalTransferred.toFixed(2)}${resolvedBankName ? ` · ${resolvedBankName}` : ''}).`
        }
      } else {
        resolvedMethod = matchedOrderData?.payment?.method === 'mixed' ? 'mixed' : 'transfer'
        resolvedTransferAmount = totalTransferred
      }
    }
  }

  // 2. Si es comprobante, vincular a la orden activa si existe
  let linkedOrderId: string | undefined
  if (isReceipt && validation && matchedOrderDoc) {
    linkedOrderId = matchedOrderDoc.id
    const o = matchedOrderData || {}
    const updatePayload: Record<string, any> = {
      'payment.receiptImageUrl': params.imageUrl,
      'payment.receipts': updatedReceipts,
      'payment.paymentStatus': validation.status,
      'payment.aiValidation': validation,
    }
    if (resolvedMethod) {
      updatePayload['payment.method'] = resolvedMethod
      if (resolvedMethod === 'mixed') {
        updatePayload['payment.transferAmount'] = resolvedTransferAmount
        updatePayload['payment.cashAmount'] = resolvedCashAmount
      } else {
        updatePayload['payment.transferAmount'] = resolvedTransferAmount
        updatePayload['payment.cashAmount'] = 0
      }
    } else if (o.payment?.method !== 'transfer' && o.payment?.method !== 'mixed') {
      updatePayload['payment.method'] = 'transfer'
    }
    if (resolvedBankName && validation.status !== 'rejected') {
      const currentSelectedBank = normalizeBankName(o.payment?.selectedBank)
      if (currentSelectedBank !== resolvedBankName) {
        updatePayload['payment.selectedBank'] = resolvedBankName
      }
      const currentAccountBank = normalizeBankName(o.payment?.bankAccount?.bankName)
      if (!o.payment?.bankAccount || currentAccountBank !== resolvedBankName) {
        const matchedBankAccount = resolveMatchingBankAccount(
          preloadedBizData,
          resolvedBankName,
          validation.destinationAccount
        )
        if (matchedBankAccount) {
          updatePayload['payment.bankAccount'] = matchedBankAccount
        }
      }
    }
    await matchedOrderDoc.ref.update(updatePayload).catch((err) => {
      console.warn('[AI Receipt Validator] Error vinculando comprobante a orden:', err)
    })
  }

  // 3. Guardar siempre la clasificación de la imagen en chatHistory (aunque el agente esté en pausa
  // o se esté respondiendo manualmente) y guardar receiptAttachment (y actualizar preorderState si aún no se creó la orden)
  if (convRef) {
    const freshSnap = await convRef.get().catch(() => null)
    const latestConvData = freshSnap?.exists ? freshSnap.data() || {} : convData
    const prevHistory: any[] = Array.isArray(latestConvData.chatHistory) ? latestConvData.chatHistory : []
    const updatedHistory = prevHistory.map((entry) =>
      entry?.mediaUrl === params.imageUrl
        ? {
            ...entry,
            imageClassification: classification,
            ...(isReceipt && validation
              ? {
                  receiptValidation: validation,
                  linkedOrderId: linkedOrderId || null,
                }
              : {}),
          }
        : entry
    )

    const prevPreorder =
      latestConvData.preorderState && typeof latestConvData.preorderState === 'object'
        ? latestConvData.preorderState
        : null
    const updatedPreorder =
      isReceipt && validation && !matchedOrderDoc
        ? {
            ...(prevPreorder || {}),
            paymentMethod: resolvedMethod || prevPreorder?.paymentMethod || 'transfer',
            paymentStatus: validation.status,
            ...(resolvedBankName
              ? { selectedBank: resolvedBankName }
              : prevPreorder?.selectedBank
                ? { selectedBank: normalizeBankName(prevPreorder.selectedBank) }
                : {}),
            ...(resolvedMethod === 'mixed'
              ? {
                  transferAmountInput: resolvedTransferAmount.toFixed(2),
                  cashAmountInput: resolvedCashAmount.toFixed(2),
                }
              : resolvedMethod === 'transfer'
                ? {
                    transferAmountInput: '',
                    cashAmountInput: '',
                  }
                : {}),
            updatedAtMillis: Date.now(),
          }
        : undefined

    // Si la imagen fue clasificada como referencia de ubicación, adjuntarla a preorderState, a la ubicación guardada y/o a la orden activa
    let locationPreorderUpdate: Record<string, any> | undefined
    if (classification.category === 'location_reference' && params.imageUrl) {
      const existingPre =
        latestConvData.preorderState && typeof latestConvData.preorderState === 'object'
          ? latestConvData.preorderState
          : {}
      const prevLocPhotos: string[] = Array.isArray(existingPre.locationPhotoUrls)
        ? existingPre.locationPhotoUrls.filter((u: any) => typeof u === 'string' && u.trim())
        : existingPre.locationPhotoUrl
        ? [String(existingPre.locationPhotoUrl)]
        : []
      const mergedLocPhotos = Array.from(new Set([...prevLocPhotos, params.imageUrl]))

      locationPreorderUpdate = {
        ...existingPre,
        locationPhotoUrl: mergedLocPhotos[0],
        locationPhotoUrls: mergedLocPhotos,
        updatedAtMillis: Date.now(),
      }

      const targetLocationId =
        String(existingPre.selectedLocationId || matchedOrderData?.delivery?.locationId || '').trim()
      if (targetLocationId) {
        try {
          const locRef = db.collection('ubicaciones').doc(targetLocationId)
          const locSnap = await locRef.get()
          if (locSnap.exists) {
            const locData = locSnap.data() || {}
            const prevStored: string[] = Array.isArray(locData.photos)
              ? locData.photos.filter((u: any) => typeof u === 'string' && u.trim())
              : locData.photo || locData.fotoUrl
              ? [String(locData.photo || locData.fotoUrl)]
              : []
            const finalPhotos = Array.from(new Set([...prevStored, params.imageUrl]))
            await locRef.set(
              {
                photo: finalPhotos[0],
                fotoUrl: finalPhotos[0],
                photos: finalPhotos,
                updatedAt: FieldValue.serverTimestamp(),
              },
              { merge: true }
            )
          }
        } catch (locErr) {
          console.warn('[AI ReceiptValidator] Error actualizando foto en ubicación guardada:', locErr)
        }
      }

      if (matchedOrderDoc && matchedOrderData?.delivery?.type !== 'pickup') {
        try {
          const prevOrderPhotos: string[] = Array.isArray(matchedOrderData?.delivery?.photos)
            ? matchedOrderData.delivery.photos.filter((u: any) => typeof u === 'string' && u.trim())
            : matchedOrderData?.delivery?.fotoUrl
            ? [String(matchedOrderData.delivery.fotoUrl)]
            : []
          const finalOrderPhotos = Array.from(new Set([...prevOrderPhotos, params.imageUrl]))
          await matchedOrderDoc.ref.update({
            'delivery.fotoUrl': finalOrderPhotos[0],
            'delivery.photos': finalOrderPhotos,
            updatedAt: FieldValue.serverTimestamp(),
          })
        } catch (ordErr) {
          console.warn('[AI ReceiptValidator] Error actualizando foto de entrega en orden:', ordErr)
        }
      }
    }

    await convRef
      .set(
        {
          ...(prevHistory.length > 0 ? { chatHistory: updatedHistory } : {}),
          ...(isReceipt && validation
            ? {
                receiptAttachment: {
                  imageUrl: params.imageUrl,
                  validation,
                  selectedBank: resolvedBankName || null,
                  receipts: updatedReceipts,
                  totalTransferred,
                  linkedOrderId: linkedOrderId || null,
                  receivedAtMillis: Date.now(),
                },
              }
            : {}),
          ...(updatedPreorder
            ? { preorderState: updatedPreorder }
            : locationPreorderUpdate
            ? { preorderState: locationPreorderUpdate }
            : {}),
        },
        { merge: true }
      )
      .catch(() => {})
  }

  if (!isReceipt || !validation) {
    return {
      classification,
      validation: {
        status: 'validating',
        isReceipt: false,
        validatedByAi: true,
        validatedAtMillis: classification.analyzedAtMillis,
        model: classification.model,
        source: params.channel,
      },
      chatContextNote:
        classification.category === 'other'
          ? ''
          : `IMAGEN CLASIFICADA COMO: ${classification.label}${
              classification.summary ? ` (${classification.summary})` : ''
            }`,
    }
  }

  const noteParts = [
    `RESULTADO DEL VALIDADOR DE COMPROBANTES:`,
    `- Estado: ${
      validation.status === 'pre_validated'
        ? 'VÁLIDO (agradecer el pago y continuar normalmente con el proceso de la orden; la verificación bancaria final es interna)'
        : validation.status === 'rejected'
        ? 'CON NOVEDAD / OBSERVACIONES (informar amablemente la novedad detectada al cliente)'
        : 'RECIBIDO SIN NOVEDADES GRAVES (agradecer el pago y continuar normalmente con el proceso de la orden; la verificación es interna y silenciosa, NO mencionar revisiones al cliente)'
    }`,
    validation.amount != null ? `- Monto detectado: $${validation.amount.toFixed(2)}` : '',
    totalTransferred > 0 && updatedReceipts.length > 1
      ? `- Total acumulado transferido (${updatedReceipts.length} comprobantes): $${totalTransferred.toFixed(2)}`
      : '',
    paymentAdjustmentNote ? `- Ajuste automático de pago: ${paymentAdjustmentNote}` : '',
    validation.bankName ? `- Banco: ${validation.bankName}` : '',
    validation.referenceNumber ? `- Nro. comprobante: ${validation.referenceNumber}` : '',
    validation.reasons && validation.reasons.length > 0
      ? `- Observaciones: ${validation.reasons.join(' | ')}`
      : '',
    linkedOrderId ? `- Comprobante adjuntado automáticamente a la orden activa del cliente.` : '',
  ].filter(Boolean)

  return {
    classification,
    validation,
    linkedOrderId,
    chatContextNote: noteParts.join('\n'),
  }
}

export interface CheckoutOrderValidationResult {
  ok: boolean
  orderId: string
  alreadyValidated?: boolean
  paymentStatus?: 'pending' | 'validating' | 'pre_validated' | 'paid' | 'rejected'
  classification?: ChatImageClassification
  validation?: PaymentAiValidation
  reason?: string
}

/**
 * Analiza y pre-valida automáticamente el comprobante adjunto a una orden creada desde checkout
 * (o cualquier orden con `payment.receiptImageUrl` aún sin `payment.aiValidation`).
 * Es idempotente: si la orden ya fue validada por IA o ya está pagada, no vuelve a llamar a Gemini
 * salvo que `force` sea true.
 */
export async function validateCheckoutOrderReceipt(params: {
  orderId: string
  force?: boolean
}): Promise<CheckoutOrderValidationResult> {
  const orderId = String(params.orderId || '').trim()
  const db = ensureAdminDb()
  if (!db || !orderId) {
    return { ok: false, orderId, reason: 'missing_db_or_order_id' }
  }

  const orderRef = db.collection('orders').doc(orderId)
  const orderSnap = await orderRef.get().catch(() => null)
  if (!orderSnap?.exists) {
    return { ok: false, orderId, reason: 'order_not_found' }
  }

  const o = orderSnap.data() || {}
  if (o.status === 'cancelled') {
    return { ok: false, orderId, reason: 'order_cancelled' }
  }

  const currentPaymentStatus = o.payment?.paymentStatus as
    | 'pending'
    | 'validating'
    | 'pre_validated'
    | 'paid'
    | 'rejected'
    | undefined

  if (currentPaymentStatus === 'paid') {
    return {
      ok: true,
      orderId,
      alreadyValidated: true,
      paymentStatus: 'paid',
      validation: o.payment?.aiValidation,
    }
  }

  const receiptImageUrl = String(o.payment?.receiptImageUrl || '').trim()
  if (!receiptImageUrl || !/^https?:\/\//i.test(receiptImageUrl)) {
    return { ok: false, orderId, reason: 'no_receipt_image' }
  }

  if (!params.force && o.payment?.aiValidation?.validatedByAi) {
    // Backfill ligero: si la orden ya tenía aiValidation con bankName pero aún no tenía selectedBank registrado
    const existingAiBank = normalizeBankName(o.payment.aiValidation.bankName)
    if (
      existingAiBank &&
      o.payment.aiValidation.status !== 'rejected' &&
      !normalizeBankName(o.payment?.selectedBank)
    ) {
      const backfillPayload: Record<string, any> = {
        'payment.selectedBank': existingAiBank,
      }
      if (!o.payment?.bankAccount && o.businessId) {
        const bizSnap = await db.collection('businesses').doc(String(o.businessId)).get().catch(() => null)
        const bizDataForBank = bizSnap?.exists ? bizSnap.data() || {} : null
        const matchedBankAccount = resolveMatchingBankAccount(
          bizDataForBank,
          existingAiBank,
          o.payment.aiValidation.destinationAccount
        )
        if (matchedBankAccount) {
          backfillPayload['payment.bankAccount'] = matchedBankAccount
        }
      }
      await orderRef.update(backfillPayload).catch(() => {})
    }
    return {
      ok: true,
      orderId,
      alreadyValidated: true,
      paymentStatus: currentPaymentStatus || o.payment.aiValidation.status,
      validation: o.payment.aiValidation,
    }
  }

  const businessId = String(o.businessId || '').trim()
  const orderTotal = Number(o.total) > 0 ? roundMoney(Number(o.total)) : 0
  const expectedAmount =
    o.payment?.method === 'mixed' && Number(o.payment?.transferAmount) > 0
      ? roundMoney(Number(o.payment.transferAmount))
      : orderTotal > 0
        ? orderTotal
        : null

  const analyzed = await analyzeChatImage({
    businessId,
    imageUrl: receiptImageUrl,
    expectedAmount,
    source: 'checkout',
    excludeOrderId: orderId,
  })

  if (!analyzed) {
    return { ok: false, orderId, reason: 'analysis_empty' }
  }

  const { classification, receiptValidation: rawValidation } = analyzed

  if (!rawValidation?.isReceipt) {
    const nonReceiptReason = classification.summary
      ? `La imagen adjunta fue identificada como "${classification.label}" (${classification.summary}) y no como comprobante de transferencia.`
      : `La imagen adjunta fue identificada como "${classification.label}" y no como comprobante de transferencia.`
    const nonReceiptValidation: PaymentAiValidation = {
      status: 'rejected',
      isReceipt: false,
      amount: null,
      bankName: null,
      destinationAccount: null,
      destinationHolder: null,
      referenceNumber: null,
      dateStr: null,
      summary: 'Observación de IA: La imagen adjunta no parece un comprobante de transferencia',
      reasons: [nonReceiptReason],
      isDuplicate: false,
      validatedByAi: true,
      validatedAtMillis: Date.now(),
      model: classification.model,
      source: 'checkout',
    }

    await orderRef.update({
      'payment.paymentStatus': 'rejected',
      'payment.aiValidation': nonReceiptValidation,
      updatedAt: FieldValue.serverTimestamp(),
    })

    return {
      ok: true,
      orderId,
      alreadyValidated: false,
      paymentStatus: 'rejected',
      classification,
      validation: nonReceiptValidation,
    }
  }

  const validation: PaymentAiValidation = { ...rawValidation }
  const resolvedBankName = validation.bankName ? normalizeBankName(validation.bankName) : ''

  const prevReceipts: PaymentReceiptItem[] = Array.isArray(o.payment?.receipts)
    ? o.payment.receipts
        .filter((r: any) => r && typeof r.imageUrl === 'string' && r.imageUrl.trim())
        .map((r: any) => ({
          imageUrl: String(r.imageUrl).trim(),
          amount: typeof r.amount === 'number' && !isNaN(r.amount) ? roundMoney(r.amount) : null,
          bankName: r.bankName || null,
          referenceNumber: r.referenceNumber || null,
          dateStr: r.dateStr || null,
          status:
            r.status === 'pre_validated' || r.status === 'rejected' || r.status === 'validating'
              ? r.status
              : 'validating',
          validatedAtMillis: Number(r.validatedAtMillis || Date.now()),
        }))
    : []

  const newEntry: PaymentReceiptItem = {
    imageUrl: receiptImageUrl,
    amount:
      typeof validation.amount === 'number' && !isNaN(validation.amount)
        ? roundMoney(validation.amount)
        : null,
    bankName: validation.bankName || null,
    referenceNumber: validation.referenceNumber || null,
    dateStr: validation.dateStr || null,
    status: validation.status,
    validatedAtMillis: validation.validatedAtMillis || Date.now(),
  }

  const existingIndex = prevReceipts.findIndex(
    (r) =>
      r.imageUrl === newEntry.imageUrl ||
      (newEntry.referenceNumber && r.referenceNumber && r.referenceNumber === newEntry.referenceNumber)
  )
  const updatedReceipts =
    existingIndex >= 0
      ? prevReceipts.map((r, idx) => (idx === existingIndex ? newEntry : r))
      : [...prevReceipts, newEntry]

  const validReceipts = updatedReceipts.filter(
    (r) => r.status !== 'rejected' && typeof r.amount === 'number' && r.amount > 0
  )
  const totalTransferred = roundMoney(
    validReceipts.reduce((sum, r) => sum + Number(r.amount || 0), 0)
  )

  let resolvedMethod: 'transfer' | 'mixed' | null = null
  let resolvedTransferAmount = 0
  let resolvedCashAmount = 0

  if (validation.status !== 'rejected' && totalTransferred > 0) {
    const bankSummaryBit = resolvedBankName ? ` · ${resolvedBankName}` : ''
    if (orderTotal > 0 && totalTransferred + 0.05 < orderTotal) {
      resolvedMethod = 'mixed'
      resolvedTransferAmount = totalTransferred
      resolvedCashAmount = roundMoney(orderTotal - totalTransferred)
      validation.summary = `Abono parcial ($${resolvedTransferAmount.toFixed(2)} transf.${bankSummaryBit} · saldo $${resolvedCashAmount.toFixed(2)} efectivo)`
    } else if (orderTotal > 0 && totalTransferred + 0.05 >= orderTotal) {
      resolvedMethod = 'transfer'
      resolvedTransferAmount = totalTransferred
      resolvedCashAmount = 0
    } else {
      resolvedMethod = o.payment?.method === 'mixed' ? 'mixed' : 'transfer'
      resolvedTransferAmount = totalTransferred
    }
  }

  const updatePayload: Record<string, any> = {
    'payment.receipts': updatedReceipts,
    'payment.paymentStatus': validation.status,
    'payment.aiValidation': validation,
    updatedAt: FieldValue.serverTimestamp(),
  }

  if (resolvedMethod) {
    updatePayload['payment.method'] = resolvedMethod
    if (resolvedMethod === 'mixed') {
      updatePayload['payment.transferAmount'] = resolvedTransferAmount
      updatePayload['payment.cashAmount'] = resolvedCashAmount
    } else {
      updatePayload['payment.transferAmount'] = resolvedTransferAmount
      updatePayload['payment.cashAmount'] = 0
    }
  }

  if (resolvedBankName && validation.status !== 'rejected') {
    const currentSelectedBank = normalizeBankName(o.payment?.selectedBank)
    if (currentSelectedBank !== resolvedBankName) {
      updatePayload['payment.selectedBank'] = resolvedBankName
    }
    const currentAccountBank = normalizeBankName(o.payment?.bankAccount?.bankName)
    if ((!o.payment?.bankAccount || currentAccountBank !== resolvedBankName) && businessId) {
      const bizSnap = await db.collection('businesses').doc(businessId).get().catch(() => null)
      const bizDataForBank = bizSnap?.exists ? bizSnap.data() || {} : null
      const matchedBankAccount = resolveMatchingBankAccount(
        bizDataForBank,
        resolvedBankName,
        validation.destinationAccount
      )
      if (matchedBankAccount) {
        updatePayload['payment.bankAccount'] = matchedBankAccount
      }
    }
  }

  await orderRef.update(updatePayload)

  return {
    ok: true,
    orderId,
    alreadyValidated: false,
    paymentStatus: validation.status,
    classification,
    validation,
  }
}

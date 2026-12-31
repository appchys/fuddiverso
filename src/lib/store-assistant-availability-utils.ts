export interface ProductAvailabilityCandidate {
  id: string
  legacyId?: string
  name: string
  isAvailable?: boolean | string
  autoHideByStock?: boolean
  isStockAvailable?: boolean
  variants?: Array<{
    id?: string
    name?: string
    isAvailable?: boolean | string
    autoHideByStock?: boolean
    isStockAvailable?: boolean
    [key: string]: any
  }>
}

export interface ProductAvailabilityActionInput {
  productId?: string
  productName?: string
  variantName?: string
  isAvailable?: boolean
}

export type ResolveProductAvailabilityResult =
  | {
      status: 'resolved'
      product: ProductAvailabilityCandidate
    }
  | {
      status: 'not_found'
      requestedLabel: string
    }
  | {
      status: 'multiple_matches'
    }
  | {
      status: 'clarify'
      choices: ProductAvailabilityCandidate[]
    }

export interface ProductAvailabilityUpdatePlan {
  shouldUpdate: boolean
  alreadyInState: boolean
  currentStateLabel: string
  switchedFromStockToManual: boolean
  updateFields?: {
    isAvailable: boolean
    autoHideByStock?: boolean
  }
}

export interface VariantAvailabilityUpdatePlan<
  TVariant extends {
    isAvailable?: boolean | string
    autoHideByStock?: boolean
    isStockAvailable?: boolean
    [key: string]: any
  },
> {
  shouldUpdate: boolean
  alreadyInState: boolean
  currentStateLabel: string
  switchedFromStockToManual: boolean
  nextVariant?: TVariant & {
    isAvailable: boolean
    autoHideByStock?: boolean
  }
}

/**
 * Normaliza texto para comparaciones y búsqueda sin tildes ni puntuación.
 */
export function normalizeAssistantSearchText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeForActionDetection(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[*_~`]/g, '')
    .toLowerCase()
    .trim()
}

function getEcuadorPartsFromDate(d: Date): {
  dateKey: string
  dayOfWeekIndex: number
  hours: number
  minutes: number
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Guayaquil',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d)

  let year = ''
  let month = ''
  let day = ''
  let weekday = ''
  let hours = 0
  let minutes = 0
  for (const p of parts) {
    if (p.type === 'year') year = p.value
    else if (p.type === 'month') month = p.value
    else if (p.type === 'day') day = p.value
    else if (p.type === 'weekday') weekday = p.value
    else if (p.type === 'hour') hours = parseInt(p.value, 10)
    else if (p.type === 'minute') minutes = parseInt(p.value, 10)
  }
  if (hours === 24) hours = 0
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  }
  return {
    dateKey: `${year}-${month}-${day}`,
    dayOfWeekIndex: weekdayMap[weekday] ?? 0,
    hours,
    minutes,
  }
}

function shiftEcuadorDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number)
  const shifted = new Date(Date.UTC(y, m - 1, d + deltaDays))
  const yy = shifted.getUTCFullYear()
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(shifted.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

function parseScheduleHHMM(raw: unknown): [number, number] | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const clean = raw.trim().split(' ')[0]
  const m = clean.match(/^(\d{1,2}):(\d{1,2})/)
  if (!m) return null
  const hh = Number(m[1])
  const mm = Number(m[2])
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null
  }
  return [hh, mm]
}

function getScheduleDayEntry(schedule: Record<string, any> | null | undefined, dayIdx: number): any {
  if (!schedule || typeof schedule !== 'object') return null
  const dayNamesEn = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
  const dayNamesEs = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado']
  const targets = new Set([dayNamesEn[dayIdx], dayNamesEs[dayIdx]])
  const key = Object.keys(schedule).find((k) => {
    const clean = k
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
    return targets.has(clean)
  })
  return key ? schedule[key] : null
}

function makeEcuadorEndOfMinute(dateKey: string, h: number, m: number): Date {
  const hh = String(h).padStart(2, '0')
  const mm = String(m).padStart(2, '0')
  return new Date(`${dateKey}T${hh}:${mm}:59.999-05:00`)
}

/**
 * Calcula cuándo debe expirar un estado manual ('open' | 'closed') en zona horaria
 * de Ecuador (America/Guayaquil, UTC-5).
 *
 * - Para `mode = 'closed'` ("Cerrar tienda por hoy"):
 *   NUNCA expira en la hora de apertura de hoy (lo que causaba que tiendas que avisaban
 *   antes de abrir se abrieran solas al llegar su hora de apertura). Cubre siempre
 *   toda la jornada restante de hoy (`23:59:59.999-05:00`, o el fin del turno nocturno
 *   si el horario cruza la medianoche).
 * - Para `mode = 'open'` ("Abrir tienda ahora"):
 *   Si hoy tiene horario abierto y aún no cierra, expira al cierre de hoy; si abre
 *   fuera de horario o en su día libre, expira al final del día de hoy (`23:59:59.999-05:00`)
 *   sin dejar la tienda abierta toda la madrugada.
 */
export function calculateManualStatusExpiryEcuador(
  schedule: Record<string, any> | null | undefined,
  now: Date = new Date(),
  mode: 'open' | 'closed' = 'closed'
): Date {
  const ecNow = getEcuadorPartsFromDate(now)
  const endOfToday = new Date(`${ecNow.dateKey}T23:59:59.999-05:00`)
  const nowMinutes = ecNow.hours * 60 + ecNow.minutes

  if (!schedule || typeof schedule !== 'object') {
    return endOfToday
  }

  // 1. Verificar si estamos en la madrugada de un turno nocturno que empezó AYER y cruza medianoche
  const yesterdayIdx = (ecNow.dayOfWeekIndex + 6) % 7
  const yesterdaySched = getScheduleDayEntry(schedule, yesterdayIdx)
  if (yesterdaySched && yesterdaySched.isOpen) {
    const yOpen = parseScheduleHHMM(yesterdaySched.open)
    const yClose = parseScheduleHHMM(yesterdaySched.close)
    if (yOpen && yClose) {
      const yOpenMin = yOpen[0] * 60 + yOpen[1]
      const yCloseMin = yClose[0] * 60 + yClose[1]
      if (yCloseMin < yOpenMin && nowMinutes <= yCloseMin) {
        return makeEcuadorEndOfMinute(ecNow.dateKey, yClose[0], yClose[1])
      }
    }
  }

  const todaySched = getScheduleDayEntry(schedule, ecNow.dayOfWeekIndex)
  if (todaySched && todaySched.isOpen) {
    const openPair = parseScheduleHHMM(todaySched.open)
    const closePair = parseScheduleHHMM(todaySched.close)
    if (openPair && closePair) {
      const openMin = openPair[0] * 60 + openPair[1]
      const closeMin = closePair[0] * 60 + closePair[1]

      // Turno nocturno que empieza hoy y termina mañana en la madrugada
      if (closeMin < openMin) {
        const tomorrowKey = shiftEcuadorDateKey(ecNow.dateKey, 1)
        return makeEcuadorEndOfMinute(tomorrowKey, closePair[0], closePair[1])
      }

      if (mode === 'open') {
        if (nowMinutes < closeMin) {
          return makeEcuadorEndOfMinute(ecNow.dateKey, closePair[0], closePair[1])
        }
        return endOfToday
      }

      // mode === 'closed' en horario diurno normal: cubrir SIEMPRE todo lo que resta del día de hoy
      return endOfToday
    }
  }

  return endOfToday
}

/**
 * Detecta si el mensaje entrante pide explícitamente cerrar la tienda por el resto del día
 * (ej. "Cerrar tienda por hoy", "Hoy no abrimos", "Ya no estamos atendiendo, cierra la tienda"),
 * sin indicar una hora futura de reapertura hoy ni un cambio de horario semanal recurrente.
 */
export function detectFullDayCloseFromText(
  incomingText: string,
  nowEcuadorMinutes: number
): boolean {
  const raw = String(incomingText || '')
  if (!raw.trim()) return false

  if (detectDelayedOpeningTimeFromText(raw, nowEcuadorMinutes)) {
    return false
  }

  const flat = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!flat) return false

  // Excluir preguntas, negaciones o cambios semanales recurrentes
  if (raw.includes('?')) return false
  if (
    /\b(?:no\s+(?:cierres|cerremos|cerrar)|todos\s+los\s+(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)|cada\s+(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)|horario\s+(?:semanal|recurrente|fijo)|cierre\s+de\s+caja|cierre\s+por\s+delivery)\b/.test(
      flat
    )
  ) {
    return false
  }

  const closePatterns: RegExp[] = [
    /\b(?:cierra|cerrar|cerremos|cierre)\s+(?:la\s+)?tienda\b/,
    /\b(?:manten|mantener|deja|dejar)\s+cerrad[ao]\s+(?:la\s+)?tienda\b/,
    /\bhoy\s+no\s+(?:vamos\s+a\s+|voy\s+a\s+)?(?:abrir|abrimos|atender|atendemos|trabajar|trabajamos|laborar)\b/,
    /\bno\s+(?:vamos\s+a\s+|voy\s+a\s+)?(?:abrir|abrimos|atender|atendemos)\s+(?:la\s+tienda\s+)?(?:por\s+)?hoy\b/,
    /\bya\s+no\s+estamos\s+atendiendo\b/,
  ]

  return closePatterns.some((re) => re.test(flat))
}

/**
 * Detecta si el mensaje de una tienda indica una apertura tardía o cierre temporal
 * hasta una hora específica de HOY (estrictamente futura respecto a `nowEcuadorMinutes`),
 * como "La tienda abre a las 14:30", "hoy abrimos a las 3 pm" o "mantén cerrada hasta las 14:30".
 *
 * Retorna `null` si pide un cambio de horario semanal recurrente, apertura inmediata
 * o una hora que ya pasó.
 */
export function detectDelayedOpeningTimeFromText(
  incomingText: string,
  nowEcuadorMinutes: number
): { hh: number; mm: number; hhmm: string } | null {
  const raw = String(incomingText || '')
  if (!raw.trim() || !Number.isFinite(nowEcuadorMinutes)) return null

  const normalized = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

  const flatForGuard = normalized.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()

  // Excluir cambios de horario semanal recurrente
  if (
    /\b(?:todos\s+los\s+(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)|cada\s+(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)|horario\s+(?:semanal|recurrente|fijo))\b/.test(
      flatForGuard
    )
  ) {
    return null
  }

  // Excluir aperturas inmediatas
  if (
    /\b(?:abre|abrimos|abrir|abro)(?:\s+la\s+tienda)?\s+(?:ahora|ya|de\s+una|en\s+este\s+momento|inmediatamente)\b/.test(
      flatForGuard
    ) ||
    /\bya\s+(?:abre|abrimos|abro|esta\s+abierta)\b/.test(flatForGuard)
  ) {
    return null
  }

  const timePattern =
    '(\\d{1,2})(?:[:hH.](\\d{2}))?(?:\\s*(a\\.?\\s*m\\.?|p\\.?\\s*m\\.?|de\\s+la\\s+tarde|de\\s+la\\s+noche|de\\s+la\\s+manana))?'

  const patterns: RegExp[] = [
    new RegExp(
      `\\b(?:volvemos\\s+a\\s+abrir|empezamos\\s+a\\s+atender|abre|abrimos|abro|abrir|abrire|abriremos|reabrimos|reabre|atendemos)\\b[^\\n]{0,25}?\\b(?:a\\s+las?|desde\\s+las?)\\s+${timePattern}(?=\\b|\\s|$|[,;!?])`,
      'i'
    ),
    new RegExp(
      `\\b(?:mantener\\s+cerrad[ao]|manten\\s+cerrad[ao]|cerrad[ao]|cierra)\\b[^\\n]{0,25}?\\bhasta\\s+las?\\s+${timePattern}(?=\\b|\\s|$|[,;!?])`,
      'i'
    ),
  ]

  const lines = normalized.split(/\r?\n/)
  for (const line of lines) {
    const trimmedLine = line.trim()
    if (!trimmedLine) continue
    for (const re of patterns) {
      const m = trimmedLine.match(re)
      if (!m) continue

      let hh = Number(m[1])
      const mm = m[2] !== undefined ? Number(m[2]) : 0
      const rawMeridiem = (m[3] || '').replace(/\s+/g, ' ').trim()

      if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
        continue
      }

      const isPm =
        rawMeridiem === 'pm' ||
        rawMeridiem === 'p.m.' ||
        rawMeridiem === 'p.m' ||
        rawMeridiem === 'p. m.' ||
        rawMeridiem === 'de la tarde' ||
        rawMeridiem === 'de la noche'
      const isAm =
        rawMeridiem === 'am' ||
        rawMeridiem === 'a.m.' ||
        rawMeridiem === 'a.m' ||
        rawMeridiem === 'a. m.' ||
        rawMeridiem === 'de la manana'

      if (isPm && hh >= 1 && hh <= 11) {
        hh += 12
      } else if (isAm && hh === 12) {
        hh = 0
      } else if (!isPm && !isAm && hh >= 1 && hh <= 11) {
        const asAm = hh * 60 + mm
        const asPm = (hh + 12) * 60 + mm
        if (asAm <= nowEcuadorMinutes && asPm > nowEcuadorMinutes) {
          hh += 12
        }
      }

      if (hh < 0 || hh > 23) continue

      const candidateMinutes = hh * 60 + mm
      if (candidateMinutes > nowEcuadorMinutes) {
        return {
          hh,
          mm,
          hhmm: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
        }
      }
    }
  }

  return null
}

/**
 * Detecta si la respuesta del asistente afirma haber ejecutado un cambio real
 * en el sistema (cerrar/abrir tienda, ocultar/mostrar productos, actualizar pedidos, etc.).
 *
 * Opera sobre texto normalizado sin tildes para evitar el fallo clásico de `\b`
 * en expresiones regulares JavaScript con vocales acentuadas (ej. `oculté\b`).
 */
export function replyClaimsStoreActionExecuted(
  replyText: string,
  options?: { hasMemoryOps?: boolean }
): boolean {
  const text = String(replyText || '').trim()
  if (!text) return false

  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean)

  const negationRe =
    /\b(?:no\s+(?:pude|se\s+pudo|logre|alcance|tengo\s+permiso|ejecute|cerre|abri|actualice|registre|cree|cambie|cancele|oculte|mostre|marque|ajuste|asigne|active|desactive|habilite|deshabilite|restaure|modifique|elimine|pause|reactive|hice\s+ningun\s+cambio)|sin\s+(?:cerrar|abrir|modificar|cambiar|registrar|actualizar|ocultar|mostrar|activar|desactivar)|todavia\s+no|aun\s+no)\b/

  const conditionalRe =
    /\b(?:si\s+(?:quieres|deseas|prefieres|me\s+confirmas|necesitas)|cuando\s+(?:quieras|desees)|para\s+(?:poder\s+)?(?:cerrar|abrir|actualizar|registrar|cambiar|ocultar|mostrar)|voy\s+a\s+necesitar|antes\s+de\s+(?:cerrar|abrir|crear|registrar|cambiar|ocultar|mostrar)|te\s+gustaria\s+que|quieres\s+que|avisame\s+si\s+quieres)\b/

  const alreadyStateRe = /\bya\s+(?:estaba|figuraba|se\s+encontraba)\b/

  const memoryMentionRe = /\b(?:recuerdo|recuerdos|memoria)\b/

  const claimPatterns: RegExp[] = [
    /\b(?:ya\s+)?procedi\s+a\s+(?:cerrar|abrir|actualizar|registrar|crear|cambiar|cancelar|marcar|ajustar|asignar|ocultar|mostrar|activar|desactivar|habilitar|deshabilitar|restaurar|pausar|reactivar|eliminar)\b/,
    /\b(?:he|ya\s+he|ya)\s+(?:cerrado|abierto|actualizado|registrado|creado|cambiado|cancelado|marcado|ajustado|asignado|ocultado|mostrado|activado|desactivado|habilitado|deshabilitado|restaurado|modificado|eliminado|pausado|reactivado)\b/,
    /\b(?:ya\s+|listo[,!.\s]+(?:[a-z0-9\s]{0,24}[,!.\s]+)?(?:ya\s+)?|acabo\s+de\s+)(?:(?:lo|la|los|las|te\s+lo|te\s+la|te\s+los|te\s+las)\s+)?(?:cerre|abri|actualice|registre|cree|cambie|cancele|marque|ajuste|asigne|oculte|mostre|active|desactive|habilite|deshabilite|restaure|modifique|elimine|pause|reactive|deje)\b/,
    /^(?:(?:listo|perfecto|entendido|hecho|genial)[,!.\s]+(?:[a-z0-9\s]{0,24}[,!.\s]+)?)?(?:ya\s+)?(?:(?:lo|la|los|las)\s+)?(?:cerre|abri|actualice|registre|cambie|cancele|marque|ajuste|asigne|oculte|mostre|active|desactive|habilite|deshabilite|restaure|modifique|elimine|pause|reactive|deje)\b/,
    /\bacabo\s+de\s+(?:cerrar|abrir|actualizar|registrar|crear|cambiar|cancelar|marcar|ajustar|asignar|ocultar|mostrar|activar|desactivar|habilitar|deshabilitar|restaurar|modificar|eliminar|pausar|reactivar|dejar)\b/,
    /\bse\s+(?:oculto|cerro|abrio|actualizo|registro|creo|cambio|cancelo|marco|ajusto|asigno|mostro|activo|desactivo|habilito|deshabilito|restauro|modifico|elimino|pauso|reactivo)\b/,
    /\b(?:ya\s+)?(?:quedo|queda|permanecera)\s+(?:cerrad[oa]|abiert[oa]|actualizad[oa]|registrad[oa]|cread[oa]|cambiad[oa]|cancelad[oa]|marcad[oa]|ajustad[oa]|asignad[oa]|ocult[oa]|ocultado|visible|disponible|agotad[oa]|activad[oa]|desactivad[oa]|habilitad[oa]|deshabilitad[oa]|restaurad[oa]|modificad[oa]|eliminad[oa]|pausad[oa]|reactivad[oa]|list[oa]\s+el\s+cambio)\b/,
    /\btienda\s+(?:ya\s+)?(?:quedo\s+|queda\s+|permanecera\s+|esta\s+)?(?:cerrada|abierta)\s+(?:por\s+hoy|manualmente|por\s+el\s+dia|de\s+inmediato|temporalmente|hasta|debido\s+a|por\s+motivo)\b/,
    /\b(?:deje|dejamos|cerramos|abrimos)\s+(?:la\s+)?tienda\s+(?:cerrada|abierta)\b/,
    /\b(?:restaure|se\s+restauro)\s+(?:la\s+tienda\s+a\s+|el\s+)?horario\s+automatico\b/,
    /\b(?:ya\s+|he\s+)?(?:guarde|guardado)\s+(?:la\s+regla|el\s+cambio|el\s+horario|el\s+producto|el\s+pedido)\b/,
    /\bregla\s+guardada\b/,
  ]

  const generalSaveRe = /\b(?:he|ya)\s+guardado\b|\bya\s+guarde\b/

  return sentences.some((sentence) => {
    if (sentence.startsWith('¿') || sentence.endsWith('?')) return false
    const norm = normalizeForActionDetection(sentence)
    if (!norm) return false
    if (negationRe.test(norm)) return false
    if (conditionalRe.test(norm)) return false
    if (alreadyStateRe.test(norm)) return false

    if (claimPatterns.some((re) => re.test(norm))) {
      return true
    }

    if (generalSaveRe.test(norm)) {
      if (options?.hasMemoryOps && memoryMentionRe.test(norm)) {
        return false
      }
      return true
    }

    return false
  })
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Resuelve qué producto del catálogo corresponde a UNA acción `set_product_availability`,
 * preservando la identidad de cada acción en lotes multi-producto y evitando confundir
 * nombres con prefijo común (ej. "Salsa de queso" vs "Salsa de queso Spezia").
 */
export function resolveProductAvailabilityTarget(params: {
  products: ProductAvailabilityCandidate[]
  action: ProductAvailabilityActionInput
  allBatchActions?: ProductAvailabilityActionInput[]
  currentBatchIndex?: number
  incomingText: string
  previousAssistantText?: string
}): ResolveProductAvailabilityResult {
  const {
    products,
    action,
    allBatchActions = [],
    currentBatchIndex,
    incomingText,
    previousAssistantText = '',
  } = params

  const productId = String(action.productId || '').trim()
  const actionNameNorm = normalizeAssistantSearchText(String(action.productName || ''))
  const requestedText = normalizeAssistantSearchText(incomingText)

  // Paso A: Resolución inicial para ESTA acción
  let selected = products.find((p) => p.id === productId)
  if (!selected) {
    const matches = products.filter((p) => {
      const legacyMatch = Boolean(productId && p.legacyId && p.legacyId.trim() === productId)
      const exactNameMatch =
        actionNameNorm.length > 0 && normalizeAssistantSearchText(p.name) === actionNameNorm
      return legacyMatch || exactNameMatch
    })
    if (matches.length !== 1) {
      return matches.length > 1
        ? { status: 'multiple_matches' }
        : {
            status: 'not_found',
            requestedLabel: action.productName ? `"${action.productName}"` : productId,
          }
    }
    selected = matches[0]
  }

  // Paso B: Upgrade por prefijo seguro sin sobrescribir objetivos de otras acciones del lote
  const selectedNorm = normalizeAssistantSearchText(selected.name)
  const otherBatchTargetIds = new Set<string>()
  const otherBatchTargetNames = new Set<string>()

  allBatchActions.forEach((otherAction, idx) => {
    if (currentBatchIndex !== undefined && idx === currentBatchIndex) return
    if (currentBatchIndex === undefined && otherAction === action) return
    const otherId = String(otherAction.productId || '').trim()
    const otherNameNorm = normalizeAssistantSearchText(String(otherAction.productName || ''))
    if (otherId) otherBatchTargetIds.add(otherId)
    if (otherNameNorm) otherBatchTargetNames.add(otherNameNorm)
  })

  if (selectedNorm && requestedText) {
    const moreSpecificMatches = products.filter((other) => {
      if (other.id === selected!.id) return false
      const otherNorm = normalizeAssistantSearchText(other.name)
      if (!otherNorm || !otherNorm.startsWith(`${selectedNorm} `)) return false
      if (!requestedText.includes(otherNorm)) return false
      if (otherBatchTargetIds.has(other.id) || otherBatchTargetNames.has(otherNorm)) return false
      const remainder = requestedText
        .replace(new RegExp(escapeRegExp(otherNorm), 'g'), ' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (remainder.includes(selectedNorm)) return false
      return true
    })

    if (moreSpecificMatches.length === 1) {
      selected = moreSpecificMatches[0]
    }
  }

  // Paso C: Aclaración por ambigüedad de prefijo
  const finalNorm = normalizeAssistantSearchText(selected.name)
  const relatedProducts = products.filter((p) => {
    const nameNorm = normalizeAssistantSearchText(p.name)
    return nameNorm === finalNorm || nameNorm.startsWith(`${finalNorm} `)
  })
  const hasUnmentionedSimilar = relatedProducts.some((p) => {
    const nameNorm = normalizeAssistantSearchText(p.name)
    return nameNorm !== finalNorm && !requestedText.includes(nameNorm)
  })
  const isAnsweringClarification = normalizeAssistantSearchText(previousAssistantText).includes(
    'encontre varios productos con nombres similares'
  )

  if (
    relatedProducts.length > 1 &&
    hasUnmentionedSimilar &&
    !isAnsweringClarification &&
    !String(action.variantName || '').trim()
  ) {
    return {
      status: 'clarify',
      choices: relatedProducts.slice(0, 6),
    }
  }

  return {
    status: 'resolved',
    product: selected,
  }
}

/**
 * Calcula el update exacto en Firestore para un producto.
 * Al ocultar un producto que está considerando stock (`autoHideByStock: true`),
 * siempre aplica "Ocultar (Manual)" (`{ isAvailable: false, autoHideByStock: false }`).
 */
export function computeProductAvailabilityUpdate(
  product: Pick<ProductAvailabilityCandidate, 'isAvailable' | 'autoHideByStock' | 'isStockAvailable'>,
  targetIsAvailable: boolean
): ProductAvailabilityUpdatePlan {
  const isManuallyUnavailable =
    product.isAvailable === false || product.isAvailable === 'false'
  const isAutoHide = Boolean(product.autoHideByStock)
  const isHiddenByStock = isAutoHide && product.isStockAvailable === false

  if (targetIsAvailable === false) {
    if (isManuallyUnavailable && !isAutoHide) {
      return {
        shouldUpdate: false,
        alreadyInState: true,
        currentStateLabel: 'oculto/no disponible',
        switchedFromStockToManual: false,
      }
    }
    return {
      shouldUpdate: true,
      alreadyInState: false,
      currentStateLabel: isHiddenByStock
        ? 'oculto por stock'
        : isManuallyUnavailable
          ? 'oculto con control por stock activo'
          : 'visible/disponible',
      switchedFromStockToManual: isAutoHide,
      updateFields: {
        isAvailable: false,
        autoHideByStock: false,
      },
    }
  }

  if (!isManuallyUnavailable && !isHiddenByStock) {
    return {
      shouldUpdate: false,
      alreadyInState: true,
      currentStateLabel: 'visible/disponible',
      switchedFromStockToManual: false,
    }
  }

  if (isHiddenByStock) {
    return {
      shouldUpdate: true,
      alreadyInState: false,
      currentStateLabel: 'oculto por stock',
      switchedFromStockToManual: true,
      updateFields: {
        isAvailable: true,
        autoHideByStock: false,
      },
    }
  }

  return {
    shouldUpdate: true,
    alreadyInState: false,
    currentStateLabel: 'oculto/no disponible',
    switchedFromStockToManual: false,
    updateFields: {
      isAvailable: true,
    },
  }
}

/**
 * Calcula el update exacto para una variante.
 * Al ocultar una variante que considera stock (propio o heredado del producto),
 * siempre aplica "Ocultar (Manual)" (`{ ...variant, isAvailable: false, autoHideByStock: false }`).
 */
export function computeVariantAvailabilityUpdate<
  TVariant extends {
    isAvailable?: boolean | string
    autoHideByStock?: boolean
    isStockAvailable?: boolean
    [key: string]: any
  },
>(
  productAutoHideByStock: boolean,
  variant: TVariant,
  targetIsAvailable: boolean
): VariantAvailabilityUpdatePlan<TVariant> {
  const isVarManuallyUnavailable =
    variant.isAvailable === false || variant.isAvailable === 'false'
  const isVarAutoHide =
    variant.autoHideByStock !== undefined
      ? Boolean(variant.autoHideByStock)
      : Boolean(productAutoHideByStock)
  const isVarHiddenByStock = isVarAutoHide && variant.isStockAvailable === false

  if (targetIsAvailable === false) {
    if (isVarManuallyUnavailable && !isVarAutoHide) {
      return {
        shouldUpdate: false,
        alreadyInState: true,
        currentStateLabel: 'oculto/no disponible',
        switchedFromStockToManual: false,
      }
    }
    return {
      shouldUpdate: true,
      alreadyInState: false,
      currentStateLabel: isVarHiddenByStock
        ? 'oculto por stock'
        : isVarManuallyUnavailable
          ? 'oculto con control por stock activo'
          : 'visible/disponible',
      switchedFromStockToManual: isVarAutoHide,
      nextVariant: {
        ...variant,
        isAvailable: false,
        autoHideByStock: false,
      },
    }
  }

  if (!isVarManuallyUnavailable && !isVarHiddenByStock) {
    return {
      shouldUpdate: false,
      alreadyInState: true,
      currentStateLabel: 'visible/disponible',
      switchedFromStockToManual: false,
    }
  }

  if (isVarHiddenByStock) {
    return {
      shouldUpdate: true,
      alreadyInState: false,
      currentStateLabel: 'oculto por stock',
      switchedFromStockToManual: true,
      nextVariant: {
        ...variant,
        isAvailable: true,
        autoHideByStock: false,
      },
    }
  }

  return {
    shouldUpdate: true,
    alreadyInState: false,
    currentStateLabel: 'oculto/no disponible',
    switchedFromStockToManual: false,
    nextVariant: {
      ...variant,
      isAvailable: true,
    },
  }
}

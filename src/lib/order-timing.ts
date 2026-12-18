/**
 * Contrato unificado de fecha y hora para órdenes en todo el ecosistema Fuddi.
 *
 * Estándar canónico en Firestore (`orders.timing`):
 * - `type`: 'immediate' | 'scheduled'
 * - `scheduledDate`: SIEMPRE Timestamp nativo de Firestore (nunca string ni objeto plano)
 * - `scheduledTime`: SIEMPRE string 24h "HH:mm" en hora de Ecuador (UTC-5)
 *
 * Este módulo es agnóstico del SDK (funciona tanto con Firebase Client SDK como con
 * Firebase Admin SDK) para que Web, Checkout, Dashboard, Chat y Agentes IA hablen
 * exactamente el mismo idioma.
 */

export const ECUADOR_OFFSET_HOURS = -5
export const ECUADOR_OFFSET_SUFFIX = '-05:00'

export interface NormalizedTimingDates {
  type: 'immediate' | 'scheduled'
  scheduledDate: Date
  scheduledTime: string
  estimatedMinutes?: number
}

/**
 * Normaliza cualquier representación de hora ("2:15 pm", "14:15", "9:5", "12:00 a. m.")
 * al formato canónico 24h "HH:mm". Devuelve '' si no se puede interpretar.
 */
export function normalizeOrderTime24h(raw?: string | null): string {
  const str = String(raw || '').trim().toLowerCase()
  if (!str) return ''
  const match = str.match(/^(\d{1,2}):(\d{1,2})(?::\d{1,2})?(?:\s*(a\.?\s*m\.?|p\.?\s*m\.?))?$/)
  if (!match) return ''
  let hours = Number(match[1])
  const minutes = Number(match[2])
  const meridiem = match[3] ? match[3].replace(/[\s.]/g, '') : ''

  if (Number.isNaN(hours) || Number.isNaN(minutes) || minutes < 0 || minutes > 59) return ''

  if (meridiem) {
    if (hours < 1 || hours > 12) return ''
    if (meridiem === 'pm' && hours < 12) hours += 12
    if (meridiem === 'am' && hours === 12) hours = 0
  } else {
    if (hours < 0 || hours > 23) return ''
  }

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

/**
 * Formatea un `Date` a fecha "YYYY-MM-DD" en hora de Ecuador (UTC-5).
 */
export function formatEcuadorDateKey(date: Date = new Date()): string {
  const ecuadorMs = date.getTime() + ECUADOR_OFFSET_HOURS * 60 * 60 * 1000
  const shifted = new Date(ecuadorMs)
  const y = shifted.getUTCFullYear()
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const d = String(shifted.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * Formatea un `Date` a hora 24h "HH:mm" en hora de Ecuador (UTC-5).
 */
export function formatEcuadorTime24h(date: Date = new Date()): string {
  const ecuadorMs = date.getTime() + ECUADOR_OFFSET_HOURS * 60 * 60 * 1000
  const shifted = new Date(ecuadorMs)
  const hh = String(shifted.getUTCHours()).padStart(2, '0')
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

/**
 * Convierte cualquier valor de fecha (Date, Timestamp client/admin, mapa `{ seconds, nanoseconds }`,
 * string "YYYY-MM-DD", string ISO, número epoch ms) a un `Date` válido en UTC.
 * Para strings "YYYY-MM-DD" sin hora, combina con `fallbackTime` interpretado en Ecuador (UTC-5).
 */
export function parseAnyOrderDate(rawVal: unknown, fallbackTime?: string | null): Date | null {
  if (rawVal === null || rawVal === undefined) return null

  if (rawVal instanceof Date) {
    return Number.isNaN(rawVal.getTime()) ? null : rawVal
  }

  if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
    const d = new Date(rawVal)
    return Number.isNaN(d.getTime()) ? null : d
  }

  if (typeof rawVal === 'object') {
    const obj = rawVal as Record<string, any>
    if (typeof obj.toDate === 'function') {
      const d = obj.toDate()
      if (d instanceof Date && !Number.isNaN(d.getTime())) return d
    }
    if (typeof obj.seconds === 'number') {
      const nanos = typeof obj.nanoseconds === 'number' ? obj.nanoseconds : 0
      const d = new Date(obj.seconds * 1000 + Math.floor(nanos / 1_000_000))
      return Number.isNaN(d.getTime()) ? null : d
    }
    if (typeof obj._seconds === 'number') {
      const nanos = typeof obj._nanoseconds === 'number' ? obj._nanoseconds : 0
      const d = new Date(obj._seconds * 1000 + Math.floor(nanos / 1_000_000))
      return Number.isNaN(d.getTime()) ? null : d
    }
    return null
  }

  if (typeof rawVal === 'string') {
    const trimmed = rawVal.trim()
    if (!trimmed) return null

    // Fecha sola "YYYY-MM-DD": interpretar SIEMPRE en hora de Ecuador (UTC-5)
    const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (dateOnlyMatch) {
      const [, y, m, d] = dateOnlyMatch
      const hhmm = normalizeOrderTime24h(fallbackTime) || '00:00'
      const parsed = new Date(`${y}-${m}-${d}T${hhmm}:00${ECUADOR_OFFSET_SUFFIX}`)
      return Number.isNaN(parsed.getTime()) ? null : parsed
    }

    // Fecha + hora sin zona explícita "YYYY-MM-DD HH:mm" o "YYYY-MM-DDTHH:mm"
    const dateTimeNoTzMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/)
    if (dateTimeNoTzMatch) {
      const [, y, m, d, h, min, sec] = dateTimeNoTzMatch
      const hh = String(Number(h)).padStart(2, '0')
      const ss = sec ? String(Number(sec)).padStart(2, '0') : '00'
      const parsed = new Date(`${y}-${m}-${d}T${hh}:${min}:${ss}${ECUADOR_OFFSET_SUFFIX}`)
      return Number.isNaN(parsed.getTime()) ? null : parsed
    }

    const parsed = new Date(trimmed)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }

  return null
}

/**
 * Construye el objeto `timing` canónico (con `scheduledDate` como `Date` listo para convertir
 * a `Timestamp.fromDate(...)` del SDK correspondiente).
 */
export function buildCanonicalOrderTimingDates(params: {
  type?: string | null
  scheduledDate?: unknown
  scheduledTime?: string | null
  estimatedMinutes?: number
  now?: Date
}): NormalizedTimingDates {
  const now = params.now instanceof Date && !Number.isNaN(params.now.getTime()) ? params.now : new Date()
  const isScheduled = String(params.type || '').trim().toLowerCase() === 'scheduled'

  if (isScheduled) {
    const normalizedTime = normalizeOrderTime24h(params.scheduledTime)
    const parsedDate = parseAnyOrderDate(params.scheduledDate, normalizedTime || '00:00') || now
    const finalTime = normalizedTime || formatEcuadorTime24h(parsedDate)
    return {
      type: 'scheduled',
      scheduledDate: parsedDate,
      scheduledTime: finalTime,
    }
  }

  const estMin =
    typeof params.estimatedMinutes === 'number' && Number.isFinite(params.estimatedMinutes) && params.estimatedMinutes > 0
      ? Math.round(params.estimatedMinutes)
      : 30
  const existingTime = normalizeOrderTime24h(params.scheduledTime)
  const existingDate = parseAnyOrderDate(params.scheduledDate, existingTime)
  const etaDate = new Date(now.getTime() + estMin * 60 * 1000)

  return {
    type: 'immediate',
    scheduledDate: existingDate || now,
    scheduledTime: existingTime || formatEcuadorTime24h(etaDate),
    ...(typeof params.estimatedMinutes === 'number' && Number.isFinite(params.estimatedMinutes)
      ? { estimatedMinutes: estMin }
      : {}),
  }
}

import type { Business, CoverageZone, Delivery, DeliveryAvailabilityMode, SpecialDaySchedule } from '@/types'
import { calculateManualStatusExpiryEcuador } from '@/lib/store-assistant-availability-utils'

const SPECIAL_DAY_DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Filtra y devuelve únicamente los registros de días especiales válidos y vigentes
 * (fecha >= `todayDateKey` en Ecuador), descartando fechas ya pasadas.
 */
export function pruneExpiredSpecialDays(
  specialDays: Record<string, SpecialDaySchedule> | null | undefined,
  todayDateKey: string = getTodayDateString(new Date())
): Record<string, SpecialDaySchedule> {
  if (!specialDays || typeof specialDays !== 'object') return {}
  const out: Record<string, SpecialDaySchedule> = {}
  for (const [dateKey, entry] of Object.entries(specialDays)) {
    if (!SPECIAL_DAY_DATE_KEY_RE.test(dateKey)) continue
    if (dateKey < todayDateKey) continue
    if (!entry || typeof entry !== 'object' || typeof entry.isOpen !== 'boolean') continue
    const clean: SpecialDaySchedule = { isOpen: entry.isOpen }
    if (entry.isOpen) {
      if (typeof entry.open === 'string' && entry.open.trim()) clean.open = normalizeTime(entry.open)
      if (typeof entry.close === 'string' && entry.close.trim()) clean.close = normalizeTime(entry.close)
    }
    if (typeof entry.reason === 'string' && entry.reason.trim()) {
      clean.reason = entry.reason.trim().slice(0, 240)
    }
    out[dateKey] = clean
  }
  return out
}

/**
 * Busca el día especial activo para una fecha específica `YYYY-MM-DD`.
 */
export function getSpecialDayForDate(
  business: Pick<Business, 'specialDays'> | null | undefined,
  dateStr: string
): SpecialDaySchedule | null {
  if (!business?.specialDays || typeof business.specialDays !== 'object') return null
  if (!SPECIAL_DAY_DATE_KEY_RE.test(dateStr)) return null
  const entry = business.specialDays[dateStr]
  if (!entry || typeof entry !== 'object' || typeof entry.isOpen !== 'boolean') return null
  return entry
}

function getFallbackHoursFromWeeklySchedule(
  schedule: Business['schedule'] | undefined,
  dayOfWeekIndex: number
): { open: string; close: string } {
  const sameDay = schedule ? getScheduleEntryForDay(schedule, dayOfWeekIndex) : null
  if (sameDay?.open && sameDay?.close) {
    return { open: normalizeTime(sameDay.open), close: normalizeTime(sameDay.close) }
  }
  if (schedule && typeof schedule === 'object') {
    for (const entry of Object.values(schedule)) {
      if (entry && entry.isOpen && entry.open && entry.close) {
        return { open: normalizeTime(entry.open), close: normalizeTime(entry.close) }
      }
    }
    for (const entry of Object.values(schedule)) {
      if (entry && entry.open && entry.close) {
        return { open: normalizeTime(entry.open), close: normalizeTime(entry.close) }
      }
    }
  }
  return { open: '09:00', close: '18:00' }
}

/**
 * Resuelve el horario efectivo de una tienda para una fecha concreta `YYYY-MM-DD`:
 * 1. Si existe un registro específico en `business.specialDays[dateStr]`, tiene prioridad absoluta.
 * 2. Si no existe, usa el horario semanal habitual (`business.schedule`).
 */
export function getEffectiveScheduleForDate(
  business: Pick<Business, 'schedule' | 'specialDays'> | null | undefined,
  dateStr: string
): {
  isOpen: boolean
  open: string
  close: string
  isSpecialDay: boolean
  reason?: string
} | null {
  if (!business || !SPECIAL_DAY_DATE_KEY_RE.test(dateStr)) return null
  const dayOfWeekIndex = new Date(`${dateStr}T12:00:00-05:00`).getUTCDay()
  const special = getSpecialDayForDate(business, dateStr)
  if (special) {
    if (!special.isOpen) {
      return {
        isOpen: false,
        open: '',
        close: '',
        isSpecialDay: true,
        ...(special.reason ? { reason: special.reason } : {}),
      }
    }
    const fallback = getFallbackHoursFromWeeklySchedule(business.schedule, dayOfWeekIndex)
    return {
      isOpen: true,
      open: special.open && special.open.trim() ? normalizeTime(special.open) : fallback.open,
      close: special.close && special.close.trim() ? normalizeTime(special.close) : fallback.close,
      isSpecialDay: true,
      ...(special.reason ? { reason: special.reason } : {}),
    }
  }

  const weekly = getScheduleEntryForDay(business.schedule, dayOfWeekIndex)
  if (!weekly) return null
  return {
    isOpen: Boolean(weekly.isOpen),
    open: weekly.open ? normalizeTime(weekly.open) : '',
    close: weekly.close ? normalizeTime(weekly.close) : '',
    isSpecialDay: false,
  }
}

/**
 * Convierte de forma segura cualquier representación de `manualStatusExpiry`
 * (Date, Firestore Timestamp, `{ seconds }`, ISO string o milisegundos) a `Date | null`.
 */
export function parseManualStatusExpiryDate(rawExpiry: unknown): Date | null {
  if (!rawExpiry) return null
  if (rawExpiry instanceof Date) {
    return Number.isNaN(rawExpiry.getTime()) ? null : rawExpiry
  }
  const anyExp = rawExpiry as any
  if (typeof anyExp?.toDate === 'function') {
    const d = anyExp.toDate()
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null
  }
  if (typeof anyExp?.toMillis === 'function') {
    const d = new Date(anyExp.toMillis())
    return Number.isNaN(d.getTime()) ? null : d
  }
  const secs = typeof anyExp?.seconds === 'number' ? anyExp.seconds : anyExp?._seconds
  if (typeof secs === 'number') {
    const d = new Date(secs * 1000)
    return Number.isNaN(d.getTime()) ? null : d
  }
  if (typeof rawExpiry === 'string' || typeof rawExpiry === 'number') {
    const d = new Date(rawExpiry)
    return Number.isNaN(d.getTime()) ? null : d
  }
  return null
}

/**
 * Indica si un override manual (`'open'` o `'closed'`) sigue vigente en `now`.
 * Si `expectedStatus` se omite, verifica cualquiera de los dos estados.
 */
export function isManualStoreStatusActive(
  business: Pick<Business, 'manualStoreStatus' | 'manualStatusExpiry'> | null | undefined,
  expectedStatus?: 'open' | 'closed',
  now: Date = new Date()
): boolean {
  if (!business || !business.manualStoreStatus) return false
  if (expectedStatus && business.manualStoreStatus !== expectedStatus) return false
  if (business.manualStoreStatus !== 'open' && business.manualStoreStatus !== 'closed') return false
  if (!business.manualStatusExpiry) return true
  const expiryDate = parseManualStatusExpiryDate(business.manualStatusExpiry)
  if (!expiryDate) return true
  return now < expiryDate
}

/**
 * Si la tienda tiene un cierre manual VIGENTE, retorna la fecha en que expira
 * (o `Infinity` representada como fecha lejana si no tiene expiración). Si no está
 * cerrada manualmente o ya expiró, retorna `null`.
 */
export function getActiveManualCloseExpiry(
  business: Pick<Business, 'manualStoreStatus' | 'manualStatusExpiry'> | null | undefined,
  now: Date = new Date()
): Date | null {
  if (!isManualStoreStatusActive(business, 'closed', now)) return null
  return (
    parseManualStatusExpiryDate(business?.manualStatusExpiry) ??
    new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000)
  )
}

/**
 * Determina si la tienda está cerrada manualmente por TODO lo que resta del día de hoy
 * (es decir, no reabre más tarde hoy dentro de su horario).
 */
export function isStoreManuallyClosedForRestOfToday(
  business: Business | null | undefined,
  now: Date = new Date()
): boolean {
  if (!business) return false
  const todayStr = getTodayDateString(now)

  // Si hoy está registrada como día especial CERRADO (y no hay apertura manual vigente por horas)
  const todaySpecial = getSpecialDayForDate(business, todayStr)
  if (todaySpecial && !todaySpecial.isOpen && !isManualStoreStatusActive(business, 'open', now)) {
    return true
  }

  const activeCloseExpiry = getActiveManualCloseExpiry(business, now)
  if (!activeCloseExpiry) return false

  const expiryDateStr = getTodayDateString(activeCloseExpiry)
  if (expiryDateStr > todayStr) return true

  const todaySched = getEffectiveScheduleForDate(business, todayStr)
  if (!todaySched || !todaySched.isOpen || !todaySched.open || !todaySched.close) {
    return true
  }

  const [openH, openM] = normalizeTime(todaySched.open).split(':').map(Number)
  const [closeH, closeM] = normalizeTime(todaySched.close).split(':').map(Number)
  if ([openH, openM, closeH, closeM].some((n) => Number.isNaN(n))) {
    return true
  }
  const openMin = openH * 60 + openM
  const closeMin = closeH * 60 + closeM
  const expEc = getEcuadorDate(activeCloseExpiry)
  const expMin = expEc.hours * 60 + expEc.minutes

  if (closeMin < openMin) {
    // Turno nocturno que cruza medianoche: si expira hoy mismo antes de la medianoche y >= openMin, sí reabre hoy
    return !(expMin >= openMin)
  }
  return expMin >= closeMin
}

/**
 * Calcula cuándo debería expirar el control manual ('open' | 'closed') en zona horaria
 * de Ecuador (America/Guayaquil, UTC-5).
 */
export function calculateManualStatusExpiry(
  business: Business,
  targetMode?: 'open' | 'closed',
  now: Date = new Date()
): Date | null {
  const resolvedMode: 'open' | 'closed' =
    targetMode ?? (business?.manualStoreStatus === 'open' ? 'open' : 'closed')
  return calculateManualStatusExpiryEcuador(business?.schedule, now, resolvedMode)
}

/**
 * Obtiene la fecha y hora actual en zona horaria local de Ecuador (America/Guayaquil)
 * garantizando que tanto en el servidor (SSR en UTC) como en el cliente se calculen
 * exactamente el mismo día, hora y minutos, evitando desajustes de hidratación (hydration mismatch).
 */
export function getEcuadorDate(d: Date = new Date()): { dayOfWeekIndex: number; hours: number; minutes: number } {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Guayaquil',
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
      hour12: false
    }).formatToParts(d)

    let weekday = ''
    let h = 0
    let m = 0
    for (const p of parts) {
      if (p.type === 'weekday') weekday = p.value
      else if (p.type === 'hour') h = parseInt(p.value, 10)
      else if (p.type === 'minute') m = parseInt(p.value, 10)
    }

    const weekdayMap: Record<string, number> = {
      Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6
    }
    const dayOfWeekIndex = weekdayMap[weekday] ?? d.getDay()
    return { dayOfWeekIndex, hours: h, minutes: m }
  } catch {
    return { dayOfWeekIndex: d.getDay(), hours: d.getHours(), minutes: d.getMinutes() }
  }
}

/**
 * Obtiene la fecha de hoy formateada como YYYY-MM-DD en zona horaria local (Ecuador)
 */
export function getTodayDateString(d: Date = new Date()): string {
    try {
        const formatter = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'America/Guayaquil',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        })
        return formatter.format(d)
    } catch {
        const y = d.getFullYear()
        const m = String(d.getMonth() + 1).padStart(2, '0')
        const day = String(d.getDate()).padStart(2, '0')
        return `${y}-${m}-${day}`
    }
}

/**
 * Calcula el timestamp (en milisegundos) de la hora de cierre más reciente que ya ocurrió
 * según el horario configurado de la tienda (zona horaria America/Guayaquil, UTC-5).
 * Sirve para cerrar automáticamente checkouts y mensajes de WhatsApp al finalizar cada jornada.
 */
export function getLastStoreCloseMillis(business: Business | null | undefined, now: Date = new Date()): number | null {
    if (!business?.schedule) return null

    const dayNamesEn = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
    const dayNamesEs = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
    const scheduleKeys = Object.keys(business.schedule)
    if (scheduleKeys.length === 0) return null

    const nowMillis = now.getTime()
    let latestCloseMillis: number | null = null

    // Revisar hoy y los últimos 7 días en hora de Ecuador (UTC-5)
    for (let offsetDays = 0; offsetDays <= 7; offsetDays++) {
        const probeDate = new Date(nowMillis - offsetDays * 24 * 60 * 60 * 1000)
        const { dayOfWeekIndex } = getEcuadorDate(probeDate)
        const dayEn = dayNamesEn[dayOfWeekIndex]
        const dayEs = dayNamesEs[dayOfWeekIndex]

        const dayKey = scheduleKeys.find(k => {
            const lower = k.toLowerCase()
            return lower === dayEn || lower === dayEs
        })
        const daySchedule = dayKey ? business.schedule[dayKey] : null
        if (!daySchedule || !daySchedule.isOpen || !daySchedule.open || !daySchedule.close) {
            continue
        }

        const [openH, openM] = normalizeTime(daySchedule.open).split(':').map(Number)
        const [closeH, closeM] = normalizeTime(daySchedule.close).split(':').map(Number)
        if ([openH, openM, closeH, closeM].some(n => Number.isNaN(n))) {
            continue
        }

        const openMinutes = openH * 60 + openM
        const closeMinutes = closeH * 60 + closeM

        // Si el horario cruza la medianoche (ej. 18:00 a 02:00), el cierre ocurre al día siguiente
        const closeBaseDate = closeMinutes < openMinutes
            ? new Date(probeDate.getTime() + 24 * 60 * 60 * 1000)
            : probeDate

        const closeDateStr = getTodayDateString(closeBaseDate)
        const hh = String(closeH).padStart(2, '0')
        const mm = String(closeM).padStart(2, '0')
        const closeTimestamp = new Date(`${closeDateStr}T${hh}:${mm}:00-05:00`).getTime()

        if (!Number.isNaN(closeTimestamp) && closeTimestamp <= nowMillis) {
            if (latestCloseMillis === null || closeTimestamp > latestCloseMillis) {
                latestCloseMillis = closeTimestamp
            }
        }
    }

    return latestCloseMillis
}

export function isStoreOpen(business: Business | null): boolean {
    if (!business) return false

    const now = new Date()
    const { hours: ecHours, minutes: ecMinutes } = getEcuadorDate(now)
    const todayStr = getTodayDateString(now)

    // 1. Control manual puntual por horas (prioridad máxima)
    if (isManualStoreStatusActive(business, undefined, now)) {
        return business.manualStoreStatus === 'open'
    }

    // 2. Registro por día específico (specialDays[YYYY-MM-DD]) o horario semanal habitual
    const todaySchedule = getEffectiveScheduleForDate(business, todayStr)

    if (!todaySchedule || !todaySchedule.isOpen || !todaySchedule.open || !todaySchedule.close) {
        return false
    }

    const currentMinutes = ecHours * 60 + ecMinutes
    const [openH, openM] = normalizeTime(todaySchedule.open).split(':').map(Number)
    const [closeH, closeM] = normalizeTime(todaySchedule.close).split(':').map(Number)
    
    const openMinutes = openH * 60 + openM
    const closeMinutes = closeH * 60 + closeM

    let isWithinSchedule = false
    if (closeMinutes < openMinutes) {
        // Horario nocturno cruzando la medianoche (ej: 18:00 a 02:00)
        isWithinSchedule = currentMinutes >= openMinutes || currentMinutes <= closeMinutes
    } else {
        isWithinSchedule = currentMinutes >= openMinutes && currentMinutes <= closeMinutes
    }

    if (!isWithinSchedule) return false

    // 3. Verificar si la tienda requiere Check-in Diario para abrir (salvo día especial explícitamente abierto)
    if (business.requireDailyCheckIn && !todaySchedule.isSpecialDay) {
        const checkIn = business.dailyCheckInState
        // Solo abre si el check-in es para hoy y el estado fue confirmado como 'open'
        if (checkIn && checkIn.date === todayStr && checkIn.status === 'open') {
            return true
        }
        return false
    }

    return true
}

/**
 * Obtiene una descripción del estado actual de la tienda
 * @param business - Objeto de negocio
 * @returns Descripción del estado (ej: "Abierto (Manual)", "Cerrado (Horario)", "Cerrado (Pendiente Check-in)")
 */
export function getStoreStatusDescription(business: Business | null): string {
    if (!business) return 'Desconocido'

    const now = new Date()
    const isOpen = isStoreOpen(business)

    // Si hay estado manual vigente, reportarlo directamente
    if (isManualStoreStatusActive(business, undefined, now)) {
        return business.manualStoreStatus === 'open' ? 'Abierto (Manual)' : 'Cerrado (Manual)'
    }

    // Si hoy tiene registro de día especial (specialDays[today])
    const todayStr = getTodayDateString(now)
    const todaySpecial = getSpecialDayForDate(business, todayStr)
    if (todaySpecial) {
        if (!todaySpecial.isOpen) return 'Cerrado (Día especial)'
        return isOpen ? 'Abierto (Día especial)' : 'Cerrado (Horario especial)'
    }

    if (business.requireDailyCheckIn) {
        const checkIn = business.dailyCheckInState
        if (isOpen) {
            return 'Abierto (Check-in)'
        }
        if (checkIn && checkIn.date === todayStr && checkIn.status === 'closed') {
            return 'Cerrado (Check-in)'
        }
        return 'Cerrado (Pendiente Check-in)'
    }

    return isOpen ? 'Abierto (Horario)' : 'Cerrado (Horario)'
}

/**
 * Normaliza una hora en formato H:M o HH:M a HH:MM para comparación segura.
 * Maneja espacios y segundos si existieran.
 */
export function normalizeTime(time: string): string {
    if (!time || typeof time !== 'string') return '00:00'
    // Limpiar espacios y segundos
    const cleanTime = time.trim().split(' ')[0]
    const parts = cleanTime.split(':')
    if (parts.length < 2) return cleanTime.padStart(5, '0').includes(':') ? cleanTime : `${cleanTime.padStart(2, '0')}:00`

    // Tomar solo HH y MM ignorando SS si existiera
    let [h, m] = parts
    h = (h || '0').padStart(2, '0')
    m = (m || '0').padStart(2, '0')
    return `${h}:${m}`
}

/**
 * Busca el horario correspondiente a un día de la semana (0 = domingo ... 6 = sábado)
 * de forma insensible a mayúsculas y soportando claves en inglés o español.
 */
function getScheduleEntryForDay(schedule: Business['schedule'], dayOfWeekIndex: number) {
    if (!schedule) return null
    const dayNamesEn = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
    const dayNamesEs = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
    const dayNamesEsPlain = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado']

    const targetEn = dayNamesEn[dayOfWeekIndex]
    const targetEs = dayNamesEs[dayOfWeekIndex]
    const targetEsPlain = dayNamesEsPlain[dayOfWeekIndex]

    const scheduleKeys = Object.keys(schedule)
    const matchedKey = scheduleKeys.find(k => {
        const lower = k.toLowerCase()
        return lower === targetEn || lower === targetEs || lower === targetEsPlain
    })

    return matchedKey ? schedule[matchedKey] : null
}

/**
 * Valida si una fecha y hora específicas están dentro del horario de la tienda.
 */
export function isSpecificTimeOpen(business: Business | null, dateStr: string, timeStr: string): boolean {
    if (!business || !dateStr || !timeStr) return false

    // Si la tienda está abierta manualmente para hoy (y no ha expirado), permitir programar hoy
    const now = new Date()
    const todayStr = getTodayDateString(now)
    if (dateStr === todayStr && business.manualStoreStatus === 'open') {
        if (!business.manualStatusExpiry) {
            return true
        }
        const expiryTime = business.manualStatusExpiry instanceof Date
            ? business.manualStatusExpiry
            : (business.manualStatusExpiry as any).seconds
                ? new Date((business.manualStatusExpiry as any).seconds * 1000)
                : new Date(business.manualStatusExpiry)
        if (now < expiryTime) {
            return true
        }
    }

    // Si la tienda está cerrada manualmente para hoy (y no ha expirado), impedir agendar antes de la reapertura
    if (dateStr === todayStr && business.manualStoreStatus === 'closed') {
        if (!business.manualStatusExpiry) {
            return false
        }
        const expiryTime = business.manualStatusExpiry instanceof Date
            ? business.manualStatusExpiry
            : (business.manualStatusExpiry as any).seconds
                ? new Date((business.manualStatusExpiry as any).seconds * 1000)
                : new Date(business.manualStatusExpiry)
        if (!Number.isNaN(expiryTime.getTime()) && now < expiryTime) {
            const expiryDateStr = getTodayDateString(expiryTime)
            if (expiryDateStr > todayStr) {
                return false
            }
            if (expiryDateStr === todayStr) {
                const expEc = getEcuadorDate(expiryTime)
                const expiryHHMM = `${String(expEc.hours).padStart(2, '0')}:${String(expEc.minutes).padStart(2, '0')}`
                if (normalizeTime(timeStr) < expiryHHMM) {
                    return false
                }
            }
        }
    }

    const schedule = getEffectiveScheduleForDate(business, dateStr)

    if (!schedule || !schedule.isOpen || !schedule.open || !schedule.close) return false

    // Normalizar para comparación de texto segura (ej: "9:00" -> "09:00")
    const normalizedRequested = normalizeTime(timeStr)
    const normalizedOpen = normalizeTime(schedule.open)
    const normalizedClose = normalizeTime(schedule.close)

    if (normalizedClose < normalizedOpen) {
        // Horario nocturno cruzando medianoche (ej: 18:00 a 02:00)
        return normalizedRequested >= normalizedOpen || normalizedRequested <= normalizedClose
    }

    return normalizedRequested >= normalizedOpen && normalizedRequested <= normalizedClose
}

/**
 * Obtiene el horario de la tienda para un día específico.
 */
export function getStoreScheduleForDate(business: Business | null, dateStr: string) {
    if (!business || !dateStr) return null
    const dayIndex = new Date(`${dateStr}T12:00:00-05:00`).getUTCDay()
    const dayNamesEs = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']

    return {
        schedule: getEffectiveScheduleForDate(business, dateStr),
        dayName: dayNamesEs[dayIndex] || ''
    }
}

function isManualStatusActiveNow(business: Business, status: 'open' | 'closed', now: Date = new Date()): boolean {
    return isManualStoreStatusActive(business, status, now)
}

function minutesToHHMM(totalMinutes: number): string {
    const wrapped = ((totalMinutes % (24 * 60)) + (24 * 60)) % (24 * 60)
    const h = Math.floor(wrapped / 60)
    const m = wrapped % 60
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/**
 * Indica si TODAS las tiendas involucradas en un pedido están abiertas en este momento.
 */
export function areAllStoresOpen(businesses: Array<Business | null | undefined>): boolean {
    const valid = businesses.filter((b): b is Business => Boolean(b))
    if (valid.length === 0) return false
    return valid.every(b => isStoreOpen(b))
}

/**
 * Valida si una fecha y hora específicas están dentro de la intersección de horarios
 * de todas las tiendas involucradas.
 */
export function isSpecificTimeOpenForAll(
    businesses: Array<Business | null | undefined>,
    dateStr: string,
    timeStr: string
): boolean {
    const valid = businesses.filter((b): b is Business => Boolean(b))
    if (valid.length === 0 || !dateStr || !timeStr) return false
    return valid.every(b => isSpecificTimeOpen(b, dateStr, timeStr))
}

export interface SharedScheduleForDate {
    isOpen: boolean
    dayName: string
    open: string | null
    close: string | null
    openMinutes: number | null
    closeMinutes: number | null
    noOverlap?: boolean
    closedStoreNames: string[]
}

/**
 * Calcula la ventana de intersección de horarios para una fecha específica
 * entre todas las tiendas involucradas en un pedido compartido.
 */
export function getSharedScheduleForDate(
    businesses: Array<Business | null | undefined>,
    dateStr: string
): SharedScheduleForDate | null {
    const valid = businesses.filter((b): b is Business => Boolean(b))
    if (valid.length === 0 || !dateStr) return null

    const [year, month, day] = dateStr.split('-').map(Number)
    const requestedDate = new Date(year, month - 1, day)
    const dayIndex = requestedDate.getDay()
    const dayNamesEs = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
    const dayName = dayNamesEs[dayIndex] || ''

    const now = new Date()
    const todayStr = getTodayDateString(now)
    const isToday = dateStr === todayStr

    const closedStoreNames: string[] = []
    let maxOpenMinutes = 0
    let minCloseMinutes = 24 * 60 - 1
    let hasFiniteBounds = false

    for (const biz of valid) {
        if (isToday && isManualStatusActiveNow(biz, 'open', now)) {
            // Abierta manualmente hoy: no restringe la intersección de hoy
            continue
        }
        const activeCloseExpiry = isToday ? getActiveManualCloseExpiry(biz, now) : null
        if (isToday && isStoreManuallyClosedForRestOfToday(biz, now)) {
            closedStoreNames.push(biz.name || 'Tienda')
            continue
        }

        const entry = getEffectiveScheduleForDate(biz, dateStr)
        if (!entry || !entry.isOpen || !entry.open || !entry.close) {
            closedStoreNames.push(biz.name || 'Tienda')
            continue
        }

        const [openH, openM] = normalizeTime(entry.open).split(':').map(Number)
        const [closeH, closeM] = normalizeTime(entry.close).split(':').map(Number)
        if ([openH, openM, closeH, closeM].some(n => Number.isNaN(n))) {
            closedStoreNames.push(biz.name || 'Tienda')
            continue
        }

        let openMin = openH * 60 + openM
        const rawCloseMin = closeH * 60 + closeM
        const effectiveCloseMin = rawCloseMin < openMin ? rawCloseMin + 24 * 60 : rawCloseMin

        if (activeCloseExpiry && getTodayDateString(activeCloseExpiry) === todayStr) {
            const expEc = getEcuadorDate(activeCloseExpiry)
            openMin = Math.max(openMin, expEc.hours * 60 + expEc.minutes)
        }

        if (!hasFiniteBounds) {
            maxOpenMinutes = openMin
            minCloseMinutes = effectiveCloseMin
            hasFiniteBounds = true
        } else {
            maxOpenMinutes = Math.max(maxOpenMinutes, openMin)
            minCloseMinutes = Math.min(minCloseMinutes, effectiveCloseMin)
        }
    }

    if (closedStoreNames.length > 0) {
        return {
            isOpen: false,
            dayName,
            open: null,
            close: null,
            openMinutes: null,
            closeMinutes: null,
            closedStoreNames
        }
    }

    if (!hasFiniteBounds) {
        // Todas abiertas manualmente hoy sin restricción
        return {
            isOpen: true,
            dayName,
            open: '00:00',
            close: '23:59',
            openMinutes: 0,
            closeMinutes: 23 * 60 + 59,
            closedStoreNames: []
        }
    }

    if (maxOpenMinutes >= minCloseMinutes) {
        return {
            isOpen: false,
            dayName,
            open: null,
            close: null,
            openMinutes: null,
            closeMinutes: null,
            noOverlap: true,
            closedStoreNames: []
        }
    }

    return {
        isOpen: true,
        dayName,
        open: minutesToHHMM(maxOpenMinutes),
        close: minutesToHHMM(minCloseMinutes),
        openMinutes: maxOpenMinutes,
        closeMinutes: minCloseMinutes,
        closedStoreNames: []
    }
}

/**
 * Calcula el próximo slot disponible dentro de la intersección de horarios
 * de todas las tiendas involucradas (en los próximos `maxDaysAhead` días).
 */
export function getNextSharedAvailableSlot(
    businesses: Array<Business | null | undefined>,
    maxDaysAhead: number = 7
): { date: string; time: string } | null {
    const valid = businesses.filter((b): b is Business => Boolean(b))
    if (valid.length === 0) return null
    if (valid.length === 1) return getNextAvailableSlot(valid[0])

    const now = new Date()
    const { hours: ecHours, minutes: ecMinutes } = getEcuadorDate(now)
    const currentMinutes = ecHours * 60 + ecMinutes
    const bufferMinutes = 30

    for (let i = 0; i < maxDaysAhead; i++) {
        const d = new Date(now)
        d.setDate(d.getDate() + i)
        const dateStr = getTodayDateString(d)
        const shared = getSharedScheduleForDate(valid, dateStr)

        if (!shared || !shared.isOpen || shared.openMinutes == null || shared.closeMinutes == null) {
            continue
        }

        if (i === 0) {
            const potentialStart = currentMinutes + bufferMinutes
            if (potentialStart <= shared.openMinutes) {
                return { date: dateStr, time: minutesToHHMM(shared.openMinutes) }
            }
            if (potentialStart < shared.closeMinutes) {
                return { date: dateStr, time: minutesToHHMM(potentialStart) }
            }
            continue
        }

        return { date: dateStr, time: minutesToHHMM(shared.openMinutes) }
    }

    return null
}

/**
 * Etiqueta amigable para mostrar cuándo vuelven a coincidir en horario las tiendas
 * de un pedido compartido (usada en el botón "Inmediato" cuando está deshabilitado).
 */
export function getSharedOpeningLabel(businesses: Array<Business | null | undefined>): string | null {
    const valid = businesses.filter((b): b is Business => Boolean(b))
    if (valid.length === 0) return null
    if (valid.length === 1) return getStoreOpeningLabel(valid[0])
    if (areAllStoresOpen(valid)) return null

    const nextSlot = getNextSharedAvailableSlot(valid, 7)
    if (!nextSlot) return 'Sin horario compartido'

    const now = new Date()
    const todayStr = getTodayDateString(now)
    const tomorrow = new Date(now)
    tomorrow.setDate(tomorrow.getDate() + 1)
    const tomorrowStr = getTodayDateString(tomorrow)

    if (nextSlot.date === todayStr) {
        return `Coinciden hoy ${nextSlot.time}`
    }
    if (nextSlot.date === tomorrowStr) {
        return `Coinciden mañana ${nextSlot.time}`
    }

    const [year, month, day] = nextSlot.date.split('-').map(Number)
    const slotDate = new Date(year, month - 1, day)
    const dayNamesEs = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
    const dayName = dayNamesEs[slotDate.getDay()] || ''
    return `Coinciden ${dayName} ${nextSlot.time}`
}

/**
 * Calcula el próximo slot disponible para programar un pedido.
 * Busca en los próximos 7 días el primer horario de apertura válido.
 */
export function getNextAvailableSlot(business: Business | null): { date: string, time: string } | null {
    if (!business) return null

    const now = new Date()
    const closedRestOfToday = isStoreManuallyClosedForRestOfToday(business, now)
    const activeCloseExpiry = getActiveManualCloseExpiry(business, now)

    // Si está cerrada manualmente por todo el resto de hoy, empezamos desde mañana
    const startDayOffset = closedRestOfToday ? 1 : 0

    // Buscar en los próximos 7 días
    for (let i = startDayOffset; i < 7; i++) {
        const d = new Date(now.getTime() + i * 24 * 60 * 60 * 1000)
        const { hours: ecHours, minutes: ecMinutes } = getEcuadorDate(d)
        const dateStr = getTodayDateString(d)
        const schedule = getEffectiveScheduleForDate(business, dateStr)

        if (schedule && schedule.isOpen && schedule.open && schedule.close) {

            // Si es hoy, verificar horas en zona horaria de Ecuador
            if (i === 0) {
                const currentMinutes = ecHours * 60 + ecMinutes

                const [closeH, closeM] = normalizeTime(schedule.close).split(':').map(Number)
                const closeMinutes = closeH * 60 + closeM

                const [openH, openM] = normalizeTime(schedule.open).split(':').map(Number)
                let openMinutes = openH * 60 + openM

                // Si tiene cierre temporal con reapertura hoy (ej. untilTime 14:30), no ofrecer antes de esa hora
                if (activeCloseExpiry && getTodayDateString(activeCloseExpiry) === dateStr) {
                    const expEc = getEcuadorDate(activeCloseExpiry)
                    openMinutes = Math.max(openMinutes, expEc.hours * 60 + expEc.minutes)
                }

                // Margen de 30 min mínimo para pedidos programados
                const bufferMinutes = 30
                const potentialStartMinutes = currentMinutes + bufferMinutes

                // Horario nocturno cruzando medianoche (ej: 18:00 a 02:00)
                const effectiveCloseMinutes = closeMinutes < openH * 60 + openM ? closeMinutes + 24 * 60 : closeMinutes

                // Si es antes de abrir, el slot es la hora de apertura efectiva
                if (potentialStartMinutes < openMinutes && openMinutes < effectiveCloseMinutes) {
                    return { date: dateStr, time: minutesToHHMM(openMinutes) }
                }

                // Si estamos dentro del tiempo operativo (y hay tiempo antes del cierre)
                if (potentialStartMinutes < effectiveCloseMinutes) {
                    return { date: dateStr, time: minutesToHHMM(potentialStartMinutes) }
                }

                // Si ya no hay tiempo hoy, el loop continuará a mañana
            } else {
                // Para días futuros, devolvemos la hora de apertura
                return { date: dateStr, time: normalizeTime(schedule.open) }
            }
        }
    }
    return null
}

/**
 * Obtiene un mensaje descriptivo de cuándo abrirá la tienda.
 * Ej: "Abre el lunes a las 13:30" o "Abre en 50 minutos"
 */
export function getNextOpeningMessage(business: Business | null): string | null {
    if (!business) return null
    if (isStoreOpen(business)) return null

    const now = new Date()
    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
    const dayTranslations: Record<string, string> = {
        'sunday': 'domingo',
        'monday': 'lunes',
        'tuesday': 'martes',
        'wednesday': 'miércoles',
        'thursday': 'jueves',
        'friday': 'viernes',
        'saturday': 'sábado'
    }

    // Si hay un cierre manual temporal cuya expiración cae dentro del horario abierto normal,
    // informar la hora exacta de reapertura (ej. "Abre hoy a las 14:30" o "Abre en 45 minutos").
    if (business.manualStoreStatus === 'closed' && business.manualStatusExpiry) {
        const rawExp = business.manualStatusExpiry as any
        const expiryTime = rawExp instanceof Date
            ? rawExp
            : typeof rawExp?.toMillis === 'function'
                ? new Date(rawExp.toMillis())
                : typeof rawExp?.seconds === 'number'
                    ? new Date(rawExp.seconds * 1000)
                    : new Date(rawExp)

        if (!Number.isNaN(expiryTime.getTime()) && expiryTime > now) {
            const expEc = getEcuadorDate(expiryTime)
            const expSched = getScheduleEntryForDay(business.schedule, expEc.dayOfWeekIndex)
            if (expSched && expSched.isOpen && expSched.open && expSched.close) {
                const [openH, openM] = normalizeTime(expSched.open).split(':').map(Number)
                const [closeH, closeM] = normalizeTime(expSched.close).split(':').map(Number)
                if (![openH, openM, closeH, closeM].some(n => Number.isNaN(n))) {
                    const expMin = expEc.hours * 60 + expEc.minutes
                    const openMin = openH * 60 + openM
                    const closeMin = closeH * 60 + closeM
                    const withinScheduleAtExpiry = closeMin < openMin
                        ? expMin >= openMin || expMin < closeMin
                        : expMin >= openMin && expMin < closeMin

                    if (withinScheduleAtExpiry) {
                        const hh = String(expEc.hours).padStart(2, '0')
                        const mm = String(expEc.minutes).padStart(2, '0')
                        const diffMins = Math.ceil((expiryTime.getTime() - now.getTime()) / 60000)
                        if (diffMins <= 60) {
                            return `Abre en ${diffMins} minutos`
                        }
                        const todayStr = getTodayDateString(now)
                        const tomorrowDate = new Date(now.getTime() + 24 * 60 * 60 * 1000)
                        const tomorrowStr = getTodayDateString(tomorrowDate)
                        const expDateStr = getTodayDateString(expiryTime)
                        if (expDateStr === todayStr) {
                            return `Abre hoy a las ${hh}:${mm}`
                        } else if (expDateStr === tomorrowStr) {
                            return `Abre mañana a las ${hh}:${mm}`
                        } else {
                            return `Abre el ${dayTranslations[days[expEc.dayOfWeekIndex]]} a las ${hh}:${mm}`
                        }
                    }
                }
            }
        }
    }

    const activeCloseExpiry = getActiveManualCloseExpiry(business, now)

    // Buscar en los próximos 7 días
    for (let i = 0; i < 7; i++) {
        const probeDate = new Date(now.getTime() + i * 24 * 60 * 60 * 1000)
        const { dayOfWeekIndex } = getEcuadorDate(probeDate)
        const dateStr = getTodayDateString(probeDate)
        const dayName = days[dayOfWeekIndex]
        const schedule = getEffectiveScheduleForDate(business, dateStr)

        if (schedule && schedule.isOpen && schedule.open) {
            const [openH, openM] = normalizeTime(schedule.open).split(':').map(Number)
            const hh = String(openH).padStart(2, '0')
            const mm = String(openM).padStart(2, '0')
            const openTime = new Date(`${dateStr}T${hh}:${mm}:00-05:00`)

            // Si la tienda está cerrada manualmente hasta después de esta hora de apertura
            // (ej. cerró por hoy antes de las 13:30), esta apertura de hoy NO ocurrirá.
            if (openTime > now && (!activeCloseExpiry || openTime >= activeCloseExpiry)) {
                const diffMs = openTime.getTime() - now.getTime()
                const diffMins = Math.floor(diffMs / 60000)

                if (diffMins <= 60) {
                    return `Abre en ${diffMins} minutos`
                } else {
                    const isToday = openTime.getDate() === now.getDate() && 
                                    openTime.getMonth() === now.getMonth() && 
                                    openTime.getFullYear() === now.getFullYear();
                    
                    const tomorrow = new Date(now)
                    tomorrow.setDate(now.getDate() + 1)
                    const isTomorrow = openTime.getDate() === tomorrow.getDate() && 
                                       openTime.getMonth() === tomorrow.getMonth() && 
                                       openTime.getFullYear() === tomorrow.getFullYear();

                    if (isToday) {
                        return `Abre hoy a las ${schedule.open}`
                    } else if (isTomorrow) {
                        return `Abre mañana a las ${schedule.open}`
                    } else {
                        return `Abre el ${dayTranslations[dayName]} a las ${schedule.open}`
                    }
                }
            }
        }
    }
    return null
}

// ─── Delivery Availability Utilities ─────────────────────────────────────────

const ECUADOR_TIMEZONE = 'America/Guayaquil'

const DAY_NAMES_ES: Record<string, string> = {
    Monday: 'Lun',
    Mon: 'Lun',
    Tuesday: 'Mar',
    Tue: 'Mar',
    Wednesday: 'Mié',
    Wed: 'Mié',
    Thursday: 'Jue',
    Thu: 'Jue',
    Friday: 'Vie',
    Fri: 'Vie',
    Saturday: 'Sáb',
    Sat: 'Sáb',
    Sunday: 'Dom',
    Sun: 'Dom',
}

function getEcuadorDayAndTime(now: Date = new Date()): { currentDay: string; currentTime: string } {
    try {
        const weekdayFormatter = new Intl.DateTimeFormat('en-US', {
            timeZone: ECUADOR_TIMEZONE,
            weekday: 'long',
        })
        const timeFormatter = new Intl.DateTimeFormat('en-GB', {
            timeZone: ECUADOR_TIMEZONE,
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        })
        const currentDay = weekdayFormatter.format(now)
        const rawTime = timeFormatter.format(now)
        const currentTime = rawTime.startsWith('24:') ? `00:${rawTime.slice(3)}` : rawTime
        return { currentDay, currentTime }
    } catch {
        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
        const currentDay = dayNames[now.getDay()]
        const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
        return { currentDay, currentTime }
    }
}

/**
 * Devuelve el modo de disponibilidad efectivo de un repartidor (con retrocompatibilidad):
 * - 'on_request': no tiene horario fijo, requiere confirmar disponibilidad antes de aceptar
 * - 'schedule': trabaja bajo bloques de horario definidos
 * - 'auto': disponible siempre que su estado sea 'activo'
 */
export function getDeliveryAvailabilityMode(delivery: Partial<Delivery> | null | undefined): DeliveryAvailabilityMode {
    if (!delivery) return 'auto'
    if (delivery.availabilityMode === 'on_request') return 'on_request'
    if (delivery.availabilityMode === 'schedule') return 'schedule'
    if (delivery.availabilityMode === 'auto') return 'auto'
    return delivery.scheduleAvailability?.enabled ? 'schedule' : 'auto'
}

/**
 * Indica si un repartidor opera actualmente bajo modalidad "por solicitud"
 * (requiere confirmar disponibilidad antes, sin override manual activo/inactivo).
 */
export function isDeliveryOnRequest(delivery: Partial<Delivery> | null | undefined): boolean {
    if (!delivery) return false
    if (delivery.estado === 'inactivo') return false
    if (delivery.manualStatus === 'active' || delivery.manualStatus === 'inactive') return false
    return getDeliveryAvailabilityMode(delivery) === 'on_request'
}

/**
 * Determina si un repartidor está disponible de forma inmediata considerando:
 * 1. Estado global ('activo' vs 'inactivo')
 * 2. Control manual (prioridad máxima)
 * 3. Modo 'on_request' (por solicitud: requiere confirmación previa, no está disponible automáticamente)
 * 4. Modo 'schedule': verifica si el momento actual (hora Ecuador) está dentro de algún bloque
 * 5. Modo 'auto': disponible si estado es 'activo'
 *
 * @param delivery - Objeto repartidor
 * @param now - Fecha de referencia (opcional, por defecto ahora)
 * @returns true si el delivery está disponible de forma inmediata ahora
 */
export function isDeliveryAvailable(delivery: Partial<Delivery> | null | undefined, now: Date = new Date()): boolean {
    if (!delivery) return false

    // Si está marcado como inactivo (global), nunca disponible
    if (delivery.estado === 'inactivo') return false

    // 1. Override manual tiene prioridad sobre modo/horario
    if (delivery.manualStatus === 'active') return true
    if (delivery.manualStatus === 'inactive') return false

    const mode = getDeliveryAvailabilityMode(delivery)

    // 2. Modo por solicitud: requiere confirmar disponibilidad antes
    if (mode === 'on_request') return false

    // 3. Verificar horario automático si está habilitado
    const sched = delivery.scheduleAvailability
    if (mode === 'schedule' && sched?.schedules && sched.schedules.length > 0) {
        const { currentDay, currentTime } = getEcuadorDayAndTime(now)
        const shortDay = currentDay.slice(0, 3)

        // Está disponible si hay al menos un bloque de horario que cubra ahora
        return sched.schedules.some(block =>
            (block.days.includes(currentDay) || block.days.includes(shortDay)) &&
            currentTime >= block.startTime &&
            currentTime <= block.endTime
        )
    }

    // 4. Sin horario configurado: disponible si estado es 'activo'
    return delivery.estado === 'activo'
}

/**
 * Verifica si al menos un delivery de la lista está disponible ahora.
 * Útil para determinar si la opción de "Domicilio" debe estar habilitada
 * en el checkout cuando la tienda usa delivery Fuddi.
 * 
 * @param deliveries - Array de deliveries activos
 * @returns true si al menos uno está disponible ahora
 */
export function isAnyDeliveryAvailable(deliveries: Delivery[]): boolean {
    return deliveries.some(d => isDeliveryAvailable(d))
}

/**
 * Obtiene una descripción del estado actual del repartidor.
 * Ej: "Disponible (Manual)", "Por solicitud (Confirmar antes)", "No disponible (Horario)", "Disponible (Auto)"
 */
export function getDeliveryStatusDescription(delivery: Partial<Delivery> | null | undefined): string {
    if (!delivery) return 'Desconocido'

    if (delivery.estado === 'inactivo') return 'Inactivo'

    if (delivery.manualStatus === 'active') return 'Disponible (Manual)'
    if (delivery.manualStatus === 'inactive') return 'No disponible (Manual)'

    if (isDeliveryOnRequest(delivery)) {
        return 'Por solicitud (Confirmar antes)'
    }

    const available = isDeliveryAvailable(delivery)
    const mode = getDeliveryAvailabilityMode(delivery)
    const hasSchedule = mode === 'schedule' && (delivery.scheduleAvailability?.schedules?.length ?? 0) > 0
    if (hasSchedule) {
        return available ? 'Disponible (Horario)' : 'No disponible (Horario)'
    }
    return 'Disponible (Auto)'
}

/**
 * Formatea los bloques de horario de un delivery en texto corto legible.
 */
export function formatDeliveryScheduleSummary(delivery: Partial<Delivery> | null | undefined): string {
    const schedules = delivery?.scheduleAvailability?.schedules
    if (!Array.isArray(schedules) || schedules.length === 0) return ''
    return schedules
        .map(block => {
            const daysText = (block.days || [])
                .map(d => DAY_NAMES_ES[d] || d)
                .join(', ')
            return daysText ? `${daysText} ${block.startTime}-${block.endTime}` : `${block.startTime}-${block.endTime}`
        })
        .filter(Boolean)
        .join('; ')
}

export type ZoneDeliveryCoverageStatus = 'active' | 'on_request' | 'scheduled_off' | 'none'

export interface ZoneDeliveryEvaluation {
    status: ZoneDeliveryCoverageStatus
    totalAssigned: number
    availableCount: number
    onRequestCount: number
    scheduledOffCount: number
    scheduleSummaries: string[]
}

/**
 * Evalúa la disponibilidad de delivery para una zona de cobertura considerando
 * los repartidores asignados y su modo (activo ahora, por solicitud o fuera de horario).
 */
export function evaluateZoneDeliveryStatus(
    zone: Partial<CoverageZone> & { assignedDeliveryIds?: string[]; assignedDeliveryId?: string },
    deliveries: Array<Partial<Delivery> & { id: string }>,
    now: Date = new Date()
): ZoneDeliveryEvaluation {
    const assignedIds =
        Array.isArray(zone.assignedDeliveryIds) && zone.assignedDeliveryIds.length > 0
            ? zone.assignedDeliveryIds
            : zone.assignedDeliveryId
              ? [zone.assignedDeliveryId]
              : []

    if (assignedIds.length === 0) {
        return {
            status: 'none',
            totalAssigned: 0,
            availableCount: 0,
            onRequestCount: 0,
            scheduledOffCount: 0,
            scheduleSummaries: [],
        }
    }

    const deliveryById = new Map<string, Partial<Delivery> & { id: string }>()
    for (const d of deliveries) {
        if (d?.id) deliveryById.set(d.id, d)
    }

    let availableCount = 0
    let onRequestCount = 0
    let scheduledOffCount = 0
    const scheduleSummaries: string[] = []

    for (const id of assignedIds) {
        const d = deliveryById.get(id)
        if (!d || d.estado === 'inactivo') continue

        if (isDeliveryAvailable(d, now)) {
            availableCount += 1
        } else if (isDeliveryOnRequest(d)) {
            onRequestCount += 1
        } else {
            scheduledOffCount += 1
            const summary = formatDeliveryScheduleSummary(d)
            if (summary) scheduleSummaries.push(summary)
        }
    }

    let status: ZoneDeliveryCoverageStatus = 'none'
    if (availableCount > 0) {
        status = 'active'
    } else if (onRequestCount > 0) {
        status = 'on_request'
    } else if (scheduledOffCount > 0) {
        status = 'scheduled_off'
    }

    return {
        status,
        totalAssigned: assignedIds.length,
        availableCount,
        onRequestCount,
        scheduledOffCount,
        scheduleSummaries,
    }
}

/**
 * Calcula la fecha y hora de la próxima apertura de la tienda.
 */
export function getNextOpeningDate(business: Business | null): Date | null {
    if (!business) return null
    if (isStoreOpen(business)) return null

    const now = new Date()
    const activeCloseExpiry = getActiveManualCloseExpiry(business, now)

    // Si tiene un cierre temporal cuya expiración reabre hoy dentro del horario normal, retornar esa fecha exacta
    if (activeCloseExpiry && activeCloseExpiry > now) {
        const expEc = getEcuadorDate(activeCloseExpiry)
        const expSched = getScheduleEntryForDay(business.schedule, expEc.dayOfWeekIndex)
        if (expSched && expSched.isOpen && expSched.open && expSched.close) {
            const [openH, openM] = normalizeTime(expSched.open).split(':').map(Number)
            const [closeH, closeM] = normalizeTime(expSched.close).split(':').map(Number)
            if (![openH, openM, closeH, closeM].some((n) => Number.isNaN(n))) {
                const expMin = expEc.hours * 60 + expEc.minutes
                const openMin = openH * 60 + openM
                const closeMin = closeH * 60 + closeM
                const withinScheduleAtExpiry =
                    closeMin < openMin
                        ? expMin >= openMin || expMin < closeMin
                        : expMin >= openMin && expMin < closeMin
                if (withinScheduleAtExpiry) {
                    return activeCloseExpiry
                }
            }
        }
    }

    for (let i = 0; i < 7; i++) {
        const probeDate = new Date(now.getTime() + i * 24 * 60 * 60 * 1000)
        const dateStr = getTodayDateString(probeDate)
        const schedule = getEffectiveScheduleForDate(business, dateStr)

        if (schedule && schedule.isOpen && schedule.open) {
            const [openH, openM] = normalizeTime(schedule.open).split(':').map(Number)
            const hh = String(openH).padStart(2, '0')
            const mm = String(openM).padStart(2, '0')
            const openTime = new Date(`${dateStr}T${hh}:${mm}:00-05:00`)

            if (openTime > now && (!activeCloseExpiry || openTime >= activeCloseExpiry)) {
                return openTime
            }
        }
    }

    return null
}

/**
 * Obtiene la etiqueta descriptiva de la próxima apertura de la tienda
 */
export function getStoreOpeningLabel(business: Business | null): string {
    if (!business) return 'Tienda cerrada'
    
    const openingDate = getNextOpeningDate(business)
    if (!openingDate) return 'Tienda cerrada'

    const now = new Date()
    const diffMs = openingDate.getTime() - now.getTime()
    const diffMins = Math.floor(diffMs / 60000)

    const isToday = openingDate.getDate() === now.getDate() && 
                    openingDate.getMonth() === now.getMonth() && 
                    openingDate.getFullYear() === now.getFullYear()

    const tomorrow = new Date(now)
    tomorrow.setDate(now.getDate() + 1)
    const isTomorrow = openingDate.getDate() === tomorrow.getDate() && 
                       openingDate.getMonth() === tomorrow.getMonth() && 
                       openingDate.getFullYear() === tomorrow.getFullYear()

    // Formatear la hora de apertura (HH:MM)
    const hoursStr = String(openingDate.getHours()).padStart(2, '0')
    const minsStr = String(openingDate.getMinutes()).padStart(2, '0')
    const timeStr = `${hoursStr}:${minsStr}`

    if (isToday) {
        if (diffMins < 60) {
            return `Tienda abre en ${diffMins} ${diffMins === 1 ? 'minuto' : 'minutos'}`
        } else {
            const hours = Math.floor(diffMins / 60)
            const mins = diffMins % 60
            
            const hoursPart = `${hours} ${hours === 1 ? 'hora' : 'horas'}`
            const minsPart = mins > 0 ? ` y ${mins} ${mins === 1 ? 'minuto' : 'minutos'}` : ''
            
            return `Tienda abre en ${hoursPart}${minsPart}`
        }
    } else if (isTomorrow) {
        return `Tienda abre mañana a las ${timeStr}`
    } else {
        const days = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
        const dayName = days[openingDate.getDay()]
        return `Tienda abre el ${dayName} a las ${timeStr}`
    }
}

/**
 * Sanitiza y formatea el nombre de un negocio:
 * 1. Elimina emojis y caracteres pictográficos.
 * 2. Formatea a Title Case ("Dulce Paladar" en lugar de "DULCE PALADAR").
 */
export function formatBusinessName(name?: string): string {
  if (!name) return ''
  
  // Eliminar emojis y caracteres especiales pictográficos compatibles con ES5/ES6
  const emojiRegex = /([\u2700-\u27BF]|[\uE000-\uF8FF]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[\u2011-\u26FF]|\uD83E[\uDD00-\uDDFF]|[\uFE00-\uFE0F\u200D\u200B])/g
  let cleaned = name.replace(emojiRegex, '')
  
  // Limpiar espacios múltiples y bordes
  cleaned = cleaned.replace(/\s+/g, ' ').trim()
  if (!cleaned) return name.trim()

  // Convertir a Title Case palabra por palabra
  return cleaned
    .split(' ')
    .map(word => {
      if (!word) return ''
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
    })
    .join(' ')
}



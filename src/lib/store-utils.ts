import { Business, CoverageZone, Delivery, DeliveryAvailabilityMode } from '@/types'

/**
 * Determina si la tienda está abierta considerando:
 * 1. Control manual (prioridad máxima)
 * 2. Horario configurado (si no hay control manual)
 * 
 * @param business - Objeto de negocio con horario y estado manual
 * @returns true si la tienda está abierta, false si está cerrada
 */
// Función para calcular cuándo debería expirar el control manual
export function calculateManualStatusExpiry(business: Business): Date | null {
  if (!business.schedule) {
    console.warn('⚠️ calculateManualStatusExpiry: No business schedule found')
    return null
  }

  const now = new Date()
  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
  const currentDay = dayNames[now.getDay()]
  const currentMinutes = now.getHours() * 60 + now.getMinutes()

  // Buscar el horario de hoy de forma insensible a mayúsculas
  const scheduleKeys = Object.keys(business.schedule)
  const todayKey = scheduleKeys.find(k => k.toLowerCase() === currentDay)
  const todaySchedule = todayKey ? business.schedule[todayKey] : null


  if (!todaySchedule || !todaySchedule.isOpen) {
    // Si hoy está cerrado (o no hay horario), buscar próxima apertura en los próximos 7 días
    for (let i = 1; i <= 7; i++) {
      const nextDayIndex = (now.getDay() + i) % 7
      const nextDayName = dayNames[nextDayIndex]
      const nextDayKey = scheduleKeys.find(k => k.toLowerCase() === nextDayName)
      const nextDaySchedule = nextDayKey ? business.schedule[nextDayKey] : null

      if (nextDaySchedule && nextDaySchedule.isOpen) {
        const expiryDate = new Date(now)
        expiryDate.setDate(now.getDate() + i)
        const [openH, openM] = normalizeTime(nextDaySchedule.open).split(':').map(Number)
        expiryDate.setHours(openH, openM, 0, 0)
        return expiryDate
      }
    }
    return null
  }

  const [openH, openM] = normalizeTime(todaySchedule.open).split(':').map(Number)
  const [closeH, closeM] = normalizeTime(todaySchedule.close).split(':').map(Number)
  const openMinutes = openH * 60 + openM
  const closeMinutes = closeH * 60 + closeM

  let expiryDate = new Date(now)

  if (currentMinutes < openMinutes) {
    // Antes de hora de apertura: expirar a la hora de apertura
    expiryDate.setHours(openH, openM, 0, 0)
  } else if (currentMinutes < closeMinutes) {
    // Durante horario abierto: expirar a la hora de cierre
    expiryDate.setHours(closeH, closeM, 0, 0)
  } else {
    // Después de hora de cierre: expirar mañana (o el próximo día que se abra) a la hora de apertura
    for (let i = 1; i <= 7; i++) {
      const nextDayIndex = (now.getDay() + i) % 7
      const nextDayName = dayNames[nextDayIndex]
      const nextDayKey = scheduleKeys.find(k => k.toLowerCase() === nextDayName)
      const nextDaySchedule = nextDayKey ? business.schedule[nextDayKey] : null

      if (nextDaySchedule && nextDaySchedule.isOpen) {
        expiryDate.setDate(now.getDate() + i)
        const [nextOpenH, nextOpenM] = normalizeTime(nextDaySchedule.open).split(':').map(Number)
        expiryDate.setHours(nextOpenH, nextOpenM, 0, 0)
        return expiryDate
      }
    }
    return null
  }

  return expiryDate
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
    const { dayOfWeekIndex, hours: ecHours, minutes: ecMinutes } = getEcuadorDate(now)

    // 1. Control manual (prioridad máxima)
    if (business.manualStoreStatus) {
        if (business.manualStatusExpiry) {
            const expiryTime = business.manualStatusExpiry instanceof Date 
                ? business.manualStatusExpiry 
                : (business.manualStatusExpiry as any).seconds 
                    ? new Date((business.manualStatusExpiry as any).seconds * 1000)
                    : new Date(business.manualStatusExpiry)
            
            // Si la expiración manual aún está vigente
            if (now < expiryTime) {
                return business.manualStoreStatus === 'open'
            }
        } else {
            // Si no tiene fecha de expiración configurada, respetar el estado manual
            return business.manualStoreStatus === 'open'
        }
    }

    // 2. Verificar horario automático (si el control manual expiró o no existe, se usa el horario)
    if (!business.schedule) return false

    const dayNamesEn = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
    const dayNamesEs = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
    const currentDayEn = dayNamesEn[dayOfWeekIndex]
    const currentDayEs = dayNamesEs[dayOfWeekIndex]

    const scheduleKeys = Object.keys(business.schedule)
    const todayKey = scheduleKeys.find(k => {
        const lower = k.toLowerCase()
        return lower === currentDayEn || lower === currentDayEs
    })

    const todaySchedule = todayKey ? business.schedule[todayKey] : null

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

    // 3. Verificar si la tienda requiere Check-in Diario para abrir
    if (business.requireDailyCheckIn) {
        const todayStr = getTodayDateString(now)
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

    // Si hay estado manual, verificar si está activo o caducado
    if (business.manualStoreStatus) {
        let isExpired = false
        if (business.manualStatusExpiry) {
            const expiryTime = business.manualStatusExpiry instanceof Date 
                ? business.manualStatusExpiry 
                : (business.manualStatusExpiry as any).seconds 
                    ? new Date((business.manualStatusExpiry as any).seconds * 1000)
                    : new Date(business.manualStatusExpiry)
            
            if (now >= expiryTime) {
                isExpired = true
            }
        }

        if (!isExpired) {
            return business.manualStoreStatus === 'open' ? 'Abierto (Manual)' : 'Cerrado (Manual)'
        }
    }

    if (business.requireDailyCheckIn) {
        const todayStr = getTodayDateString(now)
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

    const [year, month, day] = dateStr.split('-').map(Number)
    const requestedDate = new Date(year, month - 1, day)
    const schedule = getScheduleEntryForDay(business.schedule, requestedDate.getDay())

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
    const [year, month, day] = dateStr.split('-').map(Number)
    const requestedDate = new Date(year, month - 1, day)
    const dayIndex = requestedDate.getDay()
    const dayNamesEs = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']

    return {
        schedule: getScheduleEntryForDay(business.schedule, dayIndex),
        dayName: dayNamesEs[dayIndex] || ''
    }
}

function isManualStatusActiveNow(business: Business, status: 'open' | 'closed', now: Date = new Date()): boolean {
    if (business.manualStoreStatus !== status) return false
    if (!business.manualStatusExpiry) return true
    const expiryTime = business.manualStatusExpiry instanceof Date
        ? business.manualStatusExpiry
        : (business.manualStatusExpiry as any).seconds
            ? new Date((business.manualStatusExpiry as any).seconds * 1000)
            : new Date(business.manualStatusExpiry)
    return now < expiryTime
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
        if (isToday && isManualStatusActiveNow(biz, 'closed', now)) {
            closedStoreNames.push(biz.name || 'Tienda')
            continue
        }

        const entry = getScheduleEntryForDay(biz.schedule, dayIndex)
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

        const openMin = openH * 60 + openM
        const rawCloseMin = closeH * 60 + closeM
        const effectiveCloseMin = rawCloseMin < openMin ? rawCloseMin + 24 * 60 : rawCloseMin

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

    // Si está cerrado manualmente, empezamos a buscar desde mañana
    let startDayOffset = 0
    if (business.manualStoreStatus === 'closed') {
        startDayOffset = 1
    }

    // Buscar en los próximos 7 días
    for (let i = startDayOffset; i < 7; i++) {
        const d = new Date(now)
        d.setDate(d.getDate() + i)
        const schedule = getScheduleEntryForDay(business.schedule, d.getDay())

        if (schedule && schedule.isOpen && schedule.open && schedule.close) {
            const year = d.getFullYear()
            const month = String(d.getMonth() + 1).padStart(2, '0')
            const day = String(d.getDate()).padStart(2, '0')
            const dateStr = `${year}-${month}-${day}`

            // Si es hoy, verificar horas
            if (i === 0) {
                const currentMinutes = now.getHours() * 60 + now.getMinutes()

                const [closeH, closeM] = normalizeTime(schedule.close).split(':').map(Number)
                const closeMinutes = closeH * 60 + closeM

                const [openH, openM] = normalizeTime(schedule.open).split(':').map(Number)
                const openMinutes = openH * 60 + openM

                // Margen de 30 min mínimo para pedidos programados
                const bufferMinutes = 30
                const potentialStartMinutes = currentMinutes + bufferMinutes

                // Horario nocturno cruzando medianoche (ej: 18:00 a 02:00)
                const effectiveCloseMinutes = closeMinutes < openMinutes ? closeMinutes + 24 * 60 : closeMinutes

                // Si es antes de abrir, el slot es la hora de apertura
                if (potentialStartMinutes < openMinutes) {
                    return { date: dateStr, time: normalizeTime(schedule.open) }
                }

                // Si estamos dentro del tiempo operativo (y hay tiempo antes del cierre)
                if (potentialStartMinutes < effectiveCloseMinutes) {
                    const wrappedMinutes = potentialStartMinutes % (24 * 60)
                    const h = Math.floor(wrappedMinutes / 60)
                    const m = wrappedMinutes % 60
                    const nextTime = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
                    return { date: dateStr, time: nextTime }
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

    // Buscar en los próximos 7 días
    for (let i = 0; i < 7; i++) {
        const date = new Date(now)
        date.setDate(date.getDate() + i)
        const dayName = days[date.getDay()]
        const schedule = business.schedule?.[dayName]

        if (schedule && schedule.isOpen) {
            const [openH, openM] = normalizeTime(schedule.open).split(':').map(Number)
            const openTime = new Date(date)
            openTime.setHours(openH, openM, 0, 0)

            // Si es hoy Y ya pasó la hora de cierre, ignoramos (salvo que sea manual close, que igual ignoramos hoy)
            // Si es hoy Y es antes de abrir, openTime > now.
            // Si es hoy Y estamos en medio (pero cerrado manual), openTime < now.

            if (openTime > now) {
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
    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

    // Si está cerrado manualmente, empezamos a buscar desde mañana
    let startDayOffset = 0
    if (business.manualStoreStatus === 'closed') {
        startDayOffset = 1
    }

    for (let i = startDayOffset; i < 7; i++) {
        const date = new Date(now)
        date.setDate(date.getDate() + i)
        const dayName = days[date.getDay()]
        const schedule = business.schedule?.[dayName]

        if (schedule && schedule.isOpen) {
            const [openH, openM] = normalizeTime(schedule.open).split(':').map(Number)
            const openTime = new Date(date)
            openTime.setHours(openH, openM, 0, 0)

            if (i > 0 || openTime > now) {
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



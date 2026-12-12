// Utilidades para extraer timestamps de cambios de estado de pedidos (statusHistory)
// y calcular métricas exactas de tiempos de preparación, despacho y entrega.

export interface OrderStatusTimestamps {
  createdAt: Date | null
  pendingAt: Date | null
  confirmedAt: Date | null
  preparingAt: Date | null
  readyAt: Date | null
  onWayAt: Date | null
  deliveredAt: Date | null
  cancelledAt: Date | null
}

export interface OrderTimingDurations {
  /** Minutos desde creación/pendiente hasta iniciar preparación (solo pedidos inmediatos). */
  waitToPrepareMin: number | null
  /** Minutos de preparación real: preparingAt -> readyAt (o fallback preparingAt -> on_wayAt si saltaron ready). */
  preparationMin: number | null
  /** Indica si preparationMin se calculó con readyAt exacto o con fallback a on_wayAt. */
  preparationSource: 'preparing_to_ready' | 'preparing_to_on_way' | null
  /** Minutos esperando repartidor tras estar listo: readyAt -> on_wayAt. */
  readyToDispatchMin: number | null
  /** Minutos en ruta de entrega: on_wayAt -> deliveredAt (o readyAt -> deliveredAt si saltaron on_way). */
  deliveryRouteMin: number | null
  /** Minutos totales desde creación hasta entrega (solo pedidos inmediatos). */
  totalCycleMin: number | null
}

export interface MetricSummary {
  count: number
  avgMin: number
  medianMin: number
  minMin: number
  maxMin: number
  p90Min: number
}

export interface TimingMetricsReport {
  totalOrders: number
  ordersWithPrepData: number
  ordersWithExactReadyData: number
  preparation: MetricSummary | null
  waitToPrepare: MetricSummary | null
  readyToDispatch: MetricSummary | null
  deliveryRoute: MetricSummary | null
  totalCycle: MetricSummary | null
}

const MAX_STAGE_MINUTES = 240 // 4 horas: filtra pedidos olvidados abiertos al día siguiente
const MAX_TOTAL_MINUTES = 360 // 6 horas para ciclo completo en pedidos inmediatos
const MIN_VALID_MINUTES = 0.08 // ~5 segundos mínimo para evitar clics dobles instantáneos

export function parseAnyTimestamp(val: any): Date | null {
  if (!val) return null
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : val
  }
  if (typeof val?.toDate === 'function') {
    try {
      const d = val.toDate()
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null
    } catch {
      return null
    }
  }
  if (typeof val === 'object' && typeof val._seconds === 'number') {
    const d = new Date(val._seconds * 1000)
    return Number.isNaN(d.getTime()) ? null : d
  }
  if (typeof val === 'object' && typeof val.seconds === 'number') {
    const d = new Date(val.seconds * 1000)
    return Number.isNaN(d.getTime()) ? null : d
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    const d = new Date(val)
    return Number.isNaN(d.getTime()) ? null : d
  }
  if (typeof val === 'string') {
    const d = new Date(val)
    return Number.isNaN(d.getTime()) ? null : d
  }
  return null
}

export function extractOrderStatusTimestamps(orderData: Record<string, any>): OrderStatusTimestamps {
  const hist = (orderData?.statusHistory || {}) as Record<string, any>
  return {
    createdAt: parseAnyTimestamp(orderData?.createdAt),
    pendingAt: parseAnyTimestamp(hist.pendingAt),
    confirmedAt: parseAnyTimestamp(hist.confirmedAt),
    preparingAt: parseAnyTimestamp(hist.preparingAt),
    readyAt: parseAnyTimestamp(hist.readyAt),
    onWayAt: parseAnyTimestamp(hist.on_wayAt ?? hist.onWayAt),
    deliveredAt: parseAnyTimestamp(hist.deliveredAt ?? orderData?.deliveredAt),
    cancelledAt: parseAnyTimestamp(hist.cancelledAt),
  }
}

function diffMinutesValid(start: Date | null, end: Date | null, maxMin: number): number | null {
  if (!start || !end) return null
  const diffMin = (end.getTime() - start.getTime()) / 60000
  if (!Number.isFinite(diffMin) || diffMin < MIN_VALID_MINUTES || diffMin > maxMin) {
    return null
  }
  return diffMin
}

export function computeOrderTimingDurations(orderData: Record<string, any>): OrderTimingDurations {
  const ts = extractOrderStatusTimestamps(orderData)
  const isScheduled = orderData?.timing?.type === 'scheduled'
  const startRef = ts.pendingAt || ts.createdAt

  // Tiempo de preparación: preferir preparingAt -> readyAt; si la tienda saltó "ready", usar preparingAt -> onWayAt
  let preparationMin = diffMinutesValid(ts.preparingAt, ts.readyAt, MAX_STAGE_MINUTES)
  let preparationSource: OrderTimingDurations['preparationSource'] =
    preparationMin !== null ? 'preparing_to_ready' : null

  if (preparationMin === null && ts.preparingAt && ts.onWayAt && !ts.readyAt) {
    const fallback = diffMinutesValid(ts.preparingAt, ts.onWayAt, MAX_STAGE_MINUTES)
    if (fallback !== null) {
      preparationMin = fallback
      preparationSource = 'preparing_to_on_way'
    }
  }

  // Espera hasta iniciar preparación (solo pedidos inmediatos para no distorsionar con agendados)
  const waitToPrepareMin = !isScheduled
    ? diffMinutesValid(startRef, ts.preparingAt, MAX_STAGE_MINUTES)
    : null

  // Espera de repartidor (listo -> en camino)
  const readyToDispatchMin = diffMinutesValid(ts.readyAt, ts.onWayAt, MAX_STAGE_MINUTES)

  // Ruta de entrega (en camino -> entregado, o listo -> entregado si saltaron en camino)
  const deliveryRouteMin =
    diffMinutesValid(ts.onWayAt, ts.deliveredAt, MAX_STAGE_MINUTES) ??
    (!ts.onWayAt ? diffMinutesValid(ts.readyAt, ts.deliveredAt, MAX_STAGE_MINUTES) : null)

  // Ciclo total puerta a puerta (solo inmediatos)
  const totalCycleMin = !isScheduled
    ? diffMinutesValid(startRef, ts.deliveredAt, MAX_TOTAL_MINUTES)
    : null

  return {
    waitToPrepareMin,
    preparationMin,
    preparationSource,
    readyToDispatchMin,
    deliveryRouteMin,
    totalCycleMin,
  }
}

export function summarizeMinutes(values: number[]): MetricSummary | null {
  if (values.length === 0) return null
  const sorted = values.slice().sort((a, b) => a - b)
  const n = sorted.length
  const sum = sorted.reduce((acc, v) => acc + v, 0)
  const avg = sum / n
  const mid = Math.floor(n / 2)
  const median = n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  const p90Idx = Math.min(n - 1, Math.floor(n * 0.9))
  return {
    count: n,
    avgMin: Number(avg.toFixed(1)),
    medianMin: Number(median.toFixed(1)),
    minMin: Number(sorted[0].toFixed(1)),
    maxMin: Number(sorted[n - 1].toFixed(1)),
    p90Min: Number(sorted[p90Idx].toFixed(1)),
  }
}

export class TimingStatsAccumulator {
  totalOrders = 0
  ordersWithPrepData = 0
  ordersWithExactReadyData = 0
  private prepValues: number[] = []
  private waitValues: number[] = []
  private dispatchValues: number[] = []
  private routeValues: number[] = []
  private totalValues: number[] = []

  add(orderData: Record<string, any>): OrderTimingDurations {
    this.totalOrders += 1
    const d = computeOrderTimingDurations(orderData)
    if (d.preparationMin !== null) {
      this.ordersWithPrepData += 1
      if (d.preparationSource === 'preparing_to_ready') {
        this.ordersWithExactReadyData += 1
      }
      this.prepValues.push(d.preparationMin)
    }
    if (d.waitToPrepareMin !== null) this.waitValues.push(d.waitToPrepareMin)
    if (d.readyToDispatchMin !== null) this.dispatchValues.push(d.readyToDispatchMin)
    if (d.deliveryRouteMin !== null) this.routeValues.push(d.deliveryRouteMin)
    if (d.totalCycleMin !== null) this.totalValues.push(d.totalCycleMin)
    return d
  }

  buildReport(): TimingMetricsReport {
    return {
      totalOrders: this.totalOrders,
      ordersWithPrepData: this.ordersWithPrepData,
      ordersWithExactReadyData: this.ordersWithExactReadyData,
      preparation: summarizeMinutes(this.prepValues),
      waitToPrepare: summarizeMinutes(this.waitValues),
      readyToDispatch: summarizeMinutes(this.dispatchValues),
      deliveryRoute: summarizeMinutes(this.routeValues),
      totalCycle: summarizeMinutes(this.totalValues),
    }
  }
}

export function formatMinutesLabel(min: number): string {
  if (!Number.isFinite(min)) return '0 min'
  if (min < 60) return `${Math.round(min * 10) / 10} min`
  const h = Math.floor(min / 60)
  const m = Math.round(min % 60)
  return m > 0 ? `${h}h ${m}min` : `${h}h`
}

export function formatMetricInline(m: MetricSummary | null): string {
  if (!m) return 'sin datos suficientes'
  return `prom ${formatMinutesLabel(m.avgMin)} | mediana ${formatMinutesLabel(m.medianMin)} | mín-máx ${formatMinutesLabel(m.minMin)}–${formatMinutesLabel(m.maxMin)} (n=${m.count})`
}

function formatEcuadorHHMM(date: Date | null): string | null {
  if (!date) return null
  const shifted = new Date(date.getTime() - 5 * 60 * 60 * 1000)
  const hh = String(shifted.getUTCHours()).padStart(2, '0')
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

/**
 * Genera una etiqueta compacta con tiempos reales de un pedido individual
 * para incluir en el detalle de pedidos del contexto del asistente.
 */
export function formatSingleOrderTimingTag(orderData: Record<string, any>): string {
  const ts = extractOrderStatusTimestamps(orderData)
  const d = computeOrderTimingDurations(orderData)
  const parts: string[] = []

  if (d.preparationMin !== null) {
    parts.push(`Prep: ${Math.round(d.preparationMin)}m`)
  }
  if (d.deliveryRouteMin !== null) {
    parts.push(`Envío: ${Math.round(d.deliveryRouteMin)}m`)
  }
  if (d.totalCycleMin !== null) {
    parts.push(`Total: ${Math.round(d.totalCycleMin)}m`)
  }

  const stamps: string[] = []
  const prepT = formatEcuadorHHMM(ts.preparingAt)
  const readyT = formatEcuadorHHMM(ts.readyAt)
  const wayT = formatEcuadorHHMM(ts.onWayAt)
  const delT = formatEcuadorHHMM(ts.deliveredAt)
  if (prepT) stamps.push(`prep ${prepT}`)
  if (readyT) stamps.push(`listo ${readyT}`)
  if (wayT) stamps.push(`camino ${wayT}`)
  if (delT) stamps.push(`entregado ${delT}`)

  if (parts.length === 0 && stamps.length === 0) return ''
  const metricsStr = parts.length > 0 ? parts.join(', ') : ''
  const stampsStr = stamps.length > 0 ? stamps.join('→') : ''
  if (metricsStr && stampsStr) return ` | Tiempos: ${metricsStr} (${stampsStr})`
  return ` | Tiempos: ${metricsStr || stampsStr}`
}

export function formatPeriodTimingLine(label: string, report: TimingMetricsReport): string | null {
  const segs: string[] = []
  if (report.preparation) {
    segs.push(`Preparación: ${formatMetricInline(report.preparation)}`)
  }
  if (report.waitToPrepare) {
    segs.push(`Inicio/aceptación: prom ${formatMinutesLabel(report.waitToPrepare.avgMin)} (n=${report.waitToPrepare.count})`)
  }
  if (report.readyToDispatch) {
    segs.push(`Espera repartidor: prom ${formatMinutesLabel(report.readyToDispatch.avgMin)} (n=${report.readyToDispatch.count})`)
  }
  if (report.deliveryRoute) {
    segs.push(`En ruta: prom ${formatMinutesLabel(report.deliveryRoute.avgMin)} (n=${report.deliveryRoute.count})`)
  }
  if (report.totalCycle) {
    segs.push(`Total entrega: prom ${formatMinutesLabel(report.totalCycle.avgMin)} (n=${report.totalCycle.count})`)
  }
  if (segs.length === 0) return null
  return `- ${label} (${report.totalOrders} pedidos válidos): ${segs.join(' | ')}`
}

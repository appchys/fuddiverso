'use client'

import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { auth } from '@/lib/firebase'
import {
  VISIT_SOURCES,
  VISIT_SOURCE_ORDER,
  type VisitSource,
} from '@/lib/visit-source'
import type { AdminWrappedMetrics } from '@/lib/store-wrapped'
import AdminWrappedMetricsSection from '@/components/admin/AdminWrappedMetricsSection'
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts'

type DatePreset = 'today' | 'yesterday' | '7d' | '14d' | '30d' | '90d' | 'month' | 'custom'

interface SourceBreakdownItem {
  source: VisitSource
  count: number
  shareOfTracked: number
  shareOfTotal: number
}

interface StoreVisitRow {
  businessId: string
  businessName: string
  username: string
  image: string | null
  isPreProfile?: boolean
  totalVisits: number
  trackedVisits: number
  untrackedVisits: number
  sources: Record<VisitSource, number>
  ordersCount: number
  revenue: number
  conversionRate: number
  daily: Array<{ date: string; label: string; visits: number }>
}

interface DailySeriesRow {
  date: string
  label: string
  manualOrders: number
  clientOrders: number
  orders: number
  revenue: number
  commission: number
  visits: number
  telegramLinks: number
  instagram: number
  whatsapp: number
  google_maps: number
  facebook: number
  tiktok: number
  google_search: number
  fuddi: number
  direct: number
  other: number
}

export interface DashboardMetricsResponse {
  range: { start: string; end: string; days: number }
  kpis: {
    totalVisitsPeriod: number
    trackedVisitsPeriod: number
    untrackedVisitsPeriod: number
    visitsToday: number
    totalOrdersPeriod: number
    ordersToday: number
    totalRevenuePeriod: number
    revenueToday: number
    totalCommissionPeriod: number
    activeStores: number
    totalStores: number
    storesWithTraffic: number
    conversionRatePeriod: number
    totalTelegramInPeriod: number
  }
  sourceBreakdown: SourceBreakdownItem[]
  storeVisits: StoreVisitRow[]
  dailySeries: DailySeriesRow[]
  recentTelegramClients: Array<{ name: string; phone: string; date: string }>
  wrappedMetrics?: AdminWrappedMetrics
}

function getLocalDateStr(date: Date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function getRangeForPreset(preset: Exclude<DatePreset, 'custom'>): { start: string; end: string } {
  const now = new Date()
  const end = getLocalDateStr(now)
  const startDt = new Date(now.getFullYear(), now.getMonth(), now.getDate())

  if (preset === 'today') {
    return { start: end, end }
  }
  if (preset === 'yesterday') {
    startDt.setDate(startDt.getDate() - 1)
    const y = getLocalDateStr(startDt)
    return { start: y, end: y }
  }
  if (preset === '7d') {
    startDt.setDate(startDt.getDate() - 6)
    return { start: getLocalDateStr(startDt), end }
  }
  if (preset === '14d') {
    startDt.setDate(startDt.getDate() - 13)
    return { start: getLocalDateStr(startDt), end }
  }
  if (preset === '30d') {
    startDt.setDate(startDt.getDate() - 29)
    return { start: getLocalDateStr(startDt), end }
  }
  if (preset === '90d') {
    startDt.setDate(startDt.getDate() - 89)
    return { start: getLocalDateStr(startDt), end }
  }
  // month
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
  return { start: getLocalDateStr(monthStart), end }
}

const PRESETS: Array<{ id: DatePreset; label: string }> = [
  { id: 'today', label: 'Hoy' },
  { id: 'yesterday', label: 'Ayer' },
  { id: '7d', label: '7d' },
  { id: '30d', label: '30 días' },
  { id: 'custom', label: 'Personalizado' },
]

export default function AdminMetricsOverview() {
  const [activePreset, setActivePreset] = useState<DatePreset>('today')
  const [dateRange, setDateRange] = useState(() => getRangeForPreset('today'))
  const [data, setData] = useState<DashboardMetricsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Interactividad de Visitas por Tienda y Orígenes
  const [storeSearch, setStoreSearch] = useState('')
  const [storeSort, setStoreSort] = useState<'visits' | 'orders' | 'conversion'>('visits')
  const [selectedSource, setSelectedSource] = useState<VisitSource | null>(null)
  const [selectedStoreId, setSelectedStoreId] = useState<string | null>(null)
  const [showUtmTip, setShowUtmTip] = useState(false)

  // Vistas de gráficos compactos
  const [visitsChartMode, setVisitsChartMode] = useState<'total' | 'sources'>('sources')
  const [secondaryChartTab, setSecondaryChartTab] = useState<'orders' | 'commission' | 'telegram'>('orders')

  // Caché en memoria por rango para cambios instantáneos entre presets
  const cacheRef = useRef<Map<string, DashboardMetricsResponse>>(new Map())

  const fetchMetrics = useCallback(async (start: string, end: string, forceRefresh = false) => {
    const cacheKey = `${start}|${end}`
    if (!forceRefresh && cacheRef.current.has(cacheKey)) {
      setData(cacheRef.current.get(cacheKey)!)
      setLoading(false)
      setError(null)
      return
    }

    if (data) setRefreshing(true)
    else setLoading(true)
    setError(null)

    try {
      const user = auth.currentUser
      const idToken = user ? await user.getIdToken() : ''
      if (!idToken) {
        throw new Error('Sesión de administrador no disponible')
      }

      const res = await fetch(
        `/api/admin/dashboard-metrics?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`,
        {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: 'no-store',
        }
      )
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(json?.error || 'No se pudieron cargar las métricas')
      }

      cacheRef.current.set(cacheKey, json as DashboardMetricsResponse)
      setData(json as DashboardMetricsResponse)
    } catch (err: any) {
      console.error('Error loading dashboard metrics:', err)
      setError(err?.message || 'Error cargando métricas')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [data])

  useEffect(() => {
    void fetchMetrics(dateRange.start, dateRange.end, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateRange.start, dateRange.end])

  const handlePresetClick = (preset: DatePreset) => {
    setActivePreset(preset)
    if (preset !== 'custom') {
      setDateRange(getRangeForPreset(preset))
    }
  }

  const selectedStore = useMemo(() => {
    if (!selectedStoreId || !data) return null
    return data.storeVisits.find((s) => s.businessId === selectedStoreId) || null
  }, [selectedStoreId, data])

  // Desglose de orígenes activo (global o de la tienda seleccionada)
  const activeSourcesSummary = useMemo(() => {
    if (!data) {
      return {
        items: [] as Array<{ source: VisitSource; count: number; pct: number }>,
        totalVisits: 0,
        trackedVisits: 0,
        untrackedVisits: 0,
      }
    }

    if (selectedStore) {
      const tracked = selectedStore.trackedVisits
      const items = VISIT_SOURCE_ORDER.map((source) => {
        const count = selectedStore.sources[source] || 0
        const pct = tracked > 0 ? Number(((count / tracked) * 100).toFixed(1)) : 0
        return { source, count, pct }
      }).sort((a, b) => b.count - a.count)

      return {
        items,
        totalVisits: selectedStore.totalVisits,
        trackedVisits: tracked,
        untrackedVisits: selectedStore.untrackedVisits,
      }
    }

    const tracked = data.kpis.trackedVisitsPeriod
    const items = [...data.sourceBreakdown]
      .map((s) => ({
        source: s.source,
        count: s.count,
        pct: tracked > 0 ? s.shareOfTracked : 0,
      }))
      .sort((a, b) => b.count - a.count)

    return {
      items,
      totalVisits: data.kpis.totalVisitsPeriod,
      trackedVisits: tracked,
      untrackedVisits: data.kpis.untrackedVisitsPeriod,
    }
  }, [data, selectedStore])

  // Lista filtrada y ordenada de tiendas
  const filteredStores = useMemo(() => {
    if (!data) return []
    const q = storeSearch.trim().toLowerCase()
    let list = data.storeVisits

    if (q) {
      list = list.filter(
        (s) =>
          s.businessName.toLowerCase().includes(q) ||
          s.username.toLowerCase().includes(q)
      )
    }

    if (selectedSource) {
      list = list.filter((s) => (s.sources[selectedSource] || 0) > 0)
    }

    const sorted = [...list]
    if (selectedSource) {
      sorted.sort((a, b) => (b.sources[selectedSource] || 0) - (a.sources[selectedSource] || 0))
    } else if (storeSort === 'orders') {
      sorted.sort((a, b) => b.ordersCount - a.ordersCount || b.totalVisits - a.totalVisits)
    } else if (storeSort === 'conversion') {
      sorted.sort((a, b) => b.conversionRate - a.conversionRate || b.totalVisits - a.totalVisits)
    } else {
      sorted.sort((a, b) => b.totalVisits - a.totalVisits)
    }

    return sorted
  }, [data, storeSearch, storeSort, selectedSource])

  // Datos para el gráfico de visitas diarias
  const visitsChartData = useMemo(() => {
    if (!data) return []
    if (selectedStore) {
      return selectedStore.daily
    }
    return data.dailySeries
  }, [data, selectedStore])

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <div className="h-12 bg-white rounded-2xl border border-[#E8E1D3] animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-20 bg-white rounded-2xl border border-[#E8E1D3] animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 h-80 bg-white rounded-2xl border border-[#E8E1D3] animate-pulse" />
          <div className="lg:col-span-7 h-80 bg-white rounded-2xl border border-[#E8E1D3] animate-pulse" />
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Barra de Filtro Global de Fechas */}
      <div className="bg-white rounded-2xl border border-[#E8E1D3] px-3.5 py-2.5 shadow-[0_2px_12px_rgba(38,30,22,0.04)] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5">
        <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#6E655D] mr-1 shrink-0 hidden sm:inline">
            Período:
          </span>
          {PRESETS.map((preset) => {
            const active = activePreset === preset.id
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handlePresetClick(preset.id)}
                className={`shrink-0 px-3 py-1 rounded-full text-xs font-semibold transition-all ${
                  active
                    ? 'bg-[#465945] text-white shadow-xs'
                    : 'bg-[#F9F5E9] text-[#1F1A17] border border-[#E8E1D3] hover:bg-[#F2ECE0]'
                }`}
              >
                {preset.label}
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {activePreset === 'custom' && (
            <div className="flex items-center gap-1.5 bg-[#F9F5E9] border border-[#E8E1D3] rounded-xl px-2.5 py-1">
              <i className="bi bi-calendar3 text-xs text-[#6E655D]" />
              <input
                type="date"
                value={dateRange.start}
                max={dateRange.end}
                onChange={(e) => {
                  if (!e.target.value) return
                  setActivePreset('custom')
                  setDateRange((prev) => ({ ...prev, start: e.target.value }))
                }}
                className="bg-transparent text-xs font-semibold text-[#1F1A17] focus:outline-none cursor-pointer"
              />
              <span className="text-[11px] text-[#6E655D]">→</span>
              <input
                type="date"
                value={dateRange.end}
                min={dateRange.start}
                onChange={(e) => {
                  if (!e.target.value) return
                  setActivePreset('custom')
                  setDateRange((prev) => ({ ...prev, end: e.target.value }))
                }}
                className="bg-transparent text-xs font-semibold text-[#1F1A17] focus:outline-none cursor-pointer"
              />
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="px-4 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800 flex items-center justify-between gap-2">
          <span>
            <i className="bi bi-exclamation-triangle-fill mr-1.5" />
            {error}
          </span>
          <button
            type="button"
            onClick={() => void fetchMetrics(dateRange.start, dateRange.end, true)}
            className="underline font-bold"
          >
            Reintentar
          </button>
        </div>
      )}

      {data && (
        <>
          {/* KPIs Compactos (5 en una sola fila en desktop) */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
            <div className="bg-white rounded-2xl border border-[#E8E1D3] px-3.5 py-3 shadow-[0_2px_10px_rgba(38,30,22,0.03)]">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[#6E655D]">Visitas ({data.range.days}d)</span>
                <i className="bi bi-eye-fill text-sm text-[#C11640]" />
              </div>
              <p className="text-xl font-black text-[#1F1A17] tabular-nums mt-0.5 leading-tight">
                {data.kpis.totalVisitsPeriod.toLocaleString('es-EC')}
              </p>
              <p className="text-[11px] text-[#6E655D] mt-0.5">
                Hoy: <strong className="text-[#1F1A17] tabular-nums">{data.kpis.visitsToday}</strong>
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-[#E8E1D3] px-3.5 py-3 shadow-[0_2px_10px_rgba(38,30,22,0.03)]">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[#6E655D]">Pedidos ({data.range.days}d)</span>
                <i className="bi bi-bag-check-fill text-sm text-[#465945]" />
              </div>
              <p className="text-xl font-black text-[#1F1A17] tabular-nums mt-0.5 leading-tight">
                {data.kpis.totalOrdersPeriod.toLocaleString('es-EC')}
              </p>
              <p className="text-[11px] text-[#6E655D] mt-0.5">
                Hoy: <strong className="text-[#1F1A17] tabular-nums">{data.kpis.ordersToday}</strong> · Conv:{' '}
                <strong className="text-[#465945] tabular-nums">{data.kpis.conversionRatePeriod}%</strong>
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-[#E8E1D3] px-3.5 py-3 shadow-[0_2px_10px_rgba(38,30,22,0.03)]">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[#6E655D]">Ingresos ({data.range.days}d)</span>
                <i className="bi bi-cash-stack text-sm text-emerald-700" />
              </div>
              <p className="text-xl font-black text-[#1F1A17] tabular-nums mt-0.5 leading-tight">
                ${data.kpis.totalRevenuePeriod.toLocaleString('es-EC', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
              </p>
              <p className="text-[11px] text-[#6E655D] mt-0.5">
                Hoy: <strong className="text-emerald-700 tabular-nums">${data.kpis.revenueToday.toFixed(0)}</strong>
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-[#E8E1D3] px-3.5 py-3 shadow-[0_2px_10px_rgba(38,30,22,0.03)]">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[#6E655D]">Comisión Fuddi</span>
                <i className="bi bi-coin text-sm text-[#D57713]" />
              </div>
              <p className="text-xl font-black text-[#1F1A17] tabular-nums mt-0.5 leading-tight">
                ${data.kpis.totalCommissionPeriod.toLocaleString('es-EC', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </p>
              <p className="text-[11px] text-[#6E655D] mt-0.5">
                Prom/ped:{' '}
                <strong className="text-[#1F1A17] tabular-nums">
                  $
                  {data.kpis.totalOrdersPeriod > 0
                    ? (data.kpis.totalCommissionPeriod / data.kpis.totalOrdersPeriod).toFixed(2)
                    : '0.00'}
                </strong>
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-[#E8E1D3] px-3.5 py-3 shadow-[0_2px_10px_rgba(38,30,22,0.03)] col-span-2 sm:col-span-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[#6E655D]">Tiendas con tráfico</span>
                <i className="bi bi-shop text-sm text-[#465945]" />
              </div>
              <p className="text-xl font-black text-[#1F1A17] tabular-nums mt-0.5 leading-tight">
                {data.kpis.storesWithTraffic}
                <span className="text-xs font-semibold text-[#6E655D] ml-1">/ {data.kpis.activeStores}</span>
              </p>
              <p className="text-[11px] text-[#6E655D] mt-0.5">
                Telegram: <strong className="text-[#1F1A17] tabular-nums">+{data.kpis.totalTelegramInPeriod}</strong>
              </p>
            </div>
          </div>

          {/* Bloque Principal: Orígenes de Visita (5 cols) + Visitas por Tienda (7 cols) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Panel Izquierdo: Orígenes de Visita */}
            <div className="lg:col-span-5 bg-white rounded-2xl border border-[#E8E1D3] p-4 shadow-[0_2px_12px_rgba(38,30,22,0.04)] flex flex-col">
              <div className="flex items-start justify-between gap-2 mb-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-extrabold text-[#1F1A17] tracking-tight truncate">
                      Origen de Visitas
                    </h2>
                    {selectedStore && (
                      <button
                        type="button"
                        onClick={() => setSelectedStoreId(null)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#465945] text-white text-[10px] font-bold hover:bg-[#374736] transition-colors shrink-0"
                        title="Volver a todas las tiendas"
                      >
                        <span className="max-w-[110px] truncate">{selectedStore.businessName}</span>
                        <i className="bi bi-x" />
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-[#6E655D] mt-0.5">
                    {selectedSource
                      ? `Filtrando tiendas por ${VISIT_SOURCES[selectedSource].label}`
                      : 'Haz clic en un canal para filtrar las tiendas'}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setShowUtmTip((v) => !v)}
                  className="shrink-0 px-2 py-1 rounded-lg text-[11px] font-semibold text-[#6E655D] hover:bg-[#F2ECE0] transition-colors"
                  title="Cómo mejorar atribución con parámetros"
                >
                  <i className="bi bi-link-45deg mr-0.5" />
                  UTM
                </button>
              </div>

              {showUtmTip && (
                <div className="mb-3 p-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-[11px] text-[#1F1A17] space-y-1">
                  <p className="font-bold">Detección automática + enlaces con parámetro:</p>
                  <p className="text-[#6E655D] leading-snug">
                    Detectamos Instagram, WhatsApp, Google Maps, Facebook, TikTok y Google automáticamente. Para links en WhatsApp o ficha de Google Maps puedes añadir:
                  </p>
                  <div className="flex flex-wrap gap-1.5 pt-1 font-mono text-[10px]">
                    <span className="px-1.5 py-0.5 rounded bg-white border border-[#E8E1D3]">?src=ig</span>
                    <span className="px-1.5 py-0.5 rounded bg-white border border-[#E8E1D3]">?src=wa</span>
                    <span className="px-1.5 py-0.5 rounded bg-white border border-[#E8E1D3]">?src=gmaps</span>
                  </div>
                </div>
              )}

              {/* Lista de canales */}
              <div className="space-y-1.5 flex-1">
                {activeSourcesSummary.items.map(({ source, count, pct }) => {
                  const meta = VISIT_SOURCES[source]
                  const isSelected = selectedSource === source
                  return (
                    <button
                      key={source}
                      type="button"
                      onClick={() => setSelectedSource((prev) => (prev === source ? null : source))}
                      className={`w-full text-left px-2.5 py-2 rounded-xl border transition-all ${
                        isSelected
                          ? 'bg-[#F9F5E9] border-[#C11640] ring-1 ring-[#C11640]/30'
                          : 'bg-white border-transparent hover:bg-[#F9F5E9]/80 hover:border-[#E8E1D3]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 border ${meta.bgClass} ${meta.textClass} ${meta.borderClass}`}
                          >
                            <i className={`bi ${meta.icon} text-xs`} />
                          </span>
                          <span className="font-bold text-[#1F1A17] truncate">{meta.label}</span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0 tabular-nums">
                          <span className="font-black text-[#1F1A17]">{count.toLocaleString('es-EC')}</span>
                          <span className="text-[11px] font-semibold text-[#6E655D] w-10 text-right">
                            {pct}%
                          </span>
                        </div>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full rounded-full bg-[#F2ECE0] overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${Math.min(100, count > 0 ? Math.max(2, pct) : 0)}%`,
                            backgroundColor: meta.color,
                          }}
                        />
                      </div>
                    </button>
                  )
                })}
              </div>

              {/* Pie informativo sobre visitas históricas sin origen */}
              {activeSourcesSummary.untrackedVisits > 0 && (
                <div className="mt-3 pt-2.5 border-t border-[#E8E1D3]/70 flex items-center justify-between text-[11px] text-[#6E655D]">
                  <span>
                    <i className="bi bi-clock-history mr-1" />
                    Sin origen (previas al tracking)
                  </span>
                  <strong className="text-[#1F1A17] tabular-nums">
                    {activeSourcesSummary.untrackedVisits.toLocaleString('es-EC')}
                  </strong>
                </div>
              )}
            </div>

            {/* Panel Derecho: Estadísticas de Visitas por Tienda */}
            <div className="lg:col-span-7 bg-white rounded-2xl border border-[#E8E1D3] shadow-[0_2px_12px_rgba(38,30,22,0.04)] flex flex-col overflow-hidden">
              <div className="p-4 pb-3 border-b border-[#E8E1D3]/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-extrabold text-[#1F1A17] tracking-tight">
                      Visitas por Tienda
                    </h2>
                    <span className="px-2 py-0.5 rounded-full bg-[#F2ECE0] text-[11px] font-bold text-[#6E655D] tabular-nums">
                      {filteredStores.length}
                    </span>
                    {selectedSource && (
                      <button
                        type="button"
                        onClick={() => setSelectedSource(null)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#C11640] text-white text-[10px] font-bold hover:bg-[#A31135]"
                      >
                        <i className={`bi ${VISIT_SOURCES[selectedSource].icon}`} />
                        {VISIT_SOURCES[selectedSource].shortLabel}
                        <i className="bi bi-x" />
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-[#6E655D] mt-0.5">
                    Haz clic en una tienda para ver su desglose de orígenes y tendencia
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <div className="relative flex-1 sm:w-44">
                    <i className="bi bi-search absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[#6E655D]" />
                    <input
                      type="text"
                      value={storeSearch}
                      onChange={(e) => setStoreSearch(e.target.value)}
                      placeholder="Buscar tienda..."
                      className="w-full pl-7 pr-6 py-1.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs text-[#1F1A17] placeholder:text-[#6E655D]/70 focus:outline-none focus:ring-2 focus:ring-[#C11640]/20 focus:border-[#C11640]"
                    />
                    {storeSearch && (
                      <button
                        type="button"
                        onClick={() => setStoreSearch('')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-[#6E655D] hover:text-[#1F1A17]"
                      >
                        <i className="bi bi-x-circle-fill text-xs" />
                      </button>
                    )}
                  </div>

                  {!selectedSource && (
                    <select
                      value={storeSort}
                      onChange={(e) => setStoreSort(e.target.value as 'visits' | 'orders' | 'conversion')}
                      className="px-2.5 py-1.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs font-semibold text-[#1F1A17] focus:outline-none cursor-pointer"
                    >
                      <option value="visits">Más visitas</option>
                      <option value="orders">Más pedidos</option>
                      <option value="conversion">Mejor conv.</option>
                    </select>
                  )}
                </div>
              </div>

              <div className="overflow-x-auto overflow-y-auto max-h-[420px]">
                <table className="min-w-full divide-y divide-[#E8E1D3]/60">
                  <thead className="bg-[#F9F5E9] sticky top-0 z-10">
                    <tr>
                      <th className="px-3.5 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                        Tienda
                      </th>
                      <th className="px-2.5 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                        {selectedSource ? VISIT_SOURCES[selectedSource].shortLabel : 'Visitas'}
                      </th>
                      <th className="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                        Orígenes principales
                      </th>
                      <th className="px-2.5 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                        Ped.
                      </th>
                      <th className="px-3 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                        Conv.
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E8E1D3]/50 bg-white">
                    {filteredStores.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-10 text-center text-xs text-[#6E655D]">
                          No hay visitas registradas con los filtros actuales.
                        </td>
                      </tr>
                    ) : (
                      filteredStores.map((store) => {
                        const isSelected = selectedStoreId === store.businessId
                        const topSources = VISIT_SOURCE_ORDER
                          .map((src) => ({ src, cnt: store.sources[src] || 0 }))
                          .filter((x) => x.cnt > 0)
                          .sort((a, b) => b.cnt - a.cnt)
                          .slice(0, 4)

                        const primaryMetric = selectedSource
                          ? store.sources[selectedSource] || 0
                          : store.totalVisits

                        return (
                          <tr
                            key={store.businessId}
                            onClick={() =>
                              setSelectedStoreId((prev) =>
                                prev === store.businessId ? null : store.businessId
                              )
                            }
                            className={`cursor-pointer transition-colors ${
                              isSelected ? 'bg-[#F9F5E9]' : 'hover:bg-[#F9F5E9]/50'
                            }`}
                          >
                            <td className="px-3.5 py-2.5 whitespace-nowrap">
                              <div className="flex items-center gap-2.5 min-w-0">
                                {store.image ? (
                                  <img
                                    src={store.image}
                                    alt={store.businessName}
                                    className="w-7 h-7 rounded-lg object-cover border border-[#E8E1D3] shrink-0"
                                    loading="lazy"
                                  />
                                ) : (
                                  <div className="w-7 h-7 rounded-lg bg-[#F2ECE0] text-[#465945] flex items-center justify-center text-xs font-black shrink-0">
                                    {store.businessName.slice(0, 1).toUpperCase()}
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-xs font-bold text-[#1F1A17] truncate max-w-[140px] sm:max-w-[180px]">
                                      {store.businessName}
                                    </span>
                                    {store.isPreProfile && (
                                      <span className="shrink-0 px-1.5 py-0.2 rounded-full bg-amber-50 border border-amber-200 text-[9px] font-bold text-amber-800">
                                        Pre-perfil
                                      </span>
                                    )}
                                  </div>
                                  {store.username && (
                                    <div className="text-[10px] text-[#6E655D] truncate">
                                      @{store.username}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>

                            <td className="px-2.5 py-2.5 whitespace-nowrap text-right tabular-nums">
                              <span className="text-xs font-black text-[#1F1A17]">
                                {primaryMetric.toLocaleString('es-EC')}
                              </span>
                              {selectedSource && (
                                <span className="block text-[10px] text-[#6E655D]">
                                  de {store.totalVisits}
                                </span>
                              )}
                            </td>

                            <td className="px-3 py-2.5">
                              {topSources.length > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                  {topSources.map(({ src, cnt }) => {
                                    const meta = VISIT_SOURCES[src]
                                    return (
                                      <span
                                        key={src}
                                        title={`${meta.label}: ${cnt} visitas`}
                                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-bold tabular-nums ${meta.bgClass} ${meta.textClass} ${meta.borderClass}`}
                                      >
                                        <i className={`bi ${meta.icon} text-[10px]`} />
                                        {cnt}
                                      </span>
                                    )
                                  })}
                                </div>
                              ) : (
                                <span className="text-[10px] text-[#6E655D] italic">
                                  Sin origen aún
                                </span>
                              )}
                            </td>

                            <td className="px-2.5 py-2.5 whitespace-nowrap text-right text-xs font-bold text-[#1F1A17] tabular-nums">
                              {store.ordersCount}
                            </td>

                            <td className="px-3 py-2.5 whitespace-nowrap text-right tabular-nums">
                              <span
                                className={`inline-block px-1.5 py-0.5 rounded-md text-[10px] font-bold ${
                                  store.conversionRate >= 5
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : store.conversionRate > 0
                                      ? 'bg-[#F2ECE0] text-[#1F1A17]'
                                      : 'text-[#6E655D]'
                                }`}
                              >
                                {store.conversionRate}%
                              </span>
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Métricas de Wrapped de tiendas */}
          <AdminWrappedMetricsSection
            metrics={data.wrappedMetrics}
            selectedStoreId={selectedStoreId}
            onSelectStoreId={setSelectedStoreId}
            onRefresh={() => void fetchMetrics(dateRange.start, dateRange.end, true)}
            refreshing={refreshing}
          />

          {/* Gráficos Compactos (2 columnas, altura optimizada) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Gráfico 1: Tendencia de Visitas */}
            <div className="bg-white rounded-2xl border border-[#E8E1D3] p-4 shadow-[0_2px_12px_rgba(38,30,22,0.04)]">
              <div className="flex items-center justify-between gap-2 mb-3">
                <div>
                  <h3 className="text-sm font-extrabold text-[#1F1A17] tracking-tight">
                    Tendencia de Visitas
                    {selectedStore ? ` · ${selectedStore.businessName}` : ''}
                  </h3>
                  <p className="text-[11px] text-[#6E655D]">
                    {selectedStore
                      ? 'Visitas diarias de la tienda seleccionada'
                      : visitsChartMode === 'sources'
                        ? 'Distribución diaria por origen de tráfico'
                        : 'Total de visitas diarias en todas las tiendas'}
                  </p>
                </div>

                {!selectedStore && (
                  <div className="flex items-center bg-[#F9F5E9] p-0.5 rounded-full border border-[#E8E1D3] text-[11px]">
                    <button
                      type="button"
                      onClick={() => setVisitsChartMode('sources')}
                      className={`px-2.5 py-0.5 rounded-full font-semibold transition-all ${
                        visitsChartMode === 'sources'
                          ? 'bg-[#465945] text-white'
                          : 'text-[#6E655D] hover:text-[#1F1A17]'
                      }`}
                    >
                      Por origen
                    </button>
                    <button
                      type="button"
                      onClick={() => setVisitsChartMode('total')}
                      className={`px-2.5 py-0.5 rounded-full font-semibold transition-all ${
                        visitsChartMode === 'total'
                          ? 'bg-[#465945] text-white'
                          : 'text-[#6E655D] hover:text-[#1F1A17]'
                      }`}
                    >
                      Total
                    </button>
                  </div>
                )}
              </div>

              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={visitsChartData} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#F2ECE0" />
                    <XAxis
                      dataKey="label"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: '#6E655D', fontSize: 10 }}
                      minTickGap={18}
                    />
                    <YAxis
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: '#6E655D', fontSize: 10 }}
                      allowDecimals={false}
                    />
                    <Tooltip
                      cursor={{ fill: '#F9F5E9' }}
                      contentStyle={{
                        borderRadius: '12px',
                        border: '1px solid #E8E1D3',
                        boxShadow: '0 6px 16px rgba(31,26,23,0.08)',
                        fontSize: '12px',
                      }}
                    />
                    {selectedStore || visitsChartMode === 'total' || data.kpis.trackedVisitsPeriod === 0 ? (
                      <Bar
                        dataKey="visits"
                        name="Visitas"
                        fill="#C11640"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={22}
                      />
                    ) : (
                      <>
                        <Bar dataKey="instagram" name="Instagram" stackId="s" fill={VISIT_SOURCES.instagram.color} maxBarSize={22} />
                        <Bar dataKey="whatsapp" name="WhatsApp" stackId="s" fill={VISIT_SOURCES.whatsapp.color} maxBarSize={22} />
                        <Bar dataKey="google_maps" name="Google Maps" stackId="s" fill={VISIT_SOURCES.google_maps.color} maxBarSize={22} />
                        <Bar dataKey="facebook" name="Facebook" stackId="s" fill={VISIT_SOURCES.facebook.color} maxBarSize={22} />
                        <Bar dataKey="tiktok" name="TikTok" stackId="s" fill={VISIT_SOURCES.tiktok.color} maxBarSize={22} />
                        <Bar dataKey="google_search" name="Google" stackId="s" fill={VISIT_SOURCES.google_search.color} maxBarSize={22} />
                        <Bar dataKey="fuddi" name="Fuddi" stackId="s" fill={VISIT_SOURCES.fuddi.color} maxBarSize={22} />
                        <Bar dataKey="direct" name="Directo" stackId="s" fill={VISIT_SOURCES.direct.color} maxBarSize={22} />
                        <Bar dataKey="other" name="Otros" stackId="s" fill={VISIT_SOURCES.other.color} radius={[4, 4, 0, 0]} maxBarSize={22} />
                      </>
                    )}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Gráfico 2: Pedidos / Comisiones / Telegram en una sola tarjeta compacta */}
            <div className="bg-white rounded-2xl border border-[#E8E1D3] p-4 shadow-[0_2px_12px_rgba(38,30,22,0.04)]">
              <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
                <div>
                  <h3 className="text-sm font-extrabold text-[#1F1A17] tracking-tight">
                    {secondaryChartTab === 'orders'
                      ? 'Volumen de Pedidos'
                      : secondaryChartTab === 'commission'
                        ? 'Comisión Fuddi'
                        : 'Vinculaciones Telegram'}
                  </h3>
                  <p className="text-[11px] text-[#6E655D]">
                    {secondaryChartTab === 'orders'
                      ? 'Checkout cliente vs Manual tienda'
                      : secondaryChartTab === 'commission'
                        ? `Total período: $${data.kpis.totalCommissionPeriod.toFixed(2)}`
                        : `${data.kpis.totalTelegramInPeriod} vinculaciones en el período`}
                  </p>
                </div>

                <div className="flex items-center bg-[#F9F5E9] p-0.5 rounded-full border border-[#E8E1D3] text-[11px]">
                  <button
                    type="button"
                    onClick={() => setSecondaryChartTab('orders')}
                    className={`px-2.5 py-0.5 rounded-full font-semibold transition-all ${
                      secondaryChartTab === 'orders'
                        ? 'bg-[#465945] text-white'
                        : 'text-[#6E655D] hover:text-[#1F1A17]'
                    }`}
                  >
                    Pedidos
                  </button>
                  <button
                    type="button"
                    onClick={() => setSecondaryChartTab('commission')}
                    className={`px-2.5 py-0.5 rounded-full font-semibold transition-all ${
                      secondaryChartTab === 'commission'
                        ? 'bg-[#465945] text-white'
                        : 'text-[#6E655D] hover:text-[#1F1A17]'
                    }`}
                  >
                    Comisión
                  </button>
                  <button
                    type="button"
                    onClick={() => setSecondaryChartTab('telegram')}
                    className={`px-2.5 py-0.5 rounded-full font-semibold transition-all ${
                      secondaryChartTab === 'telegram'
                        ? 'bg-[#465945] text-white'
                        : 'text-[#6E655D] hover:text-[#1F1A17]'
                    }`}
                  >
                    Telegram
                  </button>
                </div>
              </div>

              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  {secondaryChartTab === 'orders' ? (
                    <BarChart data={data.dailySeries} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#F2ECE0" />
                      <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: '#6E655D', fontSize: 10 }} minTickGap={18} />
                      <YAxis axisLine={false} tickLine={false} tick={{ fill: '#6E655D', fontSize: 10 }} allowDecimals={false} />
                      <Tooltip
                        cursor={{ fill: '#F9F5E9' }}
                        contentStyle={{
                          borderRadius: '12px',
                          border: '1px solid #E8E1D3',
                          boxShadow: '0 6px 16px rgba(31,26,23,0.08)',
                          fontSize: '12px',
                        }}
                      />
                      <Bar dataKey="manualOrders" name="Manual" stackId="o" fill="#465945" maxBarSize={20} />
                      <Bar dataKey="clientOrders" name="Cliente" stackId="o" fill="#C11640" radius={[4, 4, 0, 0]} maxBarSize={20} />
                    </BarChart>
                  ) : secondaryChartTab === 'commission' ? (
                    <BarChart data={data.dailySeries} margin={{ top: 4, right: 4, left: -16, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#F2ECE0" />
                      <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: '#6E655D', fontSize: 10 }} minTickGap={18} />
                      <YAxis axisLine={false} tickLine={false} tick={{ fill: '#6E655D', fontSize: 10 }} />
                      <Tooltip
                        cursor={{ fill: '#F9F5E9' }}
                        contentStyle={{
                          borderRadius: '12px',
                          border: '1px solid #E8E1D3',
                          boxShadow: '0 6px 16px rgba(31,26,23,0.08)',
                          fontSize: '12px',
                        }}
                        formatter={(value: any) => [`$${Number(value).toFixed(2)}`, 'Comisión']}
                      />
                      <Bar dataKey="commission" name="Comisión" fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={22} />
                    </BarChart>
                  ) : (
                    <BarChart data={data.dailySeries} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#F2ECE0" />
                      <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: '#6E655D', fontSize: 10 }} minTickGap={18} />
                      <YAxis axisLine={false} tickLine={false} tick={{ fill: '#6E655D', fontSize: 10 }} allowDecimals={false} />
                      <Tooltip
                        cursor={{ fill: '#F9F5E9' }}
                        contentStyle={{
                          borderRadius: '12px',
                          border: '1px solid #E8E1D3',
                          boxShadow: '0 6px 16px rgba(31,26,23,0.08)',
                          fontSize: '12px',
                        }}
                      />
                      <Bar dataKey="telegramLinks" name="Vinculados" fill="#0ea5e9" radius={[4, 4, 0, 0]} maxBarSize={22} />
                    </BarChart>
                  )}
                </ResponsiveContainer>
              </div>

              {/* Últimos vinculados de Telegram solo cuando esa sub-pestaña está abierta */}
              {secondaryChartTab === 'telegram' && data.recentTelegramClients.length > 0 && (
                <div className="mt-3 pt-2.5 border-t border-[#E8E1D3]/70">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#6E655D] mb-1.5">
                    Recientes
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {data.recentTelegramClients.slice(0, 6).map((c, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-[11px] text-[#1F1A17]"
                      >
                        <i className="bi bi-telegram text-sky-600 text-[11px]" />
                        <span className="font-bold">{c.name}</span>
                        <span className="text-[#6E655D] font-mono text-[10px]">{c.phone}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import {
  WRAPPED_SLIDE_FUNNEL_ORDER,
  WRAPPED_SLIDE_META,
  type AdminWrappedFunnelStep,
  type AdminWrappedMetrics,
  type WrappedSlideKind,
} from '@/lib/store-wrapped'

interface AdminWrappedMetricsSectionProps {
  metrics?: AdminWrappedMetrics | null
  selectedStoreId: string | null
  onSelectStoreId: (id: string | null) => void
  onRefresh: () => void
  refreshing: boolean
}

type AudienceFilter = 'all' | 'logged_in' | 'guest' | 'completed'

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '—'
  if (sec < 60) return `${sec}s`
  const mins = Math.floor(sec / 60)
  const rem = sec % 60
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`
}

function formatEcuadorDateTime(iso: string): string {
  try {
    const dt = new Date(iso)
    if (Number.isNaN(dt.getTime())) return '—'
    return dt.toLocaleString('es-EC', {
      timeZone: 'America/Guayaquil',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return '—'
  }
}

export default function AdminWrappedMetricsSection({
  metrics,
  selectedStoreId,
  onSelectStoreId,
  onRefresh,
  refreshing,
}: AdminWrappedMetricsSectionProps) {
  const [audienceFilter, setAudienceFilter] = useState<AudienceFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')

  const safeMetrics: AdminWrappedMetrics = metrics || {
    summary: {
      totalViews: 0,
      uniqueViewers: 0,
      loggedInViews: 0,
      guestViews: 0,
      completedViews: 0,
      completionRate: 0,
      sharedCount: 0,
      downloadedCount: 0,
      loginClicks: 0,
      avgSlidesReached: 0,
      avgDurationSec: 0,
    },
    funnel: [],
    byStore: [],
    recentViews: [],
  }

  const selectedStoreRow = useMemo(() => {
    if (!selectedStoreId) return null
    return safeMetrics.byStore.find((s) => s.businessId === selectedStoreId) || null
  }, [selectedStoreId, safeMetrics.byStore])

  const viewsForStore = useMemo(() => {
    if (!selectedStoreId) return safeMetrics.recentViews
    return safeMetrics.recentViews.filter((v) => v.businessId === selectedStoreId)
  }, [selectedStoreId, safeMetrics.recentViews])

  const activeSummary = useMemo(() => {
    if (!selectedStoreId) return safeMetrics.summary
    const total = viewsForStore.length
    if (total === 0 && !selectedStoreRow) {
      return {
        totalViews: 0,
        uniqueViewers: 0,
        loggedInViews: 0,
        guestViews: 0,
        completedViews: 0,
        completionRate: 0,
        sharedCount: 0,
        downloadedCount: 0,
        loginClicks: 0,
        avgSlidesReached: 0,
        avgDurationSec: 0,
      }
    }

    let loginClicks = 0
    let durationSum = 0
    for (let i = 0; i < viewsForStore.length; i++) {
      if (viewsForStore[i].loginClicked) loginClicks += 1
      durationSum += viewsForStore[i].durationSec || 0
    }

    if (selectedStoreRow) {
      return {
        totalViews: selectedStoreRow.views,
        uniqueViewers: selectedStoreRow.uniqueViewers,
        loggedInViews: selectedStoreRow.loggedInViews,
        guestViews: selectedStoreRow.guestViews,
        completedViews: selectedStoreRow.completedViews,
        completionRate: selectedStoreRow.completionRate,
        sharedCount: selectedStoreRow.sharedCount,
        downloadedCount: selectedStoreRow.downloadedCount,
        loginClicks,
        avgSlidesReached: selectedStoreRow.avgSlidesReached,
        avgDurationSec: total > 0 ? Math.round(durationSum / total) : 0,
      }
    }

    const viewers = new Set<string>()
    let loggedInViews = 0
    let guestViews = 0
    let completedViews = 0
    let sharedCount = 0
    let downloadedCount = 0
    let slidesSum = 0
    for (let i = 0; i < viewsForStore.length; i++) {
      const v = viewsForStore[i]
      viewers.add(v.viewerKey)
      if (v.isLoggedIn) loggedInViews += 1
      else guestViews += 1
      if (v.completed) completedViews += 1
      if (v.shared) sharedCount += 1
      if (v.downloadedPoster) downloadedCount += 1
      slidesSum += v.maxSlideNumber
    }
    return {
      totalViews: total,
      uniqueViewers: viewers.size,
      loggedInViews,
      guestViews,
      completedViews,
      completionRate: total > 0 ? Number(((completedViews / total) * 100).toFixed(1)) : 0,
      sharedCount,
      downloadedCount,
      loginClicks,
      avgSlidesReached: total > 0 ? Number((slidesSum / total).toFixed(1)) : 0,
      avgDurationSec: total > 0 ? Math.round(durationSum / total) : 0,
    }
  }, [selectedStoreId, selectedStoreRow, viewsForStore, safeMetrics.summary])

  const activeFunnel: AdminWrappedFunnelStep[] = useMemo(() => {
    if (!selectedStoreId) return safeMetrics.funnel
    const total = viewsForStore.length
    const counts = new Map<WrappedSlideKind, number>()
    for (let i = 0; i < WRAPPED_SLIDE_FUNNEL_ORDER.length; i++) {
      counts.set(WRAPPED_SLIDE_FUNNEL_ORDER[i], 0)
    }
    for (let i = 0; i < viewsForStore.length; i++) {
      const row = viewsForStore[i]
      const seen = new Set<WrappedSlideKind>(row.visitedSlides)
      seen.add('cover')
      if (row.completed) seen.add('poster')
      seen.forEach((k) => {
        counts.set(k, (counts.get(k) || 0) + 1)
      })
    }
    return WRAPPED_SLIDE_FUNNEL_ORDER.map((slideKey) => {
      const count = counts.get(slideKey) || 0
      return {
        slideKey,
        label: WRAPPED_SLIDE_META[slideKey].label,
        shortLabel: WRAPPED_SLIDE_META[slideKey].shortLabel,
        count,
        percent: total > 0 ? Number(((count / total) * 100).toFixed(1)) : 0,
      }
    })
  }, [selectedStoreId, viewsForStore, safeMetrics.funnel])

  const filteredViews = useMemo(() => {
    let list = viewsForStore
    if (audienceFilter === 'logged_in') {
      list = list.filter((v) => v.isLoggedIn)
    } else if (audienceFilter === 'guest') {
      list = list.filter((v) => !v.isLoggedIn)
    } else if (audienceFilter === 'completed') {
      list = list.filter((v) => v.completed)
    }

    const q = searchQuery.trim().toLowerCase()
    if (q) {
      list = list.filter((v) => {
        const hay = [
          v.clientName || 'invitado',
          v.clientPhone || '',
          v.businessName || '',
          v.businessUsername || '',
          v.maxSlideLabel || '',
        ]
          .join(' ')
          .toLowerCase()
        return hay.indexOf(q) !== -1
      })
    }
    return list
  }, [viewsForStore, audienceFilter, searchQuery])

  const selectedStoreLabel =
    selectedStoreRow?.businessName ||
    (selectedStoreId && viewsForStore[0]?.businessName) ||
    selectedStoreId

  return (
    <section className="bg-white rounded-3xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.04)] p-4 sm:p-5 space-y-4">
      {/* Cabecera */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-2xl bg-gradient-to-br from-[#C11640] to-[#D57713] text-white flex items-center justify-center shrink-0 shadow-sm">
            <i className="bi bi-stars text-sm" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm sm:text-base font-black text-[#1F1A17] tracking-tight leading-tight">
                Métricas de Wrapped
              </h2>
              {selectedStoreId && (
                <button
                  type="button"
                  onClick={() => onSelectStoreId(null)}
                  className="!min-h-[28px] inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#465945] text-white text-[10px] font-bold hover:bg-[#374736] transition-colors"
                  title="Ver todas las tiendas"
                >
                  <span className="max-w-[140px] truncate">{selectedStoreLabel}</span>
                  <i className="bi bi-x" />
                </button>
              )}
            </div>
            <p className="text-[11px] text-[#6E655D] mt-0.5">
              Quién abrió el Wrapped, hasta qué diapositiva llegó y cómo interactuó
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {safeMetrics.byStore.length > 0 && (
            <select
              value={selectedStoreId || ''}
              onChange={(e) => onSelectStoreId(e.target.value || null)}
              aria-label="Filtrar Wrapped por tienda"
              className="px-3 py-1.5 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-xs font-semibold text-[#1F1A17] focus:outline-none cursor-pointer max-w-[200px]"
            >
              <option value="">Todas las tiendas</option>
              {safeMetrics.byStore.map((store) => (
                <option key={store.businessId} value={store.businessId}>
                  {store.businessName} ({store.views})
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="!min-h-[32px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-bold shadow-xs transition-all disabled:opacity-60"
          >
            <i className={`bi bi-arrow-clockwise ${refreshing ? 'animate-spin' : ''}`} />
            <span>Actualizar</span>
          </button>
        </div>
      </div>

      {/* 4 KPIs compactos */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <div className="rounded-2xl bg-[#F9F5E9] border border-[#E8E1D3] px-3.5 py-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[#6E655D]">Vistas Wrapped</span>
            <i className="bi bi-play-circle-fill text-sm text-[#C11640]" />
          </div>
          <p className="text-xl font-black text-[#1F1A17] tabular-nums mt-0.5 leading-tight">
            {activeSummary.totalViews.toLocaleString('es-EC')}
          </p>
          <p className="text-[11px] text-[#6E655D] mt-0.5 tabular-nums">
            {activeSummary.uniqueViewers.toLocaleString('es-EC')} personas únicas
          </p>
        </div>

        <div className="rounded-2xl bg-[#F9F5E9] border border-[#E8E1D3] px-3.5 py-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[#6E655D]">Completaron</span>
            <i className="bi bi-check-circle-fill text-sm text-[#465945]" />
          </div>
          <p className="text-xl font-black text-[#1F1A17] tabular-nums mt-0.5 leading-tight">
            {activeSummary.completionRate}%
          </p>
          <p className="text-[11px] text-[#6E655D] mt-0.5 tabular-nums">
            {activeSummary.completedViews.toLocaleString('es-EC')} · prom. {activeSummary.avgSlidesReached} slides
          </p>
        </div>

        <div className="rounded-2xl bg-[#F9F5E9] border border-[#E8E1D3] px-3.5 py-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[#6E655D]">Audiencia</span>
            <i className="bi bi-people-fill text-sm text-[#465945]" />
          </div>
          <p className="text-xl font-black text-[#1F1A17] tabular-nums mt-0.5 leading-tight">
            {activeSummary.loggedInViews.toLocaleString('es-EC')}
            <span className="text-xs font-semibold text-[#6E655D] ml-1">log.</span>
          </p>
          <p className="text-[11px] text-[#6E655D] mt-0.5 tabular-nums">
            {activeSummary.guestViews.toLocaleString('es-EC')} invitados · {activeSummary.loginClicks} clics login
          </p>
        </div>

        <div className="rounded-2xl bg-[#F9F5E9] border border-[#E8E1D3] px-3.5 py-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[#6E655D]">Interacción</span>
            <i className="bi bi-share-fill text-sm text-[#D57713]" />
          </div>
          <p className="text-xl font-black text-[#1F1A17] tabular-nums mt-0.5 leading-tight">
            {(activeSummary.sharedCount + activeSummary.downloadedCount).toLocaleString('es-EC')}
          </p>
          <p className="text-[11px] text-[#6E655D] mt-0.5 tabular-nums">
            {activeSummary.sharedCount} comp. · {activeSummary.downloadedCount} PNG ·{' '}
            {formatDuration(activeSummary.avgDurationSec)}
          </p>
        </div>
      </div>

      {/* Embudo de diapositivas + Vistas por tienda */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5 rounded-2xl border border-[#E8E1D3] bg-[#FFFFFF] p-4 space-y-3">
          <div>
            <h3 className="text-xs sm:text-sm font-extrabold text-[#1F1A17] tracking-tight">
              Embudo de diapositivas
            </h3>
            <p className="text-[11px] text-[#6E655D]">
              Cuántas vistas llegaron a cada diapositiva
            </p>
          </div>

          {activeSummary.totalViews === 0 ? (
            <div className="py-6 text-center text-xs text-[#6E655D]">
              Aún no hay vistas registradas en este período.
            </div>
          ) : (
            <div className="space-y-2">
              {activeFunnel.map((step) => {
                const isFinal = step.slideKey === 'poster'
                const isPersonal =
                  step.slideKey === 'personal_summary' || step.slideKey === 'personal_favorite'
                const barColor = isFinal
                  ? '#465945'
                  : isPersonal
                  ? '#D57713'
                  : '#C11640'
                return (
                  <div key={step.slideKey} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-bold text-[#1F1A17] truncate">
                        {step.shortLabel}
                      </span>
                      <span className="text-[#6E655D] tabular-nums shrink-0">
                        <strong className="text-[#1F1A17]">{step.count}</strong> · {step.percent}%
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-[#F2ECE0] overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${step.count > 0 ? Math.max(3, Math.min(100, step.percent)) : 0}%`,
                          backgroundColor: barColor,
                        }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div className="lg:col-span-7 rounded-2xl border border-[#E8E1D3] bg-[#FFFFFF] overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#E8E1D3]/70 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#1F1A17] tracking-tight">
                Vistas por tienda
              </h3>
              <p className="text-[11px] text-[#6E655D]">
                Haz clic en una tienda para filtrar el detalle
              </p>
            </div>
            <span className="px-2 py-0.5 rounded-full bg-[#F2ECE0] text-[10px] font-bold text-[#6E655D] tabular-nums">
              {safeMetrics.byStore.length}
            </span>
          </div>

          <div className="overflow-x-auto overflow-y-auto max-h-[270px]">
            <table className="min-w-full divide-y divide-[#E8E1D3]/60">
              <thead className="bg-[#F9F5E9] sticky top-0 z-10">
                <tr>
                  <th className="px-3.5 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                    Tienda
                  </th>
                  <th className="px-2.5 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                    Vistas
                  </th>
                  <th className="px-2.5 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                    Únicas
                  </th>
                  <th className="px-2.5 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                    Comp. %
                  </th>
                  <th className="px-3 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                    Acciones
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E8E1D3]/50 bg-white">
                {safeMetrics.byStore.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-xs text-[#6E655D]">
                      Todavía no hay vistas de Wrapped en este rango de fechas.
                    </td>
                  </tr>
                ) : (
                  safeMetrics.byStore.map((store) => {
                    const isSelected = selectedStoreId === store.businessId
                    return (
                      <tr
                        key={store.businessId}
                        onClick={() =>
                          onSelectStoreId(isSelected ? null : store.businessId)
                        }
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-[#F9F5E9]' : 'hover:bg-[#F9F5E9]/60'
                        }`}
                      >
                        <td className="px-3.5 py-2 whitespace-nowrap">
                          <div className="flex items-center gap-2 min-w-0">
                            {store.businessImage ? (
                              <img
                                src={store.businessImage}
                                alt={store.businessName}
                                className="w-6 h-6 rounded-lg object-cover border border-[#E8E1D3] shrink-0"
                                loading="lazy"
                              />
                            ) : (
                              <div className="w-6 h-6 rounded-lg bg-[#F2ECE0] text-[#465945] flex items-center justify-center text-[10px] font-black shrink-0">
                                {store.businessName.slice(0, 1).toUpperCase()}
                              </div>
                            )}
                            <div className="min-w-0">
                              <span className="block text-xs font-bold text-[#1F1A17] truncate max-w-[160px]">
                                {store.businessName}
                              </span>
                              <span className="block text-[10px] text-[#6E655D] tabular-nums">
                                {store.loggedInViews} log. · {store.guestViews} inv.
                              </span>
                            </div>
                          </div>
                        </td>
                        <td className="px-2.5 py-2 text-right text-xs font-black text-[#1F1A17] tabular-nums">
                          {store.views}
                        </td>
                        <td className="px-2.5 py-2 text-right text-xs font-semibold text-[#6E655D] tabular-nums">
                          {store.uniqueViewers}
                        </td>
                        <td className="px-2.5 py-2 text-right tabular-nums">
                          <span
                            className={`inline-block px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                              store.completionRate >= 50
                                ? 'bg-[#465945]/12 text-[#465945]'
                                : 'bg-[#F2ECE0] text-[#1F1A17]'
                            }`}
                          >
                            {store.completionRate}%
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right text-[10px] font-semibold text-[#6E655D] tabular-nums whitespace-nowrap">
                          {store.sharedCount > 0 && (
                            <span className="mr-2 text-[#C11640]">
                              <i className="bi bi-share-fill mr-0.5" />
                              {store.sharedCount}
                            </span>
                          )}
                          {store.downloadedCount > 0 && (
                            <span className="text-[#D57713]">
                              <i className="bi bi-download mr-0.5" />
                              {store.downloadedCount}
                            </span>
                          )}
                          {store.sharedCount === 0 && store.downloadedCount === 0 && '—'}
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

      {/* Tabla principal: Quién lo vio y hasta qué diapositiva llegó */}
      <div className="rounded-2xl border border-[#E8E1D3] overflow-hidden">
        <div className="px-4 py-3 border-b border-[#E8E1D3]/70 bg-[#FFFFFF] flex flex-col md:flex-row md:items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#1F1A17] tracking-tight mr-1">
              Detalle de visualizaciones
            </h3>
            <span className="px-2 py-0.5 rounded-full bg-[#F2ECE0] text-[10px] font-bold text-[#6E655D] tabular-nums">
              {filteredViews.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center bg-[#F9F5E9] p-0.5 rounded-full border border-[#E8E1D3] text-[11px] overflow-x-auto">
              {(
                [
                  { id: 'all', label: 'Todos' },
                  { id: 'logged_in', label: 'Loggeados' },
                  { id: 'guest', label: 'Invitados' },
                  { id: 'completed', label: 'Completaron' },
                ] as Array<{ id: AudienceFilter; label: string }>
              ).map((chip) => {
                const active = audienceFilter === chip.id
                return (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => setAudienceFilter(chip.id)}
                    className={`!min-h-[28px] shrink-0 px-2.5 py-1 rounded-full font-semibold transition-all ${
                      active
                        ? 'bg-[#465945] text-white'
                        : 'text-[#6E655D] hover:text-[#1F1A17]'
                    }`}
                  >
                    {chip.label}
                  </button>
                )
              })}
            </div>

            <div className="relative flex-1 sm:w-52">
              <i className="bi bi-search absolute left-3 top-1/2 -translate-y-1/2 text-[11px] text-[#6E655D]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar usuario, tel. o tienda..."
                className="w-full pl-8 pr-7 py-1.5 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-xs text-[#1F1A17] placeholder:text-[#6E655D]/70 focus:outline-none focus:ring-2 focus:ring-[#C11640]/20 focus:border-[#C11640]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Limpiar búsqueda"
                  className="!min-h-[24px] absolute right-2 top-1/2 -translate-y-1/2 text-[#6E655D] hover:text-[#1F1A17]"
                >
                  <i className="bi bi-x-circle-fill text-xs" />
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto overflow-y-auto max-h-[440px]">
          <table className="min-w-full divide-y divide-[#E8E1D3]/60">
            <thead className="bg-[#F9F5E9] sticky top-0 z-10">
              <tr>
                <th className="px-4 py-2.5 text-left text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                  Usuario
                </th>
                <th className="px-3 py-2.5 text-left text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                  Tienda
                </th>
                <th className="px-3 py-2.5 text-left text-[10px] font-bold uppercase tracking-wider text-[#6E655D] min-w-[200px]">
                  Avance (hasta dónde llegó)
                </th>
                <th className="px-3 py-2.5 text-left text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                  Interacción
                </th>
                <th className="px-4 py-2.5 text-right text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                  Fecha
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E8E1D3]/50 bg-white">
              {filteredViews.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-xs text-[#6E655D]">
                    No hay visualizaciones que coincidan con los filtros actuales.
                  </td>
                </tr>
              ) : (
                filteredViews.map((row) => {
                  const totalSegs = Math.max(1, Math.min(10, row.totalSlides))
                  const filledSegs = Math.max(1, Math.min(totalSegs, row.maxSlideNumber))
                  const displayName = row.isLoggedIn
                    ? row.clientName || row.clientPhone || 'Cliente'
                    : 'Invitado'

                  return (
                    <tr key={row.viewId} className="hover:bg-[#F9F5E9]/50 transition-colors">
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            {row.clientId ? (
                              <Link
                                href={`/profile/${row.clientId}`}
                                className="text-xs font-extrabold text-[#1F1A17] hover:text-[#C11640] hover:underline transition-colors"
                              >
                                {displayName}
                              </Link>
                            ) : (
                              <span className="text-xs font-extrabold text-[#1F1A17]">
                                {displayName}
                              </span>
                            )}
                            <span
                              className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold ${
                                row.isLoggedIn
                                  ? 'bg-[#465945] text-white'
                                  : 'bg-[#F2ECE0] text-[#6E655D]'
                              }`}
                            >
                              {row.isLoggedIn ? 'Cliente' : 'Invitado'}
                            </span>
                            {row.hasPersonalData &&
                              typeof row.personalOrdersCount === 'number' &&
                              row.personalOrdersCount > 0 && (
                                <span className="px-1.5 py-0.5 rounded-full bg-[#D57713]/15 text-[#9B5509] text-[9px] font-bold tabular-nums">
                                  {row.personalOrdersCount} ped.
                                </span>
                              )}
                          </div>
                          <div className="text-[10px] font-mono text-[#6E655D] tabular-nums">
                            {row.clientPhone || (row.visitorId ? `id: ${row.visitorId.slice(-8)}` : '—')}
                          </div>
                        </div>
                      </td>

                      <td className="px-3 py-3 whitespace-nowrap">
                        <div className="text-xs font-bold text-[#1F1A17] max-w-[140px] truncate">
                          {row.businessName}
                        </div>
                        <span className="inline-flex items-center gap-1 text-[10px] text-[#6E655D]">
                          <i
                            className={`bi ${
                              row.entrySource === 'direct_link' ? 'bi-link-45deg' : 'bi-card-heading'
                            }`}
                          />
                          {row.entrySource === 'direct_link' ? 'Link' : 'Banner'}
                        </span>
                      </td>

                      <td className="px-3 py-3">
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-1">
                            {Array.from({ length: totalSegs }).map((_, idx) => {
                              const filled = idx < filledSegs
                              return (
                                <span
                                  key={idx}
                                  className={`h-1.5 flex-1 rounded-full ${
                                    filled
                                      ? row.completed
                                        ? 'bg-[#465945]'
                                        : 'bg-[#C11640]'
                                      : 'bg-[#E8E1D3]'
                                  }`}
                                />
                              )
                            })}
                          </div>
                          <div className="flex items-center gap-1.5 text-[11px] tabular-nums">
                            <span
                              className={`font-black ${
                                row.completed ? 'text-[#465945]' : 'text-[#C11640]'
                              }`}
                            >
                              {row.maxSlideNumber}/{row.totalSlides}
                            </span>
                            <span className="text-[#6E655D]">·</span>
                            <span className="font-semibold text-[#1F1A17] truncate max-w-[170px]">
                              {row.maxSlideLabel}
                            </span>
                          </div>
                        </div>
                      </td>

                      <td className="px-3 py-3 whitespace-nowrap">
                        <div className="flex flex-wrap items-center gap-1">
                          {row.shared && (
                            <span className="px-2 py-0.5 rounded-full bg-[#C11640]/12 text-[#C11640] text-[10px] font-bold">
                              Compartió
                            </span>
                          )}
                          {row.downloadedPoster && (
                            <span className="px-2 py-0.5 rounded-full bg-[#D57713]/15 text-[#9B5509] text-[10px] font-bold">
                              Descargó
                            </span>
                          )}
                          {row.loginClicked && (
                            <span className="px-2 py-0.5 rounded-full bg-[#465945]/12 text-[#465945] text-[10px] font-bold">
                              Clic login
                            </span>
                          )}
                          <span className="px-2 py-0.5 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-[10px] font-semibold text-[#6E655D] tabular-nums">
                            {formatDuration(row.durationSec)}
                          </span>
                        </div>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap text-right text-[11px] font-semibold text-[#6E655D] tabular-nums">
                        {formatEcuadorDateTime(row.lastSeenAt)}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}

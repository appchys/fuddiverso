'use client'

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { auth } from '@/lib/firebase'
import type { AiAgentDiarySummary, AiAgentLogEntry } from '@/lib/ai-agent-logs'

interface StoreOption {
  id: string
  name: string
  username: string
}

interface AiAgentDiaryPanelProps {
  businessId?: string
  isAdmin?: boolean
  onRuleCreated?: () => void
}

type FilterMode = 'all' | 'pending' | 'errors' | 'corrected' | 'system_error'

function getLocalTodayKey(): string {
  const now = new Date()
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Guayaquil',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
  return parts
}

function getLocalYesterdayKey(): string {
  const d = new Date(Date.now() - 24 * 60 * 60 * 1000)
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Guayaquil',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d)
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function providerStyle(provider?: string): { label: string; badgeClass: string } {
  const p = String(provider || '').toLowerCase()
  if (p === 'gemini') {
    return { label: 'Gemini', badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200' }
  }
  if (p === 'groq') {
    return { label: 'Groq', badgeClass: 'bg-amber-50 text-amber-800 border-amber-200' }
  }
  if (p === 'mistral') {
    return { label: 'Mistral', badgeClass: 'bg-orange-50 text-orange-700 border-orange-200' }
  }
  if (p === 'openrouter') {
    return { label: 'OpenRouter', badgeClass: 'bg-violet-50 text-violet-700 border-violet-200' }
  }
  if (p === 'moonshot') {
    return { label: 'Moonshot', badgeClass: 'bg-sky-50 text-sky-700 border-sky-200' }
  }
  return { label: provider || 'Sin IA', badgeClass: 'bg-slate-100 text-slate-600 border-slate-200' }
}

export function AiAgentDiaryPanel({
  businessId: fixedBusinessId,
  isAdmin = false,
  onRuleCreated,
}: AiAgentDiaryPanelProps) {
  const [stores, setStores] = useState<StoreOption[]>([])
  const [selectedBusinessId, setSelectedBusinessId] = useState<string>(fixedBusinessId || '')
  const [dateKey, setDateKey] = useState<string>(() => getLocalTodayKey())
  const [logs, setLogs] = useState<AiAgentLogEntry[]>([])
  const [summary, setSummary] = useState<AiAgentDiarySummary | null>(null)
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [toastMsg, setToastMsg] = useState<string | null>(null)

  const [searchQuery, setSearchQuery] = useState('')
  const [filterMode, setFilterMode] = useState<FilterMode>('all')
  const [expandedContextIds, setExpandedContextIds] = useState<Record<string, boolean>>({})

  // Estado del formulario inline de corrección
  const [correctingLogId, setCorrectingLogId] = useState<string | null>(null)
  const [feedbackInput, setFeedbackInput] = useState('')
  const [correctionInput, setCorrectionInput] = useState('')
  const [correctionScope, setCorrectionScope] = useState<'store' | 'global'>('store')
  const [submittingId, setSubmittingId] = useState<string | null>(null)

  const effectiveBusinessId = fixedBusinessId || selectedBusinessId

  const buildAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    if (isAdmin) {
      return { 'x-fuddi-admin': 'authenticated' }
    }
    const token = await auth.currentUser?.getIdToken()
    return token ? { Authorization: `Bearer ${token}` } : {}
  }, [isAdmin])

  // En modo admin, cargar lista de tiendas disponibles
  useEffect(() => {
    if (!isAdmin || fixedBusinessId) return
    let cancelled = false
    const loadStores = async () => {
      try {
        const res = await fetch('/api/ai-agent/logs?listStores=true', {
          headers: { 'x-fuddi-admin': 'authenticated' },
        })
        const data = await res.json()
        if (!cancelled && res.ok && Array.isArray(data.stores)) {
          setStores(data.stores)
          if (data.stores.length > 0 && !selectedBusinessId) {
            setSelectedBusinessId(data.stores[0].id)
          }
        }
      } catch {
        // silencioso
      }
    }
    void loadStores()
    return () => {
      cancelled = true
    }
  }, [isAdmin, fixedBusinessId, selectedBusinessId])

  const loadLogs = useCallback(async () => {
    if (!effectiveBusinessId) return
    setLoading(true)
    setErrorMsg(null)
    try {
      const headers = await buildAuthHeaders()
      const res = await fetch(
        `/api/ai-agent/logs?businessId=${encodeURIComponent(effectiveBusinessId)}&date=${encodeURIComponent(dateKey)}`,
        { headers }
      )
      const data = await res.json()
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'No se pudo cargar el diario de Iris')
      }
      setLogs(Array.isArray(data.logs) ? data.logs : [])
      setSummary(data.summary || null)
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error cargando el diario')
    } finally {
      setLoading(false)
    }
  }, [effectiveBusinessId, dateKey, buildAuthHeaders])

  useEffect(() => {
    void loadLogs()
  }, [loadLogs])

  const showToast = (msg: string) => {
    setToastMsg(msg)
    setTimeout(() => setToastMsg(null), 4500)
  }

  const handleMarkOk = async (log: AiAgentLogEntry) => {
    if (!effectiveBusinessId) return
    setSubmittingId(log.id)
    setErrorMsg(null)
    try {
      const headers = await buildAuthHeaders()
      const res = await fetch('/api/ai-agent/logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          businessId: effectiveBusinessId,
          logId: log.id,
          action: 'mark_ok',
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error || 'No se pudo marcar como correcto')

      setLogs((prev) =>
        prev.map((item) =>
          item.id === log.id
            ? { ...item, review: { ...item.review, status: 'ok', reviewedAtMillis: Date.now() } }
            : item
        )
      )
      showToast('Respuesta marcada como correcta.')
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error guardando revisión')
    } finally {
      setSubmittingId(null)
    }
  }

  const handleMarkErrorOnly = async (log: AiAgentLogEntry) => {
    if (!effectiveBusinessId) return
    setSubmittingId(log.id)
    setErrorMsg(null)
    try {
      const headers = await buildAuthHeaders()
      const res = await fetch('/api/ai-agent/logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          businessId: effectiveBusinessId,
          logId: log.id,
          action: 'mark_error',
          feedback: feedbackInput.trim() || 'Error reportado desde el diario',
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error || 'No se pudo reportar el error')

      setLogs((prev) =>
        prev.map((item) =>
          item.id === log.id
            ? {
                ...item,
                review: {
                  ...item.review,
                  status: 'error',
                  feedback: feedbackInput.trim() || 'Error reportado desde el diario',
                  reviewedAtMillis: Date.now(),
                },
              }
            : item
        )
      )
      setCorrectingLogId(null)
      setFeedbackInput('')
      setCorrectionInput('')
      showToast('Registro marcado con error.')
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error guardando reporte')
    } finally {
      setSubmittingId(null)
    }
  }

  const handleSaveCorrection = async (log: AiAgentLogEntry) => {
    if (!effectiveBusinessId || !correctionInput.trim()) return
    setSubmittingId(log.id)
    setErrorMsg(null)
    try {
      const headers = await buildAuthHeaders()
      const res = await fetch('/api/ai-agent/logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          businessId: effectiveBusinessId,
          logId: log.id,
          action: 'correct',
          feedback: feedbackInput.trim() || undefined,
          correctionInstruction: correctionInput.trim(),
          scope: isAdmin ? correctionScope : 'store',
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error || 'No se pudo guardar la corrección')

      setLogs((prev) =>
        prev.map((item) =>
          item.id === log.id
            ? {
                ...item,
                review: {
                  status: 'corrected',
                  feedback: feedbackInput.trim() || correctionInput.trim(),
                  correctionRuleId: data.rule?.id || null,
                  correctionRuleText: data.rule?.rule || correctionInput.trim(),
                  correctionScope: data.scope || 'store',
                  reviewedAtMillis: Date.now(),
                },
              }
            : item
        )
      )
      setCorrectingLogId(null)
      setFeedbackInput('')
      setCorrectionInput('')
      setCorrectionScope('store')
      showToast(
        `Iris aprendió la corrección${data.scope === 'global' ? ' (Global)' : ''}: "${data.rule?.rule || ''}"`
      )
      onRuleCreated?.()
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error guardando corrección')
    } finally {
      setSubmittingId(null)
    }
  }

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return logs.filter((log) => {
      if (filterMode === 'pending' && (log.review?.status || 'pending') !== 'pending') return false
      if (filterMode === 'errors' && log.review?.status !== 'error') return false
      if (filterMode === 'corrected' && log.review?.status !== 'corrected') return false
      if (filterMode === 'system_error' && log.status !== 'error' && log.status !== 'discarded') {
        return false
      }
      if (!q) return true
      const haystack = [
        log.customerName,
        log.customerPhone,
        log.incomingText,
        log.reply,
        log.reasoning,
        log.provider,
        log.model,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [logs, filterMode, searchQuery])

  const todayKey = getLocalTodayKey()
  const yesterdayKey = getLocalYesterdayKey()

  return (
    <div className="space-y-4">
      {/* Encabezado y controles de fecha / tienda */}
      <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-black text-gray-900 tracking-tight leading-tight flex items-center gap-2">
              <i className="bi bi-journal-text text-violet-600" />
              Diario de Iris (Logs detallados)
            </h3>
            <p className="text-xs font-medium text-gray-500 mt-0.5 leading-relaxed">
              Revisa cada mensaje que respondió Iris, qué modelo IA usó, por qué dio esa respuesta y corrige errores al instante.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void loadLogs()}
            disabled={loading || !effectiveBusinessId}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50 transition-colors"
          >
            <i className={`bi bi-arrow-clockwise ${loading ? 'animate-spin' : ''}`} />
            Actualizar
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && !fixedBusinessId && (
            <select
              value={selectedBusinessId}
              onChange={(e) => setSelectedBusinessId(e.target.value)}
              className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-bold text-gray-900 focus:outline-none focus:ring-2 focus:ring-violet-500"
            >
              {stores.length === 0 && <option value="">Cargando tiendas...</option>}
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.username ? `(@${s.username})` : ''}
                </option>
              ))}
            </select>
          )}

          <div className="inline-flex items-center rounded-xl bg-white border border-slate-200 p-0.5">
            <button
              type="button"
              onClick={() => setDateKey(todayKey)}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors ${
                dateKey === todayKey
                  ? 'bg-violet-600 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              Hoy
            </button>
            <button
              type="button"
              onClick={() => setDateKey(yesterdayKey)}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors ${
                dateKey === yesterdayKey
                  ? 'bg-violet-600 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              Ayer
            </button>
          </div>

          <input
            type="date"
            value={dateKey}
            onChange={(e) => e.target.value && setDateKey(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-violet-500"
          />

          <div className="relative flex-1 min-w-[180px]">
            <i className="bi bi-search absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar por cliente, teléfono, mensaje o motivo..."
              className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-medium text-gray-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-500"
            />
          </div>
        </div>

        {/* KPIs del día */}
        {summary && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
            <div className="p-2.5 rounded-xl bg-white border border-slate-200">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Interacciones</p>
              <p className="text-lg font-black text-gray-900 leading-tight mt-0.5">{summary.total}</p>
              <p className="text-[10px] font-medium text-slate-500">
                {summary.sent} enviadas · {summary.suggested} sugeridas
              </p>
            </div>
            <div className="p-2.5 rounded-xl bg-white border border-slate-200">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Modelos IA</p>
              <div className="flex flex-wrap gap-1 mt-1">
                {Object.keys(summary.byProvider).length === 0 ? (
                  <span className="text-xs font-medium text-slate-400">—</span>
                ) : (
                  Object.entries(summary.byProvider).map(([prov, count]) => {
                    const st = providerStyle(prov)
                    return (
                      <span
                        key={prov}
                        className={`px-1.5 py-0.5 rounded-md border text-[10px] font-bold ${st.badgeClass}`}
                      >
                        {st.label}: {count}
                      </span>
                    )
                  })
                )}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-white border border-slate-200">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Corregidas</p>
              <p className="text-lg font-black text-emerald-700 leading-tight mt-0.5">{summary.corrected}</p>
              <p className="text-[10px] font-medium text-slate-500">
                {summary.reviewedOk} marcadas OK
              </p>
            </div>
            <div className="p-2.5 rounded-xl bg-white border border-slate-200">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Con error / Fallo</p>
              <p className="text-lg font-black text-rose-600 leading-tight mt-0.5">
                {summary.flaggedErrors + summary.errors}
              </p>
              <p className="text-[10px] font-medium text-slate-500">
                {summary.discarded} descartadas
              </p>
            </div>
          </div>
        )}

        {/* Filtros de estado */}
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: 'Todos' },
              { id: 'pending', label: 'Sin revisar' },
              { id: 'errors', label: 'Con error' },
              { id: 'corrected', label: 'Corregidos' },
              { id: 'system_error', label: 'Descartados / Fallos' },
            ] as Array<{ id: FilterMode; label: string }>
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilterMode(f.id)}
              className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors ${
                filterMode === f.id
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Mensajes de feedback */}
      {toastMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800 flex items-center gap-2">
          <i className="bi bi-check-circle-fill text-emerald-600" />
          <span>{toastMsg}</span>
        </div>
      )}
      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-700 flex items-center gap-2">
          <i className="bi bi-exclamation-triangle-fill text-rose-600" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Lista de registros */}
      {loading ? (
        <div className="py-12 text-center text-xs font-semibold text-slate-500">
          <i className="bi bi-arrow-repeat animate-spin text-lg block mb-2 text-violet-600" />
          Cargando diario de Iris...
        </div>
      ) : filteredLogs.length === 0 ? (
        <div className="py-12 px-4 text-center rounded-2xl border border-dashed border-slate-300 bg-white">
          <i className="bi bi-journal-bookmark text-3xl text-slate-300 block mb-2" />
          <p className="text-sm font-black text-gray-900 tracking-tight">
            No hay registros para mostrar en esta fecha
          </p>
          <p className="text-xs font-medium text-gray-500 mt-1 max-w-md mx-auto leading-relaxed">
            Cada vez que Iris responda o sugiera un mensaje por WhatsApp o Instagram, aparecerá aquí con su razonamiento detallado.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredLogs.map((log) => {
            const pStyle = providerStyle(log.provider)
            const isExpanded = Boolean(expandedContextIds[log.id])
            const isCorrecting = correctingLogId === log.id
            const isBusy = submittingId === log.id
            const reviewStatus = log.review?.status || 'pending'

            return (
              <div
                key={log.id}
                className={`rounded-2xl border bg-white p-4 space-y-3 transition-all ${
                  reviewStatus === 'error'
                    ? 'border-rose-300 ring-1 ring-rose-100'
                    : reviewStatus === 'corrected'
                    ? 'border-emerald-300 ring-1 ring-emerald-100'
                    : 'border-slate-200'
                }`}
              >
                {/* Cabecera de la entrada */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="text-[11px] font-black text-slate-500 bg-slate-100 px-2 py-0.5 rounded-lg">
                      {log.timeLabel}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold border ${
                        log.channel === 'instagram'
                          ? 'bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      }`}
                    >
                      <i className={log.channel === 'instagram' ? 'bi bi-instagram' : 'bi bi-whatsapp'} />
                      {log.channel === 'instagram' ? 'Instagram' : 'WhatsApp'}
                    </span>
                    <span className="text-sm font-black text-gray-900 tracking-tight truncate">
                      {log.customerName}
                    </span>
                    {log.customerPhone && (
                      <span className="text-[11px] font-medium text-slate-500">{log.customerPhone}</span>
                    )}
                    <span
                      className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md ${
                        log.contextSnapshot?.isRegisteredClient
                          ? 'bg-sky-50 text-sky-700'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {log.contextSnapshot?.isRegisteredClient ? 'Registrado' : 'Nuevo'}
                    </span>
                    {Array.isArray(log.contextSnapshot?.chatLabels) &&
                      log.contextSnapshot.chatLabels.map((lbl) => (
                        <span
                          key={lbl}
                          className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200/80"
                        >
                          <i className="bi bi-tag-fill text-[9px]" />
                          {lbl}
                        </span>
                      ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10px] font-bold ${pStyle.badgeClass}`}
                      title={log.model || ''}
                    >
                      <i className="bi bi-cpu" />
                      {pStyle.label}
                      {log.model ? ` · ${log.model}` : ''}
                    </span>
                    <span className="text-[10px] font-semibold text-slate-400">
                      {formatDuration(log.durationMs)}
                    </span>
                    {log.status === 'sent' && (
                      <span className="px-2 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 text-[10px] font-bold">
                        Enviado
                      </span>
                    )}
                    {log.status === 'suggested' && (
                      <span className="px-2 py-0.5 rounded-lg bg-sky-50 text-sky-700 text-[10px] font-bold">
                        {log.source === 'test' ? 'Prueba' : 'Sugerencia'}
                      </span>
                    )}
                    {log.status === 'discarded' && (
                      <span className="px-2 py-0.5 rounded-lg bg-amber-50 text-amber-800 text-[10px] font-bold">
                        Descartado
                      </span>
                    )}
                    {log.status === 'error' && (
                      <span className="px-2 py-0.5 rounded-lg bg-rose-50 text-rose-700 text-[10px] font-bold">
                        Error técnico
                      </span>
                    )}
                  </div>
                </div>

                {/* Mensaje del cliente vs Respuesta de Iris */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                      Cliente escribió
                    </p>
                    <p className="text-xs font-medium text-gray-800 whitespace-pre-wrap leading-relaxed">
                      {log.incomingText || '(sin texto)'}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-violet-50/50 border border-violet-200/70">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-violet-600 mb-1">
                      Iris respondió
                    </p>
                    {log.reply ? (
                      <p className="text-xs font-medium text-gray-900 whitespace-pre-wrap leading-relaxed">
                        {log.reply}
                      </p>
                    ) : (
                      <p className="text-xs font-semibold text-rose-600">
                        {log.statusDetail || 'No se pudo generar respuesta'}
                      </p>
                    )}
                  </div>
                </div>

                {/* Por qué dio esa respuesta */}
                <div className="p-3 rounded-xl bg-amber-50/60 border border-amber-200/80 flex items-start gap-2">
                  <i className="bi bi-lightbulb-fill text-amber-500 text-sm shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-[10px] font-black uppercase tracking-wider text-amber-800">
                      Por qué dio esta respuesta
                    </p>
                    <p className="text-xs font-medium text-amber-950 leading-relaxed mt-0.5">
                      {log.reasoning ||
                        'El modelo no devolvió bloque de razonamiento en esta respuesta.'}
                    </p>
                    {log.statusDetail && log.status !== 'sent' && (
                      <p className="text-[11px] font-semibold text-rose-700 mt-1">
                        Detalle de estado: {log.statusDetail}
                      </p>
                    )}
                  </div>
                </div>

                {/* Banner si ya fue revisado / corregido */}
                {reviewStatus === 'corrected' && (
                  <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 space-y-1">
                    <p className="text-[11px] font-black text-emerald-800 flex items-center gap-1.5">
                      <i className="bi bi-patch-check-fill text-emerald-600" />
                      Corregido y aprendido por Iris
                      {log.review.correctionScope === 'global' ? ' (Regla Global)' : ' (Regla de Tienda)'}
                    </p>
                    {log.review.feedback && (
                      <p className="text-xs font-medium text-emerald-900">
                        <span className="font-bold">Error señalado:</span> {log.review.feedback}
                      </p>
                    )}
                    {log.review.correctionRuleText && (
                      <p className="text-xs font-semibold text-emerald-950 bg-white/70 px-2.5 py-1.5 rounded-lg border border-emerald-200/80">
                        Regla guardada: &ldquo;{log.review.correctionRuleText}&rdquo;
                      </p>
                    )}
                  </div>
                )}

                {reviewStatus === 'error' && (
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-medium text-rose-800 flex items-center gap-2">
                    <i className="bi bi-flag-fill text-rose-600" />
                    <span>
                      <strong>Error reportado:</strong> {log.review.feedback || 'Sin detalle'}
                    </span>
                  </div>
                )}

                {/* Detalles técnicos y contexto desplegable */}
                {isExpanded && (
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
                    <div className="flex flex-wrap gap-2">
                      <span className="px-2 py-0.5 rounded-md bg-white border border-slate-200 font-semibold text-slate-700">
                        Ubicaciones guardadas: {log.contextSnapshot?.savedLocationsCount ?? 0}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-white border border-slate-200 font-semibold text-slate-700">
                        Orden activa: {log.contextSnapshot?.hadActiveOrders ? 'Sí' : 'No'}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-white border border-slate-200 font-semibold text-slate-700">
                        Reglas tienda: {log.contextSnapshot?.learnedRulesCount ?? 0} · Globales:{' '}
                        {log.contextSnapshot?.globalLearnedRulesCount ?? 0}
                      </span>
                      {log.actionsTaken?.createdOrderId && (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 font-bold text-emerald-700">
                          Orden creada: {log.actionsTaken.createdOrderId}
                        </span>
                      )}
                    </div>

                    {log.actionsTaken?.preorderSummary && (
                      <div>
                        <p className="text-[10px] font-bold uppercase text-slate-400">Preorden detectada</p>
                        <p className="font-semibold text-slate-800">{log.actionsTaken.preorderSummary}</p>
                      </div>
                    )}

                    {log.contextSnapshot?.antiRepetitionNotes && (
                      <div>
                        <p className="text-[10px] font-bold uppercase text-slate-400">Notas anti-repetición</p>
                        <p className="font-medium text-slate-600 whitespace-pre-wrap">
                          {log.contextSnapshot.antiRepetitionNotes}
                        </p>
                      </div>
                    )}

                    {log.contextSnapshot?.customerContextSnippet && (
                      <div>
                        <p className="text-[10px] font-bold uppercase text-slate-400">
                          Contexto del cliente que vio Iris
                        </p>
                        <pre className="mt-1 p-2 rounded-lg bg-white border border-slate-200 text-[11px] font-mono text-slate-700 whitespace-pre-wrap overflow-x-auto">
                          {log.contextSnapshot.customerContextSnippet}
                        </pre>
                      </div>
                    )}

                    {Array.isArray(log.failedProviders) && log.failedProviders.length > 0 && (
                      <div>
                        <p className="text-[10px] font-bold uppercase text-rose-500">
                          Proveedores que fallaron antes (fallback)
                        </p>
                        <ul className="list-disc pl-4 text-[11px] text-rose-700 space-y-0.5">
                          {log.failedProviders.map((fp, idx) => (
                            <li key={idx}>{fp}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {Array.isArray(log.recentHistory) && log.recentHistory.length > 0 && (
                      <div>
                        <p className="text-[10px] font-bold uppercase text-slate-400 mb-1">
                          Hilo reciente ({log.recentHistory.length} mensajes)
                        </p>
                        <div className="space-y-1 max-h-40 overflow-y-auto pr-1">
                          {log.recentHistory.map((h, idx) => (
                            <div
                              key={idx}
                              className={`px-2 py-1 rounded-lg text-[11px] ${
                                h.fromMe
                                  ? 'bg-violet-50 text-violet-950 ml-4'
                                  : 'bg-white border border-slate-200 text-slate-800 mr-4'
                              }`}
                            >
                              <span className="font-bold mr-1">
                                {h.fromMe ? (h.source === 'ai_agent' ? 'Iris:' : 'Tienda:') : 'Cliente:'}
                              </span>
                              {h.text}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Formulario inline de corrección */}
                {isCorrecting && (
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-violet-200 space-y-2.5">
                    <p className="text-xs font-black text-gray-900 tracking-tight flex items-center gap-1.5">
                      <i className="bi bi-mortarboard-fill text-violet-600" />
                      Corregir a Iris y guardar aprendizaje
                    </p>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">
                        ¿Qué error cometió? (opcional, queda en el diario)
                      </label>
                      <input
                        type="text"
                        value={feedbackInput}
                        onChange={(e) => setFeedbackInput(e.target.value)}
                        placeholder="Ej: Pidió el nombre al cliente cuando ya era cliente registrado"
                        className="w-full px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-violet-500"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">
                        ¿Cómo debe actuar Iris a partir de ahora? (se guarda como regla aprendida)
                      </label>
                      <textarea
                        rows={2}
                        value={correctionInput}
                        onChange={(e) => setCorrectionInput(e.target.value)}
                        placeholder="Ej: Nunca pidas el nombre ni la dirección si el cliente ya los escribió en el mismo mensaje o ya figuran en su perfil"
                        className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 text-xs font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-violet-500"
                      />
                    </div>
                    {isAdmin && (
                      <div className="flex items-center gap-3 text-xs">
                        <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer">
                          <input
                            type="radio"
                            name={`scope_${log.id}`}
                            checked={correctionScope === 'store'}
                            onChange={() => setCorrectionScope('store')}
                          />
                          Solo para esta tienda
                        </label>
                        <label className="inline-flex items-center gap-1.5 font-semibold text-violet-700 cursor-pointer">
                          <input
                            type="radio"
                            name={`scope_${log.id}`}
                            checked={correctionScope === 'global'}
                            onChange={() => setCorrectionScope('global')}
                          />
                          Regla GLOBAL (todas las tiendas)
                        </label>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={isBusy || !correctionInput.trim()}
                        onClick={() => void handleSaveCorrection(log)}
                        className="px-3.5 py-1.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold disabled:opacity-50 transition-colors"
                      >
                        {isBusy ? 'Guardando...' : 'Guardar corrección y entrenar a Iris'}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleMarkErrorOnly(log)}
                        className="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold disabled:opacity-50 transition-colors"
                      >
                        Solo marcar error
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setCorrectingLogId(null)
                          setFeedbackInput('')
                          setCorrectionInput('')
                        }}
                        className="px-3 py-1.5 rounded-xl text-slate-500 hover:text-slate-800 text-xs font-bold"
                      >
                        Cancelar
                      </button>
                    </div>
                  </div>
                )}

                {/* Barra inferior de acciones */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedContextIds((prev) => ({ ...prev, [log.id]: !prev[log.id] }))
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-slate-800"
                  >
                    <i className={`bi ${isExpanded ? 'bi-chevron-up' : 'bi-chevron-down'}`} />
                    {isExpanded ? 'Ocultar contexto técnico' : 'Ver contexto y detalles'}
                  </button>

                  <div className="flex items-center gap-1.5">
                    {reviewStatus !== 'ok' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleMarkOk(log)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 text-slate-600 text-[11px] font-bold transition-colors disabled:opacity-50"
                      >
                        <i className="bi bi-hand-thumbs-up" />
                        Correcto
                      </button>
                    )}
                    {reviewStatus === 'ok' && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 text-[11px] font-bold">
                        <i className="bi bi-check-lg" />
                        Revisado OK
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (isCorrecting) {
                          setCorrectingLogId(null)
                        } else {
                          setCorrectingLogId(log.id)
                          setFeedbackInput(log.review?.feedback || '')
                          setCorrectionInput('')
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-violet-50 hover:bg-violet-100 text-violet-700 border border-violet-200 text-[11px] font-bold transition-colors"
                    >
                      <i className="bi bi-pencil-square" />
                      {reviewStatus === 'corrected' ? 'Añadir otra corrección' : 'Reportar error y corregir'}
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

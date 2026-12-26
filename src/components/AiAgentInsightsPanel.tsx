'use client'

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  AiConversationInsight,
  AiDailyReport,
  AiImprovementProposal,
  AiInsightsConfig,
  AppliedCardImprovement,
  CompletedOrderInsight,
  UnsoldConversationInsight,
  UnsoldDropOffStage,
} from '@/lib/ai-agent-insights'

interface StoreOption {
  id: string
  name: string
  username: string
}

type InsightFilterTab = 'all' | 'completed' | 'unsold' | 'mistakes'

function getLocalTodayKey(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Guayaquil',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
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

const DROPOFF_STAGE_LABELS: Record<UnsoldDropOffStage, string> = {
  greeting_or_browse: 'Saludo / mirando menú',
  product_inquiry: 'Consulta de producto',
  price_or_stock: 'Precio o falta de stock',
  delivery_or_coverage: 'Envío o cobertura',
  payment_or_confirmation: 'Pago o confirmación final',
  store_closed: 'Tienda cerrada',
  agent_confusion: 'Confusión del agente',
  other: 'Otro motivo',
}

function satisfactionBadge(level: 'high' | 'medium' | 'low') {
  if (level === 'high') {
    return {
      label: 'Muy satisfecho',
      icon: 'bi-emoji-smile-fill',
      cls: 'bg-[#465945]/10 text-[#374736] border-[#465945]/25',
    }
  }
  if (level === 'medium') {
    return {
      label: 'Satisfecho',
      icon: 'bi-emoji-neutral-fill',
      cls: 'bg-[#D57713]/10 text-[#9A5309] border-[#D57713]/25',
    }
  }
  return {
    label: 'Baja satisfacción',
    icon: 'bi-emoji-frown-fill',
    cls: 'bg-[#C11640]/10 text-[#A31135] border-[#C11640]/25',
  }
}

function speedBadge(level: 'fast' | 'normal' | 'slow') {
  if (level === 'fast') {
    return {
      label: 'Atención rápida',
      cls: 'bg-[#465945]/10 text-[#374736] border-[#465945]/25',
    }
  }
  if (level === 'normal') {
    return {
      label: 'Velocidad normal',
      cls: 'bg-[#F2ECE0] text-[#1F1A17] border-[#E8E1D3]',
    }
  }
  return {
    label: 'Atención lenta',
    cls: 'bg-[#D57713]/15 text-[#9A5309] border-[#D57713]/30',
  }
}

export function AiAgentInsightsPanel({ onRulesChanged }: { onRulesChanged?: () => void }) {
  const [dateKey, setDateKey] = useState<string>(() => getLocalTodayKey())
  const [stores, setStores] = useState<StoreOption[]>([])
  const [selectedBusinessId, setSelectedBusinessId] = useState<string>('')
  const [filterTab, setFilterTab] = useState<InsightFilterTab>('all')

  const [config, setConfig] = useState<AiInsightsConfig>({
    enabled: true,
    evaluateOnOrderDelivered: true,
    evaluateUnsoldAfterClose: true,
    closeGraceMinutes: 30,
    dailySummaryTime: '21:00',
    sendDailyWhatsAppSummary: true,
    sendCriticalAlertsImmediately: true,
    storeOutreachDefaultTime: '09:30',
    recipientPhones: [],
    provider: 'auto',
  })
  const [effectiveRecipients, setEffectiveRecipients] = useState<string[]>([])
  const [report, setReport] = useState<AiDailyReport | null>(null)
  const [insights, setInsights] = useState<AiConversationInsight[]>([])

  const [loading, setLoading] = useState(true)
  const [generating, setGenerating] = useState(false)
  const [sendingWa, setSendingWa] = useState(false)
  const [savingConfig, setSavingConfig] = useState(false)
  const [showConfig, setShowConfig] = useState(false)
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null)

  const [editingProposalId, setEditingProposalId] = useState<string | null>(null)
  const [editingProposalText, setEditingProposalText] = useState('')
  const [newRecipientPhone, setNewRecipientPhone] = useState('')

  const [toastMsg, setToastMsg] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const showToast = (msg: string) => {
    setToastMsg(msg)
    setTimeout(() => setToastMsg(null), 5000)
  }

  const loadData = useCallback(
    async (withStores = false) => {
      setLoading(true)
      setErrorMsg(null)
      try {
        const params = new URLSearchParams({ date: dateKey })
        if (selectedBusinessId) params.set('businessId', selectedBusinessId)
        if (withStores) params.set('includeStores', 'true')

        const res = await fetch(`/api/ai-agent/insights?${params.toString()}`, {
          headers: { 'x-fuddi-admin': 'authenticated' },
          cache: 'no-store',
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data?.ok) {
          throw new Error(data?.error || 'No se pudo cargar el aprendizaje diario de Iris')
        }
        if (data.config) setConfig(data.config)
        if (Array.isArray(data.effectiveRecipients)) setEffectiveRecipients(data.effectiveRecipients)
        setReport(data.report || null)
        setInsights(Array.isArray(data.insights) ? data.insights : [])
        if (Array.isArray(data.stores)) setStores(data.stores)
      } catch (err: any) {
        setErrorMsg(err?.message || 'Error cargando datos de aprendizaje')
      } finally {
        setLoading(false)
      }
    },
    [dateKey, selectedBusinessId]
  )

  useEffect(() => {
    void loadData(stores.length === 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateKey, selectedBusinessId])

  const handleGenerateReport = async (forceReevaluateAll = false) => {
    if (generating) return
    setGenerating(true)
    setErrorMsg(null)
    try {
      const res = await fetch('/api/ai-agent/insights', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-fuddi-admin': 'authenticated',
        },
        body: JSON.stringify({
          action: 'generate_report',
          dateKey,
          runPendingEvaluations: true,
          forceReevaluateAll,
          sendWhatsApp: false,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo generar el resumen del día')
      }
      setReport(data.report || null)
      if (Array.isArray(data.insights)) {
        setInsights(
          selectedBusinessId
            ? data.insights.filter((i: AiConversationInsight) => i.businessId === selectedBusinessId)
            : data.insights
        )
      }
      showToast('Evaluación del día y estrategias generadas correctamente.')
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error generando el resumen del día')
    } finally {
      setGenerating(false)
    }
  }

  const handleSendWhatsAppSummary = async () => {
    if (sendingWa) return
    setSendingWa(true)
    setErrorMsg(null)
    try {
      const res = await fetch('/api/ai-agent/insights', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-fuddi-admin': 'authenticated',
        },
        body: JSON.stringify({
          action: 'send_whatsapp_report',
          dateKey,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo enviar el resumen por WhatsApp')
      }
      if (data.report) setReport(data.report)
      showToast(
        data.sentCount > 0
          ? 'Resumen diario enviado a tu WhatsApp.'
          : 'Resumen encolado para envío inmediato por WhatsApp.'
      )
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error enviando resumen a WhatsApp')
    } finally {
      setSendingWa(false)
    }
  }

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault()
    if (savingConfig) return
    setSavingConfig(true)
    setErrorMsg(null)
    try {
      const res = await fetch('/api/ai-agent/insights', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-fuddi-admin': 'authenticated',
        },
        body: JSON.stringify({
          action: 'save_config',
          config,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo guardar la configuración')
      }
      setConfig(data.config)
      if (Array.isArray(data.effectiveRecipients)) setEffectiveRecipients(data.effectiveRecipients)
      showToast('Configuración de evaluación y resúmenes automatizados guardada.')
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error guardando configuración')
    } finally {
      setSavingConfig(false)
    }
  }

  const handleProposalAction = async (params: {
    proposalIds: string[] | 'all'
    decision: 'approve' | 'reject'
    overrideText?: string
    sendStoreMessagesNow?: boolean
    busyKey: string
  }) => {
    if (busyProposalId) return
    setBusyProposalId(params.busyKey)
    setErrorMsg(null)
    try {
      const res = await fetch('/api/ai-agent/insights', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-fuddi-admin': 'authenticated',
        },
        body: JSON.stringify({
          action: params.decision === 'approve' ? 'apply_proposal' : 'reject_proposal',
          dateKey,
          proposalIds: params.proposalIds,
          overrideText: params.overrideText,
          sendStoreMessagesNow: params.sendStoreMessagesNow,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo procesar la propuesta')
      }
      if (data.report) setReport(data.report)
      setEditingProposalId(null)
      setEditingProposalText('')
      const summaries = Array.isArray(data.applied)
        ? data.applied.map((a: any) => a.summary).join(' · ')
        : 'Propuesta actualizada'
      showToast(summaries)
      if (params.decision === 'approve') {
        onRulesChanged?.()
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error procesando propuesta')
    } finally {
      setBusyProposalId(null)
    }
  }

  const filteredInsights = useMemo(() => {
    return insights.filter((item) => {
      if (filterTab === 'completed') return item.type === 'completed_order'
      if (filterTab === 'unsold') return item.type === 'unsold_conversation'
      if (filterTab === 'mistakes') {
        if (item.type === 'completed_order') {
          return item.criticalError || item.frictionPoints.length > 0
        }
        return item.agentMistake || item.criticalError
      }
      return true
    })
  }, [insights, filterTab])

  const counts = useMemo(() => {
    let completed = 0
    let unsold = 0
    let mistakes = 0
    for (const item of insights) {
      if (item.type === 'completed_order') {
        completed += 1
        if (item.criticalError || item.frictionPoints.length > 0) mistakes += 1
      } else {
        unsold += 1
        if (item.agentMistake || item.criticalError) mistakes += 1
      }
    }
    return { total: insights.length, completed, unsold, mistakes }
  }, [insights])

  const handleApplyCardImprovement = async (params: {
    insightId: string
    improvementText: string
    scope: 'store' | 'global'
    isCustom?: boolean
  }): Promise<boolean> => {
    setErrorMsg(null)
    try {
      const res = await fetch('/api/ai-agent/insights', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-fuddi-admin': 'authenticated',
        },
        body: JSON.stringify({
          action: 'apply_card_improvement',
          insightId: params.insightId,
          improvementText: params.improvementText,
          scope: params.scope,
          isCustom: params.isCustom === true,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo aprobar la mejora')
      }
      if (data.insight) {
        setInsights((prev) =>
          prev.map((it) => (it.id === params.insightId ? (data.insight as AiConversationInsight) : it))
        )
      }
      showToast(
        `Iris aprendió (${params.scope === 'global' ? 'Global' : 'Tienda'}): "${data.applied?.learnedRuleText || params.improvementText}"`
      )
      onRulesChanged?.()
      return true
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error guardando mejora en Iris')
      return false
    }
  }

  const handleRevertCardImprovement = async (params: {
    insightId: string
    appliedId: string
  }): Promise<boolean> => {
    setErrorMsg(null)
    try {
      const res = await fetch('/api/ai-agent/insights', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-fuddi-admin': 'authenticated',
        },
        body: JSON.stringify({
          action: 'revert_card_improvement',
          insightId: params.insightId,
          appliedId: params.appliedId,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo desmarcar la mejora')
      }
      if (data.insight) {
        setInsights((prev) =>
          prev.map((it) => (it.id === params.insightId ? (data.insight as AiConversationInsight) : it))
        )
      }
      showToast('Mejora desmarcada y retirada de las reglas aprendidas.')
      onRulesChanged?.()
      return true
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error revirtiendo mejora')
      return false
    }
  }

  const pendingProposalsCount = useMemo(
    () => (report?.proposals || []).filter((p) => p.status === 'pending').length,
    [report]
  )

  const todayKey = getLocalTodayKey()
  const yesterdayKey = getLocalYesterdayKey()

  return (
    <div className="space-y-5">
      {/* Avisos flotantes */}
      {toastMsg && (
        <div className="p-3.5 rounded-2xl bg-[#465945]/10 border border-[#465945]/30 text-[#1F1A17] text-xs font-bold flex items-center gap-2">
          <i className="bi bi-check-circle-fill text-[#465945] text-sm"></i>
          <span>{toastMsg}</span>
        </div>
      )}
      {errorMsg && (
        <div className="p-3.5 rounded-2xl bg-[#C11640]/10 border border-[#C11640]/30 text-[#A31135] text-xs font-bold flex items-center gap-2">
          <i className="bi bi-exclamation-triangle-fill text-sm"></i>
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Barra principal de filtros y acciones */}
      <div className="bg-white rounded-2xl border border-[#E8E1D3] p-4 sm:p-5 shadow-[0_4px_20px_rgba(38,30,22,0.05)] space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3.5">
          <div>
            <h2 className="text-base sm:text-lg font-black text-[#1F1A17] tracking-tight leading-tight flex items-center gap-2">
              <i className="bi bi-mortarboard-fill text-[#C11640]"></i>
              <span>Aprendizaje Continuo y Resumen Diario de Iris</span>
            </h2>
            <p className="text-xs font-medium text-[#6E655D] leading-relaxed mt-0.5">
              Evalúa cada orden completada, audita los chats sin venta al cerrar el día y propone reglas o avisos automatizados a tiendas.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={generating}
              onClick={() => void handleGenerateReport(false)}
              className="px-5 py-2.5 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-extrabold tracking-tight shadow-[0_8px_20px_rgba(193,22,64,0.22)] transition-all cursor-pointer disabled:opacity-50 inline-flex items-center gap-2"
            >
              <i className={`bi ${generating ? 'bi-arrow-repeat animate-spin' : 'bi-magic'}`}></i>
              <span>{generating ? 'Analizando conversaciones...' : 'Analizar día y generar resumen'}</span>
            </button>

            <button
              type="button"
              disabled={sendingWa || generating}
              onClick={() => void handleSendWhatsAppSummary()}
              className="px-4 py-2.5 rounded-full bg-[#465945] hover:bg-[#374736] text-white text-xs font-bold transition-all cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              <i className={`bi ${sendingWa ? 'bi-arrow-repeat animate-spin' : 'bi-whatsapp'}`}></i>
              <span>{sendingWa ? 'Enviando...' : 'Enviar resumen a mi WhatsApp'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowConfig((v) => !v)}
              className="px-3.5 py-2.5 rounded-full bg-white border border-[#E8E1D3] hover:bg-[#F2ECE0] text-[#1F1A17] text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-1.5"
            >
              <i className="bi bi-sliders"></i>
              <span>Automatización</span>
            </button>
          </div>
        </div>

        {/* Controles de fecha y tienda */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#E8E1D3]/70">
          <button
            type="button"
            onClick={() => setDateKey(todayKey)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all cursor-pointer border ${
              dateKey === todayKey
                ? 'bg-[#465945] border-[#465945] text-white'
                : 'bg-white border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0]'
            }`}
          >
            Hoy
          </button>
          <button
            type="button"
            onClick={() => setDateKey(yesterdayKey)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all cursor-pointer border ${
              dateKey === yesterdayKey
                ? 'bg-[#465945] border-[#465945] text-white'
                : 'bg-white border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0]'
            }`}
          >
            Ayer
          </button>
          <input
            type="date"
            value={dateKey}
            onChange={(e) => e.target.value && setDateKey(e.target.value)}
            className="px-3 py-1.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs font-bold text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
          />

          <select
            value={selectedBusinessId}
            onChange={(e) => setSelectedBusinessId(e.target.value)}
            className="px-3 py-1.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs font-bold text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
          >
            <option value="">Todas las tiendas</option>
            {stores.map((st) => (
              <option key={st.id} value={st.id}>
                {st.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadData(false)}
            className="ml-auto px-3 py-1.5 rounded-full bg-white border border-[#E8E1D3] hover:bg-[#F2ECE0] text-xs font-semibold text-[#6E655D] inline-flex items-center gap-1 cursor-pointer"
          >
            <i className={`bi bi-arrow-clockwise ${loading ? 'animate-spin' : ''}`}></i>
            <span>Refrescar</span>
          </button>
        </div>
      </div>

      {/* Formulario minimalista de configuración (una sola superficie limpia) */}
      {showConfig && (
        <form
          onSubmit={handleSaveConfig}
          className="bg-white rounded-2xl border border-[#E8E1D3] p-4 sm:p-6 shadow-[0_4px_20px_rgba(38,30,22,0.05)] space-y-5"
        >
          <div className="flex items-center justify-between border-b border-[#E8E1D3] pb-3">
            <div>
              <h3 className="text-sm font-black text-[#1F1A17] tracking-tight">
                Configuración de Auditoría y Mensajes Automatizados
              </h3>
              <p className="text-xs font-medium text-[#6E655D]">
                Destinatarios activos del resumen: {effectiveRecipients.join(', ') || '0990815097'}
              </p>
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.enabled}
                onChange={(e) => setConfig((prev) => ({ ...prev, enabled: e.target.checked }))}
                className="w-4 h-4 accent-[#C11640] rounded"
              />
              <span className="text-xs font-bold text-[#1F1A17]">Sistema activo</span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={config.evaluateOnOrderDelivered}
                onChange={(e) =>
                  setConfig((prev) => ({ ...prev, evaluateOnOrderDelivered: e.target.checked }))
                }
                className="mt-0.5 w-4 h-4 accent-[#C11640]"
              />
              <div>
                <span className="block text-xs font-bold text-[#1F1A17]">
                  Evaluar automáticamente al entregarse cada orden
                </span>
                <span className="block text-[11px] font-medium text-[#6E655D]">
                  Guarda qué salió bien, qué ayudó a buscar, velocidad y satisfacción.
                </span>
              </div>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={config.evaluateUnsoldAfterClose}
                onChange={(e) =>
                  setConfig((prev) => ({ ...prev, evaluateUnsoldAfterClose: e.target.checked }))
                }
                className="mt-0.5 w-4 h-4 accent-[#C11640]"
              />
              <div>
                <span className="block text-xs font-bold text-[#1F1A17]">
                  Auditar conversaciones sin venta tras cerrar cada tienda
                </span>
                <span className="block text-[11px] font-medium text-[#6E655D]">
                  Detecta por qué no compraron y qué información faltó.
                </span>
              </div>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={config.sendDailyWhatsAppSummary}
                onChange={(e) =>
                  setConfig((prev) => ({ ...prev, sendDailyWhatsAppSummary: e.target.checked }))
                }
                className="mt-0.5 w-4 h-4 accent-[#C11640]"
              />
              <div>
                <span className="block text-xs font-bold text-[#1F1A17]">
                  Enviar resumen diario consolidado por WhatsApp
                </span>
                <span className="block text-[11px] font-medium text-[#6E655D]">
                  Incluye estrategias y propuestas P1..Pn listas para aprobar.
                </span>
              </div>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={config.sendCriticalAlertsImmediately}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    sendCriticalAlertsImmediately: e.target.checked,
                  }))
                }
                className="mt-0.5 w-4 h-4 accent-[#C11640]"
              />
              <div>
                <span className="block text-xs font-bold text-[#1F1A17]">
                  Alerta inmediata si Iris comete un error grave
                </span>
                <span className="block text-[11px] font-medium text-[#6E655D]">
                  Envía un aviso al instante para corregirlo sin esperar a la noche.
                </span>
              </div>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Hora del resumen diario (Ecuador)
              </label>
              <input
                type="time"
                value={config.dailySummaryTime}
                onChange={(e) =>
                  setConfig((prev) => ({ ...prev, dailySummaryTime: e.target.value }))
                }
                className="w-full px-3 py-2 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs font-bold text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Margen tras cierre de tienda (min)
              </label>
              <input
                type="number"
                min={5}
                max={180}
                value={config.closeGraceMinutes}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    closeGraceMinutes: Number(e.target.value) || 30,
                  }))
                }
                className="w-full px-3 py-2 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs font-bold text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Hora programada avisos a tiendas
              </label>
              <input
                type="time"
                value={config.storeOutreachDefaultTime}
                onChange={(e) =>
                  setConfig((prev) => ({ ...prev, storeOutreachDefaultTime: e.target.value }))
                }
                className="w-full px-3 py-2 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs font-bold text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>
          </div>

          <div className="space-y-2 pt-1">
            <label className="block text-xs font-bold text-[#1F1A17]">
              Teléfonos destinatarios personalizados (opcional; vacío usa Super-Admin y entrenadores globales)
            </label>
            <div className="flex flex-wrap gap-2">
              {config.recipientPhones.map((ph) => (
                <span
                  key={ph}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F2ECE0] border border-[#E8E1D3] text-xs font-bold text-[#1F1A17]"
                >
                  <span>{ph}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setConfig((prev) => ({
                        ...prev,
                        recipientPhones: prev.recipientPhones.filter((x) => x !== ph),
                      }))
                    }
                    className="text-[#6E655D] hover:text-[#C11640] cursor-pointer"
                  >
                    <i className="bi bi-x-lg text-[10px]"></i>
                  </button>
                </span>
              ))}
            </div>
            <div className="flex gap-2 max-w-md">
              <input
                type="tel"
                placeholder="Ej. 0990815097"
                value={newRecipientPhone}
                onChange={(e) => setNewRecipientPhone(e.target.value)}
                className="flex-1 px-3 py-2 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs font-medium text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
              <button
                type="button"
                onClick={() => {
                  const clean = newRecipientPhone.trim()
                  if (clean.replace(/\D/g, '').length >= 9) {
                    setConfig((prev) => ({
                      ...prev,
                      recipientPhones: Array.from(new Set([...prev.recipientPhones, clean])),
                    }))
                    setNewRecipientPhone('')
                  }
                }}
                className="px-4 py-2 rounded-full bg-[#465945] hover:bg-[#374736] text-white text-xs font-bold cursor-pointer"
              >
                Agregar
              </button>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#E8E1D3]">
            <button
              type="button"
              onClick={() => setShowConfig(false)}
              className="px-4 py-2 rounded-full bg-white border border-[#E8E1D3] hover:bg-[#F2ECE0] text-xs font-bold text-[#6E655D] cursor-pointer"
            >
              Cerrar
            </button>
            <button
              type="submit"
              disabled={savingConfig}
              className="px-5 py-2.5 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
            >
              {savingConfig ? 'Guardando...' : 'Guardar configuración'}
            </button>
          </div>
        </form>
      )}

      {/* Resumen Diario Consolidado y Propuestas */}
      {report && (
        <div className="bg-white rounded-2xl border border-[#E8E1D3] p-4 sm:p-6 shadow-[0_4px_20px_rgba(38,30,22,0.05)] space-y-5">
          {/* KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-2xl border border-[#E8E1D3] bg-[#F9F5E9]/60">
              <p className="text-[11px] font-semibold text-[#6E655D]">Conversión de chat</p>
              <p className="text-xl font-black text-[#1F1A17] tabular-nums mt-0.5">
                {report.metrics.conversionRatePercent}%
              </p>
              <p className="text-[11px] font-medium text-[#6E655D]">
                {report.metrics.completedOrdersAnalyzed} ventas · {report.metrics.unsoldConversationsAnalyzed} sin venta
              </p>
            </div>

            <div className="p-3.5 rounded-2xl border border-[#E8E1D3] bg-[#F9F5E9]/60">
              <p className="text-[11px] font-semibold text-[#6E655D]">Velocidad de atención</p>
              <p className="text-xl font-black text-[#1F1A17] tabular-nums mt-0.5">
                {report.metrics.avgAgentResponseSeconds !== null
                  ? `${report.metrics.avgAgentResponseSeconds}s`
                  : '—'}
              </p>
              <p className="text-[11px] font-medium text-[#6E655D]">
                {report.metrics.avgTimeToOrderMinutes !== null
                  ? `~${report.metrics.avgTimeToOrderMinutes} min hasta cerrar pedido`
                  : 'Respuesta promedio de Iris'}
              </p>
            </div>

            <div className="p-3.5 rounded-2xl border border-[#E8E1D3] bg-[#F9F5E9]/60">
              <p className="text-[11px] font-semibold text-[#6E655D]">Satisfacción y calidad</p>
              <p className="text-xl font-black text-[#1F1A17] tabular-nums mt-0.5">
                {report.metrics.avgAttentionScore !== null
                  ? `${report.metrics.avgAttentionScore} / 5`
                  : '—'}
              </p>
              <p className="text-[11px] font-medium text-[#6E655D]">
                Alta: {report.metrics.satisfactionBreakdown.high} · Media: {report.metrics.satisfactionBreakdown.medium} · Baja: {report.metrics.satisfactionBreakdown.low}
              </p>
            </div>

            <div className="p-3.5 rounded-2xl border border-[#E8E1D3] bg-[#F9F5E9]/60">
              <p className="text-[11px] font-semibold text-[#6E655D]">Precisión de Iris</p>
              <p className="text-xl font-black text-[#1F1A17] tabular-nums mt-0.5">
                {report.metrics.agentMistakesCount === 0
                  ? '0 errores'
                  : `${report.metrics.agentMistakesCount} tropiezo(s)`}
              </p>
              <p className="text-[11px] font-medium text-[#6E655D]">
                {report.metrics.ordersCreatedDirectlyByAi} pedido(s) cerrados 100% por IA
              </p>
            </div>
          </div>

          {/* Resumen ejecutivo */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-black text-[#1F1A17] tracking-tight flex items-center gap-1.5">
                <i className="bi bi-clipboard2-pulse-fill text-[#C11640]"></i>
                <span>Balance del día ({report.dateKey})</span>
              </h3>
              {report.whatsappSummarySentAtMillis && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#465945]/10 border border-[#465945]/25 text-[11px] font-bold text-[#374736]">
                  <i className="bi bi-whatsapp"></i>
                  <span>Enviado por WhatsApp</span>
                </span>
              )}
            </div>
            <p className="text-xs sm:text-sm font-medium text-[#1F1A17] leading-relaxed">
              {report.executiveSummary}
            </p>
          </div>

          {/* Columnas: Lo que salió bien / Qué mejorar / Estrategias */}
          {(report.topWins.length > 0 ||
            report.topImprovements.length > 0 ||
            report.missingInfoHighlights.length > 0 ||
            report.strategies.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-[#E8E1D3]/70">
              {report.topWins.length > 0 && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-extrabold text-[#374736] flex items-center gap-1.5">
                    <i className="bi bi-check-circle-fill text-[#465945]"></i>
                    <span>Lo que salió bien y ayudó a vender</span>
                  </h4>
                  <ul className="space-y-1 text-xs font-medium text-[#1F1A17] leading-relaxed">
                    {report.topWins.map((w, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <span className="text-[#465945] font-black">•</span>
                        <span>{w}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {report.topImprovements.length > 0 && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-extrabold text-[#9A5309] flex items-center gap-1.5">
                    <i className="bi bi-tools text-[#D57713]"></i>
                    <span>Qué mejorar de los chats sin venta</span>
                  </h4>
                  <ul className="space-y-1 text-xs font-medium text-[#1F1A17] leading-relaxed">
                    {report.topImprovements.map((imp, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <span className="text-[#D57713] font-black">•</span>
                        <span>{imp}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {report.missingInfoHighlights.length > 0 && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-extrabold text-[#A31135] flex items-center gap-1.5">
                    <i className="bi bi-question-circle-fill text-[#C11640]"></i>
                    <span>Información que hizo falta hoy</span>
                  </h4>
                  <ul className="space-y-1 text-xs font-medium text-[#1F1A17] leading-relaxed">
                    {report.missingInfoHighlights.map((m, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <span className="text-[#C11640] font-black">•</span>
                        <span>{m}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {report.strategies.length > 0 && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-extrabold text-[#1F1A17] flex items-center gap-1.5">
                    <i className="bi bi-compass-fill text-[#465945]"></i>
                    <span>Estrategias planteadas para Iris</span>
                  </h4>
                  <ul className="space-y-1 text-xs font-medium text-[#1F1A17] leading-relaxed">
                    {report.strategies.map((st, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <span className="text-[#465945] font-black">•</span>
                        <span>{st}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Propuestas accionables (Reglas y Mensajes automatizados) */}
          {report.proposals.length > 0 && (
            <div className="space-y-3 pt-3 border-t border-[#E8E1D3]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-black text-[#1F1A17] tracking-tight">
                    Propuestas Accionables ({report.proposals.length})
                  </h3>
                  <p className="text-xs font-medium text-[#6E655D]">
                    Aprueba con 1 clic (o responde <code className="font-bold">#aprobar P1</code> en WhatsApp) para enseñar a Iris o programar avisos a tiendas.
                  </p>
                </div>

                {pendingProposalsCount > 1 && (
                  <button
                    type="button"
                    disabled={busyProposalId !== null}
                    onClick={() =>
                      void handleProposalAction({
                        proposalIds: 'all',
                        decision: 'approve',
                        busyKey: 'all',
                      })
                    }
                    className="px-4 py-2 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-extrabold cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
                  >
                    <i className="bi bi-check2-all"></i>
                    <span>Aprobar las {pendingProposalsCount} pendientes</span>
                  </button>
                )}
              </div>

              <div className="space-y-2.5">
                {report.proposals.map((prop: AiImprovementProposal) => {
                  const isEditing = editingProposalId === prop.id
                  const currentText =
                    prop.type === 'store_message' ? prop.messageText || '' : prop.ruleText || ''
                  const typeBadge =
                    prop.type === 'global_rule'
                      ? {
                          label: 'Regla Global Iris',
                          icon: 'bi-globe2',
                          cls: 'bg-[#465945]/10 text-[#374736] border-[#465945]/25',
                        }
                      : prop.type === 'store_rule'
                        ? {
                            label: `Regla · ${prop.storeName || 'Tienda'}`,
                            icon: 'bi-shop',
                            cls: 'bg-[#F2ECE0] text-[#1F1A17] border-[#E8E1D3]',
                          }
                        : {
                            label: `Mensaje automatizado · ${prop.storeName || 'Tienda'}`,
                            icon: 'bi-whatsapp',
                            cls: 'bg-[#D57713]/12 text-[#9A5309] border-[#D57713]/30',
                          }

                  return (
                    <div
                      key={prop.id}
                      className="p-4 rounded-2xl border border-[#E8E1D3] bg-white space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-2.5 py-0.5 rounded-full bg-[#1F1A17] text-white text-[11px] font-black">
                            {prop.id}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${typeBadge.cls}`}
                          >
                            <i className={`bi ${typeBadge.icon}`}></i>
                            <span>{typeBadge.label}</span>
                          </span>
                          <span className="text-xs font-extrabold text-[#1F1A17]">
                            {prop.title}
                          </span>
                        </div>

                        {prop.status === 'approved' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#465945] text-white text-[11px] font-bold">
                            <i className="bi bi-check-lg"></i>
                            <span>Aplicada</span>
                          </span>
                        )}
                        {prop.status === 'rejected' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D] text-[11px] font-bold">
                            <span>Descartada</span>
                          </span>
                        )}
                      </div>

                      <p className="text-xs font-medium text-[#6E655D] leading-relaxed">
                        {prop.rationale}
                      </p>

                      {isEditing ? (
                        <textarea
                          rows={3}
                          value={editingProposalText}
                          onChange={(e) => setEditingProposalText(e.target.value)}
                          className="w-full p-3 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs font-medium text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                        />
                      ) : (
                        <div className="p-3 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs font-semibold text-[#1F1A17] leading-relaxed whitespace-pre-line">
                          {currentText}
                        </div>
                      )}

                      {prop.appliedSummary && (
                        <p className="text-[11px] font-bold text-[#374736]">
                          {prop.appliedSummary}
                        </p>
                      )}

                      {prop.status === 'pending' && (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <button
                            type="button"
                            disabled={busyProposalId !== null}
                            onClick={() =>
                              void handleProposalAction({
                                proposalIds: [prop.id],
                                decision: 'approve',
                                overrideText: isEditing ? editingProposalText : undefined,
                                sendStoreMessagesNow: false,
                                busyKey: prop.id,
                              })
                            }
                            className="px-4 py-1.5 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-bold cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
                          >
                            <i className="bi bi-check-lg"></i>
                            <span>
                              {prop.type === 'store_message'
                                ? 'Aprobar y programar aviso'
                                : 'Aprobar y enseñar a Iris'}
                            </span>
                          </button>

                          {prop.type === 'store_message' && (
                            <button
                              type="button"
                              disabled={busyProposalId !== null}
                              onClick={() =>
                                void handleProposalAction({
                                  proposalIds: [prop.id],
                                  decision: 'approve',
                                  overrideText: isEditing ? editingProposalText : undefined,
                                  sendStoreMessagesNow: true,
                                  busyKey: `${prop.id}_now`,
                                })
                              }
                              className="px-3.5 py-1.5 rounded-full bg-[#465945] hover:bg-[#374736] text-white text-xs font-bold cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
                            >
                              <i className="bi bi-send-fill"></i>
                              <span>Enviar ahora</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              if (isEditing) {
                                setEditingProposalId(null)
                              } else {
                                setEditingProposalId(prop.id)
                                setEditingProposalText(currentText)
                              }
                            }}
                            className="px-3.5 py-1.5 rounded-full bg-white border border-[#E8E1D3] hover:bg-[#F2ECE0] text-[#1F1A17] text-xs font-semibold cursor-pointer"
                          >
                            {isEditing ? 'Cancelar edición' : 'Editar texto'}
                          </button>

                          <button
                            type="button"
                            disabled={busyProposalId !== null}
                            onClick={() =>
                              void handleProposalAction({
                                proposalIds: [prop.id],
                                decision: 'reject',
                                busyKey: `${prop.id}_rej`,
                              })
                            }
                            className="px-3.5 py-1.5 rounded-full bg-white border border-[#E8E1D3] hover:bg-[#F2ECE0] text-[#6E655D] text-xs font-semibold cursor-pointer ml-auto"
                          >
                            Descartar
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Filtros de registros individuales */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { key: 'all', label: `Todos (${counts.total})`, icon: 'bi-collection' },
            {
              key: 'completed',
              label: `Órdenes completadas (${counts.completed})`,
              icon: 'bi-bag-check-fill',
            },
            {
              key: 'unsold',
              label: `Sin venta al cierre (${counts.unsold})`,
              icon: 'bi-chat-left-dots',
            },
            {
              key: 'mistakes',
              label: `Con fricción / error (${counts.mistakes})`,
              icon: 'bi-exclamation-circle',
            },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setFilterTab(tab.key)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all cursor-pointer border inline-flex items-center gap-1.5 ${
              filterTab === tab.key
                ? 'bg-[#465945] border-[#465945] text-white'
                : 'bg-white border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0]'
            }`}
          >
            <i className={`bi ${tab.icon}`}></i>
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {/* Lista de registros evaluados */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-[#E8E1D3] p-10 text-center text-xs font-medium text-[#6E655D]">
          Cargando registros de aprendizaje del día...
        </div>
      ) : filteredInsights.length === 0 ? (
        <div className="bg-white rounded-2xl border border-[#E8E1D3] p-8 text-center space-y-2">
          <p className="text-sm font-black text-[#1F1A17]">
            Aún no hay registros evaluados para este filtro en {dateKey}
          </p>
          <p className="text-xs font-medium text-[#6E655D] max-w-md mx-auto leading-relaxed">
            Las órdenes entregadas se evalúan automáticamente al completarse y los chats sin venta tras el cierre de cada tienda, o puedes pulsar &ldquo;Analizar día y generar resumen&rdquo; arriba.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredInsights.map((item) =>
            item.type === 'completed_order' ? (
              <CompletedOrderCard
                key={item.id}
                item={item}
                onApplyImprovement={handleApplyCardImprovement}
                onRevertImprovement={handleRevertCardImprovement}
              />
            ) : (
              <UnsoldConversationCard
                key={item.id}
                item={item}
                onApplyImprovement={handleApplyCardImprovement}
                onRevertImprovement={handleRevertCardImprovement}
              />
            )
          )}
        </div>
      )}
    </div>
  )
}

function normalizeMatchText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function CardImprovementsChecklist({
  insightId,
  storeName,
  defaultScope = 'store',
  suggestions,
  appliedList = [],
  emptyHint,
  onApply,
  onRevert,
}: {
  insightId: string
  storeName: string
  defaultScope?: 'store' | 'global'
  suggestions: string[]
  appliedList?: AppliedCardImprovement[]
  emptyHint: string
  onApply: (params: {
    insightId: string
    improvementText: string
    scope: 'store' | 'global'
    isCustom?: boolean
  }) => Promise<boolean>
  onRevert: (params: { insightId: string; appliedId: string }) => Promise<boolean>
}) {
  const [scope, setScope] = useState<'store' | 'global'>(defaultScope)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [showCustomInput, setShowCustomInput] = useState(false)
  const [customText, setCustomText] = useState('')

  const customApplied = appliedList.filter((a) => a.isCustom)

  const findAppliedForSuggestion = (text: string): AppliedCardImprovement | undefined => {
    const key = normalizeMatchText(text)
    return appliedList.find((a) => !a.isCustom && normalizeMatchText(a.originalText) === key)
  }

  const handleToggleSuggestion = async (text: string, idx: number) => {
    if (busyKey) return
    const existing = findAppliedForSuggestion(text)
    const key = `sug_${idx}`
    setBusyKey(key)
    try {
      if (existing) {
        await onRevert({ insightId, appliedId: existing.id })
      } else {
        await onApply({
          insightId,
          improvementText: text,
          scope,
          isCustom: false,
        })
      }
    } finally {
      setBusyKey(null)
    }
  }

  const handleSubmitCustom = async () => {
    const clean = customText.trim()
    if (!clean || busyKey) return
    setBusyKey('custom_new')
    try {
      const ok = await onApply({
        insightId,
        improvementText: clean,
        scope,
        isCustom: true,
      })
      if (ok) {
        setCustomText('')
        setShowCustomInput(false)
      }
    } finally {
      setBusyKey(null)
    }
  }

  const handleRevertCustom = async (appliedId: string) => {
    if (busyKey) return
    setBusyKey(appliedId)
    try {
      await onRevert({ insightId, appliedId })
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-extrabold text-[#9A5309]">Qué podemos mejorar</p>
        <div
          className="inline-flex items-center rounded-full border border-[#E8E1D3] p-0.5 bg-white"
          title="Elige si al aprobar se guarda solo para esta tienda o para todas (Global)"
        >
          <button
            type="button"
            onClick={() => setScope('store')}
            className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer ${
              scope === 'store'
                ? 'bg-[#465945] text-white'
                : 'text-[#6E655D] hover:text-[#1F1A17]'
            }`}
          >
            Tienda
          </button>
          <button
            type="button"
            onClick={() => setScope('global')}
            className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-all cursor-pointer ${
              scope === 'global'
                ? 'bg-[#465945] text-white'
                : 'text-[#6E655D] hover:text-[#1F1A17]'
            }`}
          >
            Global
          </button>
        </div>
      </div>

      {suggestions.length === 0 && customApplied.length === 0 ? (
        <p className="text-xs font-medium text-[#6E655D]">{emptyHint}</p>
      ) : (
        <ul className="space-y-2">
          {suggestions.map((imp, idx) => {
            const applied = findAppliedForSuggestion(imp)
            const isBusy = busyKey === `sug_${idx}`
            return (
              <li key={idx} className="flex items-start gap-2.5 group">
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleToggleSuggestion(imp, idx)}
                  title={
                    applied
                      ? 'Aprobada en Iris (clic para desmarcar)'
                      : `Aprobar mejora para ${scope === 'global' ? 'Iris Global' : storeName}`
                  }
                  className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-all cursor-pointer disabled:opacity-60 ${
                    applied
                      ? 'bg-[#465945] border-[#465945] text-white'
                      : 'bg-white border-[#E8E1D3] text-transparent hover:border-[#465945] hover:text-[#465945]/60'
                  }`}
                >
                  {isBusy ? (
                    <i className="bi bi-arrow-repeat animate-spin text-[11px] text-[#465945]"></i>
                  ) : (
                    <i className="bi bi-check-lg text-xs"></i>
                  )}
                </button>
                <div className="min-w-0 flex-1">
                  <span
                    onClick={() => !busyKey && void handleToggleSuggestion(imp, idx)}
                    className={`text-xs leading-relaxed cursor-pointer ${
                      applied
                        ? 'font-semibold text-[#374736]'
                        : 'font-medium text-[#1F1A17]'
                    }`}
                  >
                    {imp}
                  </span>
                  {applied && (
                    <span className="block text-[11px] font-semibold text-[#465945] mt-0.5">
                      Aprendido ({applied.scope === 'global' ? 'Global' : 'Tienda'}): &ldquo;
                      {applied.learnedRuleText}&rdquo;
                    </span>
                  )}
                </div>
              </li>
            )
          })}

          {customApplied.map((c) => {
            const isBusy = busyKey === c.id
            return (
              <li key={c.id} className="flex items-start gap-2.5">
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleRevertCustom(c.id)}
                  title="Mejora personalizada aprobada (clic para desmarcar y eliminar)"
                  className="mt-0.5 w-5 h-5 rounded-md border bg-[#465945] border-[#465945] text-white flex items-center justify-center shrink-0 transition-all cursor-pointer disabled:opacity-60"
                >
                  {isBusy ? (
                    <i className="bi bi-arrow-repeat animate-spin text-[11px]"></i>
                  ) : (
                    <i className="bi bi-check-lg text-xs"></i>
                  )}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="px-2 py-0.2 rounded-full bg-[#465945]/10 text-[#374736] text-[10px] font-bold">
                      Personalizada · {c.scope === 'global' ? 'Global' : 'Tienda'}
                    </span>
                    <span className="text-xs font-semibold text-[#1F1A17] leading-relaxed">
                      {c.learnedRuleText}
                    </span>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {/* Ingresar mejora personalizada en la misma superficie limpia */}
      {showCustomInput ? (
        <div className="pt-1 space-y-2">
          <div className="flex items-center gap-2">
            <input
              type="text"
              autoFocus
              value={customText}
              onChange={(e) => setCustomText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void handleSubmitCustom()
                } else if (e.key === 'Escape') {
                  setShowCustomInput(false)
                  setCustomText('')
                }
              }}
              placeholder={`Escribe una mejora o regla para ${scope === 'global' ? 'todas las tiendas' : storeName}...`}
              className="flex-1 px-3 py-1.5 rounded-xl bg-white border border-[#E8E1D3] text-xs font-medium text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
            />
            <button
              type="button"
              disabled={!customText.trim() || busyKey !== null}
              onClick={() => void handleSubmitCustom()}
              title="Aprobar y enseñar a Iris"
              className="px-3.5 py-1.5 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-bold cursor-pointer disabled:opacity-50 inline-flex items-center gap-1 shrink-0"
            >
              {busyKey === 'custom_new' ? (
                <i className="bi bi-arrow-repeat animate-spin"></i>
              ) : (
                <i className="bi bi-check-lg"></i>
              )}
              <span>Aprobar</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowCustomInput(false)
                setCustomText('')
              }}
              className="px-2.5 py-1.5 rounded-full border border-[#E8E1D3] hover:bg-[#F2ECE0] text-xs font-semibold text-[#6E655D] cursor-pointer shrink-0"
            >
              Cancelar
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setShowCustomInput(true)}
          className="inline-flex items-center gap-1 text-xs font-bold text-[#465945] hover:text-[#374736] pt-0.5 cursor-pointer"
        >
          <i className="bi bi-plus-circle-fill"></i>
          <span>Ingresar mejora personalizada</span>
        </button>
      )}
    </div>
  )
}

function CompletedOrderCard({
  item,
  onApplyImprovement,
  onRevertImprovement,
}: {
  item: CompletedOrderInsight
  onApplyImprovement: (params: {
    insightId: string
    improvementText: string
    scope: 'store' | 'global'
    isCustom?: boolean
  }) => Promise<boolean>
  onRevertImprovement: (params: { insightId: string; appliedId: string }) => Promise<boolean>
}) {
  const sat = satisfactionBadge(item.satisfactionRating)
  const spd = speedBadge(item.speedRating)

  return (
    <div className="bg-white rounded-2xl border border-[#E8E1D3] p-4 sm:p-5 shadow-[0_4px_20px_rgba(38,30,22,0.05)] space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#465945] text-white text-[11px] font-bold">
              <i className="bi bi-bag-check-fill"></i>
              <span>Orden completada</span>
            </span>
            <span className="text-sm font-black text-[#1F1A17] tracking-tight">
              {item.storeName}
            </span>
            <span className="text-xs font-bold text-[#6E655D]">· {item.customerName}</span>
            <span className="text-xs font-black text-[#1F1A17] tabular-nums">
              ${item.orderTotal.toFixed(2)}
            </span>
            {Array.isArray(item.chatLabels) &&
              item.chatLabels.map((lbl) => (
                <span
                  key={lbl}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#D57713]/12 border border-[#D57713]/30 text-[#9A5309] text-[10px] font-bold"
                >
                  <i className="bi bi-tag-fill text-[9px]"></i>
                  <span>{lbl}</span>
                </span>
              ))}
          </div>
          <p className="text-xs font-medium text-[#6E655D] mt-1">{item.orderItemsSummary}</p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${sat.cls}`}
          >
            <i className={`bi ${sat.icon}`}></i>
            <span>{sat.label}</span>
          </span>
          <span
            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${spd.cls}`}
          >
            <span>{spd.label}</span>
          </span>
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-[11px] font-black text-[#1F1A17]">
            <i className="bi bi-star-fill text-[#D57713]"></i>
            <span>{item.attentionScore}/5</span>
          </span>
        </div>
      </div>

      {/* Métricas rápidas */}
      <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold text-[#6E655D]">
        <span>
          <strong className="text-[#1F1A17]">Cierre:</strong>{' '}
          {item.orderCreatedByAi ? '100% por Iris' : 'Con apoyo humano / web'}
        </span>
        {item.avgAgentResponseSeconds !== null && (
          <span>
            <strong className="text-[#1F1A17]">Resp. media:</strong> {item.avgAgentResponseSeconds}s
          </span>
        )}
        {item.timeToOrderMinutes !== null && (
          <span>
            <strong className="text-[#1F1A17]">Tiempo hasta pedir:</strong> {item.timeToOrderMinutes} min
          </span>
        )}
        <span>
          <strong className="text-[#1F1A17]">Mensajes:</strong> {item.customerMessageCount} cliente / {item.aiMessageCount} Iris
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[#E8E1D3]/70">
        <div>
          <p className="text-xs font-extrabold text-[#374736] mb-1">Qué salió bien</p>
          <ul className="space-y-1 text-xs font-medium text-[#1F1A17] leading-relaxed">
            {item.whatWentWell.map((w, idx) => (
              <li key={idx}>• {w}</li>
            ))}
          </ul>
        </div>

        <div>
          <p className="text-xs font-extrabold text-[#1F1A17] mb-1">
            Qué ayudó al cliente a buscar lo que quería
          </p>
          {item.searchHelpers.length > 0 ? (
            <ul className="space-y-1 text-xs font-medium text-[#1F1A17] leading-relaxed">
              {item.searchHelpers.map((h, idx) => (
                <li key={idx}>• {h}</li>
              ))}
            </ul>
          ) : (
            <p className="text-xs font-medium text-[#6E655D]">
              El cliente ya tenía claro su pedido desde el inicio.
            </p>
          )}
        </div>
      </div>

      <p className="text-xs font-medium text-[#6E655D] leading-relaxed">
        <strong className="text-[#1F1A17]">Rapidez y satisfacción:</strong> {item.speedNotes}{' '}
        {item.satisfactionNotes}
      </p>

      <div className="pt-2 border-t border-[#E8E1D3]/70">
        <CardImprovementsChecklist
          insightId={item.id}
          storeName={item.storeName}
          defaultScope={item.suggestedFixScope === 'global' ? 'global' : 'store'}
          suggestions={item.frictionPoints}
          appliedList={item.appliedImprovements}
          emptyHint="Sin fricciones detectadas, pero puedes ingresar una mejora personalizada si lo deseas."
          onApply={onApplyImprovement}
          onRevert={onRevertImprovement}
        />
      </div>
    </div>
  )
}

function UnsoldConversationCard({
  item,
  onApplyImprovement,
  onRevertImprovement,
}: {
  item: UnsoldConversationInsight
  onApplyImprovement: (params: {
    insightId: string
    improvementText: string
    scope: 'store' | 'global'
    isCustom?: boolean
  }) => Promise<boolean>
  onRevertImprovement: (params: { insightId: string; appliedId: string }) => Promise<boolean>
}) {
  return (
    <div className="bg-white rounded-2xl border border-[#E8E1D3] p-4 sm:p-5 shadow-[0_4px_20px_rgba(38,30,22,0.05)] space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F2ECE0] border border-[#E8E1D3] text-[#1F1A17] text-[11px] font-bold">
              <i className="bi bi-chat-left-dots"></i>
              <span>Sin venta al cierre</span>
            </span>
            <span className="text-sm font-black text-[#1F1A17] tracking-tight">
              {item.storeName}
            </span>
            <span className="text-xs font-bold text-[#6E655D]">· {item.customerName}</span>
            {Array.isArray(item.chatLabels) &&
              item.chatLabels.map((lbl) => (
                <span
                  key={lbl}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#D57713]/12 border border-[#D57713]/30 text-[#9A5309] text-[10px] font-bold"
                >
                  <i className="bi bi-tag-fill text-[9px]"></i>
                  <span>{lbl}</span>
                </span>
              ))}
          </div>
          <p className="text-xs font-semibold text-[#1F1A17] mt-1">
            Buscaba: <span className="font-medium text-[#6E655D]">{item.customerIntentSummary}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="px-2.5 py-0.5 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-[11px] font-bold text-[#1F1A17]">
            Etapa: {DROPOFF_STAGE_LABELS[item.dropOffStage] || item.dropOffStage}
          </span>
          {item.agentMistake && (
            <span className="px-2.5 py-0.5 rounded-full bg-[#C11640]/10 border border-[#C11640]/30 text-[11px] font-bold text-[#A31135]">
              Error de atención detectado
            </span>
          )}
        </div>
      </div>

      <p className="text-xs font-medium text-[#1F1A17] leading-relaxed">
        <strong className="font-extrabold">Por qué no se concretó:</strong> {item.dropOffReason}
      </p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[#E8E1D3]/70">
        <CardImprovementsChecklist
          insightId={item.id}
          storeName={item.storeName}
          defaultScope={
            item.suggestedRuleScope === 'global' || item.missingInfoOwner === 'global_agent'
              ? 'global'
              : 'store'
          }
          suggestions={item.whatToImprove}
          appliedList={item.appliedImprovements}
          emptyHint="Atención adecuada de Iris (sin acción pendiente, o agrega una mejora personalizada)."
          onApply={onApplyImprovement}
          onRevert={onRevertImprovement}
        />

        <div>
          <p className="text-xs font-extrabold text-[#A31135] mb-1">Información que faltaba</p>
          {item.missingInformation.length > 0 ? (
            <ul className="space-y-1 text-xs font-medium text-[#1F1A17] leading-relaxed">
              {item.missingInformation.map((mi, idx) => (
                <li key={idx}>• {mi}</li>
              ))}
            </ul>
          ) : (
            <p className="text-xs font-medium text-[#6E655D]">
              No faltó información del catálogo ni de la tienda.
            </p>
          )}
        </div>
      </div>

      {item.agentMistake && item.agentMistakeDetail && (
        <div className="p-3 rounded-xl bg-[#C11640]/10 border border-[#C11640]/25 text-xs font-medium text-[#A31135]">
          <strong>Fallo detectado en Iris:</strong> {item.agentMistakeDetail}
        </div>
      )}

      {item.suggestedStoreMessage && (
        <div className="p-3 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs font-medium text-[#1F1A17]">
          <strong className="font-extrabold text-[#374736]">
            Mensaje sugerido para la tienda:{' '}
          </strong>
          &ldquo;{item.suggestedStoreMessage}&rdquo;
        </div>
      )}
    </div>
  )
}

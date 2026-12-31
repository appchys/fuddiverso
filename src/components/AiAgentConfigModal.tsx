'use client'

import React, { useEffect, useState } from 'react'
import { auth } from '@/lib/firebase'
import { AiAgentDiaryPanel } from '@/components/AiAgentDiaryPanel'
import type {
  AiAgentConfig,
  AiAgentMode,
  AiProviderId,
  AiTone,
  AiTriggerMode,
  AvailableAiProviders,
} from '@/lib/ai-chat-agent'

interface AiAgentConfigModalProps {
  isOpen: boolean
  businessId?: string
  onClose: () => void
  onStatusChange?: (enabled: boolean) => void
}

const DEFAULT_CONFIG: AiAgentConfig = {
  enabled: false,
  mode: 'suggest_only',
  provider: 'auto',
  tone: 'friendly',
  triggerMode: 'always',
  daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
  startTime: '09:00',
  endTime: '22:00',
  includeCatalog: true,
  customInstructions: '',
  learnedRules: [],
  trainerPhones: [],
  pauseOnHumanReplyMinutes: 30,
  cooldownSeconds: 6,
  replyDelaySeconds: 0,
  ignoredLabels: [],
  channels: {
    whatsapp: true,
    instagram: true,
  },
}

const PRESET_IGNORED_LABELS = ['Delivery', 'Proveedor', 'Personal', 'VIP', 'Pendiente'] as const

const REPLY_DELAY_OPTIONS = [
  { seconds: 0, label: 'Inmediato (sin espera)' },
  { seconds: 15, label: '15 segundos' },
  { seconds: 30, label: '30 segundos' },
  { seconds: 45, label: '45 segundos' },
  { seconds: 60, label: '1 minuto' },
  { seconds: 120, label: '2 minutos' },
  { seconds: 180, label: '3 minutos' },
]

const DAY_OPTIONS = [
  { value: 1, short: 'L', label: 'Lun' },
  { value: 2, short: 'M', label: 'Mar' },
  { value: 3, short: 'X', label: 'Mié' },
  { value: 4, short: 'J', label: 'Jue' },
  { value: 5, short: 'V', label: 'Vie' },
  { value: 6, short: 'S', label: 'Sáb' },
  { value: 0, short: 'D', label: 'Dom' },
]

const TRIGGER_MODES: Array<{ value: AiTriggerMode; label: string; desc: string; icon: string }> = [
  { value: 'always', label: 'Siempre', desc: '24/7 en cualquier momento', icon: 'bi-stars' },
  { value: 'store_open', label: 'Tienda abierta', desc: 'Solo en horario de atención', icon: 'bi-shop' },
  { value: 'store_closed', label: 'Tienda cerrada', desc: 'Solo cuando el local está cerrado', icon: 'bi-moon-stars' },
  { value: 'schedule', label: 'Horario propio', desc: 'Días y horas personalizados', icon: 'bi-clock-history' },
]

const TONE_OPTIONS: Array<{ value: AiTone; label: string; desc: string }> = [
  { value: 'friendly', label: 'Amigable', desc: 'Cercano y cálido' },
  { value: 'professional', label: 'Profesional', desc: 'Formal y cordial' },
  { value: 'concise', label: 'Breve', desc: 'Directo al grano' },
]

const PAUSE_OPTIONS = [
  { minutes: 0, label: 'No pausar' },
  { minutes: 3, label: '3 minutos' },
  { minutes: 15, label: '15 minutos' },
  { minutes: 30, label: '30 minutos' },
  { minutes: 60, label: '1 hora' },
  { minutes: 120, label: '2 horas' },
]

const PROVIDER_LABELS: Array<{ id: AiProviderId; label: string; envKey?: string }> = [
  { id: 'auto', label: 'Automático (con respaldo)' },
  { id: 'gemini', label: 'Google Gemini Flash (Gratis)', envKey: 'GEMINI_API_KEY' },
  { id: 'groq', label: 'Groq GPT-OSS 120B (Gratis)', envKey: 'GROQ_API_KEY' },
  { id: 'mistral', label: 'Mistral AI (Gratis)', envKey: 'MISTRAL_API_KEY' },
  { id: 'openrouter', label: 'OpenRouter Free', envKey: 'OPENROUTER_API_KEY' },
  { id: 'moonshot', label: 'Moonshot AI', envKey: 'MOONSHOT_API_KEY' },
]

export function AiAgentConfigModal({
  isOpen,
  businessId,
  onClose,
  onStatusChange,
}: AiAgentConfigModalProps) {
  const [config, setConfig] = useState<AiAgentConfig>(DEFAULT_CONFIG)
  const [availableProviders, setAvailableProviders] = useState<AvailableAiProviders>({
    gemini: false,
    groq: false,
    mistral: false,
    openrouter: false,
    moonshot: false,
  })
  const [loading, setLoading] = useState(true)
  const [modalTab, setModalTab] = useState<'config' | 'diary'>('config')
  const [saving, setSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [successMsg, setSuccessMsg] = useState<string | null>(null)

  // Simulador de prueba y entrenamiento
  const [testInput, setTestInput] = useState('')
  const [customIgnoredLabel, setCustomIgnoredLabel] = useState('')
  const [newRuleInput, setNewRuleInput] = useState('')
  const [newTrainerPhone, setNewTrainerPhone] = useState('')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ reply: string; provider?: string } | null>(null)
  const [testError, setTestError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen || !businessId) return
    let cancelled = false

    const loadConfig = async () => {
      setLoading(true)
      setErrorMsg(null)
      setSuccessMsg(null)
      setTestResult(null)
      setTestError(null)
      try {
        const idToken = await auth.currentUser?.getIdToken()
        const res = await fetch(`/api/ai-agent/config?businessId=${encodeURIComponent(businessId)}`, {
          headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
          cache: 'no-store',
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          throw new Error(data?.error || 'No se pudo cargar la configuración')
        }
        if (!cancelled) {
          if (data?.config) {
            setConfig(data.config)
            onStatusChange?.(Boolean(data.config.enabled))
          }
          if (data?.availableProviders) {
            setAvailableProviders(data.availableProviders)
          }
        }
      } catch (err: any) {
        if (!cancelled) {
          setErrorMsg(err?.message || 'Error cargando la configuración del agente de IA.')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void loadConfig()
    return () => {
      cancelled = true
    }
  }, [isOpen, businessId, onStatusChange])

  if (!isOpen) return null

  const hasAnyProvider = Object.values(availableProviders).some(Boolean)

  const toggleDay = (dayVal: number) => {
    setConfig((prev) => ({
      ...prev,
      daysOfWeek: prev.daysOfWeek.includes(dayVal)
        ? prev.daysOfWeek.length > 1
          ? prev.daysOfWeek.filter((d) => d !== dayVal)
          : prev.daysOfWeek
        : [...prev.daysOfWeek, dayVal],
    }))
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!businessId || saving) return
    setSaving(true)
    setErrorMsg(null)
    setSuccessMsg(null)
    try {
      const idToken = await auth.currentUser?.getIdToken()
      const res = await fetch('/api/ai-agent/config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({ businessId, config }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo guardar la configuración')
      }
      if (data.config) {
        setConfig(data.config)
        onStatusChange?.(Boolean(data.config.enabled))
      }
      setSuccessMsg('Configuración guardada correctamente.')
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error guardando la configuración.')
    } finally {
      setSaving(false)
    }
  }

  const handleRunTest = async () => {
    if (!businessId || testing) return
    const sample = testInput.trim() || 'Hola, ¿están abiertos y qué productos tienen disponibles?'
    setTesting(true)
    setTestError(null)
    setTestResult(null)
    try {
      const idToken = await auth.currentUser?.getIdToken()
      const res = await fetch('/api/ai-agent/reply', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          businessId,
          testMessage: sample,
          chatHistory: [],
          configOverride: config,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo generar una respuesta de prueba.')
      }
      setTestResult({ reply: data.reply, provider: data.provider })
    } catch (err: any) {
      setTestError(err?.message || 'Error al probar el agente de IA.')
    } finally {
      setTesting(false)
    }
  }

  return (
    <div
      className={`fixed inset-0 z-[120] bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center ${
        modalTab === 'diary' ? 'p-0' : 'p-3 sm:p-4'
      }`}
      onClick={onClose}
    >
      <div
        className={`w-full bg-white overflow-hidden flex flex-col transition-all ${
          modalTab === 'diary'
            ? 'h-full max-w-none max-h-none rounded-none border-0 shadow-none'
            : 'max-w-xl max-h-[90vh] rounded-2xl shadow-2xl border border-slate-200'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 pt-3.5 pb-2.5 border-b border-slate-200 bg-gradient-to-r from-violet-50/80 via-indigo-50/50 to-slate-50 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-violet-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                <i className="bi bi-stars text-base"></i>
              </div>
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-black text-gray-900 tracking-tight leading-tight truncate">
                  Iris · Agente de IA para Mensajes
                </h2>
                <p className="text-[11px] font-medium text-gray-500 leading-relaxed truncate">
                  Sugiere o responde automáticamente usando el catálogo de tu tienda
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-xl text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 inline-flex items-center justify-center transition-colors cursor-pointer shrink-0"
              aria-label="Cerrar"
            >
              <i className="bi bi-x-lg text-sm"></i>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-white/80 border border-slate-200/80">
            <button
              type="button"
              onClick={() => setModalTab('config')}
              className={`px-3 py-1.5 rounded-lg text-xs font-black tracking-tight transition-all cursor-pointer inline-flex items-center justify-center gap-1.5 ${
                modalTab === 'config'
                  ? 'bg-violet-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <i className="bi bi-sliders" />
              <span>Configuración</span>
            </button>
            <button
              type="button"
              onClick={() => setModalTab('diary')}
              className={`px-3 py-1.5 rounded-lg text-xs font-black tracking-tight transition-all cursor-pointer inline-flex items-center justify-center gap-1.5 ${
                modalTab === 'diary'
                  ? 'bg-violet-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <i className="bi bi-journal-text" />
              <span>Diario de Iris</span>
            </button>
          </div>
        </div>

        {/* Body */}
        {modalTab === 'diary' ? (
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-slate-50/40">
            <div className="max-w-6xl mx-auto w-full">
              <AiAgentDiaryPanel businessId={businessId} />
            </div>
          </div>
        ) : (
        <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {loading ? (
            <div className="py-12 text-center text-xs font-medium text-gray-500">
              Cargando configuración del agente...
            </div>
          ) : (
            <>
              {/* Estado de proveedores configurados */}
              <div
                className={`p-3 rounded-xl border text-xs ${
                  hasAnyProvider
                    ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                    : 'bg-amber-50/80 border-amber-200 text-amber-900'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="font-bold flex items-center gap-1.5">
                    <i className={`bi ${hasAnyProvider ? 'bi-check-circle-fill text-emerald-600' : 'bi-exclamation-triangle-fill text-amber-600'}`}></i>
                    {hasAnyProvider ? 'Proveedores de IA detectados' : 'Falta configurar una API Key gratuita'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(['gemini', 'groq', 'mistral', 'openrouter', 'moonshot'] as const).map((p) => {
                    const active = availableProviders[p]
                    return (
                      <span
                        key={p}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          active
                            ? 'bg-white border-emerald-300 text-emerald-700'
                            : 'bg-white/60 border-slate-200 text-slate-400'
                        }`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${active ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                        {p.toUpperCase()}
                      </span>
                    )
                  })}
                </div>
                {!hasAnyProvider && (
                  <p className="mt-2 text-[11px] font-medium text-amber-800 leading-relaxed">
                    Agrega <code className="px-1 py-0.5 bg-amber-100 rounded font-mono">GEMINI_API_KEY</code> (Google AI Studio) o{' '}
                    <code className="px-1 py-0.5 bg-amber-100 rounded font-mono">GROQ_API_KEY</code> en tus variables de entorno para activar el agente gratis.
                  </p>
                )}
              </div>

              {errorMsg && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                  {errorMsg}
                </div>
              )}

              {successMsg && (
                <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-medium">
                  {successMsg}
                </div>
              )}

              {/* Switch principal */}
              <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/60 flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-black text-gray-900 tracking-tight">
                    Activar a Iris (Agente de IA)
                  </p>
                  <p className="text-[11px] font-medium text-gray-500 leading-relaxed">
                    Habilita sugerencias o respuestas automáticas en el chat de tu tienda
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={config.enabled}
                  onClick={() => setConfig((prev) => ({ ...prev, enabled: !prev.enabled }))}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                    config.enabled ? 'bg-violet-600' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                      config.enabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {/* Modo de operación */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Modo de funcionamiento
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(
                    [
                      {
                        value: 'suggest_only' as AiAgentMode,
                        title: 'Solo sugerencias (Copiloto)',
                        desc: 'Redacta con 1 clic (✨) en el chat web y tú decides si enviarlo.',
                        icon: 'bi-magic',
                      },
                      {
                        value: 'auto_reply' as AiAgentMode,
                        title: 'Respuesta automática',
                        desc: 'Responde solo los mensajes entrantes de clientes en tiempo real.',
                        icon: 'bi-robot',
                      },
                    ]
                  ).map((item) => {
                    const active = config.mode === item.value
                    return (
                      <button
                        key={item.value}
                        type="button"
                        onClick={() => setConfig((prev) => ({ ...prev, mode: item.value }))}
                        className={`text-left p-3 rounded-xl border transition-all cursor-pointer ${
                          active
                            ? 'bg-violet-50 border-violet-400 ring-1 ring-violet-400'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 mb-1">
                          <i className={`bi ${item.icon} text-sm ${active ? 'text-violet-600' : 'text-slate-500'}`}></i>
                          <span className="text-xs font-bold text-gray-900">{item.title}</span>
                        </div>
                        <p className="text-[11px] font-medium text-gray-500 leading-relaxed">
                          {item.desc}
                        </p>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Opciones solo cuando está en modo auto_reply */}
              {config.mode === 'auto_reply' && (
                <div className="space-y-3 p-3.5 rounded-xl border border-violet-200/80 bg-violet-50/30">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5">
                      ¿Cuándo responde automáticamente?
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      {TRIGGER_MODES.map((opt) => {
                        const active = config.triggerMode === opt.value
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setConfig((prev) => ({ ...prev, triggerMode: opt.value }))}
                            className={`text-left p-2 rounded-xl border transition-all cursor-pointer ${
                              active
                                ? 'bg-white border-violet-400 ring-1 ring-violet-400'
                                : 'bg-white/70 border-slate-200 hover:border-slate-300'
                            }`}
                          >
                            <div className="flex items-center gap-1.5">
                              <i className={`bi ${opt.icon} text-xs ${active ? 'text-violet-600' : 'text-slate-500'}`}></i>
                              <span className="text-xs font-bold text-gray-900">{opt.label}</span>
                            </div>
                            <p className="text-[10px] font-medium text-gray-500 mt-0.5">{opt.desc}</p>
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  {config.triggerMode === 'schedule' && (
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {DAY_OPTIONS.map((d) => {
                          const selected = config.daysOfWeek.includes(d.value)
                          return (
                            <button
                              key={d.value}
                              type="button"
                              onClick={() => toggleDay(d.value)}
                              className={`w-8 h-8 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                                selected
                                  ? 'bg-violet-600 border-violet-600 text-white'
                                  : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                              }`}
                              title={d.label}
                            >
                              {d.short}
                            </button>
                          )
                        })}
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 mb-1">Desde</label>
                          <input
                            type="time"
                            value={config.startTime}
                            onChange={(e) => setConfig((prev) => ({ ...prev, startTime: e.target.value }))}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-gray-900"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 mb-1">Hasta</label>
                          <input
                            type="time"
                            value={config.endTime}
                            onChange={(e) => setConfig((prev) => ({ ...prev, endTime: e.target.value }))}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-gray-900"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">Canales activos</label>
                      <div className="flex items-center gap-2">
                        <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 cursor-pointer bg-white px-2.5 py-1.5 rounded-lg border border-slate-200">
                          <input
                            type="checkbox"
                            checked={config.channels.whatsapp}
                            onChange={(e) =>
                              setConfig((prev) => ({
                                ...prev,
                                channels: { ...prev.channels, whatsapp: e.target.checked },
                              }))
                            }
                            className="rounded text-violet-600"
                          />
                          <i className="bi bi-whatsapp text-green-600"></i>
                          WhatsApp
                        </label>
                        <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 cursor-pointer bg-white px-2.5 py-1.5 rounded-lg border border-slate-200">
                          <input
                            type="checkbox"
                            checked={config.channels.instagram}
                            onChange={(e) =>
                              setConfig((prev) => ({
                                ...prev,
                                channels: { ...prev.channels, instagram: e.target.checked },
                              }))
                            }
                            className="rounded text-violet-600"
                          />
                          <i className="bi bi-instagram text-pink-600"></i>
                          Instagram
                        </label>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        Pausar si responde un humano
                      </label>
                      <select
                        value={config.pauseOnHumanReplyMinutes}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            pauseOnHumanReplyMinutes: Number(e.target.value),
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-gray-900"
                      >
                        {PAUSE_OPTIONS.map((opt) => (
                          <option key={opt.minutes} value={opt.minutes}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        Tiempo de espera antes de responder
                      </label>
                      <select
                        value={config.replyDelaySeconds ?? 0}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            replyDelaySeconds: Number(e.target.value),
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-gray-900"
                      >
                        {REPLY_DELAY_OPTIONS.map((opt) => (
                          <option key={opt.seconds} value={opt.seconds}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <p className="text-[11px] text-slate-500 mt-1">
                        Si un humano responde antes de que pase este tiempo, la IA no interviene.
                      </p>
                    </div>
                  </div>

                  {/* Omitir chats con etiquetas */}
                  <div className="pt-2 border-t border-slate-200/70 space-y-2">
                    <div>
                      <label className="block text-xs font-bold text-slate-700">
                        Omitir chats con etiquetas
                      </label>
                      <p className="text-[11px] text-slate-500">
                        La IA no responderá automáticamente en chats que tengan alguna de estas etiquetas.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {Array.from(
                        new Set([...PRESET_IGNORED_LABELS, ...(config.ignoredLabels || [])])
                      ).map((lbl) => {
                        const active = (config.ignoredLabels || []).some(
                          (x) => x.toLowerCase() === lbl.toLowerCase()
                        )
                        return (
                          <button
                            key={lbl}
                            type="button"
                            onClick={() =>
                              setConfig((prev) => {
                                const current = prev.ignoredLabels || []
                                const exists = current.some(
                                  (x) => x.toLowerCase() === lbl.toLowerCase()
                                )
                                return {
                                  ...prev,
                                  ignoredLabels: exists
                                    ? current.filter((x) => x.toLowerCase() !== lbl.toLowerCase())
                                    : [...current, lbl],
                                }
                              })
                            }
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[11px] font-bold transition-all cursor-pointer ${
                              active
                                ? 'bg-violet-100 text-violet-800 border-violet-300'
                                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            <i className={`bi ${active ? 'bi-check2' : 'bi-tag'} text-[10px]`}></i>
                            <span>{lbl}</span>
                          </button>
                        )
                      })}
                    </div>
                    <div className="flex items-center gap-1.5 max-w-xs">
                      <input
                        type="text"
                        value={customIgnoredLabel}
                        onChange={(e) => setCustomIgnoredLabel(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && customIgnoredLabel.trim()) {
                            e.preventDefault()
                            const clean = customIgnoredLabel.trim().slice(0, 40)
                            setConfig((prev) => {
                              const current = prev.ignoredLabels || []
                              if (current.some((x) => x.toLowerCase() === clean.toLowerCase())) {
                                return prev
                              }
                              return { ...prev, ignoredLabels: [...current, clean] }
                            })
                            setCustomIgnoredLabel('')
                          }
                        }}
                        placeholder="Agregar otra etiqueta..."
                        className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-violet-500/30 focus:border-violet-400"
                      />
                      <button
                        type="button"
                        disabled={!customIgnoredLabel.trim()}
                        onClick={() => {
                          const clean = customIgnoredLabel.trim().slice(0, 40)
                          if (!clean) return
                          setConfig((prev) => {
                            const current = prev.ignoredLabels || []
                            if (current.some((x) => x.toLowerCase() === clean.toLowerCase())) {
                              return prev
                            }
                            return { ...prev, ignoredLabels: [...current, clean] }
                          })
                          setCustomIgnoredLabel('')
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 disabled:opacity-40 text-white text-xs font-bold cursor-pointer"
                      >
                        Agregar
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Proveedor y Tono */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Motor de IA
                  </label>
                  <select
                    value={config.provider}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, provider: e.target.value as AiProviderId }))
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-violet-500/30 focus:border-violet-400"
                  >
                    {PROVIDER_LABELS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Tono de respuesta
                  </label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {TONE_OPTIONS.map((t) => {
                      const active = config.tone === t.value
                      return (
                        <button
                          key={t.value}
                          type="button"
                          onClick={() => setConfig((prev) => ({ ...prev, tone: t.value }))}
                          className={`py-2 px-1.5 rounded-xl border text-center transition-all cursor-pointer ${
                            active
                              ? 'bg-violet-50 border-violet-400 text-violet-800 font-bold'
                              : 'bg-white border-slate-200 text-slate-600 font-semibold hover:bg-slate-50'
                          }`}
                        >
                          <span className="block text-[11px] leading-tight">{t.label}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>

              {/* Catálogo */}
              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-white cursor-pointer hover:bg-slate-50/70 transition-colors">
                <input
                  type="checkbox"
                  checked={config.includeCatalog}
                  onChange={(e) => setConfig((prev) => ({ ...prev, includeCatalog: e.target.checked }))}
                  className="mt-0.5 rounded text-violet-600"
                />
                <div>
                  <span className="block text-xs font-bold text-gray-900">
                    Usar catálogo real de productos y horarios
                  </span>
                  <span className="block text-[11px] font-medium text-gray-500 leading-relaxed">
                    El agente consultará tus productos disponibles, precios, variantes y si la tienda está abierta.
                  </span>
                </div>
              </label>

              {/* Instrucciones personalizadas */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Instrucciones personalizadas (opcional)
                </label>
                <textarea
                  rows={3}
                  value={config.customInstructions}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, customInstructions: e.target.value }))
                  }
                  placeholder="Ej. Envíos gratis en pedidos mayores a $15. Tiempo de entrega promedio 25-35 min. Si piden factura, solicitar RUC y correo."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-violet-500/30 focus:border-violet-400 resize-none leading-relaxed"
                />
              </div>

              {/* Entrenamiento por WhatsApp (Reglas aprendidas) */}
              <div className="p-3.5 rounded-xl border border-emerald-200/80 bg-emerald-50/40 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="text-xs font-black text-gray-900 tracking-tight flex items-center gap-1.5">
                      <i className="bi bi-whatsapp text-emerald-600"></i>
                      Entrenamiento por WhatsApp ({(config.learnedRules || []).length})
                    </span>
                    <p className="text-[11px] font-medium text-gray-500 leading-relaxed mt-0.5">
                      Enséñale o corrígele directamente desde WhatsApp enviando{' '}
                      <code className="px-1 py-0.5 rounded bg-white border border-emerald-200 text-emerald-800 font-bold">
                        #aprender ...
                      </code>
                      ,{' '}
                      <code className="px-1 py-0.5 rounded bg-white border border-emerald-200 text-emerald-800 font-bold">
                        #reglas
                      </code>{' '}
                      o{' '}
                      <code className="px-1 py-0.5 rounded bg-white border border-emerald-200 text-emerald-800 font-bold">
                        #borrar 1
                      </code>{' '}
                      al número de tu tienda (o hablándole natural al Asistente de Fuddi).
                    </p>
                  </div>
                </div>

                {/* Lista de reglas aprendidas */}
                {(config.learnedRules || []).length > 0 ? (
                  <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                    {(config.learnedRules || []).map((item, idx) => (
                      <div
                        key={item.id}
                        className="flex items-start justify-between gap-2 p-2 rounded-lg bg-white border border-emerald-200/70 text-xs"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <p className="text-gray-800 font-medium leading-snug">
                            <span className="font-black text-emerald-700 mr-1">{idx + 1}.</span>
                            {item.rule}
                          </p>
                          <div className="flex items-center flex-wrap gap-1.5 text-[10px] text-slate-400 font-medium">
                            <span>
                              {item.source === 'whatsapp_store'
                                ? 'WhatsApp tienda'
                                : item.source === 'whatsapp_admin'
                                ? 'Asistente Fuddi'
                                : 'Panel web'}
                            </span>
                            {item.addedByPhone && <span>• {item.addedByPhone}</span>}
                            {typeof item.expiresAtMillis === 'number' && item.expiresAtMillis > 0 && (
                              <span
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full font-bold ${
                                  Date.now() >= item.expiresAtMillis
                                    ? 'bg-rose-50 text-rose-600'
                                    : 'bg-amber-50 text-amber-700'
                                }`}
                              >
                                <i className="bi bi-clock-history"></i>
                                {Date.now() >= item.expiresAtMillis
                                  ? 'Expirada'
                                  : `Hasta ${new Date(item.expiresAtMillis).toLocaleString('es-EC', {
                                      day: '2-digit',
                                      month: '2-digit',
                                      hour: '2-digit',
                                      minute: '2-digit',
                                      hour12: true,
                                    })}`}
                              </span>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          title="Eliminar regla"
                          onClick={() =>
                            setConfig((prev) => ({
                              ...prev,
                              learnedRules: (prev.learnedRules || []).filter((r) => r.id !== item.id),
                            }))
                          }
                          className="p-1 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer shrink-0"
                        >
                          <i className="bi bi-trash3 text-xs"></i>
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] font-medium text-slate-500 italic bg-white/70 px-2.5 py-2 rounded-lg border border-dashed border-emerald-200">
                    Aún no hay aprendizajes guardados. Envía #aprender desde WhatsApp o agrega uno aquí abajo.
                  </p>
                )}

                {/* Agregar aprendizaje manual */}
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newRuleInput}
                    onChange={(e) => setNewRuleInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newRuleInput.trim()) {
                        e.preventDefault()
                        const clean = newRuleInput.trim().slice(0, 450)
                        setConfig((prev) => ({
                          ...prev,
                          learnedRules: [
                            ...(prev.learnedRules || []),
                            {
                              id: `rule_${Date.now()}`,
                              rule: clean,
                              source: 'web' as const,
                              createdAtMillis: Date.now(),
                            },
                          ].slice(-50),
                        }))
                        setNewRuleInput('')
                      }
                    }}
                    placeholder="Agregar enseñanza rápida (ej. Los domingos solo hasta las 6pm)..."
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-white text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                  />
                  <button
                    type="button"
                    disabled={!newRuleInput.trim()}
                    onClick={() => {
                      const clean = newRuleInput.trim().slice(0, 450)
                      if (!clean) return
                      setConfig((prev) => ({
                        ...prev,
                        learnedRules: [
                          ...(prev.learnedRules || []),
                          {
                            id: `rule_${Date.now()}`,
                            rule: clean,
                            source: 'web' as const,
                            createdAtMillis: Date.now(),
                          },
                        ].slice(-50),
                      }))
                      setNewRuleInput('')
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold cursor-pointer shrink-0"
                  >
                    Agregar
                  </button>
                </div>

                {/* Teléfonos extra autorizados */}
                <div className="pt-2 border-t border-emerald-200/60 space-y-1.5">
                  <label className="block text-[11px] font-bold text-slate-700">
                    Teléfonos adicionales autorizados para entrenar (opcional)
                  </label>
                  <p className="text-[10px] font-medium text-slate-500 leading-relaxed">
                    Los números de WhatsApp y notificación de tu tienda ya están autorizados automáticamente (también tu chat &ldquo;Tú&rdquo;).
                  </p>
                  {(config.trainerPhones || []).length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {(config.trainerPhones || []).map((phone) => (
                        <span
                          key={phone}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-emerald-300 text-[11px] font-bold text-emerald-800"
                        >
                          <i className="bi bi-phone text-[10px]"></i>
                          <span>{phone}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setConfig((prev) => ({
                                ...prev,
                                trainerPhones: (prev.trainerPhones || []).filter((p) => p !== phone),
                              }))
                            }
                            className="ml-0.5 text-emerald-600 hover:text-rose-600 cursor-pointer"
                          >
                            <i className="bi bi-x"></i>
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="flex items-center gap-1.5 max-w-xs">
                    <input
                      type="text"
                      value={newTrainerPhone}
                      onChange={(e) => setNewTrainerPhone(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && newTrainerPhone.trim()) {
                          e.preventDefault()
                          const clean = newTrainerPhone.trim().slice(0, 30)
                          if (clean.replace(/\D/g, '').length >= 7) {
                            setConfig((prev) => ({
                              ...prev,
                              trainerPhones: Array.from(new Set([...(prev.trainerPhones || []), clean])),
                            }))
                            setNewTrainerPhone('')
                          }
                        }
                      }}
                      placeholder="Ej. 0991234567"
                      className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                    />
                    <button
                      type="button"
                      disabled={newTrainerPhone.replace(/\D/g, '').length < 7}
                      onClick={() => {
                        const clean = newTrainerPhone.trim().slice(0, 30)
                        if (clean.replace(/\D/g, '').length < 7) return
                        setConfig((prev) => ({
                          ...prev,
                          trainerPhones: Array.from(new Set([...(prev.trainerPhones || []), clean])),
                        }))
                        setNewTrainerPhone('')
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 disabled:opacity-40 text-white text-xs font-bold cursor-pointer"
                    >
                      Añadir
                    </button>
                  </div>
                </div>
              </div>

              {/* Simulador de prueba */}
              <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/80 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-black text-gray-900 tracking-tight flex items-center gap-1.5">
                    <i className="bi bi-chat-square-text text-violet-600"></i>
                    Probar respuesta del agente
                  </span>
                  {testResult?.provider && (
                    <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-violet-100 text-violet-700">
                      {testResult.provider}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={testInput}
                    onChange={(e) => setTestInput(e.target.value)}
                    placeholder="Ej. Hola, ¿qué combos tienen hoy?"
                    className="flex-1 px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
                  />
                  <button
                    type="button"
                    disabled={testing}
                    onClick={() => void handleRunTest()}
                    className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-bold transition-colors cursor-pointer shrink-0"
                  >
                    {testing ? 'Pensando...' : 'Probar'}
                  </button>
                </div>
                {testError && (
                  <p className="text-[11px] font-medium text-rose-600">{testError}</p>
                )}
                {testResult && (
                  <div className="p-2.5 rounded-xl bg-white border border-violet-200 text-xs text-gray-800 whitespace-pre-wrap leading-relaxed">
                    {testResult.reply}
                  </div>
                )}
              </div>
            </>
          )}

          {/* Footer actions */}
          <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              Cerrar
            </button>
            <button
              type="submit"
              disabled={saving || loading}
              className="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer inline-flex items-center gap-1.5"
            >
              <i className="bi bi-check2-circle"></i>
              <span>{saving ? 'Guardando...' : 'Guardar configuración'}</span>
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  )
}

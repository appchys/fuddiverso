'use client'

import React, { useCallback, useEffect, useState } from 'react'
import type {
  AiAgentGlobalConfig,
  AiDailyUsageSummary,
  AiProviderId,
  AiProviderUsageItem,
  AiTone,
  AvailableAiProviders,
  IrisReadPermissionScope,
} from '@/lib/ai-chat-agent'
import type { StoreAssistantConfig } from '@/lib/store-assistant-agent'
import { AiAgentDiaryPanel } from '@/components/AiAgentDiaryPanel'
import { AiAgentInsightsPanel } from '@/components/AiAgentInsightsPanel'
import { AdminStoreAutoMessagesPanel } from '@/components/AdminStoreAutoMessagesPanel'

function CircularQuotaRing({ item }: { item: AiProviderUsageItem }) {
  const size = 78
  const strokeWidth = 7
  const radius = (size - strokeWidth) / 2
  const circumference = 2 * Math.PI * radius
  const pct = item.configured ? item.remainingPercent : 0
  const dashOffset = circumference - (pct / 100) * circumference

  const strokeColor = !item.configured
    ? '#cbd5e1'
    : pct > 40
    ? '#7c3aed'
    : pct > 15
    ? '#f59e0b'
    : '#e11d48'

  return (
    <div
      className="p-3.5 rounded-2xl border bg-white border-slate-200 shadow-2xs flex flex-col items-center text-center gap-2 min-w-[150px] shrink-0 transition-all"
    >
      <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="#e2e8f0"
            strokeWidth={strokeWidth}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            className="transition-all duration-500"
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-sm font-black text-gray-900 leading-none">
            {item.configured ? `${pct}%` : '—'}
          </span>
          <span className="text-[9px] font-semibold text-gray-400 mt-0.5">
            {item.configured ? 'restante' : 'inactivo'}
          </span>
        </div>
      </div>

      <div className="min-w-0 w-full space-y-0.5">
        <p className="text-xs font-black text-gray-900 tracking-tight truncate">{item.label}</p>
        <p className="text-[10px] font-medium text-gray-500 truncate" title={item.model}>
          {item.model}
        </p>
        {item.configured ? (
          <p className="text-[10px] font-bold text-slate-600 pt-0.5">
            {item.usedToday.toLocaleString('es-EC')} / {item.dailyLimit.toLocaleString('es-EC')} hoy
          </p>
        ) : (
          <p className="text-[10px] font-medium text-slate-400 pt-0.5">Sin API key</p>
        )}
        {item.rateLimitedToday > 0 && (
          <span className="inline-block mt-1 px-1.5 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-[9px] font-bold text-rose-600">
            {item.rateLimitedToday} límite(s) 429 hoy
          </span>
        )}
      </div>
    </div>
  )
}

const DYNAMIC_CONTEXT_ITEMS = [
  { icon: 'bi-clock-history', title: 'Fecha, hora y próxima apertura', desc: 'Hora exacta de Ecuador, si la tienda está abierta o cerrada y cuándo vuelve a abrir.' },
  { icon: 'bi-bag-heart', title: 'Catálogo real de productos', desc: 'Productos activos, precios, variantes y descripciones de cada tienda.' },
  { icon: 'bi-bank', title: 'Cuentas para transferencia', desc: 'Cuentas propias de la tienda o cuentas oficiales de Fuddi según su configuración.' },
  { icon: 'bi-geo-alt', title: 'Ubicación, pickup y zonas de envío', desc: 'Dirección, Google Maps del local y tarifas de envío personalizadas por zona.' },
  { icon: 'bi-person-vcard', title: 'Identificación del cliente', desc: 'Nombre registrado, celular y ubicaciones guardadas del cliente con su tarifa real.' },
  { icon: 'bi-tags', title: 'Etiquetas y estado del chat', desc: 'Conoce las etiquetas del chat (VIP, Delivery, Proveedor, Pendiente), preorden activa, comprobantes y estado en bandeja.' },
  { icon: 'bi-image', title: 'Lectura de imágenes', desc: 'Analiza comprobantes de pago, capturas de productos o mapas enviados en el chat.' },
]

const STORE_ASSISTANT_CAPABILITIES = [
  { icon: 'bi-bag-check', title: 'Pedidos de hoy y mañana', desc: 'Cantidad de pedidos válidos, cancelados, pendientes, en curso y agendados para mañana.' },
  { icon: 'bi-graph-up-arrow', title: 'Resumen de ventas', desc: 'Totales de hoy, ayer, esta semana (con desglose diario), semana pasada y este mes.' },
  { icon: 'bi-calculator', title: 'Cierre por Delivery', desc: 'Reporte por repartidor idéntico a /pedidos > Cierre: efectivo cobrado, tarifas, diferencia a entregar/recibir y desglose por cliente.' },
  { icon: 'bi-mortarboard', title: 'Entrenar a Iris por WhatsApp', desc: 'Los dueños pueden escribirle en lenguaje natural para enseñar, corregir o borrar reglas del agente de pedidos (y super-admins pueden entrenar reglas globales).' },
  { icon: 'bi-shield-check', title: 'Identificación automática', desc: 'Solo responde a teléfonos registrados en la tienda (whatsappNotificationPhones, whatsapp o phone) o super-admins globales.' },
]

export type AdminAiAgentTab = 'clients' | 'stores' | 'auto-messages' | 'diary' | 'insights'

export function AdminAiAgentPanel({
  embedded = false,
  initialTab = 'clients',
}: {
  embedded?: boolean
  initialTab?: AdminAiAgentTab
}) {
  const [activeTab, setActiveTab] = useState<AdminAiAgentTab>(initialTab)

  useEffect(() => {
    setActiveTab(initialTab)
  }, [initialTab])
  const [config, setConfig] = useState<AiAgentGlobalConfig>({
    baseRules: '',
    extraGlobalInstructions: '',
    globalLearnedRules: [],
    globalTrainerPhones: [],
    readPermissions: [],
  })
  const [newGlobalRule, setNewGlobalRule] = useState('')
  const [newGlobalTrainerPhone, setNewGlobalTrainerPhone] = useState('')
  const [newPermCollection, setNewPermCollection] = useState('')
  const [newPermFields, setNewPermFields] = useState('')
  const [newPermScope, setNewPermScope] = useState<IrisReadPermissionScope>('business')
  const [newPermDescription, setNewPermDescription] = useState('')
  const [storeAssistantConfig, setStoreAssistantConfig] = useState<StoreAssistantConfig>({
    enabled: false,
    provider: 'auto',
    tone: 'friendly',
    customInstructions: '',
    cooldownSeconds: 4,
  })
  const [defaultBaseRules, setDefaultBaseRules] = useState('')
  const [availableProviders, setAvailableProviders] = useState<AvailableAiProviders>({
    gemini: false,
    groq: false,
    mistral: false,
    openrouter: false,
    moonshot: false,
  })
  const [usageSummary, setUsageSummary] = useState<AiDailyUsageSummary | null>(null)
  const [refreshingUsage, setRefreshingUsage] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [savingStoreAssistant, setSavingStoreAssistant] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [successMsg, setSuccessMsg] = useState<string | null>(null)
  const [storeSuccessMsg, setStoreSuccessMsg] = useState<string | null>(null)
  const [storeErrorMsg, setStoreErrorMsg] = useState<string | null>(null)

  const loadAll = useCallback(async (onlyRefreshUsage = false) => {
    if (onlyRefreshUsage) {
      setRefreshingUsage(true)
    } else {
      setLoading(true)
      setErrorMsg(null)
    }
    try {
      const res = await fetch('/api/ai-agent/global-config', {
        headers: { 'x-fuddi-admin': 'authenticated' },
        cache: 'no-store',
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo cargar la configuración global')
      }
      if (!onlyRefreshUsage) {
        setConfig(data.config)
        if (data.storeAssistantConfig) {
          setStoreAssistantConfig(data.storeAssistantConfig)
        }
        setDefaultBaseRules(String(data.defaultBaseRules || ''))
      }
      if (data.availableProviders) setAvailableProviders(data.availableProviders)
      if (data.usageSummary) setUsageSummary(data.usageSummary)
    } catch (err: any) {
      if (!onlyRefreshUsage) {
        setErrorMsg(err?.message || 'Error cargando configuración global del Agente de IA.')
      }
    } finally {
      if (onlyRefreshUsage) {
        setRefreshingUsage(false)
      } else {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadAll(false)
  }, [loadAll])

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setErrorMsg(null)
    setSuccessMsg(null)
    try {
      const res = await fetch('/api/ai-agent/global-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-fuddi-admin': 'authenticated',
        },
        body: JSON.stringify({ config }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo guardar la configuración')
      }
      setConfig(data.config)
      setSuccessMsg('Instrucciones globales guardadas. Aplican en menos de 1 minuto a todas las tiendas.')
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error guardando configuración.')
    } finally {
      setSaving(false)
    }
  }

  const handleSaveStoreAssistant = async (e: React.FormEvent) => {
    e.preventDefault()
    if (savingStoreAssistant) return
    setSavingStoreAssistant(true)
    setStoreErrorMsg(null)
    setStoreSuccessMsg(null)
    try {
      const res = await fetch('/api/ai-agent/global-config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-fuddi-admin': 'authenticated',
        },
        body: JSON.stringify({ storeAssistantConfig }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo guardar la configuración del asistente para tiendas')
      }
      if (data.storeAssistantConfig) {
        setStoreAssistantConfig(data.storeAssistantConfig)
      }
      setStoreSuccessMsg(
        storeAssistantConfig.enabled
          ? 'Asistente para tiendas activado y guardado. Aplicará en menos de 1 minuto en el WhatsApp Admin.'
          : 'Configuración guardada (asistente para tiendas desactivado).'
      )
    } catch (err: any) {
      setStoreErrorMsg(err?.message || 'Error guardando configuración.')
    } finally {
      setSavingStoreAssistant(false)
    }
  }

  const handleResetDefaults = () => {
    if (!defaultBaseRules) return
    if (!window.confirm('¿Restaurar las reglas base globales a los valores por defecto?')) return
    setConfig((prev) => ({ ...prev, baseRules: defaultBaseRules }))
    setSuccessMsg(null)
  }

  return (
    <div className={embedded ? 'space-y-6 pb-8' : 'max-w-4xl mx-auto p-4 sm:p-6 lg:p-8 space-y-6 pb-24'}>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-violet-600 text-white flex items-center justify-center shadow-md shadow-violet-600/20 shrink-0">
            <i className="bi bi-stars text-xl"></i>
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-gray-900 tracking-tight leading-tight">
              Iris · Agente de IA Global
            </h1>
            <p className="text-xs sm:text-sm font-medium text-gray-500 leading-relaxed">
              Configura las reglas e instrucciones generales que comparten todas las tiendas en Fuddi
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(['gemini', 'groq', 'mistral', 'openrouter', 'moonshot'] as const).map((p) => {
            const active = availableProviders[p]
            return (
              <span
                key={p}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                  active
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : 'bg-slate-50 border-slate-200 text-slate-400'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${active ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                {p.toUpperCase()}
              </span>
            )
          })}
        </div>
      </div>

      {/* Cuota diaria restante por modelo (barras circulares) */}
      {usageSummary && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-black text-gray-900 tracking-tight leading-tight flex items-center gap-2">
                <i className="bi bi-speedometer2 text-violet-600"></i>
                <span>Uso restante diario por modelo</span>
              </h2>
              <p className="text-[11px] font-medium text-gray-500 leading-relaxed mt-0.5">
                Día {usageSummary.dateKey} · {usageSummary.totalRequestsToday.toLocaleString('es-EC')} respuestas generadas hoy (estimación respecto a cuotas diarias gratuitas)
              </p>
            </div>
            <button
              type="button"
              disabled={refreshingUsage}
              onClick={() => void loadAll(true)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-bold text-slate-600 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
            >
              <i className={`bi bi-arrow-clockwise ${refreshingUsage ? 'animate-spin' : ''}`}></i>
              <span>Actualizar</span>
            </button>
          </div>
          <div className="flex flex-nowrap items-stretch gap-3 overflow-x-auto pb-1">
            {usageSummary.providers
              .filter((item) => item.configured)
              .map((item) => (
                <CircularQuotaRing key={`${item.provider}:${item.model}`} item={item} />
              ))}
            {usageSummary.providers.every((item) => !item.configured) && (
              <p className="text-xs font-medium text-gray-500 py-2">
                No hay ningún modelo de IA conectado en este momento.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Selector de pestañas */}
      <div className="bg-slate-100/90 p-1 rounded-2xl border border-slate-200/80 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-1">
        <button
          type="button"
          onClick={() => setActiveTab('clients')}
          className={`px-3 py-2.5 rounded-xl text-xs sm:text-sm font-black tracking-tight transition-all cursor-pointer inline-flex items-center justify-center gap-2 ${
            activeTab === 'clients'
              ? 'bg-white text-gray-900 shadow-xs'
              : 'text-gray-500 hover:text-gray-800'
          }`}
        >
          <i className="bi bi-chat-dots-fill text-violet-600"></i>
          <span>Agente para Clientes</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('stores')}
          className={`px-3 py-2.5 rounded-xl text-xs sm:text-sm font-black tracking-tight transition-all cursor-pointer inline-flex items-center justify-center gap-2 ${
            activeTab === 'stores'
              ? 'bg-white text-gray-900 shadow-xs'
              : 'text-gray-500 hover:text-gray-800'
          }`}
        >
          <i className="bi bi-shop-window text-emerald-600"></i>
          <span>Asistente Tiendas</span>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
              storeAssistantConfig.enabled
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                : 'bg-slate-200/80 text-slate-500'
            }`}
          >
            {storeAssistantConfig.enabled ? 'Activo' : 'Inactivo'}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('auto-messages')}
          className={`px-3 py-2.5 rounded-xl text-xs sm:text-sm font-black tracking-tight transition-all cursor-pointer inline-flex items-center justify-center gap-2 ${
            activeTab === 'auto-messages'
              ? 'bg-white text-[#1F1A17] shadow-xs'
              : 'text-gray-500 hover:text-gray-800'
          }`}
        >
          <i className="bi bi-send-check-fill text-[#465945]"></i>
          <span>Mensajes Automáticos</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('diary')}
          className={`px-3 py-2.5 rounded-xl text-xs sm:text-sm font-black tracking-tight transition-all cursor-pointer inline-flex items-center justify-center gap-2 ${
            activeTab === 'diary'
              ? 'bg-white text-gray-900 shadow-xs'
              : 'text-gray-500 hover:text-gray-800'
          }`}
        >
          <i className="bi bi-journal-text text-amber-600"></i>
          <span>Diario / Logs</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('insights')}
          className={`px-3 py-2.5 rounded-xl text-xs sm:text-sm font-black tracking-tight transition-all cursor-pointer inline-flex items-center justify-center gap-2 ${
            activeTab === 'insights'
              ? 'bg-white text-gray-900 shadow-xs'
              : 'text-gray-500 hover:text-gray-800'
          }`}
        >
          <i className="bi bi-mortarboard-fill text-[#C11640]"></i>
          <span>Aprendizaje</span>
        </button>
      </div>

      {activeTab === 'auto-messages' ? (
        <AdminStoreAutoMessagesPanel />
      ) : activeTab === 'insights' ? (
        <AiAgentInsightsPanel onRulesChanged={() => void loadAll()} />
      ) : activeTab === 'diary' ? (
        <AiAgentDiaryPanel isAdmin onRuleCreated={() => void loadAll()} />
      ) : activeTab === 'clients' ? (
        <>
      {/* Resumen de datos automáticos */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs space-y-3">
        <div className="flex items-center gap-2">
          <i className="bi bi-database-check text-violet-600 text-base"></i>
          <h2 className="text-sm font-black text-gray-900 tracking-tight leading-tight">
            Datos que el sistema inyecta automáticamente en cada chat
          </h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {DYNAMIC_CONTEXT_ITEMS.map((item) => (
            <div
              key={item.title}
              className="p-3 rounded-xl bg-slate-50/80 border border-slate-200/70 space-y-1"
            >
              <div className="flex items-center gap-1.5 text-xs font-bold text-gray-900">
                <i className={`bi ${item.icon} text-violet-600`}></i>
                <span>{item.title}</span>
              </div>
              <p className="text-[11px] font-medium text-gray-500 leading-relaxed">{item.desc}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Formulario de instrucciones globales */}
      <form
        onSubmit={handleSave}
        className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-6 shadow-2xs space-y-5"
      >
        {loading ? (
          <div className="py-12 text-center text-xs font-medium text-gray-500">
            Cargando instrucciones globales...
          </div>
        ) : (
          <>
            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">
                {errorMsg}
              </div>
            )}
            {successMsg && (
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-semibold flex items-center gap-2">
                <i className="bi bi-check-circle-fill"></i>
                <span>{successMsg}</span>
              </div>
            )}

            {/* Reglas base */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-sm font-black text-gray-900 tracking-tight">
                  Reglas base del comportamiento (todas las tiendas)
                </label>
                <button
                  type="button"
                  onClick={handleResetDefaults}
                  className="text-xs font-bold text-violet-600 hover:text-violet-800 cursor-pointer"
                >
                  Restaurar por defecto
                </button>
              </div>
              <p className="text-xs font-medium text-gray-500 leading-relaxed">
                Define cómo debe comportarse el agente con horarios, ubicaciones, tarifas de envío, pedidos y derivación a humanos.
              </p>
              <textarea
                rows={10}
                value={config.baseRules}
                onChange={(e) => setConfig((prev) => ({ ...prev, baseRules: e.target.value }))}
                maxLength={6000}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-violet-500/30 focus:border-violet-400 leading-relaxed font-mono"
              />
              <div className="text-right text-[11px] font-medium text-slate-400">
                {config.baseRules.length} / 6000 caracteres
              </div>
            </div>

            {/* Instrucciones adicionales globales */}
            <div className="space-y-1.5">
              <label className="block text-sm font-black text-gray-900 tracking-tight">
                Instrucciones generales adicionales de Fuddi (estilo, tono, vocabulario)
              </label>
              <p className="text-xs font-medium text-gray-500 leading-relaxed">
                Aquí puedes indicar palabras que suelen usar, frases que prefieren evitar, forma de saludar o políticas generales de la plataforma. Cada tienda además puede sumar sus propias instrucciones personalizadas.
              </p>
              <textarea
                rows={6}
                value={config.extraGlobalInstructions}
                onChange={(e) =>
                  setConfig((prev) => ({ ...prev, extraGlobalInstructions: e.target.value }))
                }
                maxLength={4000}
                placeholder="Ej. Evita sonar robótico o decir 'un asesor revisará tu mensaje'. Di mejor 'ya te confirmo en un momentito'. Usa un español natural de Ecuador y respuestas breves de máximo 3 líneas..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-violet-500/30 focus:border-violet-400 leading-relaxed"
              />
              <div className="text-right text-[11px] font-medium text-slate-400">
                {config.extraGlobalInstructions.length} / 4000 caracteres
              </div>
            </div>

            {/* Entrenamiento Global por WhatsApp */}
            <div className="p-4 rounded-2xl border border-emerald-200/80 bg-emerald-50/40 space-y-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <i className="bi bi-whatsapp text-emerald-600 text-base"></i>
                  <h3 className="text-sm font-black text-gray-900 tracking-tight">
                    Entrenamiento Global por WhatsApp ({(config.globalLearnedRules || []).length})
                  </h3>
                </div>
                <p className="text-xs font-medium text-gray-500 leading-relaxed">
                  Los teléfonos autorizados aquí pueden entrenar reglas globales (que aplican a <span className="font-bold text-gray-700">todas las tiendas</span>) enviando{' '}
                  <code className="px-1.5 py-0.5 rounded bg-white border border-emerald-200 text-emerald-800 font-bold">#global ...</code>,{' '}
                  <code className="px-1.5 py-0.5 rounded bg-white border border-emerald-200 text-emerald-800 font-bold">#reglas-global</code> o{' '}
                  <code className="px-1.5 py-0.5 rounded bg-white border border-emerald-200 text-emerald-800 font-bold">#borrar-global 1</code>{' '}
                  desde WhatsApp, o pidiéndolo en lenguaje natural al Asistente de Fuddi (WhatsApp Admin).
                </p>
              </div>

              {/* Teléfonos super-admin autorizados */}
              <div className="space-y-1.5">
                <label className="block text-xs font-black text-gray-900 tracking-tight">
                  Teléfonos autorizados para entrenar reglas globales
                </label>
                {(config.globalTrainerPhones || []).length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {(config.globalTrainerPhones || []).map((phone) => (
                      <span
                        key={phone}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-emerald-300 text-xs font-bold text-emerald-800"
                      >
                        <i className="bi bi-shield-lock text-[11px]"></i>
                        <span>{phone}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setConfig((prev) => ({
                              ...prev,
                              globalTrainerPhones: (prev.globalTrainerPhones || []).filter(
                                (p) => p !== phone
                              ),
                            }))
                          }
                          className="text-emerald-600 hover:text-rose-600 cursor-pointer"
                        >
                          <i className="bi bi-x"></i>
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-2 max-w-sm">
                  <input
                    type="text"
                    value={newGlobalTrainerPhone}
                    onChange={(e) => setNewGlobalTrainerPhone(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newGlobalTrainerPhone.trim()) {
                        e.preventDefault()
                        const clean = newGlobalTrainerPhone.trim().slice(0, 30)
                        if (clean.replace(/\D/g, '').length >= 7) {
                          setConfig((prev) => ({
                            ...prev,
                            globalTrainerPhones: Array.from(
                              new Set([...(prev.globalTrainerPhones || []), clean])
                            ),
                          }))
                          setNewGlobalTrainerPhone('')
                        }
                      }
                    }}
                    placeholder="Ej. 0991234567"
                    className="flex-1 px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                  />
                  <button
                    type="button"
                    disabled={newGlobalTrainerPhone.replace(/\D/g, '').length < 7}
                    onClick={() => {
                      const clean = newGlobalTrainerPhone.trim().slice(0, 30)
                      if (clean.replace(/\D/g, '').length < 7) return
                      setConfig((prev) => ({
                        ...prev,
                        globalTrainerPhones: Array.from(
                          new Set([...(prev.globalTrainerPhones || []), clean])
                        ),
                      }))
                      setNewGlobalTrainerPhone('')
                    }}
                    className="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-bold cursor-pointer"
                  >
                    Autorizar
                  </button>
                </div>
              </div>

              {/* Lista de reglas globales aprendidas */}
              <div className="space-y-2 pt-2 border-t border-emerald-200/70">
                <label className="block text-xs font-black text-gray-900 tracking-tight">
                  Reglas globales aprendidas activas
                </label>
                {(config.globalLearnedRules || []).length > 0 ? (
                  <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                    {(config.globalLearnedRules || []).map((item, idx) => (
                      <div
                        key={item.id}
                        className="flex items-start justify-between gap-2 p-2.5 rounded-xl bg-white border border-emerald-200/70 text-xs"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <p className="text-gray-800 font-medium leading-relaxed">
                            <span className="font-black text-emerald-700 mr-1.5">{idx + 1}.</span>
                            {item.rule}
                          </p>
                          <div className="flex items-center flex-wrap gap-1.5 text-[10px] text-slate-400 font-medium">
                            <span>
                              {item.source === 'whatsapp_store'
                                ? 'WhatsApp tienda'
                                : item.source === 'whatsapp_admin'
                                ? 'Asistente Admin'
                                : 'Panel admin'}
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
                          title="Eliminar regla global"
                          onClick={() =>
                            setConfig((prev) => ({
                              ...prev,
                              globalLearnedRules: (prev.globalLearnedRules || []).filter(
                                (r) => r.id !== item.id
                              ),
                            }))
                          }
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer shrink-0"
                        >
                          <i className="bi bi-trash3 text-xs"></i>
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs font-medium text-slate-500 italic bg-white/70 px-3 py-2.5 rounded-xl border border-dashed border-emerald-200">
                    No hay reglas globales aprendidas todavía.
                  </p>
                )}

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newGlobalRule}
                    onChange={(e) => setNewGlobalRule(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newGlobalRule.trim()) {
                        e.preventDefault()
                        const clean = newGlobalRule.trim().slice(0, 450)
                        setConfig((prev) => ({
                          ...prev,
                          globalLearnedRules: [
                            ...(prev.globalLearnedRules || []),
                            {
                              id: `grule_${Date.now()}`,
                              rule: clean,
                              source: 'web' as const,
                              createdAtMillis: Date.now(),
                            },
                          ].slice(-50),
                        }))
                        setNewGlobalRule('')
                      }
                    }}
                    placeholder="Agregar regla global manual (aplica a todas las tiendas)..."
                    className="flex-1 px-3 py-2 rounded-xl border border-emerald-200 bg-white text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                  />
                  <button
                    type="button"
                    disabled={!newGlobalRule.trim()}
                    onClick={() => {
                      const clean = newGlobalRule.trim().slice(0, 450)
                      if (!clean) return
                      setConfig((prev) => ({
                        ...prev,
                        globalLearnedRules: [
                          ...(prev.globalLearnedRules || []),
                          {
                            id: `grule_${Date.now()}`,
                            rule: clean,
                            source: 'web' as const,
                            createdAtMillis: Date.now(),
                          },
                        ].slice(-50),
                      }))
                      setNewGlobalRule('')
                    }}
                    className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold cursor-pointer shrink-0"
                  >
                    Agregar
                  </button>
                </div>
              </div>
            </div>

            {/* Permisos dinámicos de lectura de Firestore para Iris */}
            <div className="pt-4 border-t border-[#E8E1D3] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-black text-[#1F1A17] tracking-tight flex items-center gap-1.5">
                    <i className="bi bi-shield-lock-fill text-[#C11640]"></i>
                    <span>Permisos dinámicos de lectura de Iris</span>
                  </h3>
                  <p className="text-xs font-medium text-[#6E655D] leading-relaxed">
                    Colecciones y campos extra que Iris puede consultar en tiempo real. También puedes otorgarlos o revocarlos desde el WhatsApp Admin.
                  </p>
                </div>
                <span className="px-2.5 py-0.5 rounded-full bg-[#F2ECE0] border border-[#E8E1D3] text-[11px] font-bold text-[#1F1A17]">
                  {(config.readPermissions || []).filter((p) => p.enabled !== false).length} activo(s)
                </span>
              </div>

              {(config.readPermissions || []).length > 0 ? (
                <div className="space-y-2">
                  {(config.readPermissions || []).map((perm) => (
                    <div
                      key={perm.id}
                      className="flex flex-wrap items-start justify-between gap-3 p-3 rounded-xl border border-[#E8E1D3] bg-white"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="text-xs font-black text-[#1F1A17]">{perm.collection}</code>
                          <span className="px-2 py-0.5 rounded-full bg-[#465945]/10 text-[#374736] text-[10px] font-bold">
                            {perm.scope === 'client'
                              ? 'Solo cliente actual'
                              : perm.scope === 'business'
                                ? 'Solo tienda actual'
                                : 'Global público'}
                          </span>
                          {!perm.enabled && (
                            <span className="px-2 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D] text-[10px] font-bold">
                              Pausado
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] font-medium text-[#6E655D]">
                          Campos:{' '}
                          <span className="text-[#1F1A17] font-semibold">
                            {perm.allowedFields.length > 0
                              ? perm.allowedFields.join(', ')
                              : 'Todos los campos públicos'}
                          </span>
                          {perm.description ? ` · ${perm.description}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setConfig((prev) => ({
                              ...prev,
                              readPermissions: (prev.readPermissions || []).map((p) =>
                                p.id === perm.id ? { ...p, enabled: !p.enabled } : p
                              ),
                            }))
                          }
                          className={`px-3 py-1 rounded-full text-[11px] font-bold border cursor-pointer ${
                            perm.enabled
                              ? 'bg-[#465945] border-[#465945] text-white'
                              : 'bg-white border-[#E8E1D3] text-[#6E655D]'
                          }`}
                        >
                          {perm.enabled ? 'Activo' : 'Inactivo'}
                        </button>
                        <button
                          type="button"
                          title="Eliminar permiso"
                          onClick={() =>
                            setConfig((prev) => ({
                              ...prev,
                              readPermissions: (prev.readPermissions || []).filter(
                                (p) => p.id !== perm.id
                              ),
                            }))
                          }
                          className="p-1.5 rounded-full text-[#6E655D] hover:text-[#C11640] cursor-pointer"
                        >
                          <i className="bi bi-trash3 text-xs"></i>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs font-medium text-[#6E655D] italic">
                  Sin colecciones extra habilitadas todavía (ej. <code>userCredits</code>, <code>qrCodes</code>, <code>businesses/{'{businessId}'}/ingredientLibrary</code>).
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-1">
                <input
                  type="text"
                  value={newPermCollection}
                  onChange={(e) => setNewPermCollection(e.target.value)}
                  placeholder="Colección (ej. userCredits)"
                  className="px-3 py-2 rounded-xl border border-[#E8E1D3] bg-white text-xs font-medium text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                />
                <input
                  type="text"
                  value={newPermFields}
                  onChange={(e) => setNewPermFields(e.target.value)}
                  placeholder="Campos separados por coma"
                  className="px-3 py-2 rounded-xl border border-[#E8E1D3] bg-white text-xs font-medium text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                />
                <select
                  value={newPermScope}
                  onChange={(e) => setNewPermScope(e.target.value as IrisReadPermissionScope)}
                  className="px-3 py-2 rounded-xl border border-[#E8E1D3] bg-white text-xs font-bold text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                >
                  <option value="business">Solo tienda actual</option>
                  <option value="client">Solo cliente actual</option>
                  <option value="public_global">Global público</option>
                </select>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={newPermDescription}
                    onChange={(e) => setNewPermDescription(e.target.value)}
                    placeholder="Para qué usarla..."
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-[#E8E1D3] bg-white text-xs font-medium text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                  />
                  <button
                    type="button"
                    disabled={!newPermCollection.trim()}
                    onClick={() => {
                      const col = newPermCollection.trim()
                      if (!col) return
                      const fields = newPermFields
                        .split(/[,;\n]+/)
                        .map((s) => s.trim())
                        .filter(Boolean)
                      setConfig((prev) => ({
                        ...prev,
                        readPermissions: [
                          ...(prev.readPermissions || []).filter(
                            (p) => p.collection.toLowerCase() !== col.toLowerCase()
                          ),
                          {
                            id: `perm_${Date.now()}`,
                            collection: col,
                            allowedFields: fields,
                            scope: newPermScope,
                            description: newPermDescription.trim(),
                            maxLimit: 10,
                            enabled: true,
                            createdAtMillis: Date.now(),
                          },
                        ],
                      }))
                      setNewPermCollection('')
                      setNewPermFields('')
                      setNewPermDescription('')
                    }}
                    className="px-4 py-2 rounded-full bg-[#465945] hover:bg-[#374736] disabled:opacity-40 text-white text-xs font-bold cursor-pointer shrink-0"
                  >
                    Dar permiso
                  </button>
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <p className="text-[11px] font-medium text-gray-500">
                {config.updatedAtMillis
                  ? `Última actualización: ${new Date(config.updatedAtMillis).toLocaleString('es-EC')}`
                  : 'Usando reglas por defecto (sin guardar cambios todavía)'}
              </p>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-xs sm:text-sm font-bold shadow-sm transition-colors cursor-pointer inline-flex items-center justify-center gap-2"
              >
                <i className="bi bi-check2-circle"></i>
                <span>{saving ? 'Guardando...' : 'Guardar instrucciones globales'}</span>
              </button>
            </div>
          </>
        )}
      </form>
        </>
      ) : (
        <>
          {/* Capacidades del Asistente para Tiendas */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs space-y-3">
            <div className="flex items-center gap-2">
              <i className="bi bi-whatsapp text-emerald-600 text-base"></i>
              <h2 className="text-sm font-black text-gray-900 tracking-tight leading-tight">
                Consultas automáticas por el WhatsApp de Administrador
              </h2>
            </div>
            <p className="text-xs font-medium text-gray-500 leading-relaxed">
              Cuando una tienda escribe al WhatsApp conectado en <span className="font-bold text-gray-700">/admin</span> (por ejemplo: <em>&ldquo;¿cuántos pedidos tengo para hoy?&rdquo;</em> o <em>&ldquo;dame un resumen de ventas de la semana&rdquo;</em>), el asistente consulta sus datos reales en Firestore y responde al instante. Los números no registrados en ninguna tienda se ignoran silenciosamente.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {STORE_ASSISTANT_CAPABILITIES.map((item) => (
                <div
                  key={item.title}
                  className="p-3 rounded-xl bg-slate-50/80 border border-slate-200/70 space-y-1"
                >
                  <div className="flex items-center gap-1.5 text-xs font-bold text-gray-900">
                    <i className={`bi ${item.icon} text-emerald-600`}></i>
                    <span>{item.title}</span>
                  </div>
                  <p className="text-[11px] font-medium text-gray-500 leading-relaxed">{item.desc}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Formulario del Asistente para Tiendas */}
          <form
            onSubmit={handleSaveStoreAssistant}
            className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-6 shadow-2xs space-y-5"
          >
            {loading ? (
              <div className="py-12 text-center text-xs font-medium text-gray-500">
                Cargando configuración del asistente...
              </div>
            ) : (
              <>
                {storeErrorMsg && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">
                    {storeErrorMsg}
                  </div>
                )}
                {storeSuccessMsg && (
                  <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-semibold flex items-center gap-2">
                    <i className="bi bi-check-circle-fill"></i>
                    <span>{storeSuccessMsg}</span>
                  </div>
                )}

                {/* Switch Activar / Desactivar */}
                <div className="flex items-center justify-between gap-4 p-4 rounded-2xl border border-slate-200 bg-slate-50/60">
                  <div className="space-y-0.5">
                    <p className="text-sm font-black text-gray-900 tracking-tight">
                      Activar Asistente para Tiendas por WhatsApp Admin
                    </p>
                    <p className="text-xs font-medium text-gray-500 leading-relaxed">
                      Responde automáticamente a dueños de tiendas que consulten sus pedidos y ventas al número de WhatsApp vinculado en /admin.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={storeAssistantConfig.enabled}
                    onClick={() =>
                      setStoreAssistantConfig((prev) => ({ ...prev, enabled: !prev.enabled }))
                    }
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                      storeAssistantConfig.enabled ? 'bg-emerald-600' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                        storeAssistantConfig.enabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {/* Proveedor, Tono y Cooldown */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-black text-gray-900 tracking-tight">
                      Proveedor de IA
                    </label>
                    <select
                      value={storeAssistantConfig.provider}
                      onChange={(e) =>
                        setStoreAssistantConfig((prev) => ({
                          ...prev,
                          provider: e.target.value as AiProviderId,
                        }))
                      }
                      className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-400"
                    >
                      <option value="auto">Automático (recomendado)</option>
                      <option value="gemini">Gemini</option>
                      <option value="groq">Groq</option>
                      <option value="mistral">Mistral</option>
                      <option value="openrouter">OpenRouter</option>
                      <option value="moonshot">Moonshot</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-black text-gray-900 tracking-tight">
                      Tono de respuesta
                    </label>
                    <select
                      value={storeAssistantConfig.tone}
                      onChange={(e) =>
                        setStoreAssistantConfig((prev) => ({
                          ...prev,
                          tone: e.target.value as AiTone,
                        }))
                      }
                      className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-400"
                    >
                      <option value="friendly">Cercano y amable</option>
                      <option value="professional">Profesional y directo</option>
                      <option value="concise">Ultra breve / ejecutivo</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-black text-gray-900 tracking-tight">
                      Espera mínima entre respuestas (seg)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={60}
                      value={storeAssistantConfig.cooldownSeconds}
                      onChange={(e) =>
                        setStoreAssistantConfig((prev) => ({
                          ...prev,
                          cooldownSeconds: Math.max(0, Math.min(60, Number(e.target.value) || 0)),
                        }))
                      }
                      className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-400"
                    />
                  </div>
                </div>

                {/* Instrucciones adicionales */}
                <div className="space-y-1.5">
                  <label className="block text-sm font-black text-gray-900 tracking-tight">
                    Instrucciones adicionales para el asistente de tiendas (opcional)
                  </label>
                  <p className="text-xs font-medium text-gray-500 leading-relaxed">
                    Indica reglas extra, estilo de presentación o mensajes de cierre que quieras incluir cuando las tiendas consulten sus métricas.
                  </p>
                  <textarea
                    rows={5}
                    value={storeAssistantConfig.customInstructions}
                    onChange={(e) =>
                      setStoreAssistantConfig((prev) => ({
                        ...prev,
                        customInstructions: e.target.value,
                      }))
                    }
                    maxLength={3000}
                    placeholder="Ej. Cuando muestres el resumen semanal, incluye siempre la comparación con la semana pasada y felicita a la tienda si superó sus ventas..."
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-400 leading-relaxed"
                  />
                  <div className="text-right text-[11px] font-medium text-slate-400">
                    {storeAssistantConfig.customInstructions.length} / 3000 caracteres
                  </div>
                </div>

                {/* Footer */}
                <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <p className="text-[11px] font-medium text-gray-500">
                    {storeAssistantConfig.updatedAtMillis
                      ? `Última actualización: ${new Date(storeAssistantConfig.updatedAtMillis).toLocaleString('es-EC')}`
                      : 'Sin guardar cambios todavía'}
                  </p>
                  <button
                    type="submit"
                    disabled={savingStoreAssistant}
                    className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-bold shadow-sm transition-colors cursor-pointer inline-flex items-center justify-center gap-2"
                  >
                    <i className="bi bi-check2-circle"></i>
                    <span>
                      {savingStoreAssistant
                        ? 'Guardando...'
                        : 'Guardar asistente para tiendas'}
                    </span>
                  </button>
                </div>
              </>
            )}
          </form>
        </>
      )}
    </div>
  )
}

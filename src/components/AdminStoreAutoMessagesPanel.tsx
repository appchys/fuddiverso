'use client'

import React, { useCallback, useEffect, useState } from 'react'
import type {
  FeaturedStoreOpeningStatus,
  StoreAutoMessageLogItem,
  StoreAutoMessagesConfig,
} from '@/lib/store-auto-messages'

const OPENING_TEMPLATE_VARS = [
  { token: '{{storeName}}', label: 'Nombre tienda' },
  { token: '{{openingTime}}', label: 'Hora apertura' },
  { token: '{{availableCount}}', label: 'Cant. disponibles' },
  { token: '{{hiddenCount}}', label: 'Cant. ocultos' },
  { token: '{{availableList}}', label: 'Lista disponibles' },
  { token: '{{hiddenList}}', label: 'Lista ocultos' },
]

function formatTimeEc(millis: number): string {
  if (!millis) return '—'
  try {
    return new Intl.DateTimeFormat('es-EC', {
      timeZone: 'America/Guayaquil',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(millis))
  } catch {
    return new Date(millis).toLocaleString('es-EC')
  }
}

export function AdminStoreAutoMessagesPanel() {
  const [config, setConfig] = useState<StoreAutoMessagesConfig | null>(null)
  const [defaults, setDefaults] = useState<{
    orderFollowUpTemplate: string
    openingMenuTemplate: string
  }>({
    orderFollowUpTemplate: '',
    openingMenuTemplate: '',
  })
  const [todayDateKey, setTodayDateKey] = useState('')
  const [featuredStores, setFeaturedStores] = useState<FeaturedStoreOpeningStatus[]>([])
  const [recentLogs, setRecentLogs] = useState<StoreAutoMessageLogItem[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [sendingStoreId, setSendingStoreId] = useState<string | null>(null)
  const [runningBatch, setRunningBatch] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [successMsg, setSuccessMsg] = useState<string | null>(null)

  // Modal de vista previa y envío de prueba
  const [previewState, setPreviewState] = useState<{
    open: boolean
    loading: boolean
    businessId: string
    businessName: string
    openingTime: string
    phones: string[]
    messageText: string
    availableCount: number
    hiddenCount: number
    error?: string
  } | null>(null)
  const [testPhoneInput, setTestPhoneInput] = useState('')
  const [sendingTest, setSendingTest] = useState(false)
  const [testFeedback, setTestFeedback] = useState<{ ok: boolean; msg: string } | null>(null)

  const loadData = useCallback(async () => {
    setLoading(true)
    setErrorMsg(null)
    try {
      const res = await fetch('/api/admin/store-auto-messages', {
        headers: { 'x-fuddi-admin': 'authenticated' },
        cache: 'no-store',
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo cargar la configuración de mensajes automáticos')
      }
      setConfig(data.config)
      setTodayDateKey(String(data.todayDateKey || ''))
      setFeaturedStores(Array.isArray(data.featuredStores) ? data.featuredStores : [])
      setRecentLogs(Array.isArray(data.recentLogs) ? data.recentLogs : [])
      if (data.defaults) setDefaults(data.defaults)
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error cargando mensajes automáticos.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!config || saving) return
    setSaving(true)
    setErrorMsg(null)
    setSuccessMsg(null)
    try {
      const res = await fetch('/api/admin/store-auto-messages', {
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
      setFeaturedStores(Array.isArray(data.featuredStores) ? data.featuredStores : [])
      setRecentLogs(Array.isArray(data.recentLogs) ? data.recentLogs : [])
      setSuccessMsg('Configuración guardada. Los cambios aplican automáticamente en el WhatsApp Admin.')
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error guardando configuración.')
    } finally {
      setSaving(false)
    }
  }

  const handleOpenPreview = async (store: FeaturedStoreOpeningStatus) => {
    setTestFeedback(null)
    setPreviewState({
      open: true,
      loading: true,
      businessId: store.businessId,
      businessName: store.name,
      openingTime: store.openingTime || 'tu hora de apertura',
      phones: store.phones,
      messageText: '',
      availableCount: store.availableCount,
      hiddenCount: store.hiddenCount,
    })

    try {
      const res = await fetch('/api/admin/store-auto-messages/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-fuddi-admin': 'authenticated',
        },
        body: JSON.stringify({
          mode: 'preview',
          businessId: store.businessId,
          template: config?.openingMenuCheck.template,
          includeVariants: config?.openingMenuCheck.includeVariants,
          maxItemsPerSection: config?.openingMenuCheck.maxItemsPerSection,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo generar la vista previa')
      }
      setPreviewState((prev) =>
        prev
          ? {
              ...prev,
              loading: false,
              messageText: String(data.messageText || ''),
              openingTime: String(data.openingTime || prev.openingTime),
              phones: Array.isArray(data.phones) ? data.phones : prev.phones,
              availableCount: data.summary?.availableCount ?? prev.availableCount,
              hiddenCount: data.summary?.hiddenCount ?? prev.hiddenCount,
            }
          : null
      )
    } catch (err: any) {
      setPreviewState((prev) =>
        prev
          ? {
              ...prev,
              loading: false,
              error: err?.message || 'Error generando vista previa',
            }
          : null
      )
    }
  }

  const handleSendToStore = async (store: FeaturedStoreOpeningStatus) => {
    if (sendingStoreId) return
    if (store.phones.length === 0) {
      setErrorMsg(`"${store.name}" no tiene número de WhatsApp configurado.`)
      return
    }
    const alreadySent = store.todayLog?.status === 'sent'
    const confirmText = alreadySent
      ? `Ya se envió este mensaje hoy a "${store.name}". ¿Deseas reenviarlo ahora por WhatsApp Admin?`
      : `¿Enviar ahora el mensaje de apertura y resumen de platos a "${store.name}" (${store.phones.join(', ')})?`
    if (!window.confirm(confirmText)) return

    setSendingStoreId(store.businessId)
    setErrorMsg(null)
    setSuccessMsg(null)
    try {
      const res = await fetch('/api/admin/store-auto-messages/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-fuddi-admin': 'authenticated',
        },
        body: JSON.stringify({
          mode: 'single',
          businessId: store.businessId,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo enviar el mensaje')
      }
      setSuccessMsg(
        `Mensaje enviado a "${store.name}" (${(data.sentTo || store.phones).join(', ')}).`
      )
      await loadData()
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error enviando mensaje a la tienda.')
    } finally {
      setSendingStoreId(null)
    }
  }

  const handleSendTestFromPreview = async () => {
    if (!previewState || sendingTest) return
    const cleanPhone = testPhoneInput.trim()
    if (cleanPhone.replace(/\D/g, '').length < 9) {
      setTestFeedback({ ok: false, msg: 'Ingresa un número de WhatsApp válido (ej. 0991234567).' })
      return
    }
    setSendingTest(true)
    setTestFeedback(null)
    try {
      const res = await fetch('/api/admin/store-auto-messages/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-fuddi-admin': 'authenticated',
        },
        body: JSON.stringify({
          mode: 'single',
          businessId: previewState.businessId,
          testPhone: cleanPhone,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo enviar la prueba')
      }
      setTestFeedback({
        ok: true,
        msg: `Prueba enviada a ${(data.sentTo || [cleanPhone]).join(', ')}.`,
      })
    } catch (err: any) {
      setTestFeedback({ ok: false, msg: err?.message || 'Error enviando mensaje de prueba.' })
    } finally {
      setSendingTest(false)
    }
  }

  const handleRunPendingToday = async () => {
    if (runningBatch) return
    const pendingCount = featuredStores.filter(
      (s) => s.todayIsOpen && !s.isHidden && s.phones.length > 0 && s.todayLog?.status !== 'sent'
    ).length
    if (pendingCount === 0) {
      setSuccessMsg('No hay tiendas destacadas pendientes de envío para hoy.')
      return
    }
    if (
      !window.confirm(
        `Se enviará el mensaje de apertura y resumen de platos a ${pendingCount} tienda(s) destacada(s) que abren hoy y aún no lo reciben. ¿Continuar?`
      )
    ) {
      return
    }
    setRunningBatch(true)
    setErrorMsg(null)
    setSuccessMsg(null)
    try {
      const res = await fetch('/api/admin/store-auto-messages/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-fuddi-admin': 'authenticated',
        },
        body: JSON.stringify({
          mode: 'run_tick',
          forceAllToday: true,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Error ejecutando el envío masivo')
      }
      setSuccessMsg(
        `Envío completado: ${data.sent || 0} enviada(s), ${data.skipped || 0} omitida(s), ${data.failed || 0} fallida(s).`
      )
      await loadData()
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error ejecutando envíos pendientes.')
    } finally {
      setRunningBatch(false)
    }
  }

  const insertOpeningVar = (token: string) => {
    setConfig((prev) =>
      prev
        ? {
            ...prev,
            openingMenuCheck: {
              ...prev.openingMenuCheck,
              template: `${prev.openingMenuCheck.template}${prev.openingMenuCheck.template.endsWith(' ') || prev.openingMenuCheck.template.endsWith('\n') ? '' : ' '}${token}`,
            },
          }
        : prev
    )
  }

  if (loading || !config) {
    return (
      <div className="bg-white rounded-2xl border border-[#E8E1D3] p-8 text-center text-xs font-medium text-[#6E655D]">
        Cargando mensajes automáticos para tiendas...
      </div>
    )
  }

  const openTodayCount = featuredStores.filter((s) => s.todayIsOpen && !s.isHidden).length
  const sentTodayCount = featuredStores.filter((s) => s.todayLog?.status === 'sent').length

  return (
    <div className="space-y-6">
      {/* Encabezado resumen */}
      <div className="bg-white rounded-2xl border border-[#E8E1D3] p-5 shadow-[0_4px_20px_rgba(38,30,22,0.05)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="w-9 h-9 rounded-xl bg-[#465945]/10 text-[#465945] flex items-center justify-center shrink-0">
              <i className="bi bi-send-check-fill text-base"></i>
            </span>
            <div>
              <h2 className="text-base sm:text-lg font-black text-[#1F1A17] tracking-tight leading-tight">
                Mensajes automáticos a tiendas
              </h2>
              <p className="text-xs font-medium text-[#6E655D] leading-relaxed">
                Administra los avisos proactivos que el agente envía desde el WhatsApp Admin a los dueños de tiendas.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="px-3 py-1 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-[11px] font-bold text-[#1F1A17]">
            Hoy {todayDateKey || '—'} · {sentTodayCount}/{openTodayCount} enviadas
          </span>
          <button
            type="button"
            onClick={() => void loadData()}
            className="px-3.5 py-1.5 rounded-full border border-[#E8E1D3] bg-white hover:bg-[#F2ECE0] text-xs font-bold text-[#1F1A17] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <i className="bi bi-arrow-clockwise"></i>
            <span>Actualizar</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex items-center gap-2">
          <i className="bi bi-exclamation-triangle-fill shrink-0"></i>
          <span>{errorMsg}</span>
        </div>
      )}
      {successMsg && (
        <div className="p-3.5 rounded-2xl bg-[#465945]/10 border border-[#465945]/25 text-[#374736] text-xs font-semibold flex items-center gap-2">
          <i className="bi bi-check-circle-fill shrink-0"></i>
          <span>{successMsg}</span>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-6">
        {/* REGLA 1: Nuevo pedido y seguimiento */}
        <div className="bg-white rounded-2xl border border-[#E8E1D3] p-5 sm:p-6 shadow-[0_4px_20px_rgba(38,30,22,0.05)] space-y-5">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm sm:text-base font-black text-[#1F1A17] tracking-tight">
                  1. Notificación de nuevo pedido
                </h3>
                <span className="px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#374736] text-[10px] font-bold">
                  Todas las tiendas activas
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D] text-[10px] font-bold">
                  Disparador: Al entrar pedido
                </span>
              </div>
              <p className="text-xs font-medium text-[#6E655D] leading-relaxed">
                Envía el detalle completo del pedido (cliente, entrega, productos y pago) al WhatsApp de la tienda apenas ingresa una nueva orden.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={config.newOrder.enabled}
              onClick={() =>
                setConfig((prev) =>
                  prev
                    ? { ...prev, newOrder: { ...prev.newOrder, enabled: !prev.newOrder.enabled } }
                    : prev
                )
              }
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                config.newOrder.enabled ? 'bg-[#465945]' : 'bg-[#D8D0C2]'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                  config.newOrder.enabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="pt-4 border-t border-[#E8E1D3] space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-xs sm:text-sm font-extrabold text-[#1F1A17]">
                  Recordatorio automático si la tienda no confirma
                </p>
                <p className="text-xs font-medium text-[#6E655D]">
                  Si el pedido sigue pendiente y la tienda no responde, el agente envía un seguimiento.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={config.newOrder.followUpEnabled}
                onClick={() =>
                  setConfig((prev) =>
                    prev
                      ? {
                          ...prev,
                          newOrder: {
                            ...prev.newOrder,
                            followUpEnabled: !prev.newOrder.followUpEnabled,
                          },
                        }
                      : prev
                  )
                }
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                  config.newOrder.followUpEnabled ? 'bg-[#465945]' : 'bg-[#D8D0C2]'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                    config.newOrder.followUpEnabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {config.newOrder.followUpEnabled && (
              <div className="grid grid-cols-1 sm:grid-cols-[180px_minmax(0,1fr)] gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-extrabold text-[#1F1A17]">
                    Esperar (minutos)
                  </label>
                  <input
                    type="number"
                    min={2}
                    max={30}
                    value={config.newOrder.followUpMinutes}
                    onChange={(e) =>
                      setConfig((prev) =>
                        prev
                          ? {
                              ...prev,
                              newOrder: {
                                ...prev.newOrder,
                                followUpMinutes: Math.max(
                                  2,
                                  Math.min(30, Number(e.target.value) || 7)
                                ),
                              },
                            }
                          : prev
                      )
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8E1D3] bg-[#F9F5E9]/60 text-sm font-bold text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-extrabold text-[#1F1A17]">
                      Mensaje de recordatorio
                    </label>
                    {defaults.orderFollowUpTemplate && (
                      <button
                        type="button"
                        onClick={() =>
                          setConfig((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  newOrder: {
                                    ...prev.newOrder,
                                    followUpTemplate: defaults.orderFollowUpTemplate,
                                  },
                                }
                              : prev
                          )
                        }
                        className="text-[11px] font-bold text-[#C11640] hover:text-[#A31135] cursor-pointer"
                      >
                        Restaurar
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    maxLength={600}
                    value={config.newOrder.followUpTemplate}
                    onChange={(e) =>
                      setConfig((prev) =>
                        prev
                          ? {
                              ...prev,
                              newOrder: {
                                ...prev.newOrder,
                                followUpTemplate: e.target.value,
                              },
                            }
                          : prev
                      )
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8E1D3] bg-[#F9F5E9]/60 text-xs sm:text-sm font-medium text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                  />
                  <p className="text-[11px] font-medium text-[#6E655D]">
                    Variables disponibles: <code>{'{{customerName}}'}</code>, <code>{'{{storeName}}'}</code>
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* REGLA 2: Confirmación de apertura y resumen de platos (Destacadas) */}
        <div className="bg-white rounded-2xl border border-[#E8E1D3] p-5 sm:p-6 shadow-[0_4px_20px_rgba(38,30,22,0.05)] space-y-5">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm sm:text-base font-black text-[#1F1A17] tracking-tight">
                  2. Confirmación de apertura y resumen de platos
                </h3>
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#D57713]/15 text-[#9A5309] text-[10px] font-extrabold">
                  <i className="bi bi-star-fill text-[9px]"></i>
                  <span>
                    {config.openingMenuCheck.onlyFeatured
                      ? 'Solo tiendas Destacadas'
                      : 'Todas las tiendas'}
                  </span>
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D] text-[10px] font-bold">
                  {config.openingMenuCheck.minutesBeforeOpening} min antes de abrir
                </span>
              </div>
              <p className="text-xs font-medium text-[#6E655D] leading-relaxed">
                Antes de abrir, pregunta a cada tienda si está lista para atender, envía su resumen actual de platos disponibles y ocultos, y ofrece modificarlos directamente por WhatsApp con Iris.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={config.openingMenuCheck.enabled}
              onClick={() =>
                setConfig((prev) =>
                  prev
                    ? {
                        ...prev,
                        openingMenuCheck: {
                          ...prev.openingMenuCheck,
                          enabled: !prev.openingMenuCheck.enabled,
                        },
                      }
                    : prev
                )
              }
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                config.openingMenuCheck.enabled ? 'bg-[#465945]' : 'bg-[#D8D0C2]'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                  config.openingMenuCheck.enabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-[#E8E1D3]">
            <div className="space-y-1.5">
              <label className="block text-xs font-extrabold text-[#1F1A17]">
                Minutos antes de la apertura
              </label>
              <input
                type="number"
                min={0}
                max={120}
                value={config.openingMenuCheck.minutesBeforeOpening}
                onChange={(e) =>
                  setConfig((prev) =>
                    prev
                      ? {
                          ...prev,
                          openingMenuCheck: {
                            ...prev.openingMenuCheck,
                            minutesBeforeOpening: Math.max(
                              0,
                              Math.min(120, Number(e.target.value) || 0)
                            ),
                          },
                        }
                      : prev
                  )
                }
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8E1D3] bg-[#F9F5E9]/60 text-sm font-bold text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
              <p className="text-[11px] font-medium text-[#6E655D]">
                Usa el horario configurado de cada tienda (hora Ecuador).
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-extrabold text-[#1F1A17]">
                Máximo de platos por sección
              </label>
              <input
                type="number"
                min={5}
                max={80}
                value={config.openingMenuCheck.maxItemsPerSection}
                onChange={(e) =>
                  setConfig((prev) =>
                    prev
                      ? {
                          ...prev,
                          openingMenuCheck: {
                            ...prev.openingMenuCheck,
                            maxItemsPerSection: Math.max(
                              5,
                              Math.min(80, Number(e.target.value) || 30)
                            ),
                          },
                        }
                      : prev
                  )
                }
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8E1D3] bg-[#F9F5E9]/60 text-sm font-bold text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
              <p className="text-[11px] font-medium text-[#6E655D]">
                Si excede el límite, agrega &ldquo;...y X más&rdquo;.
              </p>
            </div>

            <div className="space-y-2.5 flex flex-col justify-center">
              <label className="inline-flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.openingMenuCheck.onlyFeatured}
                  onChange={(e) =>
                    setConfig((prev) =>
                      prev
                        ? {
                            ...prev,
                            openingMenuCheck: {
                              ...prev.openingMenuCheck,
                              onlyFeatured: e.target.checked,
                            },
                          }
                        : prev
                    )
                  }
                  className="w-4 h-4 rounded border-[#E8E1D3] accent-[#465945]"
                />
                <span className="text-xs font-bold text-[#1F1A17]">
                  Solo tiendas Destacadas (⭐)
                </span>
              </label>

              <label className="inline-flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.openingMenuCheck.includeVariants}
                  onChange={(e) =>
                    setConfig((prev) =>
                      prev
                        ? {
                            ...prev,
                            openingMenuCheck: {
                              ...prev.openingMenuCheck,
                              includeVariants: e.target.checked,
                            },
                          }
                        : prev
                    )
                  }
                  className="w-4 h-4 rounded border-[#E8E1D3] accent-[#465945]"
                />
                <span className="text-xs font-bold text-[#1F1A17]">
                  Incluir variantes ocultas en el resumen
                </span>
              </label>
            </div>
          </div>

          {/* Plantilla del mensaje */}
          <div className="space-y-2 pt-2">
            <div className="flex items-center justify-between gap-2">
              <label className="block text-xs sm:text-sm font-extrabold text-[#1F1A17]">
                Plantilla del mensaje de apertura y menú
              </label>
              {defaults.openingMenuTemplate && (
                <button
                  type="button"
                  onClick={() =>
                    setConfig((prev) =>
                      prev
                        ? {
                            ...prev,
                            openingMenuCheck: {
                              ...prev.openingMenuCheck,
                              template: defaults.openingMenuTemplate,
                            },
                          }
                        : prev
                    )
                  }
                  className="text-xs font-bold text-[#C11640] hover:text-[#A31135] cursor-pointer"
                >
                  Restaurar plantilla
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {OPENING_TEMPLATE_VARS.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  onClick={() => insertOpeningVar(v.token)}
                  className="px-2.5 py-1 rounded-full bg-[#F9F5E9] hover:bg-[#F2ECE0] border border-[#E8E1D3] text-[11px] font-bold text-[#1F1A17] cursor-pointer transition-colors"
                >
                  + {v.label}
                </button>
              ))}
            </div>

            <textarea
              rows={9}
              maxLength={2500}
              value={config.openingMenuCheck.template}
              onChange={(e) =>
                setConfig((prev) =>
                  prev
                    ? {
                        ...prev,
                        openingMenuCheck: {
                          ...prev.openingMenuCheck,
                          template: e.target.value,
                        },
                      }
                    : prev
                )
              }
              className="w-full px-3.5 py-3 rounded-xl border border-[#E8E1D3] bg-[#F9F5E9]/60 text-xs sm:text-sm font-medium text-[#1F1A17] leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
            />
            <div className="flex items-center justify-between text-[11px] font-medium text-[#6E655D]">
              <span>
                Cuando la tienda responda por WhatsApp, Iris recordará este mensaje para aplicar cambios en sus platos.
              </span>
              <span>{config.openingMenuCheck.template.length} / 2500</span>
            </div>
          </div>

          {/* Footer guardar */}
          <div className="pt-4 border-t border-[#E8E1D3] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <p className="text-[11px] font-medium text-[#6E655D]">
              {config.updatedAtMillis
                ? `Última actualización: ${formatTimeEc(config.updatedAtMillis)}`
                : 'Usando configuración por defecto'}
            </p>
            <button
              type="submit"
              disabled={saving}
              className="px-6 py-2.5 rounded-full bg-[#C11640] hover:bg-[#A31135] disabled:opacity-50 text-white text-xs sm:text-sm font-extrabold shadow-[0_8px_20px_rgba(193,22,64,0.22)] transition-colors cursor-pointer inline-flex items-center justify-center gap-2"
            >
              <i className="bi bi-check2-circle"></i>
              <span>{saving ? 'Guardando...' : 'Guardar configuración'}</span>
            </button>
          </div>
        </div>
      </form>

      {/* Panel de tiendas destacadas de hoy */}
      <div className="bg-white rounded-2xl border border-[#E8E1D3] p-5 sm:p-6 shadow-[0_4px_20px_rgba(38,30,22,0.05)] space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-sm sm:text-base font-black text-[#1F1A17] tracking-tight flex items-center gap-2">
              <i className="bi bi-star-fill text-[#D57713]"></i>
              <span>
                {config.openingMenuCheck.onlyFeatured
                  ? `Tiendas Destacadas (${featuredStores.length})`
                  : `Tiendas activas (${featuredStores.length})`}
              </span>
            </h3>
            <p className="text-xs font-medium text-[#6E655D]">
              Revisa su horario de apertura de hoy, platos disponibles/ocultos y envía una prueba o disparo manual.
            </p>
          </div>

          <button
            type="button"
            disabled={runningBatch}
            onClick={() => void handleRunPendingToday()}
            className="px-4 py-2 rounded-full bg-[#465945] hover:bg-[#374736] disabled:opacity-50 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors shrink-0"
          >
            <i className={`bi ${runningBatch ? 'bi-hourglass-split' : 'bi-send-fill'}`}></i>
            <span>{runningBatch ? 'Enviando...' : 'Enviar a pendientes de hoy'}</span>
          </button>
        </div>

        {featuredStores.length === 0 ? (
          <div className="py-8 text-center text-xs font-medium text-[#6E655D] border border-dashed border-[#E8E1D3] rounded-xl">
            No hay tiendas marcadas como Destacadas. Puedes marcarlas en{' '}
            <span className="font-bold text-[#1F1A17]">/admin/stores</span> con la estrella ⭐.
          </div>
        ) : (
          <div className="divide-y divide-[#E8E1D3]">
            {featuredStores.map((store) => {
              const sentLog = store.todayLog?.status === 'sent' ? store.todayLog : null
              const failedLog = store.todayLog?.status === 'failed' ? store.todayLog : null
              return (
                <div
                  key={store.businessId}
                  className="py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-black text-[#1F1A17] tracking-tight truncate">
                        {store.name}
                      </p>
                      {store.isHidden && (
                        <span className="px-2 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D] text-[10px] font-bold">
                          Tienda oculta
                        </span>
                      )}
                      {store.todayIsOpen ? (
                        <span className="px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#374736] text-[10px] font-bold">
                          Abre {store.openingTime} · Envío {store.scheduledSendTime}
                        </span>
                      ) : (
                        <span className="px-2.5 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D] text-[10px] font-bold">
                          No abre hoy
                        </span>
                      )}
                      {sentLog && (
                        <span className="px-2.5 py-0.5 rounded-full bg-[#465945] text-white text-[10px] font-bold inline-flex items-center gap-1">
                          <i className="bi bi-check2-all"></i>
                          <span>Enviado hoy {formatTimeEc(sentLog.sentAtMillis)}</span>
                        </span>
                      )}
                      {failedLog && (
                        <span className="px-2.5 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-rose-700 text-[10px] font-bold">
                          Error: {failedLog.error || 'No enviado'}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-medium text-[#6E655D]">
                      <span className="inline-flex items-center gap-1">
                        <i className="bi bi-check-circle-fill text-[#465945] text-[11px]"></i>
                        <strong className="text-[#1F1A17]">{store.availableCount}</strong> disponibles
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <i className="bi bi-eye-slash-fill text-[#D57713] text-[11px]"></i>
                        <strong className="text-[#1F1A17]">{store.hiddenCount}</strong> ocultos
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <i className="bi bi-whatsapp text-[#465945] text-[11px]"></i>
                        {store.phones.length > 0 ? (
                          <span>{store.phones.join(', ')}</span>
                        ) : (
                          <span className="text-rose-600 font-bold">Sin número WhatsApp</span>
                        )}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleOpenPreview(store)}
                      className="px-3.5 py-1.5 rounded-full border border-[#E8E1D3] bg-white hover:bg-[#F2ECE0] text-xs font-bold text-[#1F1A17] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <i className="bi bi-eye"></i>
                      <span>Vista previa</span>
                    </button>
                    <button
                      type="button"
                      disabled={sendingStoreId === store.businessId || store.phones.length === 0}
                      onClick={() => void handleSendToStore(store)}
                      className="px-3.5 py-1.5 rounded-full bg-[#465945] hover:bg-[#374736] disabled:opacity-40 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <i
                        className={`bi ${
                          sendingStoreId === store.businessId ? 'bi-hourglass-split' : 'bi-send'
                        }`}
                      ></i>
                      <span>
                        {sendingStoreId === store.businessId
                          ? 'Enviando...'
                          : sentLog
                            ? 'Reenviar'
                            : 'Enviar ahora'}
                      </span>
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Historial reciente */}
      {recentLogs.length > 0 && (
        <div className="bg-white rounded-2xl border border-[#E8E1D3] p-5 shadow-[0_4px_20px_rgba(38,30,22,0.05)] space-y-3">
          <h3 className="text-sm font-black text-[#1F1A17] tracking-tight flex items-center gap-2">
            <i className="bi bi-clock-history text-[#6E655D]"></i>
            <span>Últimos envíos registrados</span>
          </h3>
          <div className="divide-y divide-[#E8E1D3] max-h-64 overflow-y-auto">
            {recentLogs.slice(0, 15).map((log) => (
              <div
                key={log.id}
                className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 flex items-center flex-wrap gap-2">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      log.status === 'sent'
                        ? 'bg-[#465945]/10 text-[#374736]'
                        : 'bg-rose-50 text-rose-700'
                    }`}
                  >
                    {log.status === 'sent' ? 'Enviado' : 'Error'}
                  </span>
                  <span className="font-extrabold text-[#1F1A17]">{log.businessName}</span>
                  <span className="text-[#6E655D]">
                    ({log.trigger === 'auto' ? 'Automático' : log.trigger === 'test' ? 'Prueba' : 'Manual'})
                  </span>
                  {typeof log.availableCount === 'number' && (
                    <span className="text-[#6E655D]">
                      · {log.availableCount} disp. / {log.hiddenCount ?? 0} ocultos
                    </span>
                  )}
                </div>
                <span className="text-[11px] font-medium text-[#6E655D]">
                  {formatTimeEc(log.sentAtMillis)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Modal de Vista Previa y Prueba */}
      {previewState?.open && (
        <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-[#E8E1D3] w-full max-w-lg max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-5 py-4 border-b border-[#E8E1D3] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h4 className="text-base font-black text-[#1F1A17] tracking-tight truncate">
                  Vista previa · {previewState.businessName}
                </h4>
                <p className="text-xs font-medium text-[#6E655D]">
                  {previewState.availableCount} disponibles · {previewState.hiddenCount} ocultos · Apertura {previewState.openingTime}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewState(null)}
                className="w-8 h-8 rounded-full bg-[#F2ECE0] hover:bg-[#E8E1D3] text-[#1F1A17] flex items-center justify-center cursor-pointer shrink-0"
              >
                <i className="bi bi-x-lg text-xs"></i>
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              {previewState.loading ? (
                <div className="py-10 text-center text-xs font-medium text-[#6E655D]">
                  Cargando platos actuales de {previewState.businessName}...
                </div>
              ) : previewState.error ? (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">
                  {previewState.error}
                </div>
              ) : (
                <pre className="whitespace-pre-wrap font-sans text-xs sm:text-sm text-[#1F1A17] bg-[#F9F5E9] border border-[#E8E1D3] rounded-2xl p-4 leading-relaxed">
                  {previewState.messageText}
                </pre>
              )}

              {/* Envío de prueba a un número específico */}
              <div className="pt-3 border-t border-[#E8E1D3] space-y-2">
                <label className="block text-xs font-extrabold text-[#1F1A17]">
                  Enviar prueba a otro número (sin escribirle a la tienda)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={testPhoneInput}
                    onChange={(e) => setTestPhoneInput(e.target.value)}
                    placeholder="Ej. 0991234567"
                    className="flex-1 px-3.5 py-2 rounded-xl border border-[#E8E1D3] bg-[#F9F5E9]/60 text-xs sm:text-sm font-medium text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                  />
                  <button
                    type="button"
                    disabled={sendingTest || previewState.loading}
                    onClick={() => void handleSendTestFromPreview()}
                    className="px-4 py-2 rounded-full bg-[#465945] hover:bg-[#374736] disabled:opacity-40 text-white text-xs font-bold cursor-pointer shrink-0"
                  >
                    {sendingTest ? 'Enviando...' : 'Enviar prueba'}
                  </button>
                </div>
                {testFeedback && (
                  <p
                    className={`text-xs font-semibold ${
                      testFeedback.ok ? 'text-[#374736]' : 'text-rose-600'
                    }`}
                  >
                    {testFeedback.msg}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

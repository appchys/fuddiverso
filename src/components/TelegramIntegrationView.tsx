'use client'

import React, { useState, useEffect, useMemo } from 'react'
import { Business } from '@/types'
import { auth } from '@/lib/firebase'

const TELEGRAM_BOT_USERNAME = 'pedidosfuddibot'

interface TelegramIntegrationViewProps {
  business: Business
  onDirectUpdate: (field: keyof Business, value: any) => Promise<void>
  embedded?: boolean
}

interface TelegramNotificationPrefs {
  telegramEnabled: boolean
  telegramOrderClient: boolean
  telegramOrderManual: boolean
  telegramDailyCheckIn: boolean
  telegramDailyClosure: boolean
}

function ToggleSwitch({
  checked,
  disabled = false,
  onChange,
  label,
}: {
  checked: boolean
  disabled?: boolean
  onChange: () => void
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-[#C11640]/30 ${
        disabled ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'
      } ${checked ? 'bg-[#465945]' : 'bg-[#E8E1D3]'}`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
          checked ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </button>
  )
}

export default function TelegramIntegrationView({
  business,
  onDirectUpdate,
  embedded = false,
}: TelegramIntegrationViewProps) {
  const buildPrefs = (ns?: Business['notificationSettings']): TelegramNotificationPrefs => ({
    telegramEnabled: ns?.telegramEnabled !== false,
    telegramOrderClient: ns?.telegramOrderClient !== false,
    telegramOrderManual: ns?.telegramOrderManual === true,
    telegramDailyCheckIn: ns?.telegramDailyCheckIn !== false,
    telegramDailyClosure: ns?.telegramDailyClosure !== false,
  })

  const [prefs, setPrefs] = useState<TelegramNotificationPrefs>(() =>
    buildPrefs(business.notificationSettings)
  )
  const [telegramChatIds, setTelegramChatIds] = useState<string[]>([])
  const [telegramAccounts, setTelegramAccounts] = useState<
    NonNullable<Business['telegramAccounts']>
  >(() => business.telegramAccounts || {})
  const [loadingAccounts, setLoadingAccounts] = useState(false)
  const [linkCopied, setLinkCopied] = useState(false)
  const [confirmUnlinkAll, setConfirmUnlinkAll] = useState(false)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    setPrefs(buildPrefs(business.notificationSettings))
  }, [business.id, business.notificationSettings])

  useEffect(() => {
    const ids = new Set<string>()
    if (Array.isArray(business.telegramChatIds)) {
      business.telegramChatIds.forEach((id) => {
        if (id) ids.add(String(id))
      })
    }
    if (business.telegramChatId) {
      ids.add(String(business.telegramChatId))
    }
    setTelegramChatIds(Array.from(ids))
    setTelegramAccounts(business.telegramAccounts || {})
    setConfirmUnlinkAll(false)
  }, [business.id, business.telegramChatIds, business.telegramChatId, business.telegramAccounts])

  // Resolver automáticamente nombres y @usuarios de cuentas vinculadas que aún no tengan metadatos
  useEffect(() => {
    if (!business.id || telegramChatIds.length === 0) return

    const needsLookup = telegramChatIds.some((id) => {
      const info = telegramAccounts[id]
      return !info || (!info.firstName && !info.username && !info.title)
    })

    if (!needsLookup) return

    let cancelled = false
    const fetchAccountsInfo = async () => {
      try {
        const currentUser = auth.currentUser
        if (!currentUser) return
        setLoadingAccounts(true)
        const idToken = await currentUser.getIdToken()
        const res = await fetch('/api/telegram/chat-info', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ businessId: business.id }),
        })
        if (!res.ok) return
        const data = await res.json()
        if (!cancelled && data?.accounts && typeof data.accounts === 'object') {
          setTelegramAccounts((prev) => ({ ...prev, ...data.accounts }))
        }
      } catch (err) {
        console.warn('No se pudo obtener la información de cuentas de Telegram:', err)
      } finally {
        if (!cancelled) setLoadingAccounts(false)
      }
    }

    void fetchAccountsInfo()
    return () => {
      cancelled = true
    }
  }, [business.id, telegramChatIds])

  const telegramLink = useMemo(
    () => `https://t.me/${TELEGRAM_BOT_USERNAME}?start=${business.id}`,
    [business.id]
  )

  const isConnected = telegramChatIds.length > 0

  const markSaved = () => {
    setSaveState('saved')
    setSaveError(null)
    window.setTimeout(() => {
      setSaveState((curr) => (curr === 'saved' ? 'idle' : curr))
    }, 2500)
  }

  const persistNotificationSettings = async (nextPrefs: TelegramNotificationPrefs) => {
    const previous = prefs
    setPrefs(nextPrefs)
    setSaveState('saving')
    setSaveError(null)

    const mergedNotificationSettings = {
      emailOrderClient: true,
      emailOrderManual: false,
      emailCheckoutProgress: false,
      autoPrintOnConfirm: true,
      groupItemsByProduct: true,
      ...business.notificationSettings,
      ...nextPrefs,
    }

    try {
      await onDirectUpdate('notificationSettings', mergedNotificationSettings)
      markSaved()
    } catch (err) {
      console.error('Error guardando preferencias de Telegram:', err)
      setPrefs(previous)
      setSaveState('error')
      setSaveError('No se pudo guardar el cambio. Intenta nuevamente.')
    }
  }

  const handleToggle = (key: keyof TelegramNotificationPrefs) => {
    const nextPrefs = {
      ...prefs,
      [key]: !prefs[key],
    }
    void persistNotificationSettings(nextPrefs)
  }

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(telegramLink)
      setLinkCopied(true)
      window.setTimeout(() => setLinkCopied(false), 2200)
    } catch (err) {
      console.error('Error copiando enlace de Telegram:', err)
    }
  }

  const handleRemoveSingleChat = async (chatIdToRemove: string) => {
    const previous = telegramChatIds
    const previousAccounts = telegramAccounts
    const remaining = telegramChatIds.filter((id) => id !== chatIdToRemove)
    const nextAccounts = { ...telegramAccounts }
    delete nextAccounts[chatIdToRemove]
    setTelegramChatIds(remaining)
    setTelegramAccounts(nextAccounts)
    setSaveState('saving')
    setSaveError(null)

    try {
      await onDirectUpdate('telegramChatIds', remaining)
      await onDirectUpdate('telegramAccounts', nextAccounts)
      if (business.telegramChatId === chatIdToRemove) {
        await onDirectUpdate('telegramChatId', remaining[0] || '')
      }
      markSaved()
    } catch (err) {
      console.error('Error desvinculando cuenta de Telegram:', err)
      setTelegramChatIds(previous)
      setTelegramAccounts(previousAccounts)
      setSaveState('error')
      setSaveError('No se pudo desvincular la cuenta. Intenta nuevamente.')
    }
  }

  const handleUnlinkAll = async () => {
    const previous = telegramChatIds
    const previousAccounts = telegramAccounts
    setTelegramChatIds([])
    setTelegramAccounts({})
    setConfirmUnlinkAll(false)
    setSaveState('saving')
    setSaveError(null)

    try {
      await onDirectUpdate('telegramChatIds', [])
      await onDirectUpdate('telegramAccounts', {})
      if (business.telegramChatId) {
        await onDirectUpdate('telegramChatId', '')
      }
      markSaved()
    } catch (err) {
      console.error('Error desvinculando cuentas de Telegram:', err)
      setTelegramChatIds(previous)
      setTelegramAccounts(previousAccounts)
      setSaveState('error')
      setSaveError('No se pudieron desvincular las cuentas. Intenta nuevamente.')
    }
  }

  const maskChatId = (id: string) => {
    if (id.length <= 4) return id
    return `••••${id.slice(-4)}`
  }

  const getAccountDisplay = (chatId: string, idx: number) => {
    const info = telegramAccounts[chatId]
    const fullName = [info?.firstName, info?.lastName].filter(Boolean).join(' ').trim()
    const isGroup = info?.type === 'group' || info?.type === 'supergroup' || info?.type === 'channel'
    const primary = info?.title || fullName || (info?.username ? `@${info.username}` : `Cuenta #${idx + 1}`)
    const secondary = info?.username && primary !== `@${info.username}`
      ? `@${info.username}`
      : !info?.title && !fullName && !info?.username
        ? maskChatId(chatId)
        : ''
    return { primary, secondary, isGroup }
  }

  const saveBadge = (
    <div className="min-h-[26px] flex items-center">
      {saveState === 'saving' && (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#6E655D] bg-[#F2ECE0] px-3 py-1 rounded-full">
          <i className="bi bi-arrow-repeat animate-spin text-xs" />
          Guardando...
        </span>
      )}
      {saveState === 'saved' && (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#465945] bg-[#465945]/10 px-3 py-1 rounded-full">
          <i className="bi bi-check-circle-fill text-xs" />
          Cambios guardados
        </span>
      )}
      {saveState === 'error' && (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#C11640] bg-[#C11640]/10 px-3 py-1 rounded-full">
          <i className="bi bi-exclamation-circle-fill text-xs" />
          Error al guardar
        </span>
      )}
    </div>
  )

  const content = (
    <>
      {/* Bloque 1: Estado de conexión */}
      <div className={embedded ? 'py-4' : 'p-6 sm:p-7'}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className={embedded ? 'text-sm font-extrabold text-[#1F1A17] tracking-tight' : 'text-base font-extrabold text-[#1F1A17] tracking-tight'}>
                Conexión con el bot
              </h3>
              {isConnected ? (
                prefs.telegramEnabled ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#465945]/10 text-[#465945] border border-[#465945]/20">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#465945]" />
                    Conectado
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#D57713]/12 text-[#A85D0E] border border-[#D57713]/25">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#D57713]" />
                    Pausado
                  </span>
                )
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#F2ECE0] text-[#6E655D] border border-[#E8E1D3]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#6E655D]/60" />
                  Sin vincular
                </span>
              )}
            </div>
            <p className="text-xs font-medium text-[#6E655D] leading-relaxed">
              {isConnected
                ? `${telegramChatIds.length} ${telegramChatIds.length === 1 ? 'cuenta vinculada' : 'cuentas vinculadas'} con @${TELEGRAM_BOT_USERNAME}.`
                : `Conecta una o varias cuentas de Telegram con @${TELEGRAM_BOT_USERNAME} para recibir alertas en tiempo real.`}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 w-full sm:w-auto">
            <a
              href={telegramLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full text-xs font-bold bg-[#C11640] hover:bg-[#A31135] text-white shadow-[0_6px_16px_rgba(193,22,64,0.22)] transition-all w-full sm:w-auto"
            >
              <i className="bi bi-telegram text-sm" />
              {isConnected ? 'Vincular otra cuenta' : 'Vincular Telegram'}
            </a>

            <button
              type="button"
              onClick={handleCopyLink}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-full text-xs font-bold bg-[#F9F5E9] hover:bg-[#F2ECE0] text-[#1F1A17] border border-[#E8E1D3] transition-colors w-full sm:w-auto"
            >
              <i className={`bi ${linkCopied ? 'bi-check-lg text-[#465945]' : 'bi-clipboard'}`} />
              {linkCopied ? 'Enlace copiado' : 'Copiar enlace'}
            </button>
          </div>
        </div>

        {!isConnected && (
          <p className="mt-4 text-xs font-medium text-[#6E655D] flex items-start gap-2 leading-relaxed">
            <i className="bi bi-info-circle text-[#D57713] mt-0.5 shrink-0" />
            <span>
              Al abrir el enlace en Telegram, presiona{' '}
              <strong className="text-[#1F1A17] font-bold">Iniciar / Start</strong> para vincular tu tienda automáticamente.
            </span>
          </p>
        )}

        {/* Lista de cuentas vinculadas */}
        {isConnected && (
          <div className="mt-5 pt-4 border-t border-[#E8E1D3]/70">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#6E655D]">
                Cuentas conectadas
              </span>
              {!confirmUnlinkAll ? (
                <button
                  type="button"
                  onClick={() => setConfirmUnlinkAll(true)}
                  className="text-xs font-bold text-[#C11640] hover:text-[#A31135] transition-colors"
                >
                  Desvincular todas
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-[#1F1A17]">¿Desvincular todas?</span>
                  <button
                    type="button"
                    onClick={handleUnlinkAll}
                    className="px-3 py-1 rounded-full text-[11px] font-bold bg-[#C11640] hover:bg-[#A31135] text-white transition-colors"
                  >
                    Sí, desvincular
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmUnlinkAll(false)}
                    className="px-3 py-1 rounded-full text-[11px] font-bold bg-[#F2ECE0] hover:bg-[#E8E1D3] text-[#1F1A17] transition-colors"
                  >
                    Cancelar
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              {telegramChatIds.map((chatId, idx) => {
                const { primary, secondary, isGroup } = getAccountDisplay(chatId, idx)
                return (
                  <div
                    key={chatId}
                    className="inline-flex items-center gap-2 pl-3 pr-2 py-1.5 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-xs font-semibold text-[#1F1A17] max-w-full"
                  >
                    <i
                      className={`bi ${
                        isGroup ? 'bi-people-fill' : 'bi-person-check-fill'
                      } text-[#465945] shrink-0`}
                    />
                    <span className="truncate">{primary}</span>
                    {secondary && (
                      <span className="text-[11px] font-medium text-[#6E655D] truncate">
                        {secondary}
                      </span>
                    )}
                    {loadingAccounts && !telegramAccounts[chatId] && (
                      <i className="bi bi-arrow-repeat animate-spin text-[10px] text-[#6E655D] shrink-0" />
                    )}
                    <button
                      type="button"
                      onClick={() => handleRemoveSingleChat(chatId)}
                      className="w-5 h-5 rounded-full hover:bg-[#C11640]/10 text-[#6E655D] hover:text-[#C11640] inline-flex items-center justify-center transition-colors shrink-0"
                      title={`Quitar a ${primary}`}
                      aria-label={`Quitar a ${primary}`}
                    >
                      <i className="bi bi-x text-sm leading-none" />
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>

      {/* Divisor */}
      <div className="border-t border-[#E8E1D3]/70" />

      {/* Bloque 2: Administración de notificaciones por Telegram */}
      <div className={embedded ? 'pt-4 pb-1' : 'p-6 sm:p-7'}>
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-[#E8E1D3]/70">
          <div>
            <h3 className={embedded ? 'text-sm font-extrabold text-[#1F1A17] tracking-tight' : 'text-base font-extrabold text-[#1F1A17] tracking-tight'}>
              Notificaciones por Telegram
            </h3>
            <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
              Activa o pausa todas las alertas de Telegram sin perder tus cuentas conectadas.
            </p>
          </div>
          <ToggleSwitch
            checked={prefs.telegramEnabled}
            onChange={() => handleToggle('telegramEnabled')}
            label="Activar notificaciones por Telegram"
          />
        </div>

        {!prefs.telegramEnabled && (
          <div className="mt-4 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] px-4 py-3 text-xs font-medium text-[#6E655D] flex items-center gap-2.5">
            <i className="bi bi-pause-circle-fill text-[#D57713] text-sm shrink-0" />
            <span>
              Las notificaciones por Telegram están pausadas. Tus cuentas siguen vinculadas y puedes reactivarlas cuando quieras.
            </span>
          </div>
        )}

        {/* Lista limpia de eventos de Telegram */}
        <div
          className={`divide-y divide-[#E8E1D3]/70 mt-1 transition-opacity ${
            prefs.telegramEnabled ? 'opacity-100' : 'opacity-50'
          }`}
        >
          {/* Pedidos de clientes */}
          <div className="py-3.5 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <h4 className="text-sm font-bold text-[#1F1A17]">Pedidos de clientes</h4>
              <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                Recibe un aviso inmediato cuando un cliente hace un pedido desde tu tienda web.
              </p>
            </div>
            <ToggleSwitch
              checked={prefs.telegramOrderClient}
              disabled={!prefs.telegramEnabled}
              onChange={() => handleToggle('telegramOrderClient')}
              label="Notificaciones de pedidos de clientes por Telegram"
            />
          </div>

          {/* Pedidos manuales */}
          <div className="py-3.5 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <h4 className="text-sm font-bold text-[#1F1A17]">Pedidos manuales</h4>
              <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                Recibe un aviso cuando alguien del equipo registra un pedido manualmente en el panel.
              </p>
            </div>
            <ToggleSwitch
              checked={prefs.telegramOrderManual}
              disabled={!prefs.telegramEnabled}
              onChange={() => handleToggle('telegramOrderManual')}
              label="Notificaciones de pedidos manuales por Telegram"
            />
          </div>

          {/* Check-in diario */}
          <div className="py-3.5 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <h4 className="text-sm font-bold text-[#1F1A17]">Recordatorio de apertura diaria</h4>
              <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                Recibe un mensaje antes de tu hora de apertura para confirmar si abres o mantienes cerrada la tienda.
              </p>
            </div>
            <ToggleSwitch
              checked={prefs.telegramDailyCheckIn}
              disabled={!prefs.telegramEnabled}
              onChange={() => handleToggle('telegramDailyCheckIn')}
              label="Recordatorio de apertura diaria por Telegram"
            />
          </div>

          {/* Cierre de caja diario */}
          <div className="py-3.5 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <h4 className="text-sm font-bold text-[#1F1A17]">Cierre de caja diario</h4>
              <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                Recibe un resumen diario del cierre de caja por repartidor después de tu hora de cierre.
              </p>
            </div>
            <ToggleSwitch
              checked={prefs.telegramDailyClosure}
              disabled={!prefs.telegramEnabled}
              onChange={() => handleToggle('telegramDailyClosure')}
              label="Cierre de caja diario por Telegram"
            />
          </div>
        </div>
      </div>
    </>
  )

  if (embedded) {
    return (
      <div className="space-y-2">
        {(saveState !== 'idle' || saveError) && (
          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            {saveBadge}
          </div>
        )}
        {saveError && (
          <div className="rounded-xl border border-[#C11640]/25 bg-[#C11640]/5 px-4 py-3 text-xs font-semibold text-[#C11640] flex items-center gap-2">
            <i className="bi bi-exclamation-triangle-fill shrink-0" />
            <span>{saveError}</span>
          </div>
        )}
        {content}
      </div>
    )
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      {/* Encabezado de Integraciones */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <p className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-[#6E655D]">
            Integraciones
          </p>
          <h2 className="text-2xl font-black text-[#1F1A17] tracking-tight leading-tight mt-0.5 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-[#229ED9]/12 text-[#229ED9] inline-flex items-center justify-center text-lg">
              <i className="bi bi-telegram" />
            </span>
            Telegram
          </h2>
          <p className="text-sm font-medium text-[#6E655D] mt-1 leading-relaxed">
            Administra las cuentas vinculadas y decide qué notificaciones llegan a tu Telegram.
          </p>
        </div>

        {/* Estado de guardado en tiempo real */}
        {saveBadge}
      </div>

      {saveError && (
        <div className="rounded-xl border border-[#C11640]/25 bg-[#C11640]/5 px-4 py-3 text-xs font-semibold text-[#C11640] flex items-center gap-2">
          <i className="bi bi-exclamation-triangle-fill shrink-0" />
          <span>{saveError}</span>
        </div>
      )}

      {/* Superficie principal única (sin fondo sobre fondo) */}
      <div className="bg-white rounded-2xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] overflow-hidden">
        {content}
      </div>
    </div>
  )
}

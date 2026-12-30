'use client'

import React, { useEffect, useMemo, useState } from 'react'
import { doc, getDoc } from 'firebase/firestore'
import { db } from '@/lib/firebase'
import { forceLogoutClient, type ClientLocation, type ClientPhoneHistoryEntry } from '@/lib/database'
import { ChatAvatar } from '@/components/ChatAvatar'

export interface ChatClientInfoModalProps {
  isOpen: boolean
  onClose: () => void
  displayName: string
  profilePictureUrl?: string | null
  channel?: 'whatsapp' | 'instagram'
  phone?: string
  primaryPhone?: string
  additionalPhones?: string[]
  phoneHistory?: ClientPhoneHistoryEntry[]
  clientId?: string
  email?: string
  notes?: string
  isRegistered: boolean
  labels?: string[]
  locations: ClientLocation[]
  orders: any[]
  onInspectOrder?: (order: any) => void
  onStartRegisterClient?: () => void
  onStartLinkExistingClient?: () => void
}

const ORDER_STATUS_META: Record<string, { label: string; badgeClass: string }> = {
  pending: { label: 'Pendiente', badgeClass: 'bg-amber-50 text-amber-700 border-amber-200' },
  confirmed: { label: 'Confirmado', badgeClass: 'bg-sky-50 text-sky-700 border-sky-200' },
  preparing: { label: 'Preparando', badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  ready: { label: 'Listo', badgeClass: 'bg-violet-50 text-violet-700 border-violet-200' },
  on_way: { label: 'En camino', badgeClass: 'bg-blue-50 text-blue-700 border-blue-200' },
  delivered: { label: 'Entregado', badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  cancelled: { label: 'Cancelado', badgeClass: 'bg-rose-50 text-rose-700 border-rose-200' },
}

function parseTimestampToDate(raw: any): Date | null {
  if (!raw) return null
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw
  if (typeof raw?.toDate === 'function') {
    const d = raw.toDate()
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null
  }
  if (typeof raw?.seconds === 'number') return new Date(raw.seconds * 1000)
  if (typeof raw?._seconds === 'number') return new Date(raw._seconds * 1000)
  if (typeof raw === 'number' && Number.isFinite(raw)) return new Date(raw)
  if (typeof raw === 'string' && raw.trim()) {
    const d = new Date(raw)
    return Number.isNaN(d.getTime()) ? null : d
  }
  return null
}

function formatShortDate(date: Date | null): string {
  if (!date) return ''
  try {
    return date.toLocaleDateString('es-EC', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    })
  } catch {
    return ''
  }
}

function getInitials(name: string): string {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (parts.length === 0) return 'CL'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase()
}

function formatEcuadorPhone(raw?: string): string {
  const digits = String(raw || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('593') && digits.length >= 11) {
    return `0${digits.slice(3)}`
  }
  if (digits.startsWith('9') && digits.length === 9) {
    return `0${digits}`
  }
  return digits
}

export function ChatClientInfoModal({
  isOpen,
  onClose,
  displayName,
  profilePictureUrl,
  channel = 'whatsapp',
  phone,
  primaryPhone,
  additionalPhones = [],
  phoneHistory = [],
  clientId,
  email,
  notes,
  isRegistered,
  labels = [],
  locations,
  orders,
  onInspectOrder,
  onStartRegisterClient,
  onStartLinkExistingClient,
}: ChatClientInfoModalProps) {
  const [copiedPhone, setCopiedPhone] = useState(false)
  const [copiedAltPhone, setCopiedAltPhone] = useState<string | null>(null)
  const [extraClientData, setExtraClientData] = useState<{
    email?: string
    notes?: string
    celular?: string
    additionalPhones?: string[]
    phoneHistory?: ClientPhoneHistoryEntry[]
    registeredAt?: Date | null
    forceLogoutAt?: Date | null
  } | null>(null)
  const [loadingExtra, setLoadingExtra] = useState(false)
  const [confirmingForceLogout, setConfirmingForceLogout] = useState(false)
  const [forcingLogout, setForcingLogout] = useState(false)
  const [logoutFeedback, setLogoutFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onClose])

  useEffect(() => {
    if (!isOpen) {
      setConfirmingForceLogout(false)
      setLogoutFeedback(null)
    }
    if (!isOpen || !clientId) {
      setExtraClientData(null)
      return
    }
    let cancelled = false
    setLoadingExtra(true)
    ;(async () => {
      try {
        const snap = await getDoc(doc(db, 'clients', clientId))
        if (!cancelled && snap.exists()) {
          const data = snap.data() || {}
          setExtraClientData({
            email: typeof data.email === 'string' ? data.email.trim() : undefined,
            notes: typeof data.notas === 'string' ? data.notas.trim() : undefined,
            celular: typeof data.celular === 'string' ? data.celular.trim() : undefined,
            additionalPhones: Array.isArray(data.additionalPhones)
              ? Array.from(new Set(data.additionalPhones.map((p: unknown) => String(p || '').trim()).filter(Boolean)))
              : undefined,
            phoneHistory: Array.isArray(data.phoneHistory)
              ? data.phoneHistory.filter((item: any) => item && typeof item === 'object')
              : undefined,
            registeredAt: parseTimestampToDate(data.fecha_de_registro || data.createdAt),
            forceLogoutAt: parseTimestampToDate(data.forceLogoutAt),
          })
        }
      } catch {
        // Silencioso: usamos los datos ya disponibles en el chat
      } finally {
        if (!cancelled) setLoadingExtra(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isOpen, clientId])

  const formattedPhone = useMemo(() => formatEcuadorPhone(phone), [phone])
  const effectivePrimaryPhone = useMemo(
    () => formatEcuadorPhone(extraClientData?.celular || primaryPhone || phone),
    [extraClientData?.celular, primaryPhone, phone]
  )
  const effectiveAdditionalPhones = useMemo(() => {
    const rawList =
      extraClientData?.additionalPhones && extraClientData.additionalPhones.length > 0
        ? extraClientData.additionalPhones
        : additionalPhones
    const primaryNorm = formatEcuadorPhone(effectivePrimaryPhone)
    return Array.from(
      new Set(
        (rawList || [])
          .map((p) => formatEcuadorPhone(p))
          .filter((p) => Boolean(p) && p !== primaryNorm)
      )
    )
  }, [extraClientData?.additionalPhones, additionalPhones, effectivePrimaryPhone])
  const effectivePhoneHistory = useMemo(() => {
    const list =
      extraClientData?.phoneHistory && extraClientData.phoneHistory.length > 0
        ? extraClientData.phoneHistory
        : phoneHistory
    return [...(list || [])].sort((a, b) => {
      const ta = parseTimestampToDate(a?.changedAt)?.getTime() || 0
      const tb = parseTimestampToDate(b?.changedAt)?.getTime() || 0
      return tb - ta
    })
  }, [extraClientData?.phoneHistory, phoneHistory])
  const effectiveEmail = (extraClientData?.email || email || '').trim()
  const effectiveNotes = (extraClientData?.notes || notes || '').trim()
  const registeredDateLabel = formatShortDate(extraClientData?.registeredAt || null)

  const orderStats = useMemo(() => {
    const uniqueById = new Map<string, any>()
    for (const o of orders || []) {
      if (o?.id) uniqueById.set(String(o.id), o)
    }
    const sorted = Array.from(uniqueById.values())
      .map((o) => ({
        order: o,
        createdDate: parseTimestampToDate(o.createdAt),
      }))
      .sort((a, b) => (b.createdDate?.getTime() || 0) - (a.createdDate?.getTime() || 0))

    let validCount = 0
    let totalSpent = 0
    for (const entry of sorted) {
      const st = String(entry.order?.status || '').toLowerCase()
      if (st === 'cancelled' || st === 'borrador') continue
      validCount += 1
      const amt = Number(entry.order?.total ?? entry.order?.subtotal ?? 0)
      if (Number.isFinite(amt)) totalSpent += amt
    }

    return {
      validCount,
      totalSpent,
      recentOrders: sorted.slice(0, 6),
    }
  }, [orders])

  if (!isOpen) return null

  const handleCopyPhone = async () => {
    const value = formattedPhone || String(phone || '').trim()
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
      setCopiedPhone(true)
      setTimeout(() => setCopiedPhone(false), 1800)
    } catch {
      // Ignorar si el navegador bloquea clipboard
    }
  }

  const handleForceLogout = async () => {
    if (!clientId && !formattedPhone) return
    setForcingLogout(true)
    setLogoutFeedback(null)
    try {
      const res = await forceLogoutClient({
        clientId: clientId || undefined,
        phone: formattedPhone || phone || undefined,
      })
      setExtraClientData((prev) => ({
        ...(prev || {}),
        forceLogoutAt: res.forceLogoutAt,
      }))
      setConfirmingForceLogout(false)
      setLogoutFeedback({
        type: 'success',
        text: 'Sesión cerrada. El cliente deberá volver a ingresar su número en Fuddi.',
      })
    } catch (err: any) {
      setLogoutFeedback({
        type: 'error',
        text: err?.message || 'No se pudo cerrar la sesión de este cliente.',
      })
    } finally {
      setForcingLogout(false)
    }
  }

  return (
    <div className="absolute inset-0 z-50 bg-slate-50 flex flex-col overflow-hidden animate-in fade-in slide-in-from-right-3 duration-150">
      {/* Barra superior fija con chevron para volver al chat */}
      <div className="bg-white border-b border-slate-200 px-3 py-2.5 shrink-0">
        <div className="max-w-3xl mx-auto flex items-center gap-2">
          <button
            type="button"
            style={{ minHeight: 0 }}
            onClick={onClose}
            aria-label="Volver al chat"
            title="Volver al chat"
            className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors shrink-0 cursor-pointer"
          >
            <i className="bi bi-chevron-left text-base"></i>
          </button>
          <h3 className="text-sm sm:text-base font-black text-gray-900 tracking-tight leading-tight truncate">
            Información del cliente
          </h3>
        </div>
      </div>

      {/* Contenido desplazable */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-4 py-4 space-y-4">
          {/* Tarjeta de perfil */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
            <div className="flex items-center gap-3.5 min-w-0">
              {profilePictureUrl ? (
                <ChatAvatar
                  src={profilePictureUrl}
                  name={displayName}
                  channel={channel}
                  size="lg"
                />
              ) : (
                <div
                  className={`w-12 h-12 rounded-2xl shrink-0 flex items-center justify-center text-base font-black tracking-tight shadow-xs ${
                    isRegistered
                      ? 'bg-gradient-to-br from-emerald-500 to-teal-600 text-white'
                      : 'bg-gradient-to-br from-amber-400 to-orange-500 text-white'
                  }`}
                >
                  {getInitials(displayName)}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <h4 className="text-base sm:text-lg font-black text-gray-900 tracking-tight leading-tight truncate">
                  {displayName}
                </h4>
                <div className="flex items-center flex-wrap gap-1.5 mt-1">
                  <span
                    className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                      isRegistered
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : 'bg-amber-50 text-amber-700 border-amber-200'
                    }`}
                  >
                    <i className={`bi ${isRegistered ? 'bi-patch-check-fill' : 'bi-person-plus-fill'}`}></i>
                    {isRegistered ? 'Cliente registrado' : 'Cliente nuevo'}
                  </span>
                  {registeredDateLabel && (
                    <span className="text-[11px] font-medium text-gray-500">
                      Desde {registeredDateLabel}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Acciones rápidas */}
            <div className="flex items-center gap-2 mt-4">
              {formattedPhone && (
                <>
                  <button
                    type="button"
                    style={{ minHeight: 0 }}
                    onClick={() => void handleCopyPhone()}
                    className="flex-1 h-9 px-3 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <i className={`bi ${copiedPhone ? 'bi-check2 text-emerald-600' : 'bi-copy text-slate-500'}`}></i>
                    <span>{copiedPhone ? 'Copiado' : formattedPhone}</span>
                  </button>
                  <a
                    href={`tel:${formattedPhone}`}
                    className="h-9 px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <i className="bi bi-telephone-fill text-[11px]"></i>
                    <span>Llamar</span>
                  </a>
                </>
              )}
              {!isRegistered && onStartRegisterClient && (
                <button
                  type="button"
                  style={{ minHeight: 0 }}
                  onClick={() => {
                    onClose()
                    onStartRegisterClient()
                  }}
                  className="h-9 px-3.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <i className="bi bi-person-plus-fill"></i>
                  <span>Registrar</span>
                </button>
              )}
            </div>
            {onStartLinkExistingClient && (
              <div className="mt-2.5">
                <button
                  type="button"
                  style={{ minHeight: 0 }}
                  onClick={() => {
                    onClose()
                    onStartLinkExistingClient()
                  }}
                  className="w-full h-9 px-3.5 rounded-full border border-[#E8E1D3] bg-white hover:bg-[#F9F5E9] text-[#465945] text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <i className="bi bi-link-45deg text-sm"></i>
                  <span>{isRegistered ? 'Vincular / fusionar con otro cliente' : '¿Ya es cliente? Vincular número'}</span>
                </button>
              </div>
            )}
            {/* Cerrar sesión remota en la web (clientes registrados) */}
            {(isRegistered || clientId) && (
              <div className="mt-3 pt-3 border-t border-slate-100 space-y-2">
                {!confirmingForceLogout ? (
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11px] font-bold text-gray-700">Sesión en Fuddi Web</p>
                      {extraClientData?.forceLogoutAt && (
                        <p className="text-[10px] font-medium text-gray-400">
                          Último cierre: {formatShortDate(extraClientData.forceLogoutAt)}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      style={{ minHeight: 0 }}
                      disabled={forcingLogout}
                      onClick={() => {
                        setLogoutFeedback(null)
                        setConfirmingForceLogout(true)
                      }}
                      className="h-8 px-3 rounded-full bg-rose-50 hover:bg-[#C11640] text-[#C11640] hover:text-white border border-rose-200 hover:border-[#C11640] text-[11px] font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      <i className="bi bi-box-arrow-right"></i>
                      <span>Cerrar sesión</span>
                    </button>
                  </div>
                ) : (
                  <div className="rounded-xl bg-rose-50/70 border border-rose-200 p-2.5 space-y-2">
                    <p className="text-[11px] font-semibold text-rose-900 leading-relaxed">
                      ¿Cerrar la sesión web de <span className="font-bold">{displayName}</span>? Tendrá que escribir su número nuevamente en Checkout.
                    </p>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        style={{ minHeight: 0 }}
                        disabled={forcingLogout}
                        onClick={() => setConfirmingForceLogout(false)}
                        className="h-7 px-3 rounded-full text-[11px] font-bold text-slate-600 hover:bg-white transition-colors cursor-pointer"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        style={{ minHeight: 0 }}
                        disabled={forcingLogout}
                        onClick={() => void handleForceLogout()}
                        className="h-7 px-3 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-[11px] font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
                      >
                        {forcingLogout ? 'Cerrando...' : 'Sí, cerrar sesión'}
                      </button>
                    </div>
                  </div>
                )}

                {logoutFeedback && (
                  <p
                    className={`text-[11px] font-semibold ${
                      logoutFeedback.type === 'success' ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    <i className={`bi ${logoutFeedback.type === 'success' ? 'bi-check-circle-fill' : 'bi-exclamation-triangle-fill'} me-1`}></i>
                    {logoutFeedback.text}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Métricas rápidas */}
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-white border border-slate-200/80 px-3 py-2.5 text-center">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Pedidos</p>
              <p className="text-base font-black text-gray-900 tracking-tight mt-0.5">
                {orderStats.validCount}
              </p>
            </div>
            <div className="rounded-xl bg-white border border-slate-200/80 px-3 py-2.5 text-center">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total</p>
              <p className="text-base font-black text-gray-900 tracking-tight mt-0.5">
                ${orderStats.totalSpent.toFixed(2)}
              </p>
            </div>
            <div className="rounded-xl bg-white border border-slate-200/80 px-3 py-2.5 text-center">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Ubicaciones</p>
              <p className="text-base font-black text-gray-900 tracking-tight mt-0.5">
                {locations.length}
              </p>
            </div>
          </div>

          {/* Etiquetas del chat */}
          {labels.length > 0 && (
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                Etiquetas
              </p>
              <div className="flex flex-wrap gap-1.5">
                {labels.map((lbl) => (
                  <span
                    key={lbl}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-white text-slate-700 border border-slate-200"
                  >
                    <i className="bi bi-tag-fill text-[9px] text-slate-400"></i>
                    {lbl}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Números vinculados (principal + adicionales) */}
          {effectiveAdditionalPhones.length > 0 && (
            <div className="rounded-2xl border border-[#E8E1D3] bg-white p-3.5 space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#6E655D]">
                Números vinculados
              </p>
              <div className="space-y-1.5">
                {[
                  ...(effectivePrimaryPhone ? [{ phone: effectivePrimaryPhone, isPrimary: true }] : []),
                  ...effectiveAdditionalPhones.map((p) => ({ phone: p, isPrimary: false })),
                ].map((item) => (
                  <div
                    key={`${item.isPrimary ? 'p' : 'a'}-${item.phone}`}
                    className="flex items-center justify-between gap-2 py-1"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <i className="bi bi-telephone text-[#6E655D] text-xs shrink-0"></i>
                      <span className="text-xs font-bold text-[#1F1A17] tabular-nums">{item.phone}</span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          item.isPrimary
                            ? 'bg-[#465945] text-white'
                            : 'bg-[#F2ECE0] text-[#6E655D]'
                        }`}
                      >
                        {item.isPrimary ? 'Principal' : 'Adicional'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        style={{ minHeight: 0, minWidth: 0 }}
                        onClick={() => {
                          navigator.clipboard?.writeText(item.phone).then(() => {
                            setCopiedAltPhone(item.phone)
                            setTimeout(() => setCopiedAltPhone(null), 1500)
                          }).catch(() => {})
                        }}
                        className="w-7 h-7 p-0 rounded-lg border border-[#E8E1D3] hover:bg-[#F9F5E9] text-[#6E655D] inline-flex items-center justify-center cursor-pointer"
                        title="Copiar número"
                      >
                        <i className={`bi ${copiedAltPhone === item.phone ? 'bi-check2 text-[#465945]' : 'bi-copy'} text-[11px]`}></i>
                      </button>
                      <a
                        href={`tel:${item.phone}`}
                        className="w-7 h-7 rounded-lg bg-[#465945] hover:bg-[#374736] text-white inline-flex items-center justify-center"
                        title="Llamar"
                      >
                        <i className="bi bi-telephone-fill text-[10px]"></i>
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Historial de números */}
          {effectivePhoneHistory.length > 0 && (
            <div className="rounded-2xl border border-[#E8E1D3] bg-white p-3.5 space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#6E655D]">
                Historial de números
              </p>
              <div className="divide-y divide-[#E8E1D3]">
                {effectivePhoneHistory.slice(0, 10).map((entry, idx) => {
                  const actionLabel =
                    entry.action === 'set_primary'
                      ? 'Establecido como principal'
                      : entry.action === 'merge_client'
                        ? 'Registro fusionado'
                        : 'Número adicional agregado'
                  const dateLabel = formatShortDate(parseTimestampToDate(entry.changedAt))
                  return (
                    <div key={`${entry.changedAt || idx}-${entry.phone}`} className="py-2 first:pt-0 last:pb-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[#1F1A17] tabular-nums">
                          {formatEcuadorPhone(entry.phone)}
                        </span>
                        {dateLabel && (
                          <span className="text-[10px] font-medium text-[#6E655D]">{dateLabel}</span>
                        )}
                      </div>
                      <p className="text-[11px] font-medium text-[#6E655D] mt-0.5 leading-snug">
                        {actionLabel}
                        {entry.businessName ? ` · ${entry.businessName}` : ''}
                      </p>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Datos adicionales (email / notas) */}
          {(effectiveEmail || effectiveNotes || loadingExtra) && (
            <div className="rounded-xl border border-slate-200/80 bg-white p-3 space-y-2">
              {effectiveEmail && (
                <div className="flex items-center gap-2 text-xs">
                  <i className="bi bi-envelope text-slate-400 shrink-0"></i>
                  <span className="font-medium text-gray-700 truncate">{effectiveEmail}</span>
                </div>
              )}
              {effectiveNotes && (
                <div className="flex items-start gap-2 text-xs">
                  <i className="bi bi-sticky text-amber-500 shrink-0 mt-0.5"></i>
                  <p className="font-medium text-gray-600 leading-relaxed whitespace-pre-wrap break-words">
                    {effectiveNotes}
                  </p>
                </div>
              )}
              {loadingExtra && !effectiveEmail && !effectiveNotes && (
                <p className="text-xs font-medium text-gray-400">Cargando perfil completo...</p>
              )}
            </div>
          )}

          {/* Ubicaciones guardadas */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Ubicaciones guardadas
              </p>
              <span className="text-[11px] font-semibold text-slate-400">{locations.length}</span>
            </div>
            {locations.length === 0 ? (
              <p className="text-xs font-medium text-gray-400 bg-white border border-dashed border-slate-200 rounded-xl px-3 py-2.5">
                Este cliente aún no tiene ubicaciones guardadas.
              </p>
            ) : (
              <div className="space-y-2">
                {locations.slice(0, 6).map((loc) => {
                  const hasCoords = Boolean(loc.latlong && loc.latlong.includes(','))
                  const mapUrl = hasCoords
                    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(loc.latlong)}`
                    : null
                  return (
                    <div
                      key={loc.id}
                      className="rounded-xl border border-slate-200/80 bg-white px-3 py-2.5 flex items-start justify-between gap-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <i className="bi bi-geo-alt-fill text-rose-500 text-xs shrink-0"></i>
                          <span className="text-xs font-bold text-gray-900 truncate">
                            {loc.sector || 'Ubicación'}
                          </span>
                          {loc.isFavorite && (
                            <span className="text-[10px] font-bold px-1.5 py-0.2 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                              Favorita
                            </span>
                          )}
                        </div>
                        {loc.referencia && (
                          <p className="text-xs font-medium text-gray-500 leading-relaxed mt-0.5 break-words">
                            {loc.referencia}
                          </p>
                        )}
                      </div>
                      {mapUrl && (
                        <a
                          href={mapUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Abrir en Google Maps"
                          className="shrink-0 w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 inline-flex items-center justify-center transition-colors"
                        >
                          <i className="bi bi-map text-xs"></i>
                        </a>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* Historial reciente de pedidos */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Últimos pedidos en esta tienda
              </p>
              <span className="text-[11px] font-semibold text-slate-400">
                {orderStats.recentOrders.length}
              </span>
            </div>
            {orderStats.recentOrders.length === 0 ? (
              <p className="text-xs font-medium text-gray-400 bg-white border border-dashed border-slate-200 rounded-xl px-3 py-2.5">
                Sin pedidos registrados todavía en esta tienda.
              </p>
            ) : (
              <div className="space-y-2">
                {orderStats.recentOrders.map(({ order, createdDate }) => {
                  const statusKey = String(order?.status || 'pending').toLowerCase()
                  const statusMeta = ORDER_STATUS_META[statusKey] || {
                    label: statusKey,
                    badgeClass: 'bg-slate-100 text-slate-600 border-slate-200',
                  }
                  const total = Number(order?.total ?? order?.subtotal ?? 0)
                  const itemsArr: any[] = Array.isArray(order?.items) ? order.items : []
                  const itemsSummary = itemsArr
                    .slice(0, 3)
                    .map((it) => `${Number(it?.quantity || 1)}x ${String(it?.name || it?.productName || 'Producto').trim()}`)
                    .join(', ')
                  const clickable = Boolean(onInspectOrder)

                  return (
                    <button
                      key={order.id}
                      type="button"
                      disabled={!clickable}
                      onClick={() => {
                        if (!onInspectOrder) return
                        onClose()
                        onInspectOrder(order)
                      }}
                      className={`w-full text-left rounded-xl border border-slate-200/80 bg-white px-3 py-2.5 transition-colors ${
                        clickable ? 'hover:bg-slate-50 hover:border-slate-300 cursor-pointer' : 'cursor-default'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${statusMeta.badgeClass}`}
                          >
                            {statusMeta.label}
                          </span>
                          {createdDate && (
                            <span className="text-[11px] font-medium text-gray-400 truncate">
                              {formatShortDate(createdDate)}
                            </span>
                          )}
                        </div>
                        <span className="text-xs font-black text-gray-900 shrink-0">
                          ${Number.isFinite(total) ? total.toFixed(2) : '0.00'}
                        </span>
                      </div>
                      {itemsSummary && (
                        <p className="text-xs font-medium text-gray-500 leading-relaxed mt-1 truncate">
                          {itemsSummary}
                          {itemsArr.length > 3 ? ` +${itemsArr.length - 3} más` : ''}
                        </p>
                      )}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

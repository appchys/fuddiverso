'use client'

import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { Business, SpecialDaySchedule } from '@/types'
import {
    isStoreOpen,
    getStoreStatusDescription,
    normalizeTime,
    getTodayDateString,
    pruneExpiredSpecialDays,
} from '@/lib/store-utils'

interface DayScheduleValue {
    open: string
    close: string
    isOpen: boolean
}

type ScheduleMap = Record<string, DayScheduleValue>

const WEEK_DAYS: { key: string; label: string; aliases: string[] }[] = [
    { key: 'monday', label: 'Lunes', aliases: ['monday', 'lunes'] },
    { key: 'tuesday', label: 'Martes', aliases: ['tuesday', 'martes'] },
    { key: 'wednesday', label: 'Miércoles', aliases: ['wednesday', 'miércoles', 'miercoles'] },
    { key: 'thursday', label: 'Jueves', aliases: ['thursday', 'jueves'] },
    { key: 'friday', label: 'Viernes', aliases: ['friday', 'viernes'] },
    { key: 'saturday', label: 'Sábado', aliases: ['saturday', 'sábado', 'sabado'] },
    { key: 'sunday', label: 'Domingo', aliases: ['sunday', 'domingo'] },
]

function buildInitialSchedule(rawSchedule?: Business['schedule']): ScheduleMap {
    const result: ScheduleMap = {}
    const entries = rawSchedule ? Object.entries(rawSchedule) : []

    for (const day of WEEK_DAYS) {
        const matched = entries.find(([k]) => day.aliases.includes(k.toLowerCase()))
        const val = matched?.[1]
        result[day.key] = {
            isOpen: val?.isOpen ?? true,
            open: val?.open ? normalizeTime(val.open) : '09:00',
            close: val?.close ? normalizeTime(val.close) : '18:00',
        }
    }
    return result
}

function toSafeExpiryDate(expiry: unknown): Date | null {
    if (!expiry) return null
    if (expiry instanceof Date) return isNaN(expiry.getTime()) ? null : expiry
    if (typeof expiry === 'object' && expiry !== null) {
        const obj = expiry as { seconds?: number; _seconds?: number; toDate?: () => Date }
        if (typeof obj.toDate === 'function') {
            const d = obj.toDate()
            return isNaN(d.getTime()) ? null : d
        }
        const secs = obj.seconds ?? obj._seconds
        if (typeof secs === 'number') return new Date(secs * 1000)
    }
    const parsed = new Date(expiry as string | number)
    return isNaN(parsed.getTime()) ? null : parsed
}

function formatSpecialDateLabel(dateStr: string, todayKey: string): string {
    const d = new Date(`${dateStr}T12:00:00-05:00`)
    if (Number.isNaN(d.getTime())) return dateStr
    const formatted = d.toLocaleDateString('es-EC', {
        timeZone: 'America/Guayaquil',
        weekday: 'short',
        day: 'numeric',
        month: 'short',
    })
    return dateStr === todayKey ? `${formatted} · Hoy` : formatted
}

interface StoreStatusAndScheduleModalProps {
    isOpen: boolean
    onClose: () => void
    business: Business
    updatingStoreStatus: boolean
    savingSchedule?: boolean
    onSetStoreStatus: (mode: 'open' | 'closed' | null, reason?: string | null) => Promise<void> | void
    onSaveSchedule: (schedule: ScheduleMap) => Promise<void> | void
    onSaveSpecialDays?: (specialDays: Record<string, SpecialDaySchedule>) => Promise<void> | void
    updatingDeliveryTime?: boolean
    onUpdateDeliveryTime?: (minutes: number) => Promise<void> | void
}

export default function StoreStatusAndScheduleModal({
    isOpen,
    onClose,
    business,
    updatingStoreStatus,
    savingSchedule = false,
    onSetStoreStatus,
    onSaveSchedule,
    onSaveSpecialDays,
    updatingDeliveryTime = false,
    onUpdateDeliveryTime,
}: StoreStatusAndScheduleModalProps) {
    const [scheduleDraft, setScheduleDraft] = useState<ScheduleMap>(() =>
        buildInitialSchedule(business.schedule)
    )
    const [savedFeedback, setSavedFeedback] = useState(false)
    const [errorMessage, setErrorMessage] = useState<string | null>(null)
    const [showManualCloseForm, setShowManualCloseForm] = useState(false)
    const [closeReasonDraft, setCloseReasonDraft] = useState('')
    const [reasonSavedFeedback, setReasonSavedFeedback] = useState(false)

    // Estado para sección de Días Especiales / Feriados por fecha YYYY-MM-DD
    const todayKey = useMemo(() => getTodayDateString(new Date()), [isOpen])
    const [showSpecialDayForm, setShowSpecialDayForm] = useState(false)
    const [specialDateDraft, setSpecialDateDraft] = useState(() => getTodayDateString(new Date()))
    const [specialIsOpenDraft, setSpecialIsOpenDraft] = useState(false)
    const [specialOpenTimeDraft, setSpecialOpenTimeDraft] = useState('09:00')
    const [specialCloseTimeDraft, setSpecialCloseTimeDraft] = useState('18:00')
    const [specialReasonDraft, setSpecialReasonDraft] = useState('')
    const [savingSpecialDay, setSavingSpecialDay] = useState(false)

    const activeSpecialDays = useMemo(
        () => pruneExpiredSpecialDays(business.specialDays, todayKey),
        [business.specialDays, todayKey]
    )
    const sortedSpecialDayEntries = useMemo(
        () => Object.entries(activeSpecialDays).sort(([a], [b]) => a.localeCompare(b)),
        [activeSpecialDays]
    )

    const initialSchedule = useMemo(
        () => buildInitialSchedule(business.schedule),
        [business.schedule]
    )
    const initialScheduleSnapshot = useMemo(
        () => JSON.stringify(initialSchedule),
        [initialSchedule]
    )

    const wasOpenRef = useRef(false)
    const lastBusinessIdRef = useRef(business.id)
    const lastSyncedScheduleSnapshotRef = useRef(initialScheduleSnapshot)
    const lastSyncedReasonRef = useRef(business.manualCloseReason || '')
    const isMountedRef = useRef(true)

    useEffect(() => {
        isMountedRef.current = true
        return () => {
            isMountedRef.current = false
        }
    }, [])

    useEffect(() => {
        const justOpened = isOpen && !wasOpenRef.current
        const businessChanged = business.id !== lastBusinessIdRef.current
        wasOpenRef.current = isOpen
        lastBusinessIdRef.current = business.id

        if (!isOpen) return

        if (justOpened || businessChanged) {
            setScheduleDraft(initialSchedule)
            lastSyncedScheduleSnapshotRef.current = initialScheduleSnapshot
            setSavedFeedback(false)
            setErrorMessage(null)
            setShowManualCloseForm(false)
            const reason = business.manualCloseReason || ''
            setCloseReasonDraft(reason)
            lastSyncedReasonRef.current = reason
            setReasonSavedFeedback(false)
            return
        }

        // Si el horario se actualizó externamente (o tras un guardado optimista) y no hay cambios locales sin guardar,
        // sincronizar el borrador sin borrar el feedback de guardado.
        if (initialScheduleSnapshot !== lastSyncedScheduleSnapshotRef.current) {
            setScheduleDraft((currentDraft) => {
                const currentDraftSnapshot = JSON.stringify(currentDraft)
                const hadNoUnsavedEdits = currentDraftSnapshot === lastSyncedScheduleSnapshotRef.current
                const matchesNewSchedule = currentDraftSnapshot === initialScheduleSnapshot
                return hadNoUnsavedEdits || matchesNewSchedule ? initialSchedule : currentDraft
            })
            lastSyncedScheduleSnapshotRef.current = initialScheduleSnapshot
        }

        const nextReason = business.manualCloseReason || ''
        if (nextReason !== lastSyncedReasonRef.current) {
            setCloseReasonDraft((currentReason) =>
                currentReason === lastSyncedReasonRef.current || currentReason.trim() === nextReason.trim()
                    ? nextReason
                    : currentReason
            )
            lastSyncedReasonRef.current = nextReason
        }
    }, [isOpen, business.id, initialSchedule, initialScheduleSnapshot, business.manualCloseReason])

    const hasScheduleChanges = useMemo(
        () => JSON.stringify(scheduleDraft) !== initialScheduleSnapshot,
        [scheduleDraft, initialScheduleSnapshot]
    )

    if (!isOpen) return null

    const expiryDate = toSafeExpiryDate(business.manualStatusExpiry)
    const isManualActive = Boolean(
        business.manualStoreStatus && (!expiryDate || new Date() < expiryDate)
    )
    const isManualClosed = isManualActive && business.manualStoreStatus === 'closed'
    const isManualOpen = isManualActive && business.manualStoreStatus === 'open'
    const storeCurrentlyOpen = isStoreOpen(business)
    const statusDescription = getStoreStatusDescription(business)
    const savedReason = (business.manualCloseReason || '').trim()
    const hasReasonChanged = closeReasonDraft.trim() !== savedReason
    const configuredDeliveryTime = business.defaultDeliveryTime ?? business.deliveryTime ?? 30
    const currentDeliveryTime = business.deliveryTime ?? configuredDeliveryTime
    const isDeliveryTimeExtended = currentDeliveryTime > configuredDeliveryTime

    const statusIcon = isManualActive
        ? business.manualStoreStatus === 'open'
            ? 'bi-unlock-fill'
            : 'bi-lock-fill'
        : storeCurrentlyOpen
            ? 'bi-clock-fill'
            : 'bi-clock'

    const isEndOfDayExpiry =
        Boolean(expiryDate) &&
        expiryDate!.getHours() === 23 &&
        expiryDate!.getMinutes() === 59

    const expiryText =
        isManualActive && expiryDate
            ? isEndOfDayExpiry
                ? isManualClosed
                    ? 'Cerrada por el resto de hoy · vuelve al horario automático mañana'
                    : 'Abierta por el resto de hoy · vuelve al horario automático mañana'
                : `Vuelve al horario automático a las ${expiryDate.toLocaleTimeString('es-EC', {
                      hour: '2-digit',
                      minute: '2-digit',
                      hour12: false,
                  })}`
            : !isManualActive
                ? 'Siguiendo el horario configurado abajo'
                : 'Control manual activo'

    const handleSelectAuto = () => {
        setShowManualCloseForm(false)
        setReasonSavedFeedback(false)
        if (!isManualActive) return
        void Promise.resolve(onSetStoreStatus(null, null)).catch(() => {})
    }

    const handleSelectManualOpen = () => {
        setShowManualCloseForm(false)
        setReasonSavedFeedback(false)
        if (isManualOpen) return
        void Promise.resolve(onSetStoreStatus('open', null)).catch(() => {})
    }

    const handleSelectManualClose = () => {
        setReasonSavedFeedback(false)
        if (isManualClosed) return
        setCloseReasonDraft('')
        setShowManualCloseForm(true)
    }

    const handleConfirmManualClose = () => {
        const clean = closeReasonDraft.trim() || null
        setShowManualCloseForm(false)
        void Promise.resolve(onSetStoreStatus('closed', clean)).catch(() => {})
    }

    const handleUpdateCloseReason = () => {
        const clean = closeReasonDraft.trim() || null
        void Promise.resolve(onSetStoreStatus('closed', clean))
            .then(() => {
                if (isMountedRef.current) setReasonSavedFeedback(true)
            })
            .catch(() => {})
    }

    const handleToggleDay = (dayKey: string) => {
        setSavedFeedback(false)
        setErrorMessage(null)
        setScheduleDraft((prev) => ({
            ...prev,
            [dayKey]: {
                ...(prev[dayKey] || { open: '09:00', close: '18:00', isOpen: true }),
                isOpen: !(prev[dayKey]?.isOpen ?? true),
            },
        }))
    }

    const handleTimeChange = (dayKey: string, field: 'open' | 'close', value: string) => {
        setSavedFeedback(false)
        setErrorMessage(null)
        setScheduleDraft((prev) => ({
            ...prev,
            [dayKey]: {
                ...(prev[dayKey] || { open: '09:00', close: '18:00', isOpen: true }),
                [field]: value,
            },
        }))
    }

    const handleAddSpecialDay = () => {
        if (!onSaveSpecialDays || !specialDateDraft || specialDateDraft < todayKey) return
        const next: Record<string, SpecialDaySchedule> = { ...activeSpecialDays }
        const cleanReason = specialReasonDraft.trim().slice(0, 240)
        if (!specialIsOpenDraft) {
            next[specialDateDraft] = {
                isOpen: false,
                ...(cleanReason ? { reason: cleanReason } : {}),
            }
        } else {
            next[specialDateDraft] = {
                isOpen: true,
                open: normalizeTime(specialOpenTimeDraft || '09:00'),
                close: normalizeTime(specialCloseTimeDraft || '18:00'),
                ...(cleanReason ? { reason: cleanReason } : {}),
            }
        }
        setSavingSpecialDay(true)
        setShowSpecialDayForm(false)
        setSpecialReasonDraft('')
        void Promise.resolve(onSaveSpecialDays(next))
            .catch(() => {})
            .finally(() => {
                if (isMountedRef.current) setSavingSpecialDay(false)
            })
    }

    const handleRemoveSpecialDay = (dateKey: string) => {
        if (!onSaveSpecialDays) return
        const next: Record<string, SpecialDaySchedule> = { ...activeSpecialDays }
        delete next[dateKey]
        setSavingSpecialDay(true)
        void Promise.resolve(onSaveSpecialDays(next))
            .catch(() => {})
            .finally(() => {
                if (isMountedRef.current) setSavingSpecialDay(false)
            })
    }

    const handleSave = () => {
        if (!hasScheduleChanges) return
        setErrorMessage(null)
        setSavedFeedback(false)
        const scheduleToSave = scheduleDraft
        // Guardado en segundo plano: onSaveSchedule aplica el cambio optimistamente al instante
        // y persiste en Firestore sin bloquear la interfaz ni el cierre del modal.
        void Promise.resolve(onSaveSchedule(scheduleToSave))
            .then(() => {
                if (isMountedRef.current) {
                    setSavedFeedback(true)
                }
            })
            .catch((err) => {
                if (isMountedRef.current) {
                    setErrorMessage((err as Error)?.message || 'No se pudo guardar el horario.')
                }
            })
    }

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-3 sm:p-4"
            onClick={onClose}
            role="dialog"
            aria-modal="true"
            aria-labelledby="store-status-modal-title"
        >
            <div
                className="w-full max-w-lg max-h-[90vh] flex flex-col bg-white rounded-3xl border border-[#E8E1D3] shadow-[0_20px_60px_rgba(31,26,23,0.18)] overflow-hidden"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex items-center justify-between px-5 sm:px-6 pt-5 pb-4 border-b border-[#E8E1D3]">
                    <div>
                        <h2
                            id="store-status-modal-title"
                            className="text-lg font-black tracking-tight text-[#1F1A17]"
                        >
                            Estado y horario de tienda
                        </h2>
                        <p className="text-xs font-medium text-[#6E655D] mt-0.5">
                            Cambia el estado al instante o ajusta tus horas de atención
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="w-9 h-9 rounded-full flex items-center justify-center text-[#6E655D] hover:bg-[#F2ECE0] hover:text-[#1F1A17] transition-colors"
                        aria-label="Cerrar modal"
                    >
                        <i className="bi bi-x-lg text-sm"></i>
                    </button>
                </div>

                {/* Content */}
                <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5 space-y-6">
                    {/* Sección 1: Estado de tienda y motivo de cierre manual */}
                    <div>
                        <div className="flex items-center justify-between mb-2.5">
                            <span className="text-xs font-extrabold uppercase tracking-wider text-[#6E655D]">
                                Estado actual
                            </span>
                        </div>

                        <div
                            className={`w-full flex items-center gap-3.5 p-4 rounded-2xl border ${
                                storeCurrentlyOpen
                                    ? 'bg-emerald-50/70 border-emerald-200'
                                    : 'bg-rose-50/70 border-rose-200'
                            }`}
                        >
                            <div
                                className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${
                                    storeCurrentlyOpen
                                        ? 'bg-emerald-600 text-white'
                                        : 'bg-rose-600 text-white'
                                }`}
                            >
                                {updatingStoreStatus ? (
                                    <span className="w-5 h-5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                                ) : (
                                    <i className={`bi ${statusIcon} text-xl`}></i>
                                )}
                            </div>
                            <div className="min-w-0 flex-1">
                                <span
                                    className={`text-base font-black tracking-tight block ${
                                        storeCurrentlyOpen ? 'text-emerald-900' : 'text-rose-900'
                                    }`}
                                >
                                    {statusDescription}
                                </span>
                                <p className="text-xs font-medium text-[#6E655D] mt-0.5">
                                    {expiryText}
                                </p>
                                {isManualClosed && savedReason && (
                                    <p className="text-xs font-semibold text-rose-800 mt-1 break-words">
                                        Motivo: {savedReason}
                                    </p>
                                )}
                            </div>
                        </div>

                        {/* Selector directo de modo */}
                        <div className="grid grid-cols-3 gap-2 mt-3">
                            <button
                                type="button"
                                onClick={handleSelectAuto}
                                disabled={updatingStoreStatus}
                                className={`flex flex-col items-center justify-center gap-1 py-2.5 px-2 rounded-2xl border text-xs font-bold transition-all disabled:opacity-60 ${
                                    !isManualActive && !showManualCloseForm
                                        ? 'bg-[#465945] text-white border-[#465945] shadow-sm'
                                        : 'bg-white text-[#1F1A17] border-[#E8E1D3] hover:bg-[#F9F5E9]'
                                }`}
                            >
                                <i className="bi bi-clock text-sm"></i>
                                <span>Automático</span>
                            </button>

                            <button
                                type="button"
                                onClick={handleSelectManualClose}
                                disabled={updatingStoreStatus}
                                className={`flex flex-col items-center justify-center gap-1 py-2.5 px-2 rounded-2xl border text-xs font-bold transition-all disabled:opacity-60 ${
                                    isManualClosed || showManualCloseForm
                                        ? 'bg-[#C11640] text-white border-[#C11640] shadow-sm'
                                        : 'bg-white text-[#1F1A17] border-[#E8E1D3] hover:bg-[#F9F5E9]'
                                }`}
                            >
                                <i className="bi bi-lock-fill text-sm"></i>
                                <span>Cerrar manual</span>
                            </button>

                            <button
                                type="button"
                                onClick={handleSelectManualOpen}
                                disabled={updatingStoreStatus}
                                className={`flex flex-col items-center justify-center gap-1 py-2.5 px-2 rounded-2xl border text-xs font-bold transition-all disabled:opacity-60 ${
                                    isManualOpen && !showManualCloseForm
                                        ? 'bg-[#465945] text-white border-[#465945] shadow-sm'
                                        : 'bg-white text-[#1F1A17] border-[#E8E1D3] hover:bg-[#F9F5E9]'
                                }`}
                            >
                                <i className="bi bi-unlock-fill text-sm"></i>
                                <span>Abrir manual</span>
                            </button>
                        </div>

                        {/* Campo opcional de motivo al elegir cierre manual o mientras está cerrado manualmente */}
                        {(showManualCloseForm || isManualClosed) && (
                            <div className="mt-4 space-y-2.5">
                                <div className="flex items-baseline justify-between gap-2">
                                    <label
                                        htmlFor="manual-close-reason-input"
                                        className="text-xs font-bold text-[#1F1A17]"
                                    >
                                        Motivo del cierre{' '}
                                        <span className="font-medium text-[#6E655D]">(opcional)</span>
                                    </label>
                                    {reasonSavedFeedback && !hasReasonChanged && isManualClosed && (
                                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#465945]">
                                            <i className="bi bi-check-circle-fill"></i>
                                            Motivo guardado
                                        </span>
                                    )}
                                </div>
                                <input
                                    id="manual-close-reason-input"
                                    type="text"
                                    maxLength={240}
                                    value={closeReasonDraft}
                                    onChange={(e) => {
                                        setCloseReasonDraft(e.target.value)
                                        setReasonSavedFeedback(false)
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' && !updatingStoreStatus) {
                                            e.preventDefault()
                                            if (showManualCloseForm) {
                                                handleConfirmManualClose()
                                            } else if (isManualClosed && hasReasonChanged) {
                                                handleUpdateCloseReason()
                                            }
                                        }
                                    }}
                                    placeholder="Ej: Se agotó el producto, lluvia fuerte, mantenimiento..."
                                    className="w-full px-3.5 py-2.5 rounded-2xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm font-medium text-[#1F1A17] placeholder:text-[#6E655D]/70 focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                                />
                                <p className="text-[11px] font-medium text-[#6E655D]">
                                    Si lo escribes, Iris podrá explicar a tus clientes por qué la tienda está cerrada.
                                </p>

                                {showManualCloseForm ? (
                                    <div className="flex items-center justify-end gap-2 pt-1">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setShowManualCloseForm(false)
                                                setCloseReasonDraft(business.manualCloseReason || '')
                                            }}
                                            disabled={updatingStoreStatus}
                                            className="px-4 py-2 rounded-full text-xs font-bold text-[#6E655D] hover:bg-[#F2ECE0] transition-colors"
                                        >
                                            Cancelar
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleConfirmManualClose}
                                            disabled={updatingStoreStatus}
                                            className="px-4 py-2 rounded-full text-xs font-bold text-white bg-[#C11640] hover:bg-[#A31135] disabled:opacity-50 transition-colors shadow-[0_6px_16px_rgba(193,22,64,0.22)] inline-flex items-center gap-1.5"
                                        >
                                            {updatingStoreStatus && (
                                                <span className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                                            )}
                                            Confirmar cierre
                                        </button>
                                    </div>
                                ) : (
                                    hasReasonChanged && (
                                        <div className="flex items-center justify-end pt-1">
                                            <button
                                                type="button"
                                                onClick={handleUpdateCloseReason}
                                                disabled={updatingStoreStatus}
                                                className="px-4 py-2 rounded-full text-xs font-bold text-white bg-[#C11640] hover:bg-[#A31135] disabled:opacity-50 transition-colors shadow-[0_6px_16px_rgba(193,22,64,0.22)] inline-flex items-center gap-1.5"
                                            >
                                                {updatingStoreStatus && (
                                                    <span className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                                                )}
                                                Guardar motivo
                                            </button>
                                        </div>
                                    )
                                )}
                            </div>
                        )}
                    </div>

                    <hr className="border-[#E8E1D3]" />

                    {/* Sección 2: Tiempo de preparación */}
                    {onUpdateDeliveryTime && (
                        <>
                            <div>
                                <div className="flex items-center justify-between gap-2 mb-3">
                                    <div>
                                        <span className="text-xs font-extrabold uppercase tracking-wider text-[#6E655D] block">
                                            Tiempo de preparación
                                        </span>
                                        <p className="text-xs font-medium text-[#6E655D] mt-0.5">
                                            Actual:{' '}
                                            <span className="font-extrabold text-[#1F1A17] tabular-nums">
                                                {currentDeliveryTime} min
                                            </span>
                                            {isDeliveryTimeExtended && (
                                                <span className="ml-1.5 inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#D57713]/15 text-[#A85A0A]">
                                                    Extendido · base {configuredDeliveryTime} min
                                                </span>
                                            )}
                                        </p>
                                    </div>
                                    <div
                                        className={`px-3 py-1.5 rounded-full text-xs font-black tabular-nums border ${
                                            isDeliveryTimeExtended
                                                ? 'bg-[#D57713]/12 text-[#A85A0A] border-[#D57713]/30'
                                                : 'bg-[#F9F5E9] text-[#1F1A17] border-[#E8E1D3]'
                                        }`}
                                    >
                                        {updatingDeliveryTime ? '...' : `${currentDeliveryTime} min`}
                                    </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                    {[5, 10, 30].map((mins) => (
                                        <button
                                            key={mins}
                                            type="button"
                                            onClick={() => onUpdateDeliveryTime(mins)}
                                            disabled={updatingDeliveryTime}
                                            className="px-3.5 py-2 rounded-full bg-white border border-[#E8E1D3] text-xs font-bold text-[#1F1A17] hover:bg-[#F9F5E9] hover:border-[#D57713]/50 hover:text-[#A85A0A] disabled:opacity-50 transition-colors inline-flex items-center gap-1.5"
                                        >
                                            <span>+{mins} min</span>
                                            <span className="text-[11px] font-medium text-[#6E655D] tabular-nums">
                                                ({currentDeliveryTime + mins}m)
                                            </span>
                                        </button>
                                    ))}
                                    {isDeliveryTimeExtended && (
                                        <button
                                            type="button"
                                            onClick={() => onUpdateDeliveryTime(0)}
                                            disabled={updatingDeliveryTime}
                                            className="px-3.5 py-2 rounded-full bg-[#F2ECE0] text-xs font-bold text-[#6E655D] hover:text-[#1F1A17] hover:bg-[#E8E1D3]/70 disabled:opacity-50 transition-colors"
                                        >
                                            Restablecer a {configuredDeliveryTime} min
                                        </button>
                                    )}
                                </div>
                            </div>

                            <hr className="border-[#E8E1D3]" />
                        </>
                    )}

                    {/* Sección 3: Horario de atención */}
                    <div>
                        <div className="flex items-center justify-between mb-3">
                            <span className="text-xs font-extrabold uppercase tracking-wider text-[#6E655D]">
                                Horario semanal
                            </span>
                            {savingSchedule && !hasScheduleChanges ? (
                                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#6E655D]">
                                    <span className="w-3 h-3 border-2 border-[#6E655D]/30 border-t-[#6E655D] rounded-full animate-spin" />
                                    Guardando...
                                </span>
                            ) : savedFeedback && !hasScheduleChanges ? (
                                <span className="inline-flex items-center gap-1 text-xs font-bold text-[#465945]">
                                    <i className="bi bi-check-circle-fill"></i>
                                    Horario guardado
                                </span>
                            ) : null}
                        </div>

                        <div className="divide-y divide-[#E8E1D3]/70">
                            {WEEK_DAYS.map((day) => {
                                const daySchedule = scheduleDraft[day.key] || {
                                    isOpen: true,
                                    open: '09:00',
                                    close: '18:00',
                                }
                                return (
                                    <div
                                        key={day.key}
                                        className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                                    >
                                        <div className="flex items-center gap-3">
                                            <button
                                                type="button"
                                                role="switch"
                                                aria-checked={daySchedule.isOpen}
                                                onClick={() => handleToggleDay(day.key)}
                                                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                                                    daySchedule.isOpen ? 'bg-[#465945]' : 'bg-[#E8E1D3]'
                                                }`}
                                                aria-label={`Activar o desactivar ${day.label}`}
                                            >
                                                <span
                                                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                                                        daySchedule.isOpen ? 'translate-x-6' : 'translate-x-1'
                                                    }`}
                                                />
                                            </button>
                                            <span
                                                className={`text-sm font-bold ${
                                                    daySchedule.isOpen ? 'text-[#1F1A17]' : 'text-[#6E655D]'
                                                }`}
                                            >
                                                {day.label}
                                            </span>
                                        </div>

                                        {daySchedule.isOpen ? (
                                            <div className="flex items-center gap-2 pl-14 sm:pl-0">
                                                <input
                                                    type="time"
                                                    value={daySchedule.open}
                                                    onChange={(e) =>
                                                        handleTimeChange(day.key, 'open', e.target.value)
                                                    }
                                                    className="px-2.5 py-1.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs sm:text-sm font-bold text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                                                />
                                                <span className="text-xs font-semibold text-[#6E655D]">a</span>
                                                <input
                                                    type="time"
                                                    value={daySchedule.close}
                                                    onChange={(e) =>
                                                        handleTimeChange(day.key, 'close', e.target.value)
                                                    }
                                                    className="px-2.5 py-1.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs sm:text-sm font-bold text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                                                />
                                            </div>
                                        ) : (
                                            <span className="text-xs font-bold uppercase tracking-wider text-[#6E655D] pl-14 sm:pl-0">
                                                Cerrado
                                            </span>
                                        )}
                                    </div>
                                )
                            })}
                        </div>

                        {errorMessage && (
                            <p className="mt-3 text-xs font-semibold text-[#C11640]">
                                {errorMessage}
                            </p>
                        )}
                    </div>

                    {/* Sección 4: Días especiales / feriados por fecha específica */}
                    {onSaveSpecialDays && (
                        <>
                            <hr className="border-[#E8E1D3]" />
                            <div>
                                <div className="flex items-center justify-between gap-2 mb-2.5">
                                    <div>
                                        <span className="text-xs font-extrabold uppercase tracking-wider text-[#6E655D] block">
                                            Días especiales / feriados
                                        </span>
                                        <p className="text-[11px] font-medium text-[#6E655D] mt-0.5">
                                            Prioridad sobre el horario semanal para una fecha puntual; caduca solo al terminar el día
                                        </p>
                                    </div>
                                    {!showSpecialDayForm && (
                                        <button
                                            type="button"
                                            disabled={savingSpecialDay}
                                            onClick={() => {
                                                setSpecialDateDraft(todayKey)
                                                setSpecialIsOpenDraft(false)
                                                const firstOpen = Object.values(scheduleDraft).find((d) => d.isOpen)
                                                setSpecialOpenTimeDraft(firstOpen?.open || '09:00')
                                                setSpecialCloseTimeDraft(firstOpen?.close || '18:00')
                                                setSpecialReasonDraft('')
                                                setShowSpecialDayForm(true)
                                            }}
                                            className="shrink-0 px-3 py-1.5 rounded-full text-xs font-bold text-white bg-[#465945] hover:bg-[#3A4A39] transition-colors inline-flex items-center gap-1"
                                        >
                                            <i className="bi bi-plus-lg text-[11px]"></i>
                                            Agregar fecha
                                        </button>
                                    )}
                                </div>

                                {showSpecialDayForm && (
                                    <div className="py-3 border-y border-[#E8E1D3]/80 space-y-3 mb-3">
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                            <div>
                                                <label className="block text-[11px] font-bold text-[#6E655D] mb-1">
                                                    Fecha
                                                </label>
                                                <input
                                                    type="date"
                                                    min={todayKey}
                                                    value={specialDateDraft}
                                                    onChange={(e) => setSpecialDateDraft(e.target.value)}
                                                    className="w-full px-3 py-2 rounded-xl bg-white border border-[#E8E1D3] text-xs font-bold text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/20 focus:border-[#C11640]"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-[11px] font-bold text-[#6E655D] mb-1">
                                                    Estado ese día
                                                </label>
                                                <div className="grid grid-cols-2 gap-1.5">
                                                    <button
                                                        type="button"
                                                        onClick={() => setSpecialIsOpenDraft(false)}
                                                        className={`py-2 px-2.5 rounded-full text-xs font-bold border transition-colors ${
                                                            !specialIsOpenDraft
                                                                ? 'bg-[#C11640] text-white border-[#C11640]'
                                                                : 'bg-white text-[#6E655D] border-[#E8E1D3] hover:border-[#C11640]/40'
                                                        }`}
                                                    >
                                                        Cerrado
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setSpecialIsOpenDraft(true)}
                                                        className={`py-2 px-2.5 rounded-full text-xs font-bold border transition-colors ${
                                                            specialIsOpenDraft
                                                                ? 'bg-[#465945] text-white border-[#465945]'
                                                                : 'bg-white text-[#6E655D] border-[#E8E1D3] hover:border-[#465945]/40'
                                                        }`}
                                                    >
                                                        Abierto
                                                    </button>
                                                </div>
                                            </div>
                                        </div>

                                        {specialIsOpenDraft && (
                                            <div className="flex items-center gap-2">
                                                <span className="text-[11px] font-bold text-[#6E655D]">Horario:</span>
                                                <input
                                                    type="time"
                                                    value={specialOpenTimeDraft}
                                                    onChange={(e) => setSpecialOpenTimeDraft(e.target.value)}
                                                    className="px-2.5 py-1.5 rounded-xl bg-white border border-[#E8E1D3] text-xs font-bold text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#465945]/20 focus:border-[#465945]"
                                                />
                                                <span className="text-xs font-semibold text-[#6E655D]">a</span>
                                                <input
                                                    type="time"
                                                    value={specialCloseTimeDraft}
                                                    onChange={(e) => setSpecialCloseTimeDraft(e.target.value)}
                                                    className="px-2.5 py-1.5 rounded-xl bg-white border border-[#E8E1D3] text-xs font-bold text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#465945]/20 focus:border-[#465945]"
                                                />
                                            </div>
                                        )}

                                        <input
                                            type="text"
                                            value={specialReasonDraft}
                                            onChange={(e) => setSpecialReasonDraft(e.target.value)}
                                            maxLength={140}
                                            placeholder="Motivo opcional (ej. Feriado de Año Nuevo)"
                                            className="w-full px-3 py-2 rounded-xl bg-white border border-[#E8E1D3] text-xs font-medium text-[#1F1A17] placeholder:text-[#6E655D]/70 focus:outline-none focus:ring-2 focus:ring-[#C11640]/20 focus:border-[#C11640]"
                                        />

                                        <div className="flex items-center justify-end gap-2">
                                            <button
                                                type="button"
                                                onClick={() => setShowSpecialDayForm(false)}
                                                className="px-3.5 py-1.5 rounded-full text-xs font-bold text-[#6E655D] hover:bg-[#F2ECE0] transition-colors"
                                            >
                                                Cancelar
                                            </button>
                                            <button
                                                type="button"
                                                disabled={!specialDateDraft || specialDateDraft < todayKey || savingSpecialDay}
                                                onClick={handleAddSpecialDay}
                                                className="px-4 py-1.5 rounded-full text-xs font-bold text-white bg-[#C11640] hover:bg-[#A31135] disabled:opacity-50 transition-colors"
                                            >
                                                Guardar fecha
                                            </button>
                                        </div>
                                    </div>
                                )}

                                {sortedSpecialDayEntries.length === 0 ? (
                                    <p className="text-xs font-medium text-[#6E655D]/80 py-1">
                                        No hay fechas especiales registradas.
                                    </p>
                                ) : (
                                    <div className="divide-y divide-[#E8E1D3]/70">
                                        {sortedSpecialDayEntries.map(([dateKey, cfg]) => (
                                            <div
                                                key={dateKey}
                                                className="py-2 flex items-center justify-between gap-2"
                                            >
                                                <div className="min-w-0">
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <span className="text-xs font-black text-[#1F1A17] capitalize">
                                                            {formatSpecialDateLabel(dateKey, todayKey)}
                                                        </span>
                                                        <span
                                                            className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                                                                cfg.isOpen
                                                                    ? 'bg-[#465945]/12 text-[#465945]'
                                                                    : 'bg-[#C11640]/12 text-[#C11640]'
                                                            }`}
                                                        >
                                                            {cfg.isOpen
                                                                ? `Abierto${cfg.open && cfg.close ? ` ${cfg.open}–${cfg.close}` : ''}`
                                                                : 'Cerrado todo el día'}
                                                        </span>
                                                    </div>
                                                    {cfg.reason && (
                                                        <p className="text-[11px] font-medium text-[#6E655D] truncate mt-0.5">
                                                            {cfg.reason}
                                                        </p>
                                                    )}
                                                </div>
                                                <button
                                                    type="button"
                                                    disabled={savingSpecialDay}
                                                    onClick={() => handleRemoveSpecialDay(dateKey)}
                                                    className="w-7 h-7 rounded-full flex items-center justify-center text-[#6E655D] hover:bg-[#F2ECE0] hover:text-[#C11640] transition-colors shrink-0"
                                                    title="Quitar día especial"
                                                    aria-label={`Quitar fecha especial ${dateKey}`}
                                                >
                                                    <i className="bi bi-x-lg text-xs"></i>
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </>
                    )}
                </div>

                {/* Footer */}
                <div className="flex items-center justify-end gap-2.5 px-5 sm:px-6 py-4 border-t border-[#E8E1D3] bg-white">
                    <button
                        type="button"
                        onClick={onClose}
                        className="px-4 py-2.5 rounded-full text-sm font-bold text-[#6E655D] hover:bg-[#F2ECE0] transition-colors"
                    >
                        Cerrar
                    </button>
                    {hasScheduleChanges && (
                        <button
                            type="button"
                            onClick={handleSave}
                            className="px-5 py-2.5 rounded-full text-sm font-bold text-white bg-[#C11640] hover:bg-[#A31135] transition-colors shadow-[0_6px_16px_rgba(193,22,64,0.22)] inline-flex items-center gap-2"
                        >
                            Guardar horario
                        </button>
                    )}
                </div>
            </div>
        </div>
    )
}

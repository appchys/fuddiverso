'use client'

import React, { useState, useEffect } from 'react'
import { Business } from '@/types'

export type AutoPrintMode = 'off' | 'on_confirm' | 'on_arrival'

export function resolveAutoPrintMode(ns?: Business['notificationSettings']): AutoPrintMode {
    if (ns?.autoPrintMode === 'off' || ns?.autoPrintMode === 'on_confirm' || ns?.autoPrintMode === 'on_arrival') {
        return ns.autoPrintMode
    }
    return ns?.autoPrintOnConfirm === false ? 'off' : 'on_confirm'
}

interface PrintSettingsProps {
    business: Business
    onBusinessFieldChange: (field: keyof Business, value: any) => void
    onDirectUpdate?: (field: keyof Business, value: any) => Promise<void>
    printMode?: 'standard' | 'bluetooth'
    onTogglePrintMode?: () => void
    embedded?: boolean
}

function ToggleSwitch({
    checked,
    onChange,
    label,
}: {
    checked: boolean
    onChange: () => void
    label: string
}) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={label}
            onClick={onChange}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-[#C11640]/30 ${
                checked ? 'bg-[#465945]' : 'bg-[#E8E1D3]'
            }`}
        >
            <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
                    checked ? 'translate-x-6' : 'translate-x-1'
                }`}
            />
        </button>
    )
}

export default function PrintSettings({
    business,
    onBusinessFieldChange,
    onDirectUpdate,
    printMode = 'bluetooth',
    onTogglePrintMode,
    embedded = false,
}: PrintSettingsProps) {
    const buildSettings = (ns?: Business['notificationSettings']) => {
        const autoPrintMode = resolveAutoPrintMode(ns)
        return {
            emailOrderClient: ns?.emailOrderClient ?? true,
            emailOrderManual: ns?.emailOrderManual ?? false,
            emailCheckoutProgress: ns?.emailCheckoutProgress ?? false,
            telegramEnabled: ns?.telegramEnabled ?? true,
            telegramOrderClient: ns?.telegramOrderClient ?? true,
            telegramOrderManual: ns?.telegramOrderManual ?? false,
            telegramDailyCheckIn: ns?.telegramDailyCheckIn ?? true,
            telegramDailyClosure: ns?.telegramDailyClosure ?? true,
            autoPrintOnConfirm: autoPrintMode === 'on_confirm',
            autoPrintMode,
            groupItemsByProduct: ns?.groupItemsByProduct ?? true,
            ...ns,
            // Garantizar coherencia entre autoPrintMode y autoPrintOnConfirm
            ...(ns?.autoPrintMode ? { autoPrintOnConfirm: ns.autoPrintMode === 'on_confirm' } : {}),
        }
    }

    const [localSettings, setLocalSettings] = useState(() =>
        buildSettings(business.notificationSettings)
    )
    const [lastActiveAutoPrintMode, setLastActiveAutoPrintMode] = useState<'on_confirm' | 'on_arrival'>(() => {
        const initial = resolveAutoPrintMode(business.notificationSettings)
        return initial === 'on_arrival' ? 'on_arrival' : 'on_confirm'
    })
    const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

    useEffect(() => {
        const next = buildSettings(business.notificationSettings)
        setLocalSettings(next)
        if (next.autoPrintMode === 'on_arrival' || next.autoPrintMode === 'on_confirm') {
            setLastActiveAutoPrintMode(next.autoPrintMode)
        }
    }, [business.id, business.notificationSettings])

    const persistSettings = async (newSettings: typeof localSettings) => {
        const previous = localSettings
        setLocalSettings(newSettings)
        setSaveState('saving')

        try {
            if (onDirectUpdate) {
                await onDirectUpdate('notificationSettings', newSettings)
            } else {
                await Promise.resolve(onBusinessFieldChange('notificationSettings', newSettings))
            }
            setSaveState('saved')
            window.setTimeout(() => {
                setSaveState((curr) => (curr === 'saved' ? 'idle' : curr))
            }, 2200)
        } catch (err) {
            console.error('Error guardando configuración de impresión:', err)
            setLocalSettings(previous)
            setSaveState('error')
        }
    }

    const currentAutoPrintMode = resolveAutoPrintMode(localSettings)
    const isAutoPrintEnabled = currentAutoPrintMode !== 'off'

    const handleToggleAutoPrint = async () => {
        const nextMode: AutoPrintMode = isAutoPrintEnabled ? 'off' : lastActiveAutoPrintMode
        const newSettings = {
            ...localSettings,
            autoPrintMode: nextMode,
            autoPrintOnConfirm: nextMode === 'on_confirm',
        }
        await persistSettings(newSettings)
    }

    const handleSelectAutoPrintMode = async (mode: 'on_arrival' | 'on_confirm') => {
        setLastActiveAutoPrintMode(mode)
        if (currentAutoPrintMode === mode) return
        const newSettings = {
            ...localSettings,
            autoPrintMode: mode,
            autoPrintOnConfirm: mode === 'on_confirm',
        }
        await persistSettings(newSettings)
    }

    const handleToggleGroupItems = async () => {
        const newSettings = {
            ...localSettings,
            groupItemsByProduct: !localSettings.groupItemsByProduct,
        }
        await persistSettings(newSettings)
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
                    Guardado
                </span>
            )}
            {saveState === 'error' && (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#C11640] bg-[#C11640]/10 px-3 py-1 rounded-full">
                    <i className="bi bi-exclamation-circle-fill text-xs" />
                    No se pudo guardar
                </span>
            )}
        </div>
    )

    return (
        <div className={embedded ? 'space-y-5' : 'space-y-7'}>
            {/* Encabezado de sección + indicador de guardado */}
            {!embedded ? (
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E8E1D3]">
                    <div>
                        <h3 className="text-base font-extrabold text-[#1F1A17] tracking-tight">
                            Preferencias de impresión
                        </h3>
                        <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                            Administra el modo de impresión, la auto-impresión de comandas y el formato de tickets.
                        </p>
                    </div>
                    {saveBadge}
                </div>
            ) : (
                saveState !== 'idle' && (
                    <div className="flex justify-end">
                        {saveBadge}
                    </div>
                )
            )}

            {/* Modo de impresión */}
            <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#6E655D] mb-1">
                    Dispositivo de salida
                </p>
                <p className="text-xs font-medium text-[#6E655D] mb-3">
                    Selecciona cómo deseas emitir los tickets de tus pedidos en este dispositivo.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                        type="button"
                        onClick={() => printMode === 'bluetooth' && onTogglePrintMode?.()}
                        className={`flex items-center gap-3.5 p-4 rounded-2xl border text-left transition-all cursor-pointer ${
                            printMode === 'standard'
                                ? 'bg-[#F9F5E9] border-[#465945] text-[#1F1A17] ring-1 ring-[#465945]/20'
                                : 'bg-white border-[#E8E1D3] text-[#6E655D] hover:bg-[#F9F5E9]/60'
                        }`}
                    >
                        <span
                            className={`w-10 h-10 rounded-xl flex items-center justify-center text-lg shrink-0 ${
                                printMode === 'standard'
                                    ? 'bg-[#465945] text-white'
                                    : 'bg-[#F2ECE0] text-[#6E655D]'
                            }`}
                        >
                            <i className="bi bi-file-earmark-pdf" />
                        </span>
                        <div className="min-w-0">
                            <p className="text-xs font-extrabold text-[#1F1A17]">Navegador (PDF)</p>
                            <p className="text-[11px] font-medium text-[#6E655D] mt-0.5">
                                Impresión estándar del sistema
                            </p>
                        </div>
                    </button>

                    <button
                        type="button"
                        onClick={() => printMode === 'standard' && onTogglePrintMode?.()}
                        className={`flex items-center gap-3.5 p-4 rounded-2xl border text-left transition-all cursor-pointer ${
                            printMode === 'bluetooth'
                                ? 'bg-[#F9F5E9] border-[#465945] text-[#1F1A17] ring-1 ring-[#465945]/20'
                                : 'bg-white border-[#E8E1D3] text-[#6E655D] hover:bg-[#F9F5E9]/60'
                        }`}
                    >
                        <span
                            className={`w-10 h-10 rounded-xl flex items-center justify-center text-lg shrink-0 ${
                                printMode === 'bluetooth'
                                    ? 'bg-[#465945] text-white'
                                    : 'bg-[#F2ECE0] text-[#6E655D]'
                            }`}
                        >
                            <i className="bi bi-bluetooth" />
                        </span>
                        <div className="min-w-0">
                            <p className="text-xs font-extrabold text-[#1F1A17]">Bluetooth Térmica</p>
                            <p className="text-[11px] font-medium text-[#6E655D] mt-0.5">
                                Impresoras MPT-II y compatibles
                            </p>
                        </div>
                    </button>
                </div>

                {printMode === 'bluetooth' && (
                    <p className="mt-3 text-xs font-medium text-[#6E655D] flex items-start gap-2 leading-relaxed">
                        <i className="bi bi-info-circle text-[#465945] mt-0.5 shrink-0" />
                        <span>
                            {currentAutoPrintMode === 'on_arrival'
                                ? 'Cada vez que entre una nueva orden, el ticket se enviará al instante a tu impresora térmica conectada.'
                                : currentAutoPrintMode === 'on_confirm'
                                    ? 'Al presionar "Confirmar", el ticket se enviará directamente a tu impresora térmica conectada.'
                                    : 'Podrás enviar cada ticket a tu impresora térmica conectada manualmente desde el pedido.'}
                        </span>
                    </p>
                )}
            </div>

            {/* Comportamiento y formato del ticket */}
            <div className="pt-2 border-t border-[#E8E1D3]">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#6E655D] mt-4 mb-1">
                    Comandas y formato
                </p>

                <div className="divide-y divide-[#E8E1D3]/70">
                    {/* Auto-impresión de comandas + selector de 2 modos */}
                    <div className="py-4 space-y-3.5">
                        <div className="flex items-center justify-between gap-4">
                            <div className="min-w-0">
                                <h4 className="text-sm font-bold text-[#1F1A17]">
                                    Auto-impresión de comandas
                                </h4>
                                <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                    Activa la impresión automática y elige en qué momento debe salir la comanda.
                                </p>
                            </div>
                            <ToggleSwitch
                                checked={isAutoPrintEnabled}
                                onChange={() => void handleToggleAutoPrint()}
                                label="Auto-impresión de comandas"
                            />
                        </div>

                        {isAutoPrintEnabled && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                                {/* Opción 1: Al instante que entra la orden */}
                                <button
                                    type="button"
                                    onClick={() => void handleSelectAutoPrintMode('on_arrival')}
                                    className={`p-3.5 rounded-xl border text-left transition-all flex items-start gap-3 cursor-pointer ${
                                        currentAutoPrintMode === 'on_arrival'
                                            ? 'border-[#465945] bg-[#465945]/8 ring-1 ring-[#465945]/20'
                                            : 'border-[#E8E1D3] bg-white hover:bg-[#F9F5E9]/60'
                                    }`}
                                >
                                    <span
                                        className={`w-8 h-8 rounded-lg flex items-center justify-center text-sm shrink-0 mt-0.5 ${
                                            currentAutoPrintMode === 'on_arrival'
                                                ? 'bg-[#465945] text-white'
                                                : 'bg-[#F2ECE0] text-[#6E655D]'
                                        }`}
                                    >
                                        <i className="bi bi-lightning-charge-fill" />
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center justify-between gap-2">
                                            <p className="text-xs font-extrabold text-[#1F1A17] leading-snug">
                                                Al instante que entra la orden
                                            </p>
                                            <span
                                                className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] shrink-0 ${
                                                    currentAutoPrintMode === 'on_arrival'
                                                        ? 'bg-[#465945] text-white'
                                                        : 'border border-[#E8E1D3] text-transparent'
                                                }`}
                                            >
                                                <i className="bi bi-check" />
                                            </span>
                                        </div>
                                        <p className="text-[11px] font-medium text-[#6E655D] mt-1 leading-relaxed">
                                            Se imprime automáticamente apenas llega el pedido, sin intervención humana.
                                        </p>
                                    </div>
                                </button>

                                {/* Opción 2: Solo al presionar Confirmar */}
                                <button
                                    type="button"
                                    onClick={() => void handleSelectAutoPrintMode('on_confirm')}
                                    className={`p-3.5 rounded-xl border text-left transition-all flex items-start gap-3 cursor-pointer ${
                                        currentAutoPrintMode === 'on_confirm'
                                            ? 'border-[#465945] bg-[#465945]/8 ring-1 ring-[#465945]/20'
                                            : 'border-[#E8E1D3] bg-white hover:bg-[#F9F5E9]/60'
                                    }`}
                                >
                                    <span
                                        className={`w-8 h-8 rounded-lg flex items-center justify-center text-sm shrink-0 mt-0.5 ${
                                            currentAutoPrintMode === 'on_confirm'
                                                ? 'bg-[#465945] text-white'
                                                : 'bg-[#F2ECE0] text-[#6E655D]'
                                        }`}
                                    >
                                        <i className="bi bi-check2-circle" />
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center justify-between gap-2">
                                            <p className="text-xs font-extrabold text-[#1F1A17] leading-snug">
                                                Solo al presionar &ldquo;Confirmar&rdquo;
                                            </p>
                                            <span
                                                className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] shrink-0 ${
                                                    currentAutoPrintMode === 'on_confirm'
                                                        ? 'bg-[#465945] text-white'
                                                        : 'border border-[#E8E1D3] text-transparent'
                                                }`}
                                            >
                                                <i className="bi bi-check" />
                                            </span>
                                        </div>
                                        <p className="text-[11px] font-medium text-[#6E655D] mt-1 leading-relaxed">
                                            Se imprime automáticamente únicamente cuando confirmas el pedido.
                                        </p>
                                    </div>
                                </button>
                            </div>
                        )}
                    </div>

                    <div className="py-4 flex items-center justify-between gap-4">
                        <div className="min-w-0">
                            <h4 className="text-sm font-bold text-[#1F1A17]">
                                Agrupar productos en ticket
                            </h4>
                            <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                Agrupar variantes e ítems idénticos bajo el mismo encabezado de producto.
                            </p>
                        </div>
                        <ToggleSwitch
                            checked={Boolean(localSettings.groupItemsByProduct)}
                            onChange={() => void handleToggleGroupItems()}
                            label="Agrupar productos en ticket"
                        />
                    </div>
                </div>
            </div>
        </div>
    )
}

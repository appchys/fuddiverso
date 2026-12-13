'use client'

import React, { useState, useEffect } from 'react'
import { Business } from '@/types'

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
    const buildSettings = (ns?: Business['notificationSettings']) => ({
        emailOrderClient: ns?.emailOrderClient ?? true,
        emailOrderManual: ns?.emailOrderManual ?? false,
        emailCheckoutProgress: ns?.emailCheckoutProgress ?? false,
        telegramEnabled: ns?.telegramEnabled ?? true,
        telegramOrderClient: ns?.telegramOrderClient ?? true,
        telegramOrderManual: ns?.telegramOrderManual ?? false,
        telegramDailyCheckIn: ns?.telegramDailyCheckIn ?? true,
        autoPrintOnConfirm: ns?.autoPrintOnConfirm ?? true,
        groupItemsByProduct: ns?.groupItemsByProduct ?? true,
        ...ns,
    })

    const [localSettings, setLocalSettings] = useState(() =>
        buildSettings(business.notificationSettings)
    )
    const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

    useEffect(() => {
        setLocalSettings(buildSettings(business.notificationSettings))
    }, [business.id, business.notificationSettings])

    const handleToggle = async (key: 'autoPrintOnConfirm' | 'groupItemsByProduct') => {
        const previous = localSettings
        const newSettings = {
            ...localSettings,
            [key]: !localSettings[key],
        }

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
                        className={`flex items-center gap-3.5 p-4 rounded-2xl border text-left transition-all ${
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
                        className={`flex items-center gap-3.5 p-4 rounded-2xl border text-left transition-all ${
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
                            Al confirmar un pedido, el ticket se enviará directamente a tu impresora térmica conectada.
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
                    <div className="py-4 flex items-center justify-between gap-4">
                        <div className="min-w-0">
                            <h4 className="text-sm font-bold text-[#1F1A17]">
                                Auto-impresión de comandas
                            </h4>
                            <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                Imprimir el ticket automáticamente al presionar &ldquo;Confirmar pedido&rdquo;.
                            </p>
                        </div>
                        <ToggleSwitch
                            checked={Boolean(localSettings.autoPrintOnConfirm)}
                            onChange={() => void handleToggle('autoPrintOnConfirm')}
                            label="Auto-impresión de comandas"
                        />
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
                            onChange={() => void handleToggle('groupItemsByProduct')}
                            label="Agrupar productos en ticket"
                        />
                    </div>
                </div>
            </div>
        </div>
    )
}

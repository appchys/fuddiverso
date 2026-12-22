'use client'

import React, { useState, useEffect } from 'react'
import { onAuthStateChanged } from 'firebase/auth'
import { doc, onSnapshot } from 'firebase/firestore'
import { auth, db } from '@/lib/firebase'
import { Business } from '@/types'
import TelegramIntegrationView from './TelegramIntegrationView'
import WhatsAppIntegrationView from './WhatsAppIntegrationView'
import type { BaileysStatus } from './WhatsAppBaileysModal'
import PrintSettings, { resolveAutoPrintMode } from './PrintSettings'

interface NotificationSettingsProps {
    business: Business
    onBusinessFieldChange: (field: keyof Business, value: any) => void
    onDirectUpdate?: (field: keyof Business, value: any) => Promise<void>
    printMode?: 'standard' | 'bluetooth'
    onTogglePrintMode?: () => void
    initialOpenSection?: 'email' | 'telegram' | 'whatsapp' | 'print' | null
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

export default function NotificationSettings({
    business,
    onBusinessFieldChange,
    onDirectUpdate,
    printMode = 'bluetooth',
    onTogglePrintMode,
    initialOpenSection = null,
}: NotificationSettingsProps) {
    const buildSettings = (ns?: Business['notificationSettings']) => ({
        emailOrderClient: ns?.emailOrderClient ?? true,
        emailOrderManual: ns?.emailOrderManual ?? false,
        emailCheckoutProgress: ns?.emailCheckoutProgress ?? false,
        telegramEnabled: ns?.telegramEnabled ?? true,
        telegramOrderClient: ns?.telegramOrderClient ?? true,
        telegramOrderManual: ns?.telegramOrderManual ?? false,
        telegramDailyCheckIn: ns?.telegramDailyCheckIn ?? true,
        telegramDailyClosure: ns?.telegramDailyClosure ?? true,
        autoPrintOnConfirm: ns?.autoPrintOnConfirm ?? true,
        groupItemsByProduct: ns?.groupItemsByProduct ?? true,
        ...ns,
    })

    const [localSettings, setLocalSettings] = useState(() =>
        buildSettings(business.notificationSettings)
    )
    const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
    const [openSection, setOpenSection] = useState<'email' | 'telegram' | 'whatsapp' | 'print' | null>(initialOpenSection)
    const [authUid, setAuthUid] = useState<string | null>(() => auth.currentUser?.uid ?? null)
    const [whatsappStatus, setWhatsappStatus] = useState<BaileysStatus>('disconnected')

    useEffect(() => {
        setLocalSettings(buildSettings(business.notificationSettings))
    }, [business.id, business.notificationSettings])

    useEffect(() => {
        const unsub = onAuthStateChanged(auth, (u) => {
            setAuthUid(u?.uid ?? null)
        })
        return () => unsub()
    }, [])

    useEffect(() => {
        if (!business.id || !authUid) return
        const unsub = onSnapshot(
            doc(db, 'businesses', business.id, 'whatsappConnection', 'status'),
            (snap) => {
                if (!snap.exists()) {
                    setWhatsappStatus('disconnected')
                    return
                }
                const data = snap.data() || {}
                const status: BaileysStatus =
                    data.status === 'connected' || data.status === 'qr' || data.status === 'connecting'
                        ? data.status
                        : 'disconnected'
                setWhatsappStatus(status)
            },
            () => {}
        )
        return () => unsub()
    }, [business.id, authUid])

    const handleDirectUpdate = async (field: keyof Business, value: any) => {
        if (onDirectUpdate) {
            await onDirectUpdate(field, value)
        } else {
            await Promise.resolve(onBusinessFieldChange(field, value))
        }
    }

    const handleToggle = async (
        key: 'emailOrderClient' | 'emailOrderManual' | 'emailCheckoutProgress'
    ) => {
        const previous = localSettings
        const newSettings = {
            ...localSettings,
            [key]: !localSettings[key],
        }

        // Actualización optimista inmediata
        setLocalSettings(newSettings)
        setSaveState('saving')

        try {
            await handleDirectUpdate('notificationSettings', newSettings)
            setSaveState('saved')
            window.setTimeout(() => {
                setSaveState((curr) => (curr === 'saved' ? 'idle' : curr))
            }, 2200)
        } catch (err) {
            console.error('Error guardando configuración de notificaciones:', err)
            setLocalSettings(previous)
            setSaveState('error')
        }
    }

    const toggleSection = (section: 'email' | 'telegram' | 'whatsapp' | 'print') => {
        setOpenSection((prev) => (prev === section ? null : section))
    }

    // Resumen de Correo
    const activeEmailAlerts = [
        localSettings.emailOrderClient,
        localSettings.emailOrderManual,
        localSettings.emailCheckoutProgress,
    ].filter(Boolean).length

    // Resumen de Telegram
    const telegramChatCount = (() => {
        const ids = new Set<string>()
        if (Array.isArray(business.telegramChatIds)) {
            business.telegramChatIds.forEach((id) => id && ids.add(String(id)))
        }
        if (business.telegramChatId) {
            ids.add(String(business.telegramChatId))
        }
        return ids.size
    })()

    const isTelegramPaused = business.notificationSettings?.telegramEnabled === false
    const effectiveAutoPrintMode = resolveAutoPrintMode(business.notificationSettings)
    const isEmailOpen = openSection === 'email'
    const isTelegramOpen = openSection === 'telegram'
    const isWhatsAppOpen = openSection === 'whatsapp'
    const isPrintOpen = openSection === 'print'

    return (
        <div className="space-y-3 sm:space-y-4">
            {/* Encabezado limpio */}
            <div className="pb-3.5 sm:pb-4 border-b border-[#E8E1D3]">
                <h3 className="text-base font-extrabold text-[#1F1A17] tracking-tight">
                    Preferencias de la tienda
                </h3>
                <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                    Selecciona una opción para configurar tus alertas y preferencias. Los cambios se guardan al instante.
                </p>
            </div>

            <div className="divide-y divide-[#E8E1D3]">
                {/* Fila desplegable: Correo */}
                <div className="py-1">
                    <button
                        type="button"
                        onClick={() => toggleSection('email')}
                        aria-expanded={isEmailOpen}
                        className="w-full py-3.5 px-2 -mx-2 rounded-xl flex items-center justify-between gap-3 text-left group hover:bg-[#F9F5E9]/70 transition-colors cursor-pointer"
                    >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                            <span className="w-10 h-10 rounded-xl bg-[#C11640]/10 text-[#C11640] inline-flex items-center justify-center text-base shrink-0">
                                <i className="bi bi-envelope-fill" />
                            </span>
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                                    <h4 className="text-sm font-bold text-[#1F1A17]">Correo</h4>
                                    {activeEmailAlerts > 0 ? (
                                        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#465945]">
                                            {activeEmailAlerts} {activeEmailAlerts === 1 ? 'alerta activa' : 'alertas activas'}
                                        </span>
                                    ) : (
                                        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D]">
                                            Sin alertas activas
                                        </span>
                                    )}
                                </div>
                                <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                    Elige qué eventos envían un correo electrónico a tu tienda.
                                </p>
                            </div>
                        </div>

                        <span className="w-8 h-8 rounded-full bg-[#F9F5E9] group-hover:bg-[#F2ECE0] text-[#6E655D] inline-flex items-center justify-center shrink-0 transition-colors">
                            <i
                                className={`bi bi-chevron-down text-xs transition-transform duration-200 ${
                                    isEmailOpen ? 'rotate-180 text-[#1F1A17]' : ''
                                }`}
                            />
                        </span>
                    </button>

                    {isEmailOpen && (
                        <div className="pt-3 pb-5 border-t border-[#E8E1D3]/60 space-y-5">
                            {saveState !== 'idle' && (
                                <div className="flex justify-end">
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
                            )}

                            {/* Grupo 1: Pedidos */}
                            <div>
                                <p className="text-[11px] font-bold uppercase tracking-wider text-[#6E655D] mb-1">
                                    Pedidos
                                </p>
                                <div className="divide-y divide-[#E8E1D3]/70">
                                    <div className="py-3.5 flex items-center justify-between gap-4">
                                        <div className="min-w-0">
                                            <h4 className="text-sm font-bold text-[#1F1A17]">
                                                Pedidos de clientes
                                            </h4>
                                            <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                                Recibe un correo cuando un cliente realiza un pedido desde la tienda web.
                                            </p>
                                        </div>
                                        <ToggleSwitch
                                            checked={Boolean(localSettings.emailOrderClient)}
                                            onChange={() => void handleToggle('emailOrderClient')}
                                            label="Notificaciones por correo de pedidos de clientes"
                                        />
                                    </div>

                                    <div className="py-3.5 flex items-center justify-between gap-4">
                                        <div className="min-w-0">
                                            <h4 className="text-sm font-bold text-[#1F1A17]">
                                                Pedidos manuales
                                            </h4>
                                            <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                                Recibe un correo cuando la tienda registra un pedido manualmente desde el panel.
                                            </p>
                                        </div>
                                        <ToggleSwitch
                                            checked={Boolean(localSettings.emailOrderManual)}
                                            onChange={() => void handleToggle('emailOrderManual')}
                                            label="Notificaciones por correo de pedidos manuales"
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* Grupo 2: Actividad de compra */}
                            <div>
                                <p className="text-[11px] font-bold uppercase tracking-wider text-[#6E655D] mb-1">
                                    Actividad de compra
                                </p>
                                <div className="divide-y divide-[#E8E1D3]/70">
                                    <div className="py-3.5 flex items-center justify-between gap-4">
                                        <div className="min-w-0">
                                            <h4 className="text-sm font-bold text-[#1F1A17]">
                                                Checkout en progreso
                                            </h4>
                                            <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                                Recibe un correo cuando un cliente inicia el proceso de pago en tu tienda.
                                            </p>
                                        </div>
                                        <ToggleSwitch
                                            checked={Boolean(localSettings.emailCheckoutProgress)}
                                            onChange={() => void handleToggle('emailCheckoutProgress')}
                                            label="Notificaciones por correo de checkout en progreso"
                                        />
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                </div>

                {/* Fila desplegable: Telegram */}
                <div className="py-1">
                    <button
                        type="button"
                        onClick={() => toggleSection('telegram')}
                        aria-expanded={isTelegramOpen}
                        className="w-full py-3.5 px-2 -mx-2 rounded-xl flex items-center justify-between gap-3 text-left group hover:bg-[#F9F5E9]/70 transition-colors cursor-pointer"
                    >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                            <span className="w-10 h-10 rounded-xl bg-[#229ED9]/12 text-[#229ED9] inline-flex items-center justify-center text-base shrink-0">
                                <i className="bi bi-telegram" />
                            </span>
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                                    <h4 className="text-sm font-bold text-[#1F1A17]">Telegram</h4>
                                    {telegramChatCount > 0 ? (
                                        isTelegramPaused ? (
                                            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#D57713]/12 text-[#A85D0E]">
                                                Pausado
                                            </span>
                                        ) : (
                                            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#465945]">
                                                {telegramChatCount} {telegramChatCount === 1 ? 'cuenta conectada' : 'cuentas conectadas'}
                                            </span>
                                        )
                                    ) : (
                                        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D]">
                                            Sin vincular
                                        </span>
                                    )}
                                </div>
                                <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                    Administra las cuentas vinculadas y decide qué notificaciones llegan a tu Telegram.
                                </p>
                            </div>
                        </div>

                        <span className="w-8 h-8 rounded-full bg-[#F9F5E9] group-hover:bg-[#F2ECE0] text-[#6E655D] inline-flex items-center justify-center shrink-0 transition-colors">
                            <i
                                className={`bi bi-chevron-down text-xs transition-transform duration-200 ${
                                    isTelegramOpen ? 'rotate-180 text-[#1F1A17]' : ''
                                }`}
                            />
                        </span>
                    </button>

                    {isTelegramOpen && (
                        <div className="pt-2 pb-4 border-t border-[#E8E1D3]/60">
                            <TelegramIntegrationView
                                business={business}
                                onDirectUpdate={handleDirectUpdate}
                                embedded
                            />
                        </div>
                    )}
                </div>

                {/* Fila desplegable: WhatsApp */}
                <div className="py-1">
                    <button
                        type="button"
                        onClick={() => toggleSection('whatsapp')}
                        aria-expanded={isWhatsAppOpen}
                        className="w-full py-3.5 px-2 -mx-2 rounded-xl flex items-center justify-between gap-3 text-left group hover:bg-[#F9F5E9]/70 transition-colors cursor-pointer"
                    >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                            <span className="w-10 h-10 rounded-xl bg-[#25D366]/12 text-[#128C7E] inline-flex items-center justify-center text-base shrink-0">
                                <i className="bi bi-whatsapp" />
                            </span>
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                                    <h4 className="text-sm font-bold text-[#1F1A17]">WhatsApp</h4>
                                    {whatsappStatus === 'connected' ? (
                                        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#465945]">
                                            Conectado
                                        </span>
                                    ) : whatsappStatus === 'qr' || whatsappStatus === 'connecting' ? (
                                        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#D57713]/12 text-[#A85D0E]">
                                            Conectando...
                                        </span>
                                    ) : (
                                        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D]">
                                            Sin vincular
                                        </span>
                                    )}
                                </div>
                                <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                    Vincula tu cuenta de WhatsApp, gestiona mensajes automáticos y configura tu agente de IA.
                                </p>
                            </div>
                        </div>

                        <span className="w-8 h-8 rounded-full bg-[#F9F5E9] group-hover:bg-[#F2ECE0] text-[#6E655D] inline-flex items-center justify-center shrink-0 transition-colors">
                            <i
                                className={`bi bi-chevron-down text-xs transition-transform duration-200 ${
                                    isWhatsAppOpen ? 'rotate-180 text-[#1F1A17]' : ''
                                }`}
                            />
                        </span>
                    </button>

                    {isWhatsAppOpen && (
                        <div className="pt-2 pb-4 border-t border-[#E8E1D3]/60">
                            <WhatsAppIntegrationView
                                business={business}
                                onStatusChange={setWhatsappStatus}
                                embedded
                            />
                        </div>
                    )}
                </div>

                {/* Fila desplegable: Impresión */}
                <div className="py-1">
                    <button
                        type="button"
                        onClick={() => toggleSection('print')}
                        aria-expanded={isPrintOpen}
                        className="w-full py-3.5 px-2 -mx-2 rounded-xl flex items-center justify-between gap-3 text-left group hover:bg-[#F9F5E9]/70 transition-colors cursor-pointer"
                    >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                            <span className="w-10 h-10 rounded-xl bg-[#465945]/12 text-[#465945] inline-flex items-center justify-center text-base shrink-0">
                                <i className="bi bi-printer-fill" />
                            </span>
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                                    <h4 className="text-sm font-bold text-[#1F1A17]">Impresión</h4>
                                    <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#465945]">
                                        {printMode === 'bluetooth' ? 'Bluetooth Térmica' : 'Navegador (PDF)'}
                                    </span>
                                    {effectiveAutoPrintMode === 'on_arrival' && (
                                        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#D57713]/12 text-[#A85D0E]">
                                            Auto al entrar
                                        </span>
                                    )}
                                    {effectiveAutoPrintMode === 'on_confirm' && (
                                        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D]">
                                            Auto al confirmar
                                        </span>
                                    )}
                                </div>
                                <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                    Administra el modo de impresión, la auto-impresión de comandas y el formato de tickets.
                                </p>
                            </div>
                        </div>

                        <span className="w-8 h-8 rounded-full bg-[#F9F5E9] group-hover:bg-[#F2ECE0] text-[#6E655D] inline-flex items-center justify-center shrink-0 transition-colors">
                            <i
                                className={`bi bi-chevron-down text-xs transition-transform duration-200 ${
                                    isPrintOpen ? 'rotate-180 text-[#1F1A17]' : ''
                                }`}
                            />
                        </span>
                    </button>

                    {isPrintOpen && (
                        <div className="pt-4 pb-4 border-t border-[#E8E1D3]/60">
                            <PrintSettings
                                business={business}
                                onBusinessFieldChange={onBusinessFieldChange}
                                onDirectUpdate={onDirectUpdate}
                                printMode={printMode}
                                onTogglePrintMode={onTogglePrintMode}
                                embedded
                            />
                        </div>
                    )}
                </div>
            </div>
        </div>
    )
}

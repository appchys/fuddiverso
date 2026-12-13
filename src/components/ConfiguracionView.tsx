'use client'

import React from 'react'
import { Business } from '@/types'
import NotificationSettings from './NotificationSettings'

interface ConfiguracionViewProps {
    business: Business
    onBusinessFieldChange: (field: keyof Business, value: any) => void
    onDirectUpdate?: (field: keyof Business, value: any) => Promise<void>
    printMode?: 'standard' | 'bluetooth'
    onTogglePrintMode?: () => void
    initialConfigSubTab?: 'notifications' | 'print'
    onNavigateToTelegram?: () => void
}

export default function ConfiguracionView({
    business,
    onBusinessFieldChange,
    onDirectUpdate,
    printMode = 'bluetooth',
    onTogglePrintMode,
    initialConfigSubTab,
    onNavigateToTelegram
}: ConfiguracionViewProps) {
    return (
        <div className="max-w-3xl mx-auto space-y-5 sm:space-y-6">
            {/* Encabezado limpio fuera de la tarjeta */}
            <div>
                <p className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-[#6E655D]">
                    Ajustes
                </p>
                <h2 className="text-2xl font-black text-[#1F1A17] tracking-tight leading-tight mt-0.5">
                    Configuración
                </h2>
                <p className="text-sm font-medium text-[#6E655D] mt-1 leading-relaxed">
                    Organiza las alertas por correo, Telegram y las preferencias de impresión de tu tienda.
                </p>
            </div>

            {/* Superficie única limpia (sin tarjetas anidadas) */}
            <div className="bg-white rounded-2xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] p-4 sm:p-7">
                <NotificationSettings
                    business={business}
                    onBusinessFieldChange={onBusinessFieldChange}
                    onDirectUpdate={onDirectUpdate}
                    printMode={printMode}
                    onTogglePrintMode={onTogglePrintMode}
                    onNavigateToTelegram={onNavigateToTelegram}
                    initialOpenSection={initialConfigSubTab === 'print' ? 'print' : null}
                />
            </div>
        </div>
    )
}

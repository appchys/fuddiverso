'use client'

import React, { useEffect, useState } from 'react'
import { onAuthStateChanged } from 'firebase/auth'
import { collection, doc, onSnapshot } from 'firebase/firestore'
import { auth, db } from '@/lib/firebase'
import { Business } from '@/types'
import {
  WhatsAppBaileysModal,
  type BaileysConnectionInfo,
  type BaileysStatus,
} from './WhatsAppBaileysModal'
import { WhatsAppAutoRepliesModal } from './WhatsAppAutoRepliesModal'
import { AiAgentConfigModal } from './AiAgentConfigModal'

interface WhatsAppIntegrationViewProps {
  business: Business
  embedded?: boolean
  onStatusChange?: (status: BaileysStatus) => void
}

export default function WhatsAppIntegrationView({
  business,
  embedded = false,
  onStatusChange,
}: WhatsAppIntegrationViewProps) {
  const [authUid, setAuthUid] = useState<string | null>(() => auth.currentUser?.uid ?? null)
  const [connectionInfo, setConnectionInfo] = useState<BaileysConnectionInfo>({
    status: 'disconnected',
    qrDataUrl: null,
    pairingCode: null,
    connectedPhone: null,
    connectedName: null,
    lastError: null,
  })
  const [autoRepliesStats, setAutoRepliesStats] = useState<{ total: number; active: number }>({
    total: 0,
    active: 0,
  })
  const [aiAgentState, setAiAgentState] = useState<{
    enabled: boolean
    mode: 'auto_reply' | 'suggest_only'
  }>({
    enabled: false,
    mode: 'suggest_only',
  })

  const [showBaileysModal, setShowBaileysModal] = useState(false)
  const [showAutoRepliesModal, setShowAutoRepliesModal] = useState(false)
  const [showAiAgentModal, setShowAiAgentModal] = useState(false)

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setAuthUid(u?.uid ?? null)
    })
    return () => unsub()
  }, [])

  // Suscripción en tiempo real al estado de conexión de WhatsApp
  useEffect(() => {
    if (!business.id || !authUid) return

    const unsub = onSnapshot(
      doc(db, 'businesses', business.id, 'whatsappConnection', 'status'),
      (snap) => {
        if (!snap.exists()) {
          setConnectionInfo({
            status: 'disconnected',
            qrDataUrl: null,
            pairingCode: null,
            connectedPhone: null,
            connectedName: null,
            lastError: null,
          })
          onStatusChange?.('disconnected')
          return
        }
        const data = snap.data() || {}
        const status: BaileysStatus =
          data.status === 'connected' || data.status === 'qr' || data.status === 'connecting'
            ? data.status
            : 'disconnected'
        setConnectionInfo({
          status,
          qrDataUrl: data.qrDataUrl || null,
          pairingCode: data.pairingCode || null,
          connectedPhone: data.connectedPhone || null,
          connectedName: data.connectedName || null,
          lastError: data.lastError || null,
          updatedAtMillis: data.updatedAtMillis,
        })
        onStatusChange?.(status)
      },
      () => {}
    )

    return () => unsub()
  }, [business.id, authUid, onStatusChange])

  // Suscripción en tiempo real a reglas de mensajes automáticos
  useEffect(() => {
    if (!business.id || !authUid) return

    const unsub = onSnapshot(
      collection(db, 'businesses', business.id, 'whatsappAutoReplies'),
      (snap) => {
        const total = snap.size
        const active = snap.docs.filter((d) => d.data()?.enabled !== false).length
        setAutoRepliesStats({ total, active })
      },
      () => {}
    )

    return () => unsub()
  }, [business.id, authUid])

  // Suscripción en tiempo real a la configuración del Agente de IA
  useEffect(() => {
    if (!business.id || !authUid) return

    const unsub = onSnapshot(
      doc(db, 'businesses', business.id, 'aiAgentConfig', 'settings'),
      (snap) => {
        const data = snap.exists() ? snap.data() || {} : {}
        setAiAgentState({
          enabled: Boolean(data.enabled),
          mode: data.mode === 'auto_reply' ? 'auto_reply' : 'suggest_only',
        })
      },
      () => {}
    )

    return () => unsub()
  }, [business.id, authUid])

  const isConnected = connectionInfo.status === 'connected'
  const isConnecting = connectionInfo.status === 'qr' || connectionInfo.status === 'connecting'

  const content = (
    <div className="divide-y divide-[#E8E1D3]/70">
      {/* 1. Conexión de cuenta de WhatsApp */}
      <div className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h4 className="text-sm font-bold text-[#1F1A17]">Cuenta de WhatsApp</h4>
            {isConnected ? (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#465945]">
                <span className="w-1.5 h-1.5 rounded-full bg-[#465945]" />
                Conectado
              </span>
            ) : isConnecting ? (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#D57713]/12 text-[#A85D0E]">
                <span className="w-1.5 h-1.5 rounded-full bg-[#D57713] animate-pulse" />
                Esperando vinculación
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D]">
                Sin vincular
              </span>
            )}
          </div>
          <p className="text-xs font-medium text-[#6E655D] mt-1 leading-relaxed">
            {isConnected
              ? [
                  connectionInfo.connectedName,
                  connectionInfo.connectedPhone ? `+${connectionInfo.connectedPhone.replace(/^\+/, '')}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ') || 'Tu WhatsApp está vinculado y listo para recibir y enviar mensajes.'
              : 'Vincula el WhatsApp de tu tienda escaneando el código QR o con código numérico.'}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowBaileysModal(true)}
          className={`shrink-0 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-full text-xs font-bold transition-colors cursor-pointer ${
            isConnected
              ? 'bg-[#F9F5E9] hover:bg-[#F2ECE0] text-[#1F1A17] border border-[#E8E1D3]'
              : 'bg-[#C11640] hover:bg-[#A31135] text-white shadow-[0_6px_16px_rgba(193,22,64,0.2)]'
          }`}
        >
          <i className={`bi ${isConnected ? 'bi-sliders' : 'bi-qr-code-scan'} text-sm`} />
          <span>{isConnected ? 'Gestionar conexión' : 'Vincular WhatsApp'}</span>
        </button>
      </div>

      {/* 2. Mensajes automáticos */}
      <div className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h4 className="text-sm font-bold text-[#1F1A17]">Mensajes automáticos</h4>
            {autoRepliesStats.active > 0 ? (
              <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#465945]">
                {autoRepliesStats.active} {autoRepliesStats.active === 1 ? 'regla activa' : 'reglas activas'}
              </span>
            ) : (
              <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D]">
                {autoRepliesStats.total > 0 ? 'Pausados' : 'Sin reglas'}
              </span>
            )}
          </div>
          <p className="text-xs font-medium text-[#6E655D] mt-1 leading-relaxed">
            Configura mensajes de bienvenida, ausencia fuera de horario o calificación al entregar un pedido.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowAutoRepliesModal(true)}
          className="shrink-0 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-full text-xs font-bold bg-[#F9F5E9] hover:bg-[#F2ECE0] text-[#1F1A17] border border-[#E8E1D3] transition-colors cursor-pointer"
        >
          <i className="bi bi-chat-dots text-sm text-[#465945]" />
          <span>Configurar</span>
        </button>
      </div>

      {/* 3. Agente de IA */}
      <div className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h4 className="text-sm font-bold text-[#1F1A17]">Agente de IA</h4>
            {aiAgentState.enabled ? (
              <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#465945]">
                {aiAgentState.mode === 'auto_reply' ? 'Activo · Automático' : 'Activo · Sugerencias'}
              </span>
            ) : (
              <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D]">
                Inactivo
              </span>
            )}
          </div>
          <p className="text-xs font-medium text-[#6E655D] mt-1 leading-relaxed">
            Asistente inteligente para responder preguntas de clientes usando tu menú y tus instrucciones.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowAiAgentModal(true)}
          className="shrink-0 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-full text-xs font-bold bg-[#F9F5E9] hover:bg-[#F2ECE0] text-[#1F1A17] border border-[#E8E1D3] transition-colors cursor-pointer"
        >
          <i className="bi bi-stars text-sm text-[#C11640]" />
          <span>Configurar</span>
        </button>
      </div>

      {/* Modales de configuración */}
      <WhatsAppBaileysModal
        isOpen={showBaileysModal}
        businessId={business.id}
        onClose={() => setShowBaileysModal(false)}
        onStatusChange={(status) => {
          setConnectionInfo((prev) => ({ ...prev, status }))
          onStatusChange?.(status)
        }}
        onConnectionChange={setConnectionInfo}
      />
      <WhatsAppAutoRepliesModal
        isOpen={showAutoRepliesModal}
        businessId={business.id}
        onClose={() => setShowAutoRepliesModal(false)}
      />
      <AiAgentConfigModal
        isOpen={showAiAgentModal}
        businessId={business.id}
        onClose={() => setShowAiAgentModal(false)}
        onStatusChange={(enabled) => {
          setAiAgentState((prev) => ({ ...prev, enabled }))
        }}
      />
    </div>
  )

  if (embedded) {
    return content
  }

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <div>
        <p className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-[#6E655D]">
          Configuración
        </p>
        <h2 className="text-2xl font-black text-[#1F1A17] tracking-tight leading-tight mt-0.5">
          WhatsApp
        </h2>
        <p className="text-sm font-medium text-[#6E655D] mt-1 leading-relaxed">
          Vincula tu número de WhatsApp, administra respuestas automáticas y configura tu agente de IA.
        </p>
      </div>

      <div className="bg-white rounded-2xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] px-5 py-2 sm:px-7">
        {content}
      </div>
    </div>
  )
}

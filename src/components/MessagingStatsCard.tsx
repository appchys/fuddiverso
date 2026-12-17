'use client'

import React, { useEffect, useMemo, useState } from 'react'
import { collection, getDocs, limit, orderBy, query } from 'firebase/firestore'
import { db } from '@/lib/firebase'
import type { Order } from '@/types'
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from 'recharts'

export type MessagingStatsDateFilter = 'today' | 'yesterday' | '7days' | '30days' | 'custom'

interface MessagingStatsCardProps {
  businessId?: string
  filteredOrders: Order[]
  dateFilter: MessagingStatsDateFilter
  startDate?: string
  endDate?: string
}

interface RawChatMessage {
  timestampMillis?: number
  fromMe?: boolean
  source?: string
  sentByAi?: boolean
}

interface RawConversationDoc {
  id: string
  channel?: 'whatsapp' | 'instagram'
  status?: string
  phone?: string
  isRegisteredClient?: boolean
  isUnregistered?: boolean
  timestampMillis?: number
  confirmedAtMillis?: number
  confirmedOrderId?: string
  aiOrderCreated?: boolean
  aiLastRepliedAtMillis?: number
  chatHistory?: RawChatMessage[]
  sentReplies?: Array<{ timestampMillis?: number; source?: string }>
}

function getDateRangeBounds(
  dateFilter: MessagingStatsDateFilter,
  startDate?: string,
  endDate?: string
): { startMs: number; endMs: number } {
  const now = new Date()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0)
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999)

  switch (dateFilter) {
    case 'today':
      return { startMs: todayStart.getTime(), endMs: todayEnd.getTime() }
    case 'yesterday': {
      const yStart = new Date(todayStart)
      yStart.setDate(yStart.getDate() - 1)
      const yEnd = new Date(todayEnd)
      yEnd.setDate(yEnd.getDate() - 1)
      return { startMs: yStart.getTime(), endMs: yEnd.getTime() }
    }
    case '7days': {
      const s = new Date(todayStart)
      s.setDate(s.getDate() - 6)
      return { startMs: s.getTime(), endMs: todayEnd.getTime() }
    }
    case '30days': {
      const s = new Date(todayStart)
      s.setDate(s.getDate() - 29)
      return { startMs: s.getTime(), endMs: todayEnd.getTime() }
    }
    case 'custom': {
      if (startDate && endDate) {
        const sp = startDate.split('-').map(Number)
        const ep = endDate.split('-').map(Number)
        const s = new Date(sp[0], (sp[1] || 1) - 1, sp[2] || 1, 0, 0, 0, 0)
        const e = new Date(ep[0], (ep[1] || 1) - 1, ep[2] || 1, 23, 59, 59, 999)
        if (!Number.isNaN(s.getTime()) && !Number.isNaN(e.getTime())) {
          return { startMs: s.getTime(), endMs: e.getTime() }
        }
      }
      const fallback = new Date(todayStart)
      fallback.setDate(fallback.getDate() - 29)
      return { startMs: fallback.getTime(), endMs: todayEnd.getTime() }
    }
    default:
      return { startMs: todayStart.getTime(), endMs: todayEnd.getTime() }
  }
}

function normalizePhoneTail(raw?: string | null): string {
  const digits = String(raw || '').replace(/\D/g, '')
  if (digits.length < 7) return ''
  return digits.slice(-9)
}

function formatResponseDuration(avgMs: number | null): string {
  if (avgMs === null || !Number.isFinite(avgMs) || avgMs <= 0) return '—'
  const totalSec = Math.round(avgMs / 1000)
  if (totalSec < 60) return `${totalSec}s`
  const mins = totalSec / 60
  if (mins < 60) return `${mins < 10 ? mins.toFixed(1) : Math.round(mins)} min`
  const hrs = mins / 60
  return `${hrs.toFixed(1)} h`
}

function isOrderCreatedByAgent(order: any): boolean {
  return Boolean(
    order?.createdByAgent ||
      order?.orderSource === 'ai_agent' ||
      order?.source === 'whatsapp_ai_agent' ||
      order?.source === 'instagram_ai_agent' ||
      order?.aiAgent?.created
  )
}

export default function MessagingStatsCard({
  businessId,
  filteredOrders,
  dateFilter,
  startDate,
  endDate,
}: MessagingStatsCardProps) {
  const [conversations, setConversations] = useState<RawConversationDoc[]>([])
  const [loading, setLoading] = useState<boolean>(false)
  const [isMounted, setIsMounted] = useState<boolean>(false)

  useEffect(() => {
    setIsMounted(true)
  }, [])

  useEffect(() => {
    if (!businessId) return
    let isCurrent = true

    const fetchConversations = async () => {
      setLoading(true)
      try {
        const colRef = collection(db, 'businesses', businessId, 'whatsappPending')
        let snap
        try {
          snap = await getDocs(query(colRef, orderBy('timestampMillis', 'desc'), limit(600)))
        } catch {
          snap = await getDocs(query(colRef, limit(600)))
        }
        if (!isCurrent) return
        const list: RawConversationDoc[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as any),
        }))
        setConversations(list)
      } catch (err) {
        console.error('Error cargando estadísticas de conversaciones:', err)
      } finally {
        if (isCurrent) setLoading(false)
      }
    }

    fetchConversations()
    return () => {
      isCurrent = false
    }
  }, [businessId])

  const metrics = useMemo(() => {
    const { startMs, endMs } = getDateRangeBounds(dateFilter, startDate, endDate)

    // Teléfonos que hicieron pedido en el periodo
    const orderPhonesInRange = new Set<string>()
    let irisOrdersCount = 0
    let irisOrdersRevenue = 0
    let manualAdminOrdersCount = 0
    let webCheckoutOrdersCount = 0

    for (const o of filteredOrders) {
      const tail = normalizePhoneTail((o as any)?.customer?.phone || (o as any)?.customerPhone)
      if (tail) orderPhonesInRange.add(tail)

      if (isOrderCreatedByAgent(o)) {
        irisOrdersCount += 1
        irisOrdersRevenue += Number(o.total || 0)
      } else if ((o as any)?.createdByAdmin) {
        manualAdminOrdersCount += 1
      } else {
        webCheckoutOrdersCount += 1
      }
    }

    let activeConversations = 0
    let whatsappConversations = 0
    let instagramConversations = 0
    let newClientConversations = 0
    let registeredClientConversations = 0
    let conversationsWithOrder = 0
    let pendingChatsCount = 0

    let incomingMessages = 0
    let outgoingMessages = 0
    let aiReplies = 0
    let manualReplies = 0

    const responseDelaysMs: number[] = []
    const hourlyIncoming = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      label: `${String(hour).padStart(2, '0')}h`,
      count: 0,
    }))

    for (const conv of conversations) {
      const history = Array.isArray(conv.chatHistory) ? conv.chatHistory : []
      const msgsInRange = history.filter((m) => {
        const ts = Number(m?.timestampMillis || 0)
        return ts >= startMs && ts <= endMs
      })

      const convLastTs = Number(conv.timestampMillis || 0)
      const hasActivityInRange =
        msgsInRange.length > 0 || (convLastTs >= startMs && convLastTs <= endMs)

      if (!hasActivityInRange) continue

      activeConversations += 1
      const isIg = conv.channel === 'instagram' || conv.id.startsWith('ig:')
      if (isIg) instagramConversations += 1
      else whatsappConversations += 1

      if (conv.isUnregistered || conv.isRegisteredClient === false) {
        newClientConversations += 1
      } else {
        registeredClientConversations += 1
      }

      if (conv.status === 'pending') {
        pendingChatsCount += 1
      }

      const convPhoneTail = normalizePhoneTail(conv.phone || conv.id)
      const confirmedAt = Number(conv.confirmedAtMillis || 0)
      const convertedByTimestamp =
        Boolean(conv.confirmedOrderId) && confirmedAt >= startMs && confirmedAt <= endMs
      const convertedByPhone = Boolean(convPhoneTail && orderPhonesInRange.has(convPhoneTail))
      if (convertedByTimestamp || convertedByPhone) {
        conversationsWithOrder += 1
      }

      // Contar mensajes y tiempos de respuesta
      const sortedMsgs = [...msgsInRange].sort(
        (a, b) => Number(a.timestampMillis || 0) - Number(b.timestampMillis || 0)
      )

      let lastUnansweredIncomingTs: number | null = null

      for (const m of sortedMsgs) {
        const ts = Number(m.timestampMillis || 0)
        if (m.fromMe) {
          outgoingMessages += 1
          const isAi = m.source === 'ai_agent' || m.sentByAi === true
          if (isAi) aiReplies += 1
          else manualReplies += 1

          if (lastUnansweredIncomingTs !== null && ts > lastUnansweredIncomingTs) {
            const diff = ts - lastUnansweredIncomingTs
            // Ignorar respuestas después de 2 horas (suelen ser otro hilo)
            if (diff <= 2 * 60 * 60 * 1000) {
              responseDelaysMs.push(diff)
            }
            lastUnansweredIncomingTs = null
          }
        } else {
          incomingMessages += 1
          if (ts > 0) {
            const h = new Date(ts).getHours()
            if (h >= 0 && h < 24) hourlyIncoming[h].count += 1
          }
          if (lastUnansweredIncomingTs === null) {
            lastUnansweredIncomingTs = ts
          }
        }
      }
    }

    const totalMessages = incomingMessages + outgoingMessages
    const avgMessagesPerChat =
      activeConversations > 0 ? (totalMessages / activeConversations).toFixed(1) : '0'
    const aiAutomationRate =
      outgoingMessages > 0 ? Math.round((aiReplies / outgoingMessages) * 100) : 0
    const chatConversionRate =
      activeConversations > 0
        ? Math.round((conversationsWithOrder / activeConversations) * 100)
        : 0

    const avgResponseMs =
      responseDelaysMs.length > 0
        ? responseDelaysMs.reduce((acc, v) => acc + v, 0) / responseDelaysMs.length
        : null

    // Recortar horas vacías extremas para mostrar ventana útil (ej. desde 7h hasta 23h o donde haya actividad)
    const peakHourObj = hourlyIncoming.reduce(
      (best, cur) => (cur.count > best.count ? cur : best),
      hourlyIncoming[0]
    )
    const activeHours = hourlyIncoming.filter((h) => h.count > 0)
    const minHour = activeHours.length > 0 ? Math.max(0, activeHours[0].hour - 1) : 8
    const maxHour =
      activeHours.length > 0 ? Math.min(23, activeHours[activeHours.length - 1].hour + 1) : 22
    const chartData = hourlyIncoming.slice(minHour, maxHour + 1)

    return {
      activeConversations,
      whatsappConversations,
      instagramConversations,
      newClientConversations,
      registeredClientConversations,
      conversationsWithOrder,
      pendingChatsCount,
      incomingMessages,
      outgoingMessages,
      totalMessages,
      avgMessagesPerChat,
      aiReplies,
      manualReplies,
      aiAutomationRate,
      chatConversionRate,
      avgResponseLabel: formatResponseDuration(avgResponseMs),
      irisOrdersCount,
      irisOrdersRevenue,
      manualAdminOrdersCount,
      webCheckoutOrdersCount,
      chartData,
      peakHourLabel: peakHourObj.count > 0 ? `${peakHourObj.label} (${peakHourObj.count} msgs)` : 'Sin actividad',
      peakHourCount: peakHourObj.count,
    }
  }, [conversations, filteredOrders, dateFilter, startDate, endDate])

  return (
    <div className="bg-white p-6 rounded-2xl shadow-sm border border-[#E8E1D3]">
      {/* Encabezado */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6 pb-4 border-b border-[#F2ECE0]">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-[#465945] flex items-center justify-center">
            <i className="bi bi-chat-dots-fill text-xl"></i>
          </div>
          <div>
            <h3 className="text-lg font-black text-[#1F1A17] tracking-tight leading-none">
              Conversaciones por Mensajes
            </h3>
            <p className="text-xs font-medium text-[#6E655D] mt-1">
              Actividad en WhatsApp e Instagram, atención de Iris y conversión a pedidos
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {metrics.pendingChatsCount > 0 && (
            <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
              {metrics.pendingChatsCount} {metrics.pendingChatsCount === 1 ? 'pendiente' : 'pendientes'}
            </span>
          )}
          <span className="text-xs font-bold text-[#6E655D]">
            {loading ? 'Cargando...' : `${metrics.activeConversations} ${metrics.activeConversations === 1 ? 'chat' : 'chats'}`}
          </span>
        </div>
      </div>

      {/* KPIs principales */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 divide-y sm:divide-y-0 sm:divide-x divide-[#F2ECE0]">
        {/* 1. Conversaciones */}
        <div className="flex flex-col justify-between pt-3 sm:pt-0 sm:pr-4">
          <div className="flex items-center gap-2 mb-2">
            <span className="w-2.5 h-2.5 rounded-full bg-[#465945]"></span>
            <span className="text-xs font-bold uppercase tracking-wider text-[#6E655D]">
              Conversaciones
            </span>
          </div>
          <div className="text-3xl font-black text-[#1F1A17] tracking-tight leading-tight tabular-nums flex items-baseline gap-2">
            {metrics.activeConversations}
            <span className="text-xs font-bold text-[#6E655D]">activas</span>
          </div>
          <div className="text-xs text-[#6E655D] font-medium mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span>
              <i className="bi bi-whatsapp text-emerald-600 mr-1"></i>
              {metrics.whatsappConversations} WA
            </span>
            {metrics.instagramConversations > 0 && (
              <span>
                <i className="bi bi-instagram text-pink-600 mr-1"></i>
                {metrics.instagramConversations} IG
              </span>
            )}
            <span className="text-[#6E655D]/70">· {metrics.newClientConversations} nuevos</span>
          </div>
        </div>

        {/* 2. Mensajes intercambiados */}
        <div className="flex flex-col justify-between pt-4 sm:pt-0 sm:px-4">
          <div className="flex items-center gap-2 mb-2">
            <span className="w-2.5 h-2.5 rounded-full bg-sky-500"></span>
            <span className="text-xs font-bold uppercase tracking-wider text-[#6E655D]">
              Mensajes
            </span>
          </div>
          <div className="text-3xl font-black text-[#1F1A17] tracking-tight leading-tight tabular-nums flex items-baseline gap-2">
            {metrics.totalMessages}
            <span className="text-xs font-bold text-[#6E655D]">total</span>
          </div>
          <div className="text-xs text-[#6E655D] font-medium mt-2">
            {metrics.incomingMessages} recibidos · {metrics.outgoingMessages} enviados ({metrics.avgMessagesPerChat}/chat)
          </div>
        </div>

        {/* 3. Atención de Iris (IA) */}
        <div className="flex flex-col justify-between pt-4 sm:pt-0 sm:px-4">
          <div className="flex items-center gap-2 mb-2">
            <i className="bi bi-stars text-violet-600 text-xs"></i>
            <span className="text-xs font-bold uppercase tracking-wider text-[#6E655D]">
              Respuestas de Iris
            </span>
          </div>
          <div className="text-3xl font-black text-violet-700 tracking-tight leading-tight tabular-nums flex items-baseline gap-2">
            {metrics.aiAutomationRate}%
            <span className="text-xs font-bold text-[#6E655D]">({metrics.aiReplies} de {metrics.outgoingMessages})</span>
          </div>
          <div className="mt-2 space-y-1">
            <div className="w-full h-1.5 rounded-full bg-[#F2ECE0] overflow-hidden flex">
              <div
                className="h-full bg-violet-600 transition-all"
                style={{ width: `${metrics.aiAutomationRate}%` }}
              />
              <div
                className="h-full bg-[#465945] transition-all"
                style={{ width: `${Math.max(0, 100 - metrics.aiAutomationRate)}%` }}
              />
            </div>
            <div className="text-[11px] text-[#6E655D] font-medium flex justify-between">
              <span>Iris: {metrics.aiReplies}</span>
              <span>Tienda: {metrics.manualReplies} · Resp: {metrics.avgResponseLabel}</span>
            </div>
          </div>
        </div>

        {/* 4. Conversión a Pedidos */}
        <div className="flex flex-col justify-between pt-4 sm:pt-0 sm:pl-4">
          <div className="flex items-center gap-2 mb-2">
            <span className="w-2.5 h-2.5 rounded-full bg-[#C11640]"></span>
            <span className="text-xs font-bold uppercase tracking-wider text-[#6E655D]">
              Conversión del Chat
            </span>
          </div>
          <div className="text-3xl font-black text-[#C11640] tracking-tight leading-tight tabular-nums flex items-baseline gap-2">
            {metrics.chatConversionRate}%
            <span className="text-xs font-bold text-[#6E655D]">
              ({metrics.conversationsWithOrder}/{metrics.activeConversations})
            </span>
          </div>
          <div className="text-xs text-[#6E655D] font-medium mt-2">
            <span className="font-bold text-violet-700">Iris creó {metrics.irisOrdersCount}</span>{' '}
            {metrics.irisOrdersCount === 1 ? 'pedido' : 'pedidos'} (${metrics.irisOrdersRevenue.toFixed(2)})
          </div>
        </div>
      </div>

      {/* Fila inferior: Actividad por hora + Origen de pedidos */}
      <div className="mt-6 pt-5 border-t border-[#F2ECE0] grid grid-cols-1 lg:grid-cols-3 gap-6 items-center">
        <div className="lg:col-span-2">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold uppercase tracking-wider text-[#6E655D]">
              Mensajes recibidos por hora
            </span>
            <span className="text-xs font-semibold text-[#1F1A17]">
              Hora pico: <span className="text-[#465945] font-bold">{metrics.peakHourLabel}</span>
            </span>
          </div>
          <div className="h-36 w-full">
            {isMounted && metrics.incomingMessages > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={metrics.chartData} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 10, fill: '#6E655D' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 10, fill: '#6E655D' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: '#F9F5E9' }}
                    contentStyle={{
                      borderRadius: '12px',
                      border: '1px solid #E8E1D3',
                      fontSize: '12px',
                    }}
                    formatter={(value: any) => [`${value} mensajes`, 'Recibidos']}
                  />
                  <Bar dataKey="count" radius={[6, 6, 0, 0]} maxBarSize={24}>
                    {metrics.chartData.map((entry) => (
                      <Cell
                        key={entry.hour}
                        fill={
                          entry.count === metrics.peakHourCount && entry.count > 0
                            ? '#C11640'
                            : '#465945'
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center rounded-xl bg-[#F9F5E9] text-xs font-medium text-[#6E655D]">
                Sin mensajes entrantes registrados en este periodo
              </div>
            )}
          </div>
        </div>

        {/* Origen de pedidos del periodo */}
        <div className="rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] p-4 space-y-2.5">
          <div className="text-xs font-bold uppercase tracking-wider text-[#6E655D]">
            Pedidos por canal ({filteredOrders.length})
          </div>
          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#1F1A17]">
                <i className="bi bi-stars text-violet-600"></i>
                Agente Iris (Chat)
              </span>
              <span className="font-black text-violet-700 tabular-nums">
                {metrics.irisOrdersCount}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#1F1A17]">
                <i className="bi bi-person-badge text-[#465945]"></i>
                Manual (Tienda)
              </span>
              <span className="font-black text-[#1F1A17] tabular-nums">
                {metrics.manualAdminOrdersCount}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#1F1A17]">
                <i className="bi bi-globe2 text-[#C11640]"></i>
                Tienda Web (Catálogo)
              </span>
              <span className="font-black text-[#1F1A17] tabular-nums">
                {metrics.webCheckoutOrdersCount}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

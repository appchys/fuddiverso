import { NextRequest, NextResponse } from 'next/server'
import { ensureAdminAuth, ensureAdminDb } from '@/lib/firebase-admin'
import { generateAiChatReply, settleAiOrderBeforeSend, type ChatHistoryEntry } from '@/lib/ai-chat-agent'
import { updateAiAgentLogOutcome } from '@/lib/ai-agent-logs'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 30

async function verifyBusinessAccess(
  req: NextRequest,
  businessId: string
): Promise<{ ok: true; uid: string } | { ok: false; response: NextResponse }> {
  const adminAuth = ensureAdminAuth()
  const adminDb = ensureAdminDb()

  if (!adminAuth || !adminDb) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Servicio de autenticación no disponible' }, { status: 500 }),
    }
  }

  const authHeader = req.headers.get('authorization') || ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
  if (!token) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'No autenticado' }, { status: 401 }),
    }
  }

  let decoded: any
  try {
    decoded = await adminAuth.verifyIdToken(token)
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Sesión inválida o expirada' }, { status: 401 }),
    }
  }

  const uid = String(decoded?.uid || '')
  const email = String(decoded?.email || '').trim().toLowerCase()
  const tokenBusinessId = String(decoded?.businessId || '').trim()

  const bizSnap = await adminDb.collection('businesses').doc(businessId).get()
  if (!bizSnap.exists) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Negocio no encontrado' }, { status: 404 }),
    }
  }

  const biz = bizSnap.data() || {}
  const ownerId = String(biz.ownerId || '')
  const bizEmail = String(biz.email || '').trim().toLowerCase()
  const adminEmails: string[] = Array.isArray(biz.adminEmails)
    ? biz.adminEmails.map((e: any) => String(e || '').trim().toLowerCase())
    : []
  const administrators: any[] = Array.isArray(biz.administrators) ? biz.administrators : []

  const isAuthorized =
    (uid && ownerId && uid === ownerId) ||
    (tokenBusinessId && tokenBusinessId === businessId) ||
    (email && bizEmail && email === bizEmail) ||
    (email && adminEmails.includes(email)) ||
    administrators.some(
      (a) =>
        (uid && a?.uid && String(a.uid) === uid) ||
        (email && a?.email && String(a.email).trim().toLowerCase() === email)
    )

  if (!isAuthorized) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'No tienes permiso para usar el agente de IA de esta tienda' },
        { status: 403 }
      ),
    }
  }

  return { ok: true, uid }
}

function mergeClientAndServerChatHistory(
  serverHistory: ChatHistoryEntry[],
  clientHistory: ChatHistoryEntry[]
): ChatHistoryEntry[] {
  const merged: ChatHistoryEntry[] = []
  const seenIds = new Set<string>()

  const pushEntry = (entry: ChatHistoryEntry) => {
    if (!entry || typeof entry !== 'object') return
    const text = String(entry.text || '').trim()
    const hasMedia = Boolean(entry.mediaUrl || entry.mediaType)
    if (!text && !hasMedia) return

    const id = String(entry.id || '').trim()
    if (id && seenIds.has(id)) return

    const ts = Number(entry.timestampMillis || 0)
    const fromMe = Boolean(entry.fromMe)
    // Evitar duplicados entre mensajes optimistas del cliente (web_/pending_) y el mensaje ya guardado en Firestore
    const isNearDuplicate = merged.some((existing) => {
      if (Boolean(existing.fromMe) !== fromMe) return false
      const existingText = String(existing.text || '').trim()
      if (!text || existingText !== text) return false
      const existingTs = Number(existing.timestampMillis || 0)
      return ts > 0 && existingTs > 0 && Math.abs(existingTs - ts) < 25_000
    })
    if (isNearDuplicate) return

    if (id) seenIds.add(id)
    merged.push(entry)
  }

  for (const item of serverHistory) pushEntry(item)
  for (const item of clientHistory) pushEntry(item)

  return merged.sort((a, b) => Number(a?.timestampMillis || 0) - Number(b?.timestampMillis || 0))
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const businessId = String(body?.businessId || '').trim()
    const docId = String(body?.docId || '').trim()
    const testMessage = typeof body?.testMessage === 'string' ? body.testMessage.trim() : ''
    const channel: 'whatsapp' | 'instagram' = body?.channel === 'instagram' ? 'instagram' : 'whatsapp'
    let customerName = typeof body?.customerName === 'string' ? body.customerName.trim() : ''
    let customerPhone = typeof body?.customerPhone === 'string' ? body.customerPhone.trim() : ''
    let customerClientId = typeof body?.customerClientId === 'string' ? body.customerClientId.trim() : ''
    let confirmedOrderId = typeof body?.confirmedOrderId === 'string' ? body.confirmedOrderId.trim() : ''
    const clientChatHistory: ChatHistoryEntry[] = Array.isArray(body?.chatHistory) ? body.chatHistory : []
    let chatHistory: ChatHistoryEntry[] = clientChatHistory

    if (!businessId) {
      return NextResponse.json({ error: 'businessId es requerido' }, { status: 400 })
    }

    const authCheck = await verifyBusinessAccess(req, businessId)
    if (!authCheck.ok) return authCheck.response

    // Leer SIEMPRE el documento fresco de Firestore cuando viene docId (y no es test),
    // para garantizar historial completo (mensajes manuales desde WhatsApp móvil/web/Android,
    // mensajes citados, transcripciones de audio, análisis de imágenes, orden confirmada, etc.)
    const adminDb = ensureAdminDb()
    let loadedConversationData: Record<string, any> | null = null
    if (docId && !testMessage && adminDb) {
      const convSnap = await adminDb
        .collection('businesses')
        .doc(businessId)
        .collection('whatsappPending')
        .doc(docId)
        .get()
        .catch(() => null)
      if (convSnap?.exists) {
        const data = convSnap.data() || {}
        loadedConversationData = data
        const serverHistory: ChatHistoryEntry[] = Array.isArray(data.chatHistory) ? data.chatHistory : []
        if (serverHistory.length > 0) {
          chatHistory = mergeClientAndServerChatHistory(serverHistory, clientChatHistory)
        }
        // Usar exclusivamente el nombre verificado de Fuddi (fuddiClientName); nunca el nick de WhatsApp
        const verifiedFuddiName = String(data.fuddiClientName || '').trim()
        customerName = verifiedFuddiName || (data.isRegisteredClient ? customerName : '')
        if (!customerPhone) {
          customerPhone = String(data.phone || data.rawPhone || '').trim()
        }
        if (!customerClientId) {
          customerClientId = String(data.fuddiClientId || '').trim()
        }
        if (!confirmedOrderId && data.confirmedOrderId) {
          confirmedOrderId = String(data.confirmedOrderId).trim()
        }
      }
    }

    const result = await generateAiChatReply({
      businessId,
      chatHistory,
      customerName: customerName || undefined,
      customerPhone: customerPhone || undefined,
      customerClientId: customerClientId || undefined,
      confirmedOrderId: confirmedOrderId || undefined,
      conversationId: docId || undefined,
      conversationData: loadedConversationData,
      existingPreorderState:
        loadedConversationData?.preorderState && typeof loadedConversationData.preorderState === 'object'
          ? loadedConversationData.preorderState
          : null,
      channel,
      source: testMessage ? 'test' : 'manual_suggest',
      configOverride: body?.configOverride && typeof body.configOverride === 'object' ? body.configOverride : undefined,
      testMessage: testMessage || undefined,
      extractPreorder: Boolean(docId && !testMessage),
    })

    if (!result.ok) {
      return NextResponse.json(result, { status: 422 })
    }

    // Al generar una respuesta con ✨ en una conversación real:
    // 1) Reactivar inmediatamente el agente IA en el chat (despausar y actualizar aiResumedAtMillis
    //    para que siga respondiendo automáticamente los siguientes mensajes del cliente).
    // 2) Persistir preorden / cliente creado si aplica.
    let aiResumed = false
    let finalReply = result.reply
    let orderIssue: { reason: string; detail?: string } | undefined
    if (docId && !testMessage && adminDb) {
      const settled = await settleAiOrderBeforeSend({
        businessId,
        conversationId: docId,
        channel,
        reply: result.reply || '',
        preorderState: result.preorderState,
        customerName: result.createdClient?.nombres || (customerName || undefined),
        customerPhone: result.createdClient?.celular || customerPhone,
        customerClientId: result.createdClient?.id || customerClientId,
      })
      finalReply = settled.reply
      if (settled.handedOff) {
        orderIssue = {
          reason: settled.issueReason || settled.orderResult?.reason || 'unknown',
          ...(settled.orderResult?.detail ? { detail: settled.orderResult.detail } : {}),
        }
      }

      const resumedNowMs = Date.now()
      const convUpdates: Record<string, any> = {
        aiPaused: false,
        aiPausedUntilMillis: null,
        aiPausedBy: null,
        aiResumedAtMillis: resumedNowMs,
        ...(result.createdClient
          ? {
              fuddiClientId: result.createdClient.id,
              fuddiClientName: result.createdClient.nombres,
              displayName: result.createdClient.nombres,
              effectiveName: result.createdClient.nombres,
              isRegisteredClient: true,
              isUnregistered: false,
            }
          : {}),
        ...settled.conversationUpdates,
      }

      await adminDb
        .collection('businesses')
        .doc(businessId)
        .collection('whatsappPending')
        .doc(docId)
        .set(convUpdates, { merge: true })
        .then(() => {
          aiResumed = !settled.handedOff
        })
        .catch(() => {})

      if (result.logId && (settled.createdOrderId || settled.handedOff)) {
        const handoffReason = settled.issueReason || settled.orderResult?.reason || 'unknown'
        void updateAiAgentLogOutcome({
          businessId,
          logId: result.logId,
          createdOrderId: settled.createdOrderId,
          ...(settled.handedOff
            ? {
                statusDetail: `Handoff por bloqueo al crear orden: ${handoffReason}${
                  settled.orderResult?.detail ? ` (${settled.orderResult.detail})` : ''
                }`,
              }
            : {}),
        })
      }
    }

    return NextResponse.json({
      ...result,
      ...(finalReply !== undefined ? { reply: finalReply } : {}),
      ...(aiResumed ? { aiResumed: true } : {}),
      ...(orderIssue ? { orderIssue } : {}),
    })
  } catch (err: any) {
    console.error('[API POST /api/ai-agent/reply] Error:', err)
    return NextResponse.json(
      { ok: false, error: err?.message || 'Error generando respuesta con IA' },
      { status: 500 }
    )
  }
}

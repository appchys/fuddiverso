import { NextRequest, NextResponse } from 'next/server'
import { ensureAdminAuth, ensureAdminDb } from '@/lib/firebase-admin'
import { createOrderFromAiPreorder, generateAiChatReply, type ChatHistoryEntry } from '@/lib/ai-chat-agent'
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
    let chatHistory: ChatHistoryEntry[] = Array.isArray(body?.chatHistory) ? body.chatHistory : []

    if (!businessId) {
      return NextResponse.json({ error: 'businessId es requerido' }, { status: 400 })
    }

    const authCheck = await verifyBusinessAccess(req, businessId)
    if (!authCheck.ok) return authCheck.response

    // Si faltan datos o historial, leerlos de Firestore usando docId
    if ((chatHistory.length === 0 || !customerPhone || !customerClientId || !confirmedOrderId) && docId) {
      const adminDb = ensureAdminDb()
      if (adminDb) {
        const convSnap = await adminDb
          .collection('businesses')
          .doc(businessId)
          .collection('whatsappPending')
          .doc(docId)
          .get()
          .catch(() => null)
        if (convSnap?.exists) {
          const data = convSnap.data() || {}
          if (chatHistory.length === 0 && Array.isArray(data.chatHistory)) {
            chatHistory = data.chatHistory
          }
          if (!customerName) {
            customerName = String(data.fuddiClientName || data.effectiveName || data.displayName || '').trim()
          }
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
    }

    const result = await generateAiChatReply({
      businessId,
      chatHistory,
      customerName: customerName || undefined,
      customerPhone: customerPhone || undefined,
      customerClientId: customerClientId || undefined,
      confirmedOrderId: confirmedOrderId || undefined,
      conversationId: docId || undefined,
      channel,
      source: testMessage ? 'test' : 'manual_suggest',
      configOverride: body?.configOverride && typeof body.configOverride === 'object' ? body.configOverride : undefined,
      testMessage: testMessage || undefined,
      extractPreorder: Boolean(docId && !testMessage),
    })

    if (!result.ok) {
      return NextResponse.json(result, { status: 422 })
    }

    // Si el agente detectó o actualizó datos de la preorden o creó el cliente, persistirlos en la conversación para que el chat web se actualice en tiempo real
    if (docId && (result.preorderState !== undefined || result.createdClient)) {
      const adminDb = ensureAdminDb()
      if (adminDb) {
        await adminDb
          .collection('businesses')
          .doc(businessId)
          .collection('whatsappPending')
          .doc(docId)
          .set(
            {
              ...(result.preorderState !== undefined ? { preorderState: result.preorderState } : {}),
              ...(result.createdClient
                ? {
                    fuddiClientId: result.createdClient.id,
                    fuddiClientName: result.createdClient.nombres,
                    effectiveName: result.createdClient.nombres,
                    isUnregistered: false,
                  }
                : {}),
            },
            { merge: true }
          )
          .catch(() => {})

        // Cuando la IA ya reunió todos los datos, crear la orden sin requerir el check manual.
        // La función valida integridad y evita duplicados por conversación.
        if (result.preorderState) {
          const orderRes = await createOrderFromAiPreorder({
            businessId,
            conversationId: docId,
            channel,
            preorderState: result.preorderState,
            customerName: result.createdClient?.nombres || customerName,
            customerPhone: result.createdClient?.celular || customerPhone,
            customerClientId: result.createdClient?.id || customerClientId,
          }).catch((err) => {
            console.warn('[AI Agent] No se pudo crear orden automática:', err)
            return null
          })
          const resolvedOrderId =
            typeof orderRes === 'string' && orderRes.trim()
              ? orderRes.trim()
              : orderRes && (orderRes as any).orderId
                ? String((orderRes as any).orderId)
                : ''
          if (resolvedOrderId && result.logId) {
            void updateAiAgentLogOutcome({
              businessId,
              logId: result.logId,
              createdOrderId: resolvedOrderId,
            })
          }
        }
      }
    }

    return NextResponse.json(result)
  } catch (err: any) {
    console.error('[API POST /api/ai-agent/reply] Error:', err)
    return NextResponse.json(
      { ok: false, error: err?.message || 'Error generando respuesta con IA' },
      { status: 500 }
    )
  }
}

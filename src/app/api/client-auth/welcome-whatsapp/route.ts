import { NextRequest, NextResponse } from 'next/server'
import { FieldValue } from 'firebase-admin/firestore'
import { ensureAdminDb } from '@/lib/firebase-admin'
import {
  ADMIN_WHATSAPP_SESSION_ID,
  getWhatsAppBaileysManager,
} from '@/lib/whatsapp-baileys-manager'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 30

const WORKER_URL = (process.env.WHATSAPP_WORKER_URL || '').trim().replace(/\/+$/, '')
const WORKER_SECRET = (process.env.WHATSAPP_WORKER_SECRET || '').trim()

function buildWelcomeMessage(name: string): string {
  const firstName = name.trim().split(/\s+/)[0] || ''
  const greeting = firstName ? `¡Hola ${firstName}!` : '¡Hola!'
  return (
    `${greeting} 🎉 Bienvenido/a a *Fuddi* 🍽️\n\n` +
    `Tu cuenta ya quedó vinculada a tu número. Desde ahora puedes gestionar tus datos, seguir tus pedidos y descubrir más tiendas locales.\n\n` +
    `Entra a Fuddi aquí 👇\n` +
    `https://www.fuddi.shop`
  )
}

async function sendViaAdminWhatsApp(phone: string, text: string, replyId: string) {
  if (WORKER_URL) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 25_000)
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      }
      if (WORKER_SECRET) {
        headers['x-worker-secret'] = WORKER_SECRET
      }

      const res = await fetch(`${WORKER_URL}/bridge`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'send',
          businessId: ADMIN_WHATSAPP_SESSION_ID,
          docId: '',
          phone,
          text,
          replyId,
        }),
        cache: 'no-store',
        signal: controller.signal,
      })

      const raw = await res.text()
      let parsed: any = {}
      try {
        parsed = raw ? JSON.parse(raw) : {}
      } catch {
        parsed = { error: raw }
      }

      if (!res.ok || parsed?.ok === false) {
        return {
          ok: false,
          error: parsed?.error || `Worker respondió ${res.status}`,
        }
      }
      return { ok: true }
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Error conectando con worker WA' }
    } finally {
      clearTimeout(timer)
    }
  }

  const manager = getWhatsAppBaileysManager()
  const result = await manager.sendOutgoingMessage(
    ADMIN_WHATSAPP_SESSION_ID,
    '',
    phone,
    text,
    replyId
  )
  return { ok: Boolean(result?.ok), error: result?.error }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const rawPhone = String(body?.phone || '').trim()
    const name = String(body?.name || '').trim()
    const clientId = String(body?.clientId || '').trim()

    const digits = rawPhone.replace(/\D/g, '')
    if (digits.length < 9 || digits.length > 15) {
      return NextResponse.json(
        { ok: false, error: 'Número de teléfono inválido' },
        { status: 400 }
      )
    }

    const adminDb = ensureAdminDb()
    let clientRef: FirebaseFirestore.DocumentReference | null = null

    if (adminDb && clientId) {
      clientRef = adminDb.collection('clients').doc(clientId)
      const snap = await clientRef.get()
      if (snap.exists) {
        const data = snap.data() || {}
        // Evitar envíos duplicados si ya se envió la bienvenida anteriormente
        if (data.welcomeWhatsAppSentAt) {
          return NextResponse.json({ ok: true, alreadySent: true })
        }
      }
    }

    const text = buildWelcomeMessage(name)
    const replyId = `welcome_client_${clientId || digits}_${Date.now()}`
    const sendResult = await sendViaAdminWhatsApp(digits, text, replyId)

    if (sendResult.ok && clientRef) {
      await clientRef
        .set(
          {
            welcomeWhatsAppSentAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        )
        .catch(() => {})
    }

    if (!sendResult.ok) {
      console.warn('[API /api/client-auth/welcome-whatsapp] No se pudo enviar WA:', sendResult.error)
      return NextResponse.json(
        { ok: false, sent: false, error: sendResult.error || 'No se pudo enviar WhatsApp' },
        { status: 200 }
      )
    }

    return NextResponse.json({ ok: true, sent: true })
  } catch (err: any) {
    console.error('[API /api/client-auth/welcome-whatsapp] Error:', err)
    return NextResponse.json(
      { ok: false, error: err?.message || 'Error interno' },
      { status: 500 }
    )
  }
}

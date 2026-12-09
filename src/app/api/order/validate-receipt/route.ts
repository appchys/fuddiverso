import { NextRequest, NextResponse } from 'next/server'
import { ensureAdminDb } from '@/lib/firebase-admin'
import {
  ChatImageAnalysisError,
  validateCheckoutOrderReceipt,
} from '@/lib/ai-receipt-validator'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 30

const MAX_ORDER_AGE_MS = 48 * 60 * 60 * 1000

function isTrustedReceiptUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    return (
      host === 'firebasestorage.googleapis.com' ||
      host === 'storage.googleapis.com' ||
      host.endsWith('.firebasestorage.app') ||
      host.endsWith('.googleusercontent.com')
    )
  } catch {
    return false
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const orderId = String(body?.orderId || '').trim()

    if (!orderId || orderId.length > 64) {
      return NextResponse.json({ error: 'orderId es requerido' }, { status: 400 })
    }

    const adminDb = ensureAdminDb()
    if (!adminDb) {
      return NextResponse.json(
        { error: 'Base de datos no disponible' },
        { status: 500 }
      )
    }

    const orderSnap = await adminDb.collection('orders').doc(orderId).get()
    if (!orderSnap.exists) {
      return NextResponse.json({ error: 'Orden no encontrada' }, { status: 404 })
    }

    const orderData = orderSnap.data() || {}
    const receiptUrl = String(orderData?.payment?.receiptImageUrl || '').trim()
    if (!receiptUrl) {
      return NextResponse.json(
        { ok: false, skipped: true, reason: 'no_receipt_image' },
        { status: 200 }
      )
    }

    if (!isTrustedReceiptUrl(receiptUrl)) {
      return NextResponse.json(
        { error: 'URL de comprobante no autorizada' },
        { status: 400 }
      )
    }

    const createdAtMs =
      typeof orderData?.createdAt?.toMillis === 'function'
        ? orderData.createdAt.toMillis()
        : typeof orderData?.createdAt?.seconds === 'number'
        ? orderData.createdAt.seconds * 1000
        : Date.now()

    if (Date.now() - createdAtMs > MAX_ORDER_AGE_MS) {
      return NextResponse.json(
        { ok: false, skipped: true, reason: 'order_too_old' },
        { status: 200 }
      )
    }

    const result = await validateCheckoutOrderReceipt({ orderId, force: false })

    console.log('[API /api/order/validate-receipt] Resultado:', {
      orderId,
      ok: result.ok,
      alreadyValidated: result.alreadyValidated,
      paymentStatus: result.paymentStatus,
      amount: result.validation?.amount ?? null,
      bankName: result.validation?.bankName ?? null,
      reason: result.reason,
    })

    return NextResponse.json({
      ok: result.ok,
      orderId: result.orderId,
      alreadyValidated: Boolean(result.alreadyValidated),
      paymentStatus: result.paymentStatus || null,
      classification: result.classification || null,
      validation: result.validation || null,
      reason: result.reason || null,
    })
  } catch (err: any) {
    console.error('[API /api/order/validate-receipt] Error:', err)
    if (err instanceof ChatImageAnalysisError) {
      return NextResponse.json({ error: err.message }, { status: 502 })
    }
    return NextResponse.json(
      { error: err?.message || 'Error interno validando comprobante' },
      { status: 500 }
    )
  }
}

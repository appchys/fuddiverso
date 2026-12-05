import { NextRequest, NextResponse } from 'next/server'
import { FieldValue } from 'firebase-admin/firestore'
import { ensureAdminAuth, ensureAdminDb } from '@/lib/firebase-admin'

/** Documento de Firestore del buzón de WhatsApp del Administrador (/admin/messages) */
const ADMIN_INBOX_DOC_ID = 'fuddi_admin'

/**
 * Concede al usuario autenticado (Google) acceso al buzón de Mensajes de /admin
 * agregando su email a businesses/fuddi_admin.inboxAdminEmails, de modo que las reglas
 * de Firestore (isBusinessMember → isAdminInboxMember) le permitan leer/escribir whatsappPending, etc.
 *
 * Si se define FUDDI_ADMIN_INBOX_EMAILS (lista separada por comas), solo esos emails pueden obtener acceso.
 */
export async function POST(req: NextRequest) {
  try {
    if ((req.headers.get('x-fuddi-admin') || '').trim() !== 'authenticated') {
      return NextResponse.json({ error: 'Se requiere sesión de Administrador' }, { status: 401 })
    }

    const adminAuth = ensureAdminAuth()
    const adminDb = ensureAdminDb()
    if (!adminAuth || !adminDb) {
      return NextResponse.json({ error: 'Firebase Admin no disponible' }, { status: 500 })
    }

    const authHeader = req.headers.get('authorization') || ''
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
    if (!token) {
      return NextResponse.json({ error: 'Inicia sesión con Google' }, { status: 401 })
    }

    const decoded = await adminAuth.verifyIdToken(token)
    const email = String(decoded?.email || '').trim().toLowerCase()
    if (!email) {
      return NextResponse.json({ error: 'La cuenta no tiene email' }, { status: 400 })
    }

    const allowList = String(process.env.FUDDI_ADMIN_INBOX_EMAILS || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
    if (allowList.length > 0 && !allowList.includes(email)) {
      return NextResponse.json(
        { error: 'Este email no está autorizado para el buzón de Administrador' },
        { status: 403 }
      )
    }

    await adminDb
      .collection('businesses')
      .doc(ADMIN_INBOX_DOC_ID)
      .set(
        {
          isAdminInbox: true,
          inboxAdminEmails: FieldValue.arrayUnion(email),
        },
        { merge: true }
      )

    return NextResponse.json({ ok: true, email })
  } catch (err: any) {
    console.error('[API /api/admin/messages-access] Error:', err)
    return NextResponse.json({ error: err?.message || 'Error interno' }, { status: 500 })
  }
}

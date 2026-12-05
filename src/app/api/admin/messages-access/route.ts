import { NextRequest, NextResponse } from 'next/server'
import { FieldValue } from 'firebase-admin/firestore'
import { ensureAdminAuth, ensureAdminDb } from '@/lib/firebase-admin'

/** Documento de Firestore del buzón de WhatsApp del Administrador (/admin/messages) */
const ADMIN_INBOX_DOC_ID = 'fuddi_admin'

/** Correos de administradores autorizados por defecto (pueden sobrescribirse con FUDDI_ADMIN_INBOX_EMAILS) */
const DEFAULT_ADMIN_EMAILS = ['fuddi.ec@gmail.com', 'appchys.ec@gmail.com']

/**
 * Verifica que el usuario autenticado con Google pertenezca a FUDDI_ADMIN_INBOX_EMAILS
 * y le concede acceso en Firestore al buzón de Mensajes de /admin (businesses/fuddi_admin).
 */
export async function POST(req: NextRequest) {
  try {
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

    const envList = String(process.env.FUDDI_ADMIN_INBOX_EMAILS || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)

    const allowList = envList.length > 0 ? envList : DEFAULT_ADMIN_EMAILS

    if (!allowList.includes(email)) {
      return NextResponse.json(
        { error: 'Este correo no está autorizado para acceder al Panel Admin' },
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

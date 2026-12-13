import crypto from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { FieldValue } from 'firebase-admin/firestore'
import { ensureAdminAuth, ensureAdminDb, uploadWhatsAppMediaToStorage } from '@/lib/firebase-admin'
import { ADMIN_WHATSAPP_SESSION_ID } from '@/lib/whatsapp-baileys-manager'
import { injectWhatsAppStickerExif } from '@/lib/webp-sticker-exif'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function toSafeDocId(raw: unknown): string {
  const id = String(raw || '').trim()
  if (id === ADMIN_WHATSAPP_SESSION_ID || id === 'fuddi_admin') return 'fuddi_admin'
  return id.replace(/^_+/, '').replace(/_+$/, '') || id
}

async function verifyBusinessAccess(
  req: NextRequest,
  safeBusinessId: string
): Promise<{ ok: true; uid: string } | { ok: false; response: NextResponse }> {
  const adminAuth = ensureAdminAuth()
  const adminDb = ensureAdminDb()

  if (safeBusinessId === 'fuddi_admin') {
    const adminHeader = (req.headers.get('x-fuddi-admin') || '').trim()
    if (adminHeader === 'authenticated') {
      return { ok: true, uid: 'fuddi-admin' }
    }
    const authHeader = req.headers.get('authorization') || ''
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
    if (token && adminAuth) {
      try {
        const decoded = await adminAuth.verifyIdToken(token)
        return { ok: true, uid: String(decoded?.uid || 'fuddi-admin') }
      } catch {
        // continuar a 401
      }
    }
    return {
      ok: false,
      response: NextResponse.json({ error: 'No autorizado' }, { status: 401 }),
    }
  }

  if (!adminAuth || !adminDb) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Servicio de autenticación no disponible' },
        { status: 500 }
      ),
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

  const bizSnap = await adminDb.collection('businesses').doc(safeBusinessId).get()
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
    (tokenBusinessId && tokenBusinessId === safeBusinessId) ||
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
      response: NextResponse.json({ error: 'Sin permiso para este negocio' }, { status: 403 }),
    }
  }

  return { ok: true, uid }
}

export async function GET(req: NextRequest) {
  try {
    const safeBusinessId = toSafeDocId(req.nextUrl.searchParams.get('businessId'))
    if (!safeBusinessId) {
      return NextResponse.json({ error: 'businessId es requerido' }, { status: 400 })
    }

    const authCheck = await verifyBusinessAccess(req, safeBusinessId)
    if (!authCheck.ok) return authCheck.response

    const db = ensureAdminDb()
    if (!db) {
      return NextResponse.json({ error: 'Base de datos no disponible' }, { status: 500 })
    }

    const snap = await db
      .collection('businesses')
      .doc(safeBusinessId)
      .collection('savedStickers')
      .orderBy('lastUsedAtMillis', 'desc')
      .limit(120)
      .get()

    const stickers = snap.docs
      .map((d) => {
        const data = d.data() || {}
        return {
          id: d.id,
          url: String(data.url || ''),
          mimetype: String(data.mimetype || 'image/webp'),
          isAnimated: Boolean(data.isAnimated),
          createdAtMillis: Number(data.createdAtMillis || 0),
          lastUsedAtMillis: Number(data.lastUsedAtMillis || 0),
          useCount: Number(data.useCount || 1),
        }
      })
      .filter((s) => Boolean(s.url))

    return NextResponse.json({ ok: true, stickers })
  } catch (err: any) {
    console.error('[API GET /api/whatsapp/stickers] Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Error cargando stickers guardados' },
      { status: 500 }
    )
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const safeBusinessId = toSafeDocId(body?.businessId)
    const webpBase64 = typeof body?.webpBase64 === 'string' ? body.webpBase64.trim() : ''
    const url = String(body?.url || '').trim()
    const stickerIdParam = String(body?.stickerId || '').trim()
    const mimetype = String(body?.mimetype || 'image/webp').trim()
    const isAnimated = Boolean(body?.isAnimated)

    if (!safeBusinessId) {
      return NextResponse.json({ error: 'businessId es requerido' }, { status: 400 })
    }
    if (!webpBase64 && !url && !stickerIdParam) {
      return NextResponse.json({ error: 'webpBase64, url o stickerId es requerido' }, { status: 400 })
    }

    const authCheck = await verifyBusinessAccess(req, safeBusinessId)
    if (!authCheck.ok) return authCheck.response

    const db = ensureAdminDb()
    if (!db) {
      return NextResponse.json({ error: 'Base de datos no disponible' }, { status: 500 })
    }

    const now = Date.now()
    const colRef = db
      .collection('businesses')
      .doc(safeBusinessId)
      .collection('savedStickers')

    // Modo creación de sticker nuevo desde imagen arrastrada (con EXIF de WhatsApp)
    if (webpBase64) {
      const cleanB64 = webpBase64.replace(/^data:[^;]+;base64,/i, '')
      const rawBuffer = Buffer.from(cleanB64, 'base64')
      if (rawBuffer.length === 0 || rawBuffer.length > 3 * 1024 * 1024) {
        return NextResponse.json(
          { error: 'Imagen WebP inválida o demasiado grande (máx. 3 MB)' },
          { status: 400 }
        )
      }
      const isWebp =
        rawBuffer.length >= 12 &&
        rawBuffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        rawBuffer.subarray(8, 12).toString('ascii') === 'WEBP'
      if (!isWebp) {
        return NextResponse.json(
          { error: 'El sticker debe estar en formato WebP válido' },
          { status: 400 }
        )
      }

      const description = String(body?.description || '').trim().slice(0, 128)
      const publisher = String(body?.publisher || 'Fuddi').trim().slice(0, 64)
      const saveToLibrary = body?.saveToLibrary !== false
      const detectedAnimated =
        isAnimated ||
        rawBuffer.includes(Buffer.from('ANIM')) ||
        rawBuffer.includes(Buffer.from('ANMF'))

      const finalBuffer = injectWhatsAppStickerExif(rawBuffer, {
        packName: description || publisher || 'Fuddi',
        publisher: publisher || 'Fuddi',
      })

      const stickerHash = crypto
        .createHash('sha256')
        .update(finalBuffer)
        .digest('hex')
        .slice(0, 24)

      const uploadedUrl = await uploadWhatsAppMediaToStorage({
        businessId: safeBusinessId,
        fileName: `sticker_${stickerHash}.webp`,
        buffer: finalBuffer,
        contentType: 'image/webp',
      })
      if (!uploadedUrl) {
        return NextResponse.json(
          { error: 'No se pudo subir el sticker a Storage' },
          { status: 500 }
        )
      }

      if (saveToLibrary) {
        await colRef.doc(stickerHash).set(
          {
            id: stickerHash,
            url: uploadedUrl,
            mimetype: 'image/webp',
            isAnimated: detectedAnimated,
            description,
            publisher,
            source: 'created',
            createdAtMillis: now,
            lastUsedAtMillis: now,
            useCount: 1,
          },
          { merge: true }
        )
      }

      return NextResponse.json({
        ok: true,
        id: stickerHash,
        url: uploadedUrl,
        description,
        isAnimated: detectedAnimated,
      })
    }

    const docId =
      stickerIdParam ||
      crypto.createHash('sha256').update(url).digest('hex').slice(0, 24)
    const docRef = colRef.doc(docId)
    const snap = await docRef.get()

    if (snap.exists) {
      await docRef.update({
        lastUsedAtMillis: now,
        useCount: FieldValue.increment(1),
      })
    } else if (url) {
      await docRef.set({
        id: docId,
        url,
        mimetype,
        isAnimated,
        source: 'manual',
        createdAtMillis: now,
        lastUsedAtMillis: now,
        useCount: 1,
      })
    }

    return NextResponse.json({ ok: true, id: docId })
  } catch (err: any) {
    console.error('[API POST /api/whatsapp/stickers] Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Error guardando sticker' },
      { status: 500 }
    )
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const safeBusinessId = toSafeDocId(req.nextUrl.searchParams.get('businessId'))
    const stickerId = String(req.nextUrl.searchParams.get('stickerId') || '').trim()

    if (!safeBusinessId || !stickerId) {
      return NextResponse.json({ error: 'businessId y stickerId son requeridos' }, { status: 400 })
    }

    const authCheck = await verifyBusinessAccess(req, safeBusinessId)
    if (!authCheck.ok) return authCheck.response

    const db = ensureAdminDb()
    if (!db) {
      return NextResponse.json({ error: 'Base de datos no disponible' }, { status: 500 })
    }

    await db
      .collection('businesses')
      .doc(safeBusinessId)
      .collection('savedStickers')
      .doc(stickerId)
      .delete()

    return NextResponse.json({ ok: true })
  } catch (err: any) {
    console.error('[API DELETE /api/whatsapp/stickers] Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Error eliminando sticker' },
      { status: 500 }
    )
  }
}

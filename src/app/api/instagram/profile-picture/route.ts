import { NextRequest, NextResponse } from 'next/server'
import { refreshInstagramConversationProfilePicture } from '@/lib/instagram-messaging'

export const dynamic = 'force-dynamic'

/**
 * POST /api/instagram/profile-picture
 * Obtiene y guarda en Storage la foto de perfil de un contacto de Instagram DM.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const businessId = String(body?.businessId || '').trim()
    const docId = String(body?.docId || '').trim()
    const igUserId = String(body?.igUserId || '').trim() || undefined
    const force = Boolean(body?.force)

    if (!businessId || !docId) {
      return NextResponse.json(
        { ok: false, error: 'businessId y docId son requeridos' },
        { status: 400 }
      )
    }

    const result = await refreshInstagramConversationProfilePicture({
      businessId,
      docId,
      igUserId,
      force,
    })

    return NextResponse.json(result)
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Error al obtener foto de perfil de Instagram' },
      { status: 500 }
    )
  }
}

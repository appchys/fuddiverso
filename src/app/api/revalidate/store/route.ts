import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { ensureAdminDb } from '@/lib/firebase-admin'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    let username = typeof body?.username === 'string' ? body.username.trim() : ''
    const businessId = typeof body?.businessId === 'string' ? body.businessId.trim() : ''

    if (!username && businessId) {
      const adminDb = ensureAdminDb()
      if (adminDb) {
        const snap = await adminDb.collection('businesses').doc(businessId).get()
        if (snap.exists) {
          const data = snap.data()
          if (typeof data?.username === 'string') {
            username = data.username.trim()
          }
        }
      }
    }

    revalidateTag('stores')
    if (username) {
      revalidateTag(`store:${username.toLowerCase()}`)
      revalidatePath(`/${username}`)
    }

    return NextResponse.json({ ok: true, username: username || null })
  } catch (error) {
    console.error('[revalidate/store] Error revalidando tienda:', error)
    return NextResponse.json({ ok: false }, { status: 200 })
  }
}

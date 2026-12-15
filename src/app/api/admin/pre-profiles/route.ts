import { NextRequest, NextResponse } from 'next/server'
import { FieldValue } from 'firebase-admin/firestore'
import { ensureAdminDb } from '@/lib/firebase-admin'
import { verifyAdminRequest } from '@/lib/admin-auth'

const COLLECTION = 'restaurantPreProfiles'

export interface RestaurantPreProfile {
  id: string
  name: string
  category: string
  sector: string
  address: string
  phone: string
  email: string
  image: string
  location: { lat: number; lng: number } | null
  source: 'manual' | 'openstreetmap'
  osmId: string
  googlePlaceId: string
  published: boolean
  updatedAt?: string
}

function sanitizeString(val: unknown, maxLen = 240): string {
  return typeof val === 'string' ? val.trim().slice(0, maxLen) : ''
}

function sanitizeLocation(raw: any): { lat: number; lng: number } | null {
  const lat = Number(raw?.lat)
  const lng = Number(raw?.lng)
  if (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    (Math.abs(lat) > 0.0001 || Math.abs(lng) > 0.0001)
  ) {
    return { lat, lng }
  }
  return null
}

function docToPreProfile(id: string, data: Record<string, any>): RestaurantPreProfile {
  return {
    id,
    name: String(data.name || ''),
    category: String(data.category || 'Restaurante'),
    sector: String(data.sector || ''),
    address: String(data.address || ''),
    phone: String(data.phone || ''),
    email: String(data.email || ''),
    image: String(data.image || ''),
    location: sanitizeLocation(data.location),
    source: data.source === 'openstreetmap' ? 'openstreetmap' : 'manual',
    osmId: String(data.osmId || ''),
    googlePlaceId: String(data.googlePlaceId || ''),
    published: data.published !== false,
    updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : undefined,
  }
}

export async function GET(req: NextRequest) {
  const authResult = await verifyAdminRequest(req)
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status })
  }

  const adminDb = ensureAdminDb()
  if (!adminDb) {
    return NextResponse.json({ error: 'Firebase Admin no disponible' }, { status: 500 })
  }

  try {
    const snap = await adminDb.collection(COLLECTION).get()
    const profiles: RestaurantPreProfile[] = []
    snap.forEach((docSnap) => {
      profiles.push(docToPreProfile(docSnap.id, docSnap.data() || {}))
    })

    profiles.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    return NextResponse.json({ ok: true, profiles })
  } catch (err: any) {
    console.error('[API /api/admin/pre-profiles] GET Error:', err)
    return NextResponse.json({ error: err?.message || 'Error al cargar pre-perfiles' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const authResult = await verifyAdminRequest(req)
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status })
  }

  const adminDb = ensureAdminDb()
  if (!adminDb) {
    return NextResponse.json({ error: 'Firebase Admin no disponible' }, { status: 500 })
  }

  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }

  // Soporta guardar un solo pre-perfil o un lote (items[])
  const rawItems: any[] = Array.isArray(body?.items) ? body.items.slice(0, 50) : [body]
  const saved: RestaurantPreProfile[] = []

  try {
    const batch = adminDb.batch()

    for (const item of rawItems) {
      const name = sanitizeString(item?.name, 140)
      if (!name) continue

      const source: 'manual' | 'openstreetmap' =
        item?.source === 'openstreetmap' ? 'openstreetmap' : 'manual'
      const osmId = sanitizeString(item?.osmId, 80)
      const requestedId = sanitizeString(item?.id, 100).replace(/\//g, '_')

      const docId =
        requestedId ||
        (source === 'openstreetmap' && osmId
          ? `osm_${osmId.replace(/[^a-zA-Z0-9_-]/g, '_')}`
          : adminDb.collection(COLLECTION).doc().id)

      const docRef = adminDb.collection(COLLECTION).doc(docId)
      const payload = {
        name,
        category: sanitizeString(item?.category, 60) || 'Restaurante',
        sector: sanitizeString(item?.sector, 80),
        address: sanitizeString(item?.address, 240),
        phone: sanitizeString(item?.phone, 40),
        email: sanitizeString(item?.email, 120),
        image: sanitizeString(item?.image, 500),
        location: sanitizeLocation(item?.location),
        source,
        osmId,
        googlePlaceId: sanitizeString(item?.googlePlaceId, 120),
        published: item?.published !== false,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: authResult.email,
      }

      batch.set(docRef, payload, { merge: true })
      saved.push({
        id: docId,
        ...payload,
        updatedAt: new Date().toISOString(),
      })
    }

    if (saved.length === 0) {
      return NextResponse.json({ error: 'Debes indicar al menos el nombre del restaurante' }, { status: 400 })
    }

    await batch.commit()
    return NextResponse.json({ ok: true, profiles: saved, count: saved.length })
  } catch (err: any) {
    console.error('[API /api/admin/pre-profiles] POST Error:', err)
    return NextResponse.json({ error: err?.message || 'Error al guardar pre-perfil' }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  const authResult = await verifyAdminRequest(req)
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status })
  }

  const adminDb = ensureAdminDb()
  if (!adminDb) {
    return NextResponse.json({ error: 'Firebase Admin no disponible' }, { status: 500 })
  }

  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }

  const id = sanitizeString(body?.id, 120)
  if (!id || id.includes('/')) {
    return NextResponse.json({ error: 'ID inválido' }, { status: 400 })
  }

  const updateData: Record<string, any> = {
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: authResult.email,
  }

  if (typeof body.published === 'boolean') updateData.published = body.published
  if (typeof body.name === 'string' && body.name.trim()) updateData.name = sanitizeString(body.name, 140)
  if (typeof body.category === 'string') updateData.category = sanitizeString(body.category, 60) || 'Restaurante'
  if (typeof body.sector === 'string') updateData.sector = sanitizeString(body.sector, 80)
  if (typeof body.address === 'string') updateData.address = sanitizeString(body.address, 240)
  if (typeof body.phone === 'string') updateData.phone = sanitizeString(body.phone, 40)
  if (typeof body.email === 'string') updateData.email = sanitizeString(body.email, 120)
  if (typeof body.image === 'string') updateData.image = sanitizeString(body.image, 500)
  if (body.location !== undefined) updateData.location = sanitizeLocation(body.location)

  try {
    await adminDb.collection(COLLECTION).doc(id).set(updateData, { merge: true })
    return NextResponse.json({ ok: true, id })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Error al actualizar pre-perfil' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  const authResult = await verifyAdminRequest(req)
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status })
  }

  const adminDb = ensureAdminDb()
  if (!adminDb) {
    return NextResponse.json({ error: 'Firebase Admin no disponible' }, { status: 500 })
  }

  const id = req.nextUrl.searchParams.get('id')?.trim() || ''
  if (!id || id.includes('/')) {
    return NextResponse.json({ error: 'ID inválido' }, { status: 400 })
  }

  try {
    await adminDb.collection(COLLECTION).doc(id).delete()
    return NextResponse.json({ ok: true, id })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Error al eliminar pre-perfil' }, { status: 500 })
  }
}

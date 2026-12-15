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
  whatsapp?: string
  email: string
  website?: string
  instagram?: string
  facebook?: string
  description?: string
  openingHours?: string[]
  priceLevel?: string
  services?: string[]
  googleMapsUri?: string
  rating?: number | null
  userRatingCount?: number | null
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

function sanitizeStringArray(val: unknown, maxItems = 20, maxItemLen = 120): string[] {
  if (!Array.isArray(val)) return []
  return val
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim().slice(0, maxItemLen))
    .slice(0, maxItems)
}

function sanitizeNumberOrNull(val: unknown, min = 0, max = 1000000): number | null {
  if (val === null || val === undefined || val === '') return null
  const n = Number(val)
  if (!Number.isFinite(n) || n < min || n > max) return null
  return n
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
    whatsapp: String(data.whatsapp || ''),
    email: String(data.email || ''),
    website: String(data.website || ''),
    instagram: String(data.instagram || ''),
    facebook: String(data.facebook || ''),
    description: String(data.description || ''),
    openingHours: sanitizeStringArray(data.openingHours, 14, 140),
    priceLevel: String(data.priceLevel || ''),
    services: sanitizeStringArray(data.services, 20, 60),
    googleMapsUri: String(data.googleMapsUri || ''),
    rating: sanitizeNumberOrNull(data.rating, 0, 5),
    userRatingCount: sanitizeNumberOrNull(data.userRatingCount, 0, 10000000),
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
        whatsapp: sanitizeString(item?.whatsapp, 40),
        email: sanitizeString(item?.email, 120),
        website: sanitizeString(item?.website, 300),
        instagram: sanitizeString(item?.instagram, 200),
        facebook: sanitizeString(item?.facebook, 200),
        description: sanitizeString(item?.description, 500),
        openingHours: sanitizeStringArray(item?.openingHours, 14, 140),
        priceLevel: sanitizeString(item?.priceLevel, 10),
        services: sanitizeStringArray(item?.services, 20, 60),
        googleMapsUri: sanitizeString(item?.googleMapsUri, 400),
        rating: sanitizeNumberOrNull(item?.rating, 0, 5),
        userRatingCount: sanitizeNumberOrNull(item?.userRatingCount, 0, 10000000),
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
  if (typeof body.whatsapp === 'string') updateData.whatsapp = sanitizeString(body.whatsapp, 40)
  if (typeof body.email === 'string') updateData.email = sanitizeString(body.email, 120)
  if (typeof body.website === 'string') updateData.website = sanitizeString(body.website, 300)
  if (typeof body.instagram === 'string') updateData.instagram = sanitizeString(body.instagram, 200)
  if (typeof body.facebook === 'string') updateData.facebook = sanitizeString(body.facebook, 200)
  if (typeof body.description === 'string') updateData.description = sanitizeString(body.description, 500)
  if (Array.isArray(body.openingHours)) updateData.openingHours = sanitizeStringArray(body.openingHours, 14, 140)
  if (typeof body.priceLevel === 'string') updateData.priceLevel = sanitizeString(body.priceLevel, 10)
  if (Array.isArray(body.services)) updateData.services = sanitizeStringArray(body.services, 20, 60)
  if (typeof body.googleMapsUri === 'string') updateData.googleMapsUri = sanitizeString(body.googleMapsUri, 400)
  if (body.rating !== undefined) updateData.rating = sanitizeNumberOrNull(body.rating, 0, 5)
  if (body.userRatingCount !== undefined) updateData.userRatingCount = sanitizeNumberOrNull(body.userRatingCount, 0, 10000000)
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

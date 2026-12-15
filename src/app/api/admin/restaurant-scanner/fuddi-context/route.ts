import { NextRequest, NextResponse } from 'next/server'
import { FieldValue } from 'firebase-admin/firestore'
import { ensureAdminDb } from '@/lib/firebase-admin'
import { verifyAdminRequest } from '@/lib/admin-auth'
import {
  FuddiStoreLite,
  normalizePhoneForMatch,
  ProspectStatus,
} from '@/lib/restaurant-scanner-match'

const PROSPECT_COLLECTION = 'restaurantProspectStatuses'
const VALID_STATUSES = new Set<ProspectStatus>([
  'none',
  'contacted',
  'negotiating',
  'discarded',
])

function isValidCoord(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    Math.abs(lat) > 0.0001 &&
    Math.abs(lng) > 0.0001
  )
}

function parseLatLong(raw: unknown): { lat: number; lng: number } | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  const patterns = [
    /[?&]q=(-?\d+\.?\d*),(-?\d+\.?\d*)/,
    /\/place\/(-?\d+\.?\d*),(-?\d+\.?\d*)/,
    /@(-?\d+\.?\d*),(-?\d+\.?\d*)/,
  ]
  for (const regex of patterns) {
    const match = trimmed.match(regex)
    if (match) {
      const lat = parseFloat(match[1])
      const lng = parseFloat(match[2])
      if (isValidCoord(lat, lng)) return { lat, lng }
    }
  }

  const clean = trimmed.replace(/[()[\]\s]/g, '')
  const parts = clean.split(',')
  if (parts.length === 2) {
    const lat = parseFloat(parts[0])
    const lng = parseFloat(parts[1])
    if (isValidCoord(lat, lng)) return { lat, lng }
  }
  return null
}

function extractCoords(data: Record<string, any>): { lat: number; lng: number } | null {
  const fromPickup = parseLatLong(data?.pickupSettings?.latlong)
  if (fromPickup) return fromPickup

  const ml = data?.mapLocation
  if (ml && typeof ml.lat === 'number' && typeof ml.lng === 'number' && isValidCoord(ml.lat, ml.lng)) {
    return { lat: ml.lat, lng: ml.lng }
  }
  return null
}

/**
 * GET: Devuelve el directorio ligero de tiendas de Fuddi + estados de prospección por placeId.
 */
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
    const [businessesSnap, prospectsSnap] = await Promise.all([
      adminDb.collection('businesses').get(),
      adminDb.collection(PROSPECT_COLLECTION).get(),
    ])

    const stores: FuddiStoreLite[] = []
    businessesSnap.forEach((docSnap) => {
      if (docSnap.id === 'fuddi_admin') return
      const data = docSnap.data() || {}
      if (data.isAdminInbox) return

      const coords = extractCoords(data)
      const phone = String(data.phone || '')
      const image = String(data.image || '')

      stores.push({
        id: docSnap.id,
        name: String(data.name || 'Sin nombre'),
        username: String(data.username || ''),
        phone,
        normalizedPhone: normalizePhoneForMatch(phone),
        googlePlaceId: String(data.googlePlaceId || ''),
        coords,
        isActive: data.isActive !== false,
        isHidden: Boolean(data.isHidden),
        hasImage: Boolean(image.trim()),
        hasLocation: Boolean(coords),
        image,
      })
    })

    const prospectStatuses: Record<string, ProspectStatus> = {}
    prospectsSnap.forEach((docSnap) => {
      const status = docSnap.data()?.status as ProspectStatus
      if (VALID_STATUSES.has(status) && status !== 'none') {
        prospectStatuses[docSnap.id] = status
      }
    })

    return NextResponse.json({
      ok: true,
      stores,
      prospectStatuses,
    })
  } catch (err: any) {
    console.error('[API /api/admin/restaurant-scanner/fuddi-context] GET Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Error al cargar tiendas de Fuddi' },
      { status: 500 }
    )
  }
}

/**
 * PATCH:
 * - action: 'set_status' -> Guarda estado de prospección indexado únicamente por placeId (cumple ToS).
 * - action: 'link_place_id' -> Vincula googlePlaceId a una tienda existente en businesses/{businessId}.
 */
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

  const action = String(body?.action || '')

  if (action === 'set_status') {
    const placeId = String(body?.placeId || '').trim()
    const status = String(body?.status || '') as ProspectStatus
    if (!placeId || placeId.includes('/') || !VALID_STATUSES.has(status)) {
      return NextResponse.json({ error: 'Parámetros inválidos' }, { status: 400 })
    }

    try {
      const docRef = adminDb.collection(PROSPECT_COLLECTION).doc(placeId)
      if (status === 'none') {
        await docRef.delete()
      } else {
        await docRef.set(
          {
            status,
            updatedAt: FieldValue.serverTimestamp(),
            updatedBy: authResult.email,
          },
          { merge: true }
        )
      }
      return NextResponse.json({ ok: true, placeId, status })
    } catch (err: any) {
      return NextResponse.json({ error: err?.message || 'No se pudo guardar el estado' }, { status: 500 })
    }
  }

  if (action === 'link_place_id') {
    const businessId = String(body?.businessId || '').trim()
    const placeId = String(body?.placeId || '').trim()
    if (!businessId || !placeId || businessId.includes('/') || placeId.includes('/')) {
      return NextResponse.json({ error: 'Parámetros inválidos' }, { status: 400 })
    }

    try {
      await adminDb.collection('businesses').doc(businessId).set(
        {
          googlePlaceId: placeId,
        },
        { merge: true }
      )
      return NextResponse.json({ ok: true, businessId, placeId })
    } catch (err: any) {
      return NextResponse.json({ error: err?.message || 'No se pudo vincular la tienda' }, { status: 500 })
    }
  }

  return NextResponse.json({ error: 'Acción no soportada' }, { status: 400 })
}

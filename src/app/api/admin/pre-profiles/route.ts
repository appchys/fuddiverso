import { NextRequest, NextResponse } from 'next/server'
import { FieldValue } from 'firebase-admin/firestore'
import { ensureAdminDb, uploadRestaurantPreProfileImage } from '@/lib/firebase-admin'
import { verifyAdminRequest } from '@/lib/admin-auth'
import {
  sanitizeOtherLinks,
  sanitizeWhatsAppList,
  slugifyPreProfileName,
  type PreProfileOtherLink,
} from '@/lib/pre-profiles'

const COLLECTION = 'restaurantPreProfiles'
const GOOGLE_PHOTO_NAME_REGEX = /^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/

export type GoogleMapsLinkStatus = 'not_suggested' | 'copied' | 'pending' | 'approved'

const VALID_MAPS_LINK_STATUSES = new Set<GoogleMapsLinkStatus>([
  'not_suggested',
  'copied',
  'pending',
  'approved',
])

function sanitizeMapsLinkStatus(val: unknown): GoogleMapsLinkStatus {
  return typeof val === 'string' && VALID_MAPS_LINK_STATUSES.has(val as GoogleMapsLinkStatus)
    ? (val as GoogleMapsLinkStatus)
    : 'not_suggested'
}

export interface RestaurantPreProfile {
  id: string
  slug: string
  googleMapsLinkStatus?: GoogleMapsLinkStatus
  googleMapsLinkUpdatedAt?: string
  internationalPhone?: string
  shortAddress?: string
  businessStatus?: string
  photoAttribution?: { displayName: string; uri: string } | null
  name: string
  category: string
  sector: string
  address: string
  phone: string
  whatsapp?: string
  whatsapps?: string[]
  email: string
  website?: string
  instagram?: string
  facebook?: string
  tiktok?: string
  otherLinks?: PreProfileOtherLink[]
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

function isGooglePhotoUri(image: URL): boolean {
  return (
    image.protocol === 'https:' &&
    (image.hostname === 'googleusercontent.com' || image.hostname.endsWith('.googleusercontent.com'))
  )
}

function isScannedPhotoReference(image: string): boolean {
  try {
    const imageUrl = new URL(image, 'https://fuddi.shop')
    return imageUrl.pathname === '/api/admin/restaurant-scanner/photo' || isGooglePhotoUri(imageUrl)
  } catch {
    return false
  }
}

async function cacheScannedPhoto(image: string, profileId: string): Promise<string | null> {
  let photoUri = ''
  let imageUrl: URL
  try {
    imageUrl = new URL(image, 'https://fuddi.shop')
  } catch {
    return null
  }
  if (imageUrl.pathname === '/api/admin/restaurant-scanner/photo') {
    const photoName = imageUrl.searchParams.get('name') || ''
    if (!GOOGLE_PHOTO_NAME_REGEX.test(photoName)) return null

    const apiKey = process.env.GOOGLE_MAPS_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
    if (!apiKey) return null

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 10000)
    try {
      const metadataResponse = await fetch(
        `https://places.googleapis.com/v1/${photoName}/media?maxWidthPx=800&maxHeightPx=800&skipHttpRedirect=true`,
        {
          headers: {
            'X-Goog-Api-Key': apiKey,
            'X-Goog-Maps-Solution-ID': 'gmp_git_agentskills_v1',
          },
          signal: controller.signal,
          cache: 'no-store',
        }
      )
      if (!metadataResponse.ok) return null

      const metadata = await metadataResponse.json().catch(() => null)
      photoUri = typeof metadata?.photoUri === 'string' ? metadata.photoUri : ''
    } catch (err) {
      console.warn('[API /api/admin/pre-profiles] No se pudo obtener la foto de Google:', err)
      return null
    } finally {
      clearTimeout(timeout)
    }
  } else if (isGooglePhotoUri(imageUrl)) {
    photoUri = imageUrl.toString()
  } else {
    return null
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10000)
  try {
    if (!photoUri) return null
    const photoUrl = new URL(photoUri)
    if (!isGooglePhotoUri(photoUrl)) return null

    const photoResponse = await fetch(photoUrl, {
      signal: controller.signal,
      cache: 'no-store',
    })
    if (!photoResponse.ok) return null

    const contentType = (photoResponse.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
    if (!contentType.startsWith('image/')) return null

    const bytes = await photoResponse.arrayBuffer()
    if (!bytes.byteLength || bytes.byteLength > 3 * 1024 * 1024) return null

    return await uploadRestaurantPreProfileImage({
      profileId,
      buffer: Buffer.from(bytes),
      contentType,
    })
  } catch (err) {
    console.warn('[API /api/admin/pre-profiles] No se pudo almacenar la foto del escáner:', err)
    return null
  } finally {
    clearTimeout(timeout)
  }
}

function docToPreProfile(id: string, data: Record<string, any>): RestaurantPreProfile {
  const name = String(data.name || '')
  const rawSlug = String(data.slug || '').trim()
  return {
    id,
    slug: rawSlug,
    googleMapsLinkStatus: sanitizeMapsLinkStatus(data.googleMapsLinkStatus),
    googleMapsLinkUpdatedAt: data.googleMapsLinkUpdatedAt?.toDate
      ? data.googleMapsLinkUpdatedAt.toDate().toISOString()
      : undefined,
    internationalPhone: String(data.internationalPhone || ''),
    shortAddress: String(data.shortAddress || ''),
    businessStatus: String(data.businessStatus || ''),
    photoAttribution:
      data.photoAttribution && typeof data.photoAttribution === 'object'
        ? {
            displayName: String(data.photoAttribution.displayName || ''),
            uri: String(data.photoAttribution.uri || ''),
          }
        : null,
    name,
    category: String(data.category || 'Restaurante'),
    sector: String(data.sector || ''),
    address: String(data.address || ''),
    phone: String(data.phone || ''),
    whatsapp: String(data.whatsapp || ''),
    whatsapps: sanitizeWhatsAppList(data.whatsapps, data.whatsapp, data.phone),
    email: String(data.email || ''),
    website: String(data.website || ''),
    instagram: String(data.instagram || ''),
    facebook: String(data.facebook || ''),
    tiktok: String(data.tiktok || ''),
    otherLinks: sanitizeOtherLinks(data.otherLinks),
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

  if (body?.action === 'check-maps-link') {
    const id = sanitizeString(body?.id, 120)
    if (!id || id.includes('/')) {
      return NextResponse.json({ error: 'ID de pre-perfil inválido' }, { status: 400 })
    }

    try {
      const profileRef = adminDb.collection(COLLECTION).doc(id)
      const profileSnap = await profileRef.get()
      if (!profileSnap.exists) {
        return NextResponse.json({ error: 'No se encontró el pre-perfil' }, { status: 404 })
      }

      const data = profileSnap.data() || {}
      const googlePlaceId = sanitizeString(data.googlePlaceId, 120).replace(/^places\//, '')
      const slug = sanitizeString(data.slug, 120).toLowerCase()
      if (!googlePlaceId) {
        return NextResponse.json(
          { error: 'Este pre-perfil no tiene googlePlaceId para verificar en Google Maps.' },
          { status: 400 }
        )
      }

      const apiKey = process.env.GOOGLE_MAPS_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
      if (!apiKey) {
        return NextResponse.json({ error: 'Falta configurar la clave de Google Maps en el servidor.' }, { status: 500 })
      }

      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 10000)
      let placeData: any = null
      try {
        const placeResponse = await fetch(
          `https://places.googleapis.com/v1/places/${encodeURIComponent(googlePlaceId)}?languageCode=es&regionCode=EC`,
          {
            headers: {
              'X-Goog-Api-Key': apiKey,
              'X-Goog-FieldMask': 'websiteUri',
              'X-Goog-Maps-Solution-ID': 'gmp_git_agentskills_v1',
            },
            signal: controller.signal,
            cache: 'no-store',
          }
        )
        placeData = await placeResponse.json().catch(() => null)
        if (!placeResponse.ok) {
          return NextResponse.json(
            { error: placeData?.error?.message || 'Google Places no pudo consultar la ficha.' },
            { status: 502 }
          )
        }
      } finally {
        clearTimeout(timeout)
      }

      const websiteUri = typeof placeData?.websiteUri === 'string' ? placeData.websiteUri.trim() : ''
      const normalizedWebsite = websiteUri.toLowerCase()
      const approved = Boolean(
        normalizedWebsite &&
          normalizedWebsite.includes('fuddi.shop') &&
          (!slug || normalizedWebsite.includes(slug))
      )

      if (approved) {
        await profileRef.set(
          {
            googleMapsLinkStatus: 'approved',
            googleMapsLinkUpdatedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
            updatedBy: authResult.email,
          },
          { merge: true }
        )
      }

      const updatedSnap = await profileRef.get()
      return NextResponse.json({
        ok: true,
        approved,
        websiteUri,
        profile: docToPreProfile(updatedSnap.id, updatedSnap.data() || {}),
      })
    } catch (err: any) {
      console.error('[API /api/admin/pre-profiles] check-maps-link Error:', err)
      return NextResponse.json(
        { error: err?.message || 'Error al verificar el enlace en Google Maps' },
        { status: 500 }
      )
    }
  }

  if (body?.action === 'refresh-image') {
    const id = sanitizeString(body?.id, 120)
    if (!id || id.includes('/')) {
      return NextResponse.json({ error: 'ID de pre-perfil inválido' }, { status: 400 })
    }

    try {
      const profileRef = adminDb.collection(COLLECTION).doc(id)
      const profileSnap = await profileRef.get()
      if (!profileSnap.exists) {
        return NextResponse.json({ error: 'No se encontró el pre-perfil' }, { status: 404 })
      }

      const googlePlaceId = sanitizeString(profileSnap.data()?.googlePlaceId, 120).replace(/^places\//, '')
      if (!googlePlaceId) {
        return NextResponse.json(
          { error: 'Este pre-perfil no tiene un identificador de Google Places para buscar su imagen.' },
          { status: 400 }
        )
      }

      const apiKey = process.env.GOOGLE_MAPS_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
      if (!apiKey) {
        return NextResponse.json({ error: 'Falta configurar la clave de Google Maps en el servidor.' }, { status: 500 })
      }

      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 10000)
      let placeData: any = null
      try {
        const placeResponse = await fetch(
          `https://places.googleapis.com/v1/places/${encodeURIComponent(googlePlaceId)}?languageCode=es&regionCode=EC`,
          {
            headers: {
              'X-Goog-Api-Key': apiKey,
              'X-Goog-FieldMask': 'photos',
              'X-Goog-Maps-Solution-ID': 'gmp_git_agentskills_v1',
            },
            signal: controller.signal,
            cache: 'no-store',
          }
        )
        placeData = await placeResponse.json().catch(() => null)
        if (!placeResponse.ok) {
          return NextResponse.json(
            { error: placeData?.error?.message || 'Google Places no pudo encontrar la imagen del negocio.' },
            { status: 502 }
          )
        }
      } finally {
        clearTimeout(timeout)
      }

      const firstPhoto = Array.isArray(placeData?.photos) ? placeData.photos[0] : null
      const photoName = typeof firstPhoto?.name === 'string' ? firstPhoto.name : ''
      if (!photoName || !GOOGLE_PHOTO_NAME_REGEX.test(photoName)) {
        return NextResponse.json({ error: 'Google Places no tiene una foto disponible para este negocio.' }, { status: 404 })
      }

      const image = await cacheScannedPhoto(
        `/api/admin/restaurant-scanner/photo?name=${encodeURIComponent(photoName)}`,
        id
      )
      if (!image) {
        return NextResponse.json({ error: 'No se pudo guardar la nueva imagen en Firebase Storage.' }, { status: 502 })
      }

      const firstAttribution =
        Array.isArray(firstPhoto.authorAttributions) && firstPhoto.authorAttributions.length > 0
          ? firstPhoto.authorAttributions[0]
          : null
      const photoAttribution = firstAttribution
        ? {
            displayName: sanitizeString(firstAttribution.displayName, 160),
            uri: sanitizeString(firstAttribution.uri, 400),
          }
        : profileSnap.data()?.photoAttribution || null

      await profileRef.set(
        {
          image,
          photoAttribution,
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: authResult.email,
        },
        { merge: true }
      )
      const updatedProfile = await profileRef.get()
      return NextResponse.json({
        ok: true,
        profile: docToPreProfile(updatedProfile.id, updatedProfile.data() || {}),
      })
    } catch (err: any) {
      console.error('[API /api/admin/pre-profiles] Refresh image Error:', err)
      return NextResponse.json(
        { error: err?.message || 'Error al actualizar la imagen del pre-perfil' },
        { status: 500 }
      )
    }
  }

  // Soporta guardar un solo pre-perfil o un lote (items[])
  const rawItems: any[] = Array.isArray(body?.items) ? body.items.slice(0, 50) : [body]
  const saved: RestaurantPreProfile[] = []
  let imageCacheFailed = false

  try {
    const batch = adminDb.batch()

    for (const item of rawItems) {
      const name = sanitizeString(item?.name, 140)
      if (!name) continue

      const source: 'manual' | 'openstreetmap' =
        item?.source === 'openstreetmap' ? 'openstreetmap' : 'manual'
      const osmId = sanitizeString(item?.osmId, 80)
      const requestedId = sanitizeString(item?.id, 100).replace(/\//g, '_')
      const googlePlaceId = sanitizeString(item?.googlePlaceId, 120)
      const matchingProfiles =
        source === 'manual' && googlePlaceId
          ? await adminDb.collection(COLLECTION).where('googlePlaceId', '==', googlePlaceId).limit(1).get()
          : null

      const docId =
        matchingProfiles?.docs[0]?.id ||
        requestedId ||
        (source === 'openstreetmap' && osmId
          ? `osm_${osmId.replace(/[^a-zA-Z0-9_-]/g, '_')}`
          : adminDb.collection(COLLECTION).doc().id)

      const docRef = adminDb.collection(COLLECTION).doc(docId)
      const sourceImage = sanitizeString(item?.image, 500)
      const cachedImage = sourceImage ? await cacheScannedPhoto(sourceImage, docId) : null
      if (isScannedPhotoReference(sourceImage) && !cachedImage) {
        imageCacheFailed = true
      }
      const slug =
        typeof item?.slug === 'string' && item.slug.trim()
          ? slugifyPreProfileName(item.slug)
          : source === 'manual' && item?.createSlug !== false
            ? slugifyPreProfileName(name)
            : ''
      const payload = {
        slug,
        internationalPhone: sanitizeString(item?.internationalPhone, 40),
        shortAddress: sanitizeString(item?.shortAddress, 240),
        businessStatus: sanitizeString(item?.businessStatus, 60),
        photoAttribution:
          item?.photoAttribution && typeof item.photoAttribution === 'object'
            ? {
                displayName: sanitizeString(item.photoAttribution.displayName, 160),
                uri: sanitizeString(item.photoAttribution.uri, 400),
              }
            : null,
        name,
        category: sanitizeString(item?.category, 60) || 'Restaurante',
        sector: sanitizeString(item?.sector, 80),
        address: sanitizeString(item?.address, 240),
        phone: sanitizeString(item?.phone, 40),
        whatsapp:
          sanitizeWhatsAppList(item?.whatsapps, item?.whatsapp)[0] ||
          sanitizeString(item?.whatsapp, 40),
        whatsapps: sanitizeWhatsAppList(item?.whatsapps, item?.whatsapp),
        email: sanitizeString(item?.email, 120),
        website: sanitizeString(item?.website, 300),
        instagram: sanitizeString(item?.instagram, 200),
        facebook: sanitizeString(item?.facebook, 200),
        tiktok: sanitizeString(item?.tiktok, 200),
        otherLinks: sanitizeOtherLinks(item?.otherLinks),
        description: sanitizeString(item?.description, 500),
        openingHours: sanitizeStringArray(item?.openingHours, 14, 140),
        priceLevel: sanitizeString(item?.priceLevel, 10),
        services: sanitizeStringArray(item?.services, 20, 60),
        googleMapsUri: sanitizeString(item?.googleMapsUri, 400),
        rating: sanitizeNumberOrNull(item?.rating, 0, 5),
        userRatingCount: sanitizeNumberOrNull(item?.userRatingCount, 0, 10000000),
        image: cachedImage || sourceImage,
        location: sanitizeLocation(item?.location),
        source,
        osmId,
        googlePlaceId,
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
    return NextResponse.json({ ok: true, profiles: saved, count: saved.length, imageCacheFailed })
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
  if (typeof body.googleMapsLinkStatus === 'string' && VALID_MAPS_LINK_STATUSES.has(body.googleMapsLinkStatus as GoogleMapsLinkStatus)) {
    updateData.googleMapsLinkStatus = body.googleMapsLinkStatus
    updateData.googleMapsLinkUpdatedAt = FieldValue.serverTimestamp()
  }
  if (typeof body.slug === 'string' && body.slug.trim()) {
    updateData.slug = slugifyPreProfileName(body.slug)
  }
  if (typeof body.name === 'string' && body.name.trim()) updateData.name = sanitizeString(body.name, 140)
  if (typeof body.category === 'string') updateData.category = sanitizeString(body.category, 60) || 'Restaurante'
  if (typeof body.sector === 'string') updateData.sector = sanitizeString(body.sector, 80)
  if (typeof body.address === 'string') updateData.address = sanitizeString(body.address, 240)
  if (typeof body.phone === 'string') updateData.phone = sanitizeString(body.phone, 40)
  if (typeof body.internationalPhone === 'string') updateData.internationalPhone = sanitizeString(body.internationalPhone, 40)
  if (typeof body.shortAddress === 'string') updateData.shortAddress = sanitizeString(body.shortAddress, 240)
  if (typeof body.businessStatus === 'string') updateData.businessStatus = sanitizeString(body.businessStatus, 60)
  if (body.photoAttribution && typeof body.photoAttribution === 'object') {
    updateData.photoAttribution = {
      displayName: sanitizeString(body.photoAttribution.displayName, 160),
      uri: sanitizeString(body.photoAttribution.uri, 400),
    }
  }
  if (typeof body.whatsapp === 'string') updateData.whatsapp = sanitizeString(body.whatsapp, 40)
  if (Array.isArray(body.whatsapps)) {
    const cleanList = sanitizeWhatsAppList(body.whatsapps)
    updateData.whatsapps = cleanList
    if (!updateData.whatsapp && cleanList.length > 0) {
      updateData.whatsapp = cleanList[0]
    }
  }
  if (typeof body.email === 'string') updateData.email = sanitizeString(body.email, 120)
  if (typeof body.website === 'string') updateData.website = sanitizeString(body.website, 300)
  if (typeof body.instagram === 'string') updateData.instagram = sanitizeString(body.instagram, 200)
  if (typeof body.facebook === 'string') updateData.facebook = sanitizeString(body.facebook, 200)
  if (typeof body.tiktok === 'string') updateData.tiktok = sanitizeString(body.tiktok, 200)
  if (Array.isArray(body.otherLinks)) updateData.otherLinks = sanitizeOtherLinks(body.otherLinks)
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

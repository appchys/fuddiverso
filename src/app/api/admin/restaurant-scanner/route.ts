import { NextRequest, NextResponse } from 'next/server'
import { verifyAdminRequest } from '@/lib/admin-auth'

const PLACES_NEARBY_URL = 'https://places.googleapis.com/v1/places:searchNearby'
const GMP_SOLUTION_ID = 'gmp_git_agentskills_v1'

const ALLOWED_TYPES = new Set([
  'restaurant',
  'cafe',
  'bakery',
  'bar',
  'fast_food_restaurant',
  'hamburger_restaurant',
  'pizza_restaurant',
  'seafood_restaurant',
  'ice_cream_shop',
  'coffee_shop',
  'meal_delivery',
  'meal_takeaway',
])

const FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.shortFormattedAddress',
  'places.location',
  'places.photos',
  'places.nationalPhoneNumber',
  'places.internationalPhoneNumber',
  'places.websiteUri',
  'places.googleMapsUri',
  'places.rating',
  'places.userRatingCount',
  'places.primaryTypeDisplayName',
  'places.businessStatus',
].join(',')

export async function POST(req: NextRequest) {
  const authResult = await verifyAdminRequest(req)
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status })
  }

  const apiKey = process.env.GOOGLE_MAPS_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
  if (!apiKey) {
    return NextResponse.json(
      { error: 'Falta configurar GOOGLE_MAPS_API_KEY o NEXT_PUBLIC_GOOGLE_MAPS_API_KEY en el servidor.' },
      { status: 500 }
    )
  }

  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido' }, { status: 400 })
  }

  const lat = Number(body?.lat)
  const lng = Number(body?.lng)
  const radius = Math.min(Math.max(Number(body?.radius) || 1000, 100), 50000)
  const maxResultCount = Math.min(Math.max(Math.round(Number(body?.maxResults) || 20), 1), 20)
  const rankPreference = body?.rankPreference === 'DISTANCE' ? 'DISTANCE' : 'POPULARITY'

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return NextResponse.json({ error: 'Coordenadas inválidas' }, { status: 400 })
  }

  const requestedTypes: string[] = Array.isArray(body?.types)
    ? body.types.filter((t: unknown): t is string => typeof t === 'string' && ALLOWED_TYPES.has(t))
    : []
  const includedTypes = requestedTypes.length > 0 ? requestedTypes : ['restaurant']

  try {
    const response = await fetch(PLACES_NEARBY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': FIELD_MASK,
        'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
      },
      body: JSON.stringify({
        includedTypes,
        maxResultCount,
        rankPreference,
        languageCode: 'es',
        regionCode: 'EC',
        locationRestriction: {
          circle: {
            center: {
              latitude: lat,
              longitude: lng,
            },
            radius,
          },
        },
      }),
      cache: 'no-store',
    })

    const data = await response.json().catch(() => ({}))

    if (!response.ok) {
      const apiMessage = String(data?.error?.message || '')
      const isReferrerBlocked =
        response.status === 403 &&
        (/referer|referrer/i.test(apiMessage) ||
          JSON.stringify(data?.error?.details || '').includes('API_KEY_HTTP_REFERRER_BLOCKED'))

      if (isReferrerBlocked) {
        return NextResponse.json(
          {
            error: 'La clave de Google Maps tiene restricción de dominio HTTP y requiere consulta desde navegador.',
            code: 'REFERRER_RESTRICTED',
          },
          { status: 403 }
        )
      }

      return NextResponse.json(
        {
          error:
            apiMessage ||
            `Error al consultar Places API (New) (HTTP ${response.status}). Verifica que Places API (New) esté habilitada en Google Cloud.`,
          code: data?.error?.status || `HTTP_${response.status}`,
        },
        { status: response.status }
      )
    }

    const rawPlaces: any[] = Array.isArray(data?.places) ? data.places : []

    const restaurants = rawPlaces.map((place) => {
      const firstPhoto = Array.isArray(place?.photos) && place.photos.length > 0 ? place.photos[0] : null
      const firstAttribution =
        firstPhoto && Array.isArray(firstPhoto.authorAttributions) && firstPhoto.authorAttributions.length > 0
          ? firstPhoto.authorAttributions[0]
          : null

      return {
        id: String(place?.id || ''),
        name: String(place?.displayName?.text || 'Sin nombre'),
        address: String(place?.formattedAddress || place?.shortFormattedAddress || 'Sin dirección'),
        shortAddress: String(place?.shortFormattedAddress || place?.formattedAddress || ''),
        location: {
          lat: Number(place?.location?.latitude || 0),
          lng: Number(place?.location?.longitude || 0),
        },
        phone: String(place?.nationalPhoneNumber || place?.internationalPhoneNumber || ''),
        internationalPhone: String(place?.internationalPhoneNumber || place?.nationalPhoneNumber || ''),
        websiteUri: String(place?.websiteUri || ''),
        googleMapsUri: String(place?.googleMapsUri || ''),
        rating: typeof place?.rating === 'number' ? place.rating : null,
        userRatingCount: typeof place?.userRatingCount === 'number' ? place.userRatingCount : null,
        category: String(place?.primaryTypeDisplayName?.text || 'Restaurante'),
        businessStatus: String(place?.businessStatus || ''),
        photoUrl: firstPhoto?.name
          ? `/api/admin/restaurant-scanner/photo?name=${encodeURIComponent(String(firstPhoto.name))}`
          : '',
        photoAttribution: firstAttribution
          ? {
              displayName: String(firstAttribution.displayName || ''),
              uri: String(firstAttribution.uri || ''),
            }
          : null,
        email: '',
      }
    })

    return NextResponse.json({
      ok: true,
      restaurants,
      count: restaurants.length,
    })
  } catch (err: any) {
    console.error('[API /api/admin/restaurant-scanner] Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Error inesperado al escanear restaurantes' },
      { status: 500 }
    )
  }
}

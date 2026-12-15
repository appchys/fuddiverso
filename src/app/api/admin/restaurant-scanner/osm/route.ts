import { NextRequest, NextResponse } from 'next/server'
import { verifyAdminRequest } from '@/lib/admin-auth'

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
]

const AMENITY_LABELS: Record<string, string> = {
  restaurant: 'Restaurante',
  fast_food: 'Comida rápida',
  cafe: 'Cafetería',
  bakery: 'Panadería',
  pastry: 'Pastelería',
  ice_cream: 'Heladería',
  bar: 'Bar',
  pub: 'Bar',
  coffee: 'Cafetería',
}

function buildAddressFromTags(tags: Record<string, string>): string {
  const street = [tags['addr:street'], tags['addr:housenumber']].filter(Boolean).join(' ')
  const sub = tags['addr:neighbourhood'] || tags['addr:suburb'] || tags['addr:district'] || ''
  const city = tags['addr:city'] || tags['addr:town'] || ''
  const parts = [street, sub, city].filter(Boolean)
  if (parts.length > 0) return parts.join(', ')
  return tags['addr:full'] || tags['address'] || ''
}

export async function POST(req: NextRequest) {
  const authResult = await verifyAdminRequest(req)
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status })
  }

  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }

  const lat = Number(body?.lat)
  const lng = Number(body?.lng)
  const radius = Math.min(Math.max(Math.round(Number(body?.radius) || 1000), 100), 10000)

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return NextResponse.json({ error: 'Coordenadas inválidas' }, { status: 400 })
  }

  const query = `
[out:json][timeout:18];
(
  node["amenity"~"^(restaurant|fast_food|cafe|bakery|ice_cream|bar|pub)$"](around:${radius},${lat},${lng});
  way["amenity"~"^(restaurant|fast_food|cafe|bakery|ice_cream|bar|pub)$"](around:${radius},${lat},${lng});
  node["shop"~"^(bakery|pastry|coffee)$"](around:${radius},${lat},${lng});
  way["shop"~"^(bakery|pastry|coffee)$"](around:${radius},${lat},${lng});
);
out center 60;
`.trim()

  let lastError = 'No se pudo consultar OpenStreetMap en este momento.'

  for (const endpoint of OVERPASS_ENDPOINTS) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 16000)
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'User-Agent': 'FuddiLocalDirectory/1.0 (https://fuddi.shop)',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
        cache: 'no-store',
      })
      clearTimeout(timeout)

      if (!res.ok) {
        lastError = `OpenStreetMap devolvió HTTP ${res.status}`
        continue
      }

      const data = await res.json().catch(() => null)
      const elements: any[] = Array.isArray(data?.elements) ? data.elements : []

      const seen = new Set<string>()
      const restaurants = elements
        .map((el) => {
          const tags: Record<string, string> = el?.tags || {}
          const name = String(tags.name || '').trim()
          if (!name) return null

          const elLat = Number(el?.lat ?? el?.center?.lat)
          const elLng = Number(el?.lon ?? el?.center?.lon)
          if (!Number.isFinite(elLat) || !Number.isFinite(elLng)) return null

          const osmId = `${el.type}/${el.id}`
          if (seen.has(osmId)) return null
          seen.add(osmId)

          const rawType = tags.amenity || tags.shop || 'restaurant'
          const category = AMENITY_LABELS[rawType] || 'Restaurante'
          const phone = String(tags['contact:whatsapp'] || tags['contact:phone'] || tags.phone || '').trim()
          const email = String(tags['contact:email'] || tags.email || '').trim()
          const websiteUri = String(tags['contact:website'] || tags.website || '').trim()
          const sector = String(
            tags['addr:neighbourhood'] || tags['addr:suburb'] || tags['addr:city'] || ''
          ).trim()
          const address = buildAddressFromTags(tags) || `${elLat.toFixed(5)}, ${elLng.toFixed(5)}`

          return {
            id: `osm_${el.type}_${el.id}`,
            osmId,
            name,
            category,
            sector,
            address,
            shortAddress: address,
            location: { lat: elLat, lng: elLng },
            phone,
            internationalPhone: phone,
            email,
            websiteUri,
            googleMapsUri: `https://www.openstreetmap.org/${el.type}/${el.id}`,
            rating: null,
            userRatingCount: null,
            businessStatus: 'OPERATIONAL',
            photoUrl: '',
            photoAttribution: null,
          }
        })
        .filter((item): item is NonNullable<typeof item> => Boolean(item))

      return NextResponse.json({
        ok: true,
        restaurants,
        count: restaurants.length,
        attribution: '© OpenStreetMap contributors (ODbL)',
      })
    } catch (err: any) {
      clearTimeout(timeout)
      lastError = err?.name === 'AbortError' ? 'Tiempo de espera agotado en OpenStreetMap' : err?.message || lastError
    }
  }

  return NextResponse.json({ error: lastError }, { status: 502 })
}

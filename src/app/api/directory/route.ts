import { NextResponse } from 'next/server'
import { ensureAdminDb } from '@/lib/firebase-admin'
import { sanitizeOtherLinks, sanitizeWhatsAppList, slugifyPreProfileName } from '@/lib/pre-profiles'

export async function GET() {
  const adminDb = ensureAdminDb()
  if (!adminDb) {
    return NextResponse.json({ ok: true, profiles: [] }, { status: 200 })
  }

  try {
    const snap = await adminDb
      .collection('restaurantPreProfiles')
      .where('published', '==', true)
      .get()

    const profiles = snap.docs
      .map((docSnap) => {
        const data = docSnap.data() || {}
        const name = String(data.name || '').trim()
        const slug = String(data.slug || '').trim() || slugifyPreProfileName(name) || docSnap.id
        return {
          id: docSnap.id,
          slug,
          name,
          category: String(data.category || 'Restaurante').trim(),
          sector: String(data.sector || '').trim(),
          address: String(data.address || '').trim(),
          phone: String(data.phone || '').trim(),
          whatsapp: String(data.whatsapp || '').trim(),
          whatsapps: sanitizeWhatsAppList(data.whatsapps, data.whatsapp, data.phone),
          website: String(data.website || '').trim(),
          instagram: String(data.instagram || '').trim(),
          facebook: String(data.facebook || '').trim(),
          tiktok: String(data.tiktok || '').trim(),
          otherLinks: sanitizeOtherLinks(data.otherLinks),
          description: String(data.description || '').trim(),
          openingHours: Array.isArray(data.openingHours)
            ? data.openingHours.filter((v: unknown): v is string => typeof v === 'string' && v.trim().length > 0)
            : [],
          priceLevel: String(data.priceLevel || '').trim(),
          services: Array.isArray(data.services)
            ? data.services.filter((v: unknown): v is string => typeof v === 'string' && v.trim().length > 0)
            : [],
          googleMapsUri: String(data.googleMapsUri || '').trim(),
          rating: typeof data.rating === 'number' ? data.rating : null,
          userRatingCount: typeof data.userRatingCount === 'number' ? data.userRatingCount : null,
          image: String(data.image || '').trim(),
          photoAttribution:
            data.photoAttribution && typeof data.photoAttribution === 'object'
              ? {
                  displayName: String(data.photoAttribution.displayName || '').trim(),
                  uri: String(data.photoAttribution.uri || '').trim(),
                }
              : null,
          location:
            data.location &&
            typeof data.location.lat === 'number' &&
            typeof data.location.lng === 'number'
              ? { lat: data.location.lat, lng: data.location.lng }
              : null,
          source: data.source === 'openstreetmap' ? 'openstreetmap' : 'manual',
          googlePlaceId: String(data.googlePlaceId || ''),
        }
      })
      .filter((p) => Boolean(p.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'))

    return NextResponse.json(
      { ok: true, profiles },
      {
        headers: {
          'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300',
        },
      }
    )
  } catch (err) {
    console.error('[API /api/directory] GET Error:', err)
    return NextResponse.json({ ok: true, profiles: [] }, { status: 200 })
  }
}

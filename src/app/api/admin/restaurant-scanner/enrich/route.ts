import { NextRequest, NextResponse } from 'next/server'
import { verifyAdminRequest } from '@/lib/admin-auth'

const GMP_SOLUTION_ID = 'gmp_git_agentskills_v1'

const PLACE_DETAILS_FIELD_MASK = [
  'id',
  'displayName',
  'formattedAddress',
  'shortFormattedAddress',
  'addressComponents',
  'location',
  'nationalPhoneNumber',
  'internationalPhoneNumber',
  'websiteUri',
  'googleMapsUri',
  'rating',
  'userRatingCount',
  'primaryTypeDisplayName',
  'types',
  'editorialSummary',
  'regularOpeningHours',
  'priceLevel',
  'delivery',
  'takeout',
  'dineIn',
  'reservable',
  'servesBreakfast',
  'servesLunch',
  'servesDinner',
  'servesCoffee',
  'servesBeer',
  'servesVegetarianFood',
  'outdoorSeating',
  'goodForGroups',
  'goodForChildren',
  'parkingOptions',
  'paymentOptions',
].join(',')

const PRICE_LEVEL_MAP: Record<string, string> = {
  PRICE_LEVEL_FREE: '$',
  PRICE_LEVEL_INEXPENSIVE: '$',
  PRICE_LEVEL_MODERATE: '$$',
  PRICE_LEVEL_EXPENSIVE: '$$$',
  PRICE_LEVEL_VERY_EXPENSIVE: '$$$$',
}

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g
const MAILTO_REGEX = /mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12})/gi

const IGNORED_EMAIL_DOMAINS = [
  'example.com',
  'example.org',
  'sentry.io',
  'sentry-next.wixpress.com',
  'wixpress.com',
  'wix.com',
  'squarespace.com',
  'wordpress.org',
  'w3.org',
  'schema.org',
  'googleapis.com',
  'googleusercontent.com',
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'cloudflare.com',
  'domain.com',
  'email.com',
]

const IGNORED_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.css', '.js', '.ico', '.woff', '.ttf']

function isSafePublicUrl(rawUrl: string): URL | null {
  try {
    const withProtocol = /^https?:\/\//i.test(rawUrl.trim())
      ? rawUrl.trim()
      : `https://${rawUrl.trim()}`
    const parsed = new URL(withProtocol)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    const host = parsed.hostname.toLowerCase()
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^169\.254\./.test(host)
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function isValidBusinessEmail(candidate: string): boolean {
  const email = candidate.trim().toLowerCase()
  if (email.length < 6 || email.length > 100) return false
  if (IGNORED_EXTENSIONS.some((ext) => email.endsWith(ext))) return false
  const parts = email.split('@')
  if (parts.length !== 2) return false
  const [local, domain] = parts
  if (!local || !domain || !domain.includes('.')) return false
  if (IGNORED_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) return false
  if (/^(noreply|no-reply|donotreply|mailer-daemon|postmaster)$/i.test(local)) return false
  return true
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

function isPlusCodeOnly(address: string): boolean {
  const clean = address.trim()
  if (!clean) return true
  return /^[A-Z0-9]{4,8}\+[A-Z0-9]{2,4}(\s*,.*)?$/i.test(clean)
}

function inferCategory(params: {
  name?: string
  primaryType?: string
  types?: string[]
  cuisine?: string
}): string {
  const haystack = [
    params.name || '',
    params.primaryType || '',
    ...(params.types || []),
    params.cuisine || '',
  ]
    .join(' ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')

  if (/parrill|asader|steak|grill|churrasc|brasa|bbq/.test(haystack)) return 'Asadero / Parrillada'
  if (/cevich|marisc|seafood|pescad|cangrej|encebollad/.test(haystack)) return 'Mariscos'
  if (/pizz/.test(haystack)) return 'Pizzería'
  if (/hamburg|burger/.test(haystack)) return 'Hamburguesas'
  if (/pollo|broaster|alitas|wings/.test(haystack)) return 'Pollo / Broaster'
  if (/sushi|ramen|chifa|china|asiat|oriental/.test(haystack)) return 'Comida asiática'
  if (/taco|mexic|burrit/.test(haystack)) return 'Comida mexicana'
  if (/helad|ice_cream|gelat/.test(haystack)) return 'Heladería'
  if (/panad|pastel|repost|bakery|pastry|postre/.test(haystack)) return 'Panadería'
  if (/cafe|coffee|cafeteria/.test(haystack)) return 'Cafetería'
  if (/fast_food|comida rapida|hot dog|salchipap|empanad/.test(haystack)) return 'Comida rápida'
  if (/bar|pub|cervecer/.test(haystack)) return 'Bar'
  if (/tipic|crioll|bolon|tigrill|seco|hornado|fritada/.test(haystack)) return 'Comida típica'
  return params.primaryType?.trim() || 'Restaurante'
}

function extractEcuadorMobile(phone: string): string {
  const digits = phone.replace(/\D/g, '')
  if (digits.startsWith('5939') && digits.length >= 12) return `0${digits.slice(3, 12)}`
  if (digits.startsWith('09') && digits.length === 10) return digits
  if (digits.startsWith('9') && digits.length === 9) return `0${digits}`
  return ''
}

function extractSectorFromAddressComponents(components: any[]): string {
  if (!Array.isArray(components)) return ''
  const findByType = (types: string[]) => {
    for (const t of types) {
      const comp = components.find(
        (c) => Array.isArray(c?.types) && c.types.includes(t) && (c.longText || c.shortText)
      )
      if (comp) return String(comp.longText || comp.shortText).trim()
    }
    return ''
  }
  const sub = findByType(['neighborhood', 'sublocality_level_1', 'sublocality'])
  const city = findByType(['locality', 'administrative_area_level_2'])
  if (sub && city && sub.toLowerCase() !== city.toLowerCase()) return `${sub}, ${city}`
  return sub || city || ''
}

async function fetchGooglePlaceDetails(placeId: string, apiKey: string) {
  const cleanId = placeId.replace(/^places\//, '').trim()
  if (!cleanId || !apiKey) return { data: null, referrerBlocked: false }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 5000)
  try {
    const url = `https://places.googleapis.com/v1/places/${encodeURIComponent(cleanId)}?languageCode=es&regionCode=EC`
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': PLACE_DETAILS_FIELD_MASK,
        'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
      },
      signal: controller.signal,
      cache: 'no-store',
    })
    const json = await res.json().catch(() => null)
    if (!res.ok) {
      const apiMsg = String(json?.error?.message || '')
      const referrerBlocked =
        res.status === 403 &&
        (/referer|referrer/i.test(apiMsg) ||
          JSON.stringify(json?.error?.details || '').includes('API_KEY_HTTP_REFERRER_BLOCKED'))
      return { data: null, referrerBlocked }
    }
    return { data: json, referrerBlocked: false }
  } catch {
    return { data: null, referrerBlocked: false }
  } finally {
    clearTimeout(timeout)
  }
}

async function fetchNominatimReverse(lat: number, lng: number) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001)) {
    return null
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 4000)
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&format=jsonv2&addressdetails=1&accept-language=es`
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'FuddiLocalDirectory/1.0 (https://fuddi.shop)',
        Accept: 'application/json',
      },
      signal: controller.signal,
      cache: 'no-store',
    })
    if (!res.ok) return null
    const data = await res.json().catch(() => null)
    const addr = data?.address || {}
    const road = [addr.road || addr.pedestrian || addr.footway, addr.house_number]
      .filter(Boolean)
      .join(' ')
      .trim()
    const sub = String(addr.neighbourhood || addr.suburb || addr.quarter || addr.hamlet || '').trim()
    const city = String(addr.city || addr.town || addr.village || addr.county || '').trim()
    const sectorParts = [sub, city].filter((v, i, arr) => v && arr.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i)
    const fullParts = [road, ...sectorParts].filter(Boolean)
    return {
      address: fullParts.join(', '),
      sector: sectorParts.join(', '),
      road,
    }
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
  }
}

async function fetchOsmNearbyTags(lat: number, lng: number, name: string) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001)) {
    return null
  }
  const query = `
[out:json][timeout:6];
(
  node["name"](around:75,${lat},${lng});
  way["name"](around:75,${lat},${lng});
);
out tags center 12;
`.trim()

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 4500)
  try {
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'User-Agent': 'FuddiLocalDirectory/1.0 (https://fuddi.shop)',
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
      cache: 'no-store',
    })
    if (!res.ok) return null
    const data = await res.json().catch(() => null)
    const elements: any[] = Array.isArray(data?.elements) ? data.elements : []
    if (elements.length === 0) return null

    const normTarget = name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .trim()
    const targetTokens = normTarget.split(/\s+/).filter((t) => t.length >= 3)

    let best: any = null
    let bestScore = 0
    for (const el of elements) {
      const elName = String(el?.tags?.name || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .trim()
      if (!elName) continue
      let score = 0
      if (normTarget && (elName.includes(normTarget) || normTarget.includes(elName))) {
        score = 10
      } else if (targetTokens.length > 0) {
        score = targetTokens.filter((t) => elName.includes(t)).length
      }
      if (score > bestScore) {
        bestScore = score
        best = el
      }
    }

    if (!best || bestScore === 0) return null
    const tags: Record<string, string> = best.tags || {}
    return {
      osmId: `${best.type}/${best.id}`,
      cuisine: tags.cuisine || '',
      openingHours: tags.opening_hours || '',
      phone: tags['contact:phone'] || tags.phone || '',
      whatsapp: tags['contact:whatsapp'] || '',
      email: tags['contact:email'] || tags.email || '',
      website: tags['contact:website'] || tags.website || '',
      instagram: tags['contact:instagram'] || '',
      facebook: tags['contact:facebook'] || '',
      description: tags.description || '',
      street: [tags['addr:street'], tags['addr:housenumber']].filter(Boolean).join(' ').trim(),
    }
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
  }
}

interface WebsiteEnrichment {
  email?: string
  instagram?: string
  facebook?: string
  whatsapp?: string
  description?: string
  image?: string
}

async function fetchWebsiteEnrichment(websiteUri: string): Promise<WebsiteEnrichment | null> {
  const parsed = isSafePublicUrl(websiteUri)
  if (!parsed) return null

  const host = parsed.hostname.toLowerCase()
  const directSocial: WebsiteEnrichment = {}
  if (host.includes('instagram.com')) {
    directSocial.instagram = parsed.toString()
    return directSocial
  }
  if (host.includes('facebook.com')) {
    directSocial.facebook = parsed.toString()
    return directSocial
  }
  if (host.includes('wa.me') || host.includes('whatsapp.com')) {
    const digits = parsed.pathname.replace(/\D/g, '') || parsed.searchParams.get('phone')?.replace(/\D/g, '') || ''
    if (digits) directSocial.whatsapp = extractEcuadorMobile(digits) || digits
    return directSocial
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 4000)
  try {
    const res = await fetch(parsed.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; FuddiDirectoryBot/1.0)',
        Accept: 'text/html,application/xhtml+xml',
      },
    })
    if (!res.ok) return null
    const contentType = res.headers.get('content-type') || ''
    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) return null

    const html = (await res.text()).slice(0, 260000)

    // Email
    let email = ''
    MAILTO_REGEX.lastIndex = 0
    const mailtoMatch = MAILTO_REGEX.exec(html)
    if (mailtoMatch?.[1] && isValidBusinessEmail(mailtoMatch[1])) {
      email = mailtoMatch[1].trim().toLowerCase()
    } else {
      const plain = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
      const allEmails = (plain.match(EMAIL_REGEX) || [])
        .map((e) => e.trim().toLowerCase())
        .filter((e, i, arr) => isValidBusinessEmail(e) && arr.indexOf(e) === i)
      email =
        allEmails.find((e) => /^(info|hola|contacto|contact|reservas|ventas|admin|gerencia)@/i.test(e)) ||
        allEmails[0] ||
        ''
    }

    // Social links
    const igMatch = html.match(/https?:\/\/(?:www\.)?instagram\.com\/([a-zA-Z0-9._]{2,35})\/?/i)
    const instagram =
      igMatch && !/^(p|reel|stories|explore|accounts|share)$/i.test(igMatch[1])
        ? `https://instagram.com/${igMatch[1]}`
        : ''

    const fbMatch = html.match(/https?:\/\/(?:www\.|m\.)?facebook\.com\/([a-zA-Z0-9._-]{2,60})\/?/i)
    const facebook =
      fbMatch && !/^(sharer|share|dialog|plugins|tr|events|watch)$/i.test(fbMatch[1])
        ? `https://facebook.com/${fbMatch[1]}`
        : ''

    const waMatch =
      html.match(/https?:\/\/(?:wa\.me\/|api\.whatsapp\.com\/send\?[^"']*phone=)(\+?\d{8,15})/i) ||
      html.match(/whatsapp\.com\/send\?[^"']*phone=(\+?\d{8,15})/i)
    const whatsapp = waMatch?.[1] ? extractEcuadorMobile(waMatch[1]) || waMatch[1] : ''

    // Meta description
    const descMatch =
      html.match(/<meta[^>]+(?:name=["']description["']|property=["']og:description["'])[^>]+content=["']([^"']{15,320})["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']{15,320})["'][^>]+(?:name=["']description["']|property=["']og:description["'])/i)
    const description = descMatch?.[1] ? decodeHtmlEntities(descMatch[1]).slice(0, 260) : ''

    // OpenGraph image
    const ogImgMatch =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i)
    let image = ''
    if (ogImgMatch?.[1]) {
      try {
        const resolved = new URL(ogImgMatch[1].trim(), parsed.toString())
        if (resolved.protocol === 'https:' || resolved.protocol === 'http:') {
          image = resolved.toString()
        }
      } catch {
        image = ''
      }
    }

    return { email, instagram, facebook, whatsapp, description, image }
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
  }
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
    return NextResponse.json({ error: 'Cuerpo JSON inválido' }, { status: 400 })
  }

  const googlePlaceId = typeof body?.googlePlaceId === 'string' ? body.googlePlaceId.trim() : ''
  const inputName = typeof body?.name === 'string' ? body.name.trim() : ''
  const inputAddress = typeof body?.address === 'string' ? body.address.trim() : ''
  const inputPhone = typeof body?.phone === 'string' ? body.phone.trim() : ''
  const inputWebsite = typeof body?.websiteUri === 'string' ? body.websiteUri.trim() : ''
  const inputCategory = typeof body?.category === 'string' ? body.category.trim() : ''
  const lat = Number(body?.lat)
  const lng = Number(body?.lng)
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && (Math.abs(lat) > 0.001 || Math.abs(lng) > 0.001)

  const apiKey = process.env.GOOGLE_MAPS_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''

  // Ejecutar en paralelo Google Place Details, Nominatim reverse geocode y OSM Overpass cercano
  const [placeResult, nominatim, osmTags] = await Promise.all([
    googlePlaceId && apiKey
      ? fetchGooglePlaceDetails(googlePlaceId, apiKey)
      : Promise.resolve({ data: null, referrerBlocked: false }),
    hasCoords ? fetchNominatimReverse(lat, lng) : Promise.resolve(null),
    hasCoords ? fetchOsmNearbyTags(lat, lng, inputName) : Promise.resolve(null),
  ])

  const gp = placeResult.data
  const sources: string[] = []
  if (gp) sources.push('Google Places')
  if (nominatim?.address || nominatim?.sector) sources.push('OpenStreetMap (Dirección)')
  if (osmTags) sources.push('OpenStreetMap (Etiquetas)')

  const resolvedWebsite = String(gp?.websiteUri || osmTags?.website || inputWebsite || '').trim()
  const webData = resolvedWebsite ? await fetchWebsiteEnrichment(resolvedWebsite) : null
  if (webData && Object.values(webData).some(Boolean)) {
    sources.push('Sitio web')
  }

  // Construir servicios desde Google Places
  const services: string[] = []
  if (gp?.delivery === true) services.push('Delivery')
  if (gp?.takeout === true) services.push('Para llevar')
  if (gp?.dineIn === true) services.push('Consumo en local')
  if (gp?.reservable === true) services.push('Reservas')
  if (gp?.servesBreakfast === true) services.push('Desayunos')
  if (gp?.servesLunch === true) services.push('Almuerzos')
  if (gp?.servesDinner === true) services.push('Cenas')
  if (gp?.servesCoffee === true) services.push('Café')
  if (gp?.servesVegetarianFood === true) services.push('Opciones vegetarianas')
  if (gp?.outdoorSeating === true) services.push('Terraza / Aire libre')
  if (gp?.goodForGroups === true) services.push('Ideal para grupos')
  if (gp?.goodForChildren === true) services.push('Apto para niños')
  if (
    gp?.parkingOptions &&
    (gp.parkingOptions.freeParkingLot ||
      gp.parkingOptions.freeStreetParking ||
      gp.parkingOptions.paidParkingLot ||
      gp.parkingOptions.valetParking)
  ) {
    services.push('Parqueadero')
  }
  if (gp?.paymentOptions && (gp.paymentOptions.acceptsCreditCards || gp.paymentOptions.acceptsDebitCards)) {
    services.push('Acepta tarjeta')
  }

  const openingHours: string[] = Array.isArray(gp?.regularOpeningHours?.weekdayDescriptions)
    ? gp.regularOpeningHours.weekdayDescriptions.map((line: any) => String(line).trim()).filter(Boolean)
    : osmTags?.openingHours
      ? [osmTags.openingHours]
      : []

  const gpAddress = String(gp?.formattedAddress || gp?.shortFormattedAddress || '').trim()
  const bestAddress =
    (!isPlusCodeOnly(gpAddress) && gpAddress) ||
    (osmTags?.street ? `${osmTags.street}${nominatim?.sector ? `, ${nominatim.sector}` : ''}` : '') ||
    (nominatim?.address && nominatim.address.length > 4 ? nominatim.address : '') ||
    gpAddress ||
    inputAddress

  const gpSector = extractSectorFromAddressComponents(gp?.addressComponents)
  const bestSector = gpSector || nominatim?.sector || ''

  const bestName = String(gp?.displayName?.text || inputName || '').trim()
  const bestPhone = String(gp?.nationalPhoneNumber || gp?.internationalPhoneNumber || osmTags?.phone || inputPhone || '').trim()
  const bestWhatsapp =
    webData?.whatsapp ||
    (osmTags?.whatsapp ? extractEcuadorMobile(osmTags.whatsapp) || osmTags.whatsapp : '') ||
    extractEcuadorMobile(bestPhone)

  const bestCategory = inferCategory({
    name: bestName,
    primaryType: gp?.primaryTypeDisplayName?.text || inputCategory,
    types: Array.isArray(gp?.types) ? gp.types : [],
    cuisine: osmTags?.cuisine || '',
  })

  const bestDescription = String(
    gp?.editorialSummary?.text || webData?.description || osmTags?.description || ''
  ).trim()

  const priceLevel = PRICE_LEVEL_MAP[String(gp?.priceLevel || '')] || ''

  return NextResponse.json({
    ok: true,
    needsClientPlaceDetails: Boolean(googlePlaceId && !gp && placeResult.referrerBlocked),
    sources,
    enriched: {
      name: bestName,
      category: bestCategory,
      sector: bestSector,
      address: bestAddress,
      phone: bestPhone,
      whatsapp: bestWhatsapp,
      email: webData?.email || osmTags?.email || '',
      website:
        resolvedWebsite && !/instagram\.com|facebook\.com|wa\.me|whatsapp\.com/i.test(resolvedWebsite)
          ? resolvedWebsite
          : '',
      instagram: webData?.instagram || osmTags?.instagram || '',
      facebook: webData?.facebook || osmTags?.facebook || '',
      description: bestDescription,
      openingHours,
      priceLevel,
      services,
      image: webData?.image || '',
      googleMapsUri: String(gp?.googleMapsUri || '').trim(),
      rating: typeof gp?.rating === 'number' ? gp.rating : null,
      userRatingCount: typeof gp?.userRatingCount === 'number' ? gp.userRatingCount : null,
      osmId: osmTags?.osmId || '',
      location:
        typeof gp?.location?.latitude === 'number' && typeof gp?.location?.longitude === 'number'
          ? { lat: gp.location.latitude, lng: gp.location.longitude }
          : hasCoords
            ? { lat, lng }
            : null,
    },
  })
}

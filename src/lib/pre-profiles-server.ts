import { ensureAdminDb } from '@/lib/firebase-admin'
import {
  phonesMatch,
  sanitizeOtherLinks,
  sanitizeWhatsAppList,
  slugifyPreProfileName,
  type PublicPreProfile,
  type SuggestedFuddiProduct,
} from '@/lib/pre-profiles'

function mapDocToPublicPreProfile(id: string, data: Record<string, any>): PublicPreProfile {
  const name = String(data.name || '').trim()
  const rawSlug = String(data.slug || '').trim()
  return {
    id,
    slug: rawSlug || slugifyPreProfileName(name) || id,
    name,
    category: String(data.category || 'Restaurante').trim(),
    sector: String(data.sector || '').trim(),
    address: String(data.address || '').trim(),
    shortAddress: String(data.shortAddress || '').trim(),
    phone: String(data.phone || '').trim(),
    internationalPhone: String(data.internationalPhone || '').trim(),
    whatsapp: String(data.whatsapp || '').trim(),
    whatsapps: sanitizeWhatsAppList(data.whatsapps, data.whatsapp, data.phone),
    email: String(data.email || '').trim(),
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
    osmId: String(data.osmId || '').trim(),
    googlePlaceId: String(data.googlePlaceId || '').trim(),
    published: data.published !== false,
  }
}

/**
 * Busca un pre-perfil publicado por su slug (o por su ID).
 */
export async function getPreProfileBySlugServer(slugParam: string): Promise<PublicPreProfile | null> {
  const cleanSlug = slugifyPreProfileName(slugParam)
  if (!cleanSlug) return null

  const adminDb = ensureAdminDb()
  if (!adminDb) return null

  try {
    const bySlugSnap = await adminDb
      .collection('restaurantPreProfiles')
      .where('slug', '==', cleanSlug)
      .limit(1)
      .get()

    if (!bySlugSnap.empty) {
      const docSnap = bySlugSnap.docs[0]
      const profile = mapDocToPublicPreProfile(docSnap.id, docSnap.data() || {})
      if (profile.published && profile.name) return profile
      return null
    }

    const byIdSnap = await adminDb.collection('restaurantPreProfiles').doc(slugParam.trim()).get()
    if (byIdSnap.exists) {
      const profile = mapDocToPublicPreProfile(byIdSnap.id, byIdSnap.data() || {})
      if (profile.published && profile.name) return profile
    }

    return null
  } catch (error) {
    console.error('[pre-profiles-server] Error buscando pre-perfil por slug:', error)
    return null
  }
}

/**
 * Obtiene sugerencias de productos disponibles de tiendas activas y visibles en Fuddi.
 */
export async function getSuggestedFuddiProductsServer(limitCount = 8): Promise<SuggestedFuddiProduct[]> {
  const adminDb = ensureAdminDb()
  if (!adminDb) return []

  try {
    const bizSnap = await adminDb
      .collection('businesses')
      .where('isActive', '==', true)
      .limit(30)
      .get()

    const activeBusinesses = bizSnap.docs
      .map((docSnap): Record<string, any> => ({ id: docSnap.id, ...(docSnap.data() || {}) }))
      .filter(
        (b) =>
          b.id !== 'fuddi_admin' &&
          b.isHidden !== true &&
          typeof b.username === 'string' &&
          b.username.trim().length > 0
      )

    if (activeBusinesses.length === 0) return []

    const bizMap = new Map(activeBusinesses.map((b) => [b.id, b]))
    const bizIds = activeBusinesses.slice(0, 10).map((b) => b.id)

    const productsSnap = await adminDb
      .collection('products')
      .where('businessId', 'in', bizIds)
      .where('isAvailable', '==', true)
      .limit(60)
      .get()

    const perBusinessCount = new Map<string, number>()
    const results: SuggestedFuddiProduct[] = []

    const candidates = productsSnap.docs
      .map((docSnap): Record<string, any> => ({ id: docSnap.id, ...(docSnap.data() || {}) }))
      .filter((p) => {
        const name = String(p.name || '').trim()
        const price = Number(p.price)
        return Boolean(name && Number.isFinite(price) && price > 0 && p.isAvailable !== false)
      })
      .sort((a, b) => Number(Boolean(b.image)) - Number(Boolean(a.image)))

    for (const p of candidates) {
      if (results.length >= limitCount) break
      const biz = bizMap.get(String(p.businessId || ''))
      if (!biz) continue
      const count = perBusinessCount.get(biz.id) || 0
      if (count >= 2) continue
      perBusinessCount.set(biz.id, count + 1)

      results.push({
        id: p.id,
        slug: typeof p.slug === 'string' ? p.slug : undefined,
        name: String(p.name || '').trim(),
        description: String(p.description || '').trim(),
        price: Number(p.price) || 0,
        image: String(p.image || '').trim(),
        businessId: biz.id,
        businessName: String(biz.name || '').trim(),
        businessUsername: String(biz.username || '').trim(),
        businessImage: String(biz.image || '').trim(),
        category: String(p.category || '').trim(),
      })
    }

    if (results.length < limitCount) {
      const usedIds = new Set(results.map((r) => r.id))
      for (const p of candidates) {
        if (results.length >= limitCount) break
        if (usedIds.has(p.id)) continue
        const biz = bizMap.get(String(p.businessId || ''))
        if (!biz) continue
        results.push({
          id: p.id,
          slug: typeof p.slug === 'string' ? p.slug : undefined,
          name: String(p.name || '').trim(),
          description: String(p.description || '').trim(),
          price: Number(p.price) || 0,
          image: String(p.image || '').trim(),
          businessId: biz.id,
          businessName: String(biz.name || '').trim(),
          businessUsername: String(biz.username || '').trim(),
          businessImage: String(biz.image || '').trim(),
          category: String(p.category || '').trim(),
        })
      }
    }

    return results
  } catch (error) {
    console.error('[pre-profiles-server] Error obteniendo productos sugeridos:', error)
    return []
  }
}

function normalizeForTextMatch(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Construye el contexto de validación para reclamos de negocios (pre-perfiles)
 * cuando un dueño escribe al WhatsApp de Fuddi Administrador (`fuddi_admin`).
 */
export async function buildBusinessClaimContextForAdminAgent(params: {
  chatHistory: Array<{ fromMe?: boolean; text?: string }>
  customerPhone?: string
  testMessage?: string
}): Promise<string> {
  const incomingTexts = [
    ...(Array.isArray(params.chatHistory)
      ? params.chatHistory
          .filter((m) => m && m.fromMe !== true && typeof m.text === 'string')
          .slice(-12)
          .map((m) => String(m.text || ''))
      : []),
    ...(params.testMessage ? [params.testMessage] : []),
  ]
  const combinedUserText = incomingTexts.join('\n').trim()
  const normUserText = normalizeForTextMatch(combinedUserText)

  const looksLikeClaim =
    /(reclam|duen|dueñ|mi local|mi negocio|mi restaurante|es tu local|activar mi menu|activar mi menú|pre-?perfil|unirme a fuddi|fuddi\.shop\/)/i.test(
      combinedUserText
    )

  const senderPhone = String(params.customerPhone || '').trim()

  if (!looksLikeClaim && !senderPhone) return ''

  const adminDb = ensureAdminDb()
  if (!adminDb) return ''

  try {
    const snap = await adminDb.collection('restaurantPreProfiles').get()
    if (snap.empty) {
      if (!looksLikeClaim) return ''
      return [
        '',
        '=== ATENCIÓN DE RECLAMO DE NEGOCIO (FUDDI ADMIN) ===',
        '- El usuario está intentando reclamar un negocio o activar su local en Fuddi.',
        '- No se encontró todavía ningún pre-perfil registrado que coincida con su mensaje.',
        '- Pídele amablemente el nombre exacto de su restaurante o el enlace de su ficha en Fuddi para verificarlo, e indícale que un asesor de Fuddi lo contactará para ayudarle.',
      ].join('\n')
    }

    const profiles = snap.docs.map((d) => mapDocToPublicPreProfile(d.id, d.data() || {}))

    let matchedProfile: PublicPreProfile | null = null
    const slugMatch = combinedUserText.match(/fuddi\.shop\/([a-z0-9_-]+)/i)
    if (slugMatch?.[1]) {
      const targetSlug = slugifyPreProfileName(slugMatch[1])
      matchedProfile =
        profiles.find((p) => slugifyPreProfileName(p.slug) === targetSlug) || null
    }

    if (!matchedProfile && normUserText) {
      let bestScore = 0
      for (const p of profiles) {
        const normName = normalizeForTextMatch(p.name)
        if (!normName || normName.length < 3) continue
        if (normUserText.includes(normName)) {
          const score = normName.length + 20
          if (score > bestScore) {
            bestScore = score
            matchedProfile = p
          }
        }
      }
    }

    if (!matchedProfile && senderPhone && looksLikeClaim) {
      matchedProfile =
        profiles.find((p) => {
          const allSaved = [
            ...(Array.isArray(p.whatsapps) ? p.whatsapps : []),
            p.whatsapp || '',
            p.phone || '',
            p.internationalPhone || '',
          ].filter(Boolean)
          return allSaved.some((saved) => phonesMatch(senderPhone, saved))
        }) || null
    }

    if (!matchedProfile) {
      if (!looksLikeClaim) return ''
      return [
        '',
        '=== ATENCIÓN DE RECLAMO DE NEGOCIO (FUDDI ADMIN) ===',
        '- El usuario quiere reclamar un negocio o activar su local en Fuddi, pero aún no se identifica qué pre-perfil es.',
        '- Pídele amablemente el nombre del local (o el enlace de su pre-perfil en Fuddi) para verificar que su número coincida con el registrado.',
      ].join('\n')
    }

    const savedPhones = [
      ...(Array.isArray(matchedProfile.whatsapps) ? matchedProfile.whatsapps : []),
      matchedProfile.whatsapp || '',
      matchedProfile.phone || '',
      matchedProfile.internationalPhone || '',
    ].filter(Boolean)

    const phoneVerified =
      Boolean(senderPhone) && savedPhones.some((saved) => phonesMatch(senderPhone, saved))

    if (phoneVerified) {
      return [
        '',
        '=== RECLAMO DE NEGOCIO / PRE-PERFIL EN FUDDI (PRIORIDAD MÁXIMA) ===',
        `- Restaurante identificado: "${matchedProfile.name}" (enlace: https://fuddi.shop/${matchedProfile.slug})`,
        `- Categoría / Sector: ${[matchedProfile.category, matchedProfile.sector].filter(Boolean).join(' · ') || 'No especificado'}`,
        '- VALIDACIÓN DE TITULARIDAD POR TELÉFONO: APROBADA ✅ (el número desde el que escribe COINCIDE con el número registrado para este restaurante).',
        '- Instrucciones de respuesta:',
        '  1. Confírmale con cercanía y entusiasmo que validamos su número como el contacto oficial del negocio.',
        '  2. Explícale que podemos activar su menú digital y pedidos en Fuddi de inmediato sobre su mismo enlace (https://fuddi.shop/' + matchedProfile.slug + ').',
        '  3. Pídele que nos comparta fotos o la lista de su menú con precios (y un correo electrónico para crearle su acceso al panel) para dejar su tienda lista.',
      ].join('\n')
    }

    return [
      '',
      '=== RECLAMO DE NEGOCIO / PRE-PERFIL EN FUDDI (PRIORIDAD MÁXIMA) ===',
      `- Restaurante identificado: "${matchedProfile.name}" (enlace: https://fuddi.shop/${matchedProfile.slug})`,
      '- VALIDACIÓN DE TITULARIDAD POR TELÉFONO: NO COINCIDE ❌ (el número desde el que está escribiendo NO coincide con el número guardado para este restaurante).',
      '- Instrucciones estrictas de respuesta:',
      '  1. Agradécele por escribir a Fuddi para reclamar "' + matchedProfile.name + '".',
      '  2. Indícale amablemente que, por seguridad, el número desde el que está escribiendo no coincide con el número registrado actualmente para ese restaurante.',
      '  3. Dile claramente que lo contactaremos con un asesor de Fuddi para validar la titularidad y ayudarle a activar su negocio.',
      '  4. NO reveles el número telefónico completo guardado en el sistema ni actives ni modifiques el perfil todavía.',
    ].join('\n')
  } catch (error) {
    console.error('[pre-profiles-server] Error evaluando reclamo de negocio:', error)
    return ''
  }
}

export type VisitSource =
  | 'instagram'
  | 'whatsapp'
  | 'google_maps'
  | 'facebook'
  | 'tiktok'
  | 'google_search'
  | 'fuddi'
  | 'direct'
  | 'other'

export interface VisitSourceMeta {
  key: VisitSource
  label: string
  shortLabel: string
  icon: string
  color: string
  bgClass: string
  textClass: string
  borderClass: string
}

export const VISIT_SOURCES: Record<VisitSource, VisitSourceMeta> = {
  instagram: {
    key: 'instagram',
    label: 'Instagram',
    shortLabel: 'IG',
    icon: 'bi-instagram',
    color: '#E1306C',
    bgClass: 'bg-pink-50',
    textClass: 'text-pink-700',
    borderClass: 'border-pink-200',
  },
  whatsapp: {
    key: 'whatsapp',
    label: 'WhatsApp',
    shortLabel: 'WA',
    icon: 'bi-whatsapp',
    color: '#25D366',
    bgClass: 'bg-emerald-50',
    textClass: 'text-emerald-700',
    borderClass: 'border-emerald-200',
  },
  google_maps: {
    key: 'google_maps',
    label: 'Google Maps',
    shortLabel: 'Maps',
    icon: 'bi-geo-alt-fill',
    color: '#EA4335',
    bgClass: 'bg-red-50',
    textClass: 'text-red-700',
    borderClass: 'border-red-200',
  },
  facebook: {
    key: 'facebook',
    label: 'Facebook',
    shortLabel: 'FB',
    icon: 'bi-facebook',
    color: '#1877F2',
    bgClass: 'bg-blue-50',
    textClass: 'text-blue-700',
    borderClass: 'border-blue-200',
  },
  tiktok: {
    key: 'tiktok',
    label: 'TikTok',
    shortLabel: 'TT',
    icon: 'bi-tiktok',
    color: '#1F1A17',
    bgClass: 'bg-stone-100',
    textClass: 'text-stone-800',
    borderClass: 'border-stone-300',
  },
  google_search: {
    key: 'google_search',
    label: 'Google',
    shortLabel: 'Google',
    icon: 'bi-google',
    color: '#4285F4',
    bgClass: 'bg-sky-50',
    textClass: 'text-sky-700',
    borderClass: 'border-sky-200',
  },
  fuddi: {
    key: 'fuddi',
    label: 'Fuddi (Interno)',
    shortLabel: 'Fuddi',
    icon: 'bi-shop',
    color: '#C11640',
    bgClass: 'bg-rose-50',
    textClass: 'text-[#C11640]',
    borderClass: 'border-rose-200',
  },
  direct: {
    key: 'direct',
    label: 'Directo',
    shortLabel: 'Directo',
    icon: 'bi-link-45deg',
    color: '#465945',
    bgClass: 'bg-[#F2ECE0]',
    textClass: 'text-[#465945]',
    borderClass: 'border-[#E8E1D3]',
  },
  other: {
    key: 'other',
    label: 'Otros',
    shortLabel: 'Otros',
    icon: 'bi-globe2',
    color: '#6E655D',
    bgClass: 'bg-stone-50',
    textClass: 'text-[#6E655D]',
    borderClass: 'border-[#E8E1D3]',
  },
}

export const VISIT_SOURCE_ORDER: VisitSource[] = [
  'instagram',
  'whatsapp',
  'google_maps',
  'facebook',
  'tiktok',
  'google_search',
  'fuddi',
  'direct',
  'other',
]

export const REDIRECT_SOURCE_STORAGE_KEY = 'fuddi_redirect_visit_source'

export function normalizeVisitSource(raw?: string | null): VisitSource | null {
  if (!raw) return null
  const val = raw.trim().toLowerCase()
  if (!val) return null

  if (val === 'instagram' || val === 'ig' || val === 'insta' || val.includes('instagram')) {
    return 'instagram'
  }
  if (val === 'whatsapp' || val === 'wa' || val === 'wsp' || val === 'wpp' || val.includes('whatsapp')) {
    return 'whatsapp'
  }
  if (
    val === 'google_maps' ||
    val === 'googlemaps' ||
    val === 'gmaps' ||
    val === 'maps' ||
    val === 'gbp' ||
    val === 'gmb' ||
    val.includes('google_maps') ||
    val.includes('google-maps') ||
    val.includes('maps.google')
  ) {
    return 'google_maps'
  }
  if (val === 'facebook' || val === 'fb' || val === 'messenger' || val.includes('facebook')) {
    return 'facebook'
  }
  if (val === 'tiktok' || val === 'tt' || val.includes('tiktok')) {
    return 'tiktok'
  }
  if (val === 'google_search' || val === 'google' || val.includes('google')) {
    return 'google_search'
  }
  if (val === 'fuddi' || val === 'internal' || val === 'app') {
    return 'fuddi'
  }
  if (val === 'direct' || val === 'directo') {
    return 'direct'
  }
  if (val === 'other' || val === 'otros') {
    return 'other'
  }
  return 'other'
}

/**
 * Detecta el origen de la visita actual en el navegador.
 * Prioridad:
 * 1. Parámetros explícitos en URL (?utm_source=, ?src=, ?source=, igshid, fbclid, ttclid, gclid)
 * 2. Origen preservado de una redirección interna inmediata (ej. /[username]/[productSlug] -> /[username])
 * 3. document.referrer (Instagram, WhatsApp, Google Maps, Facebook, TikTok, Google, Fuddi, Otros)
 * 4. navigator.userAgent (in-app browsers como Instagram, WhatsApp, Facebook, TikTok)
 * 5. Directo
 */
export function detectVisitSource(): VisitSource {
  if (typeof window === 'undefined') return 'direct'

  try {
    const params = new URLSearchParams(window.location.search)
    const ua = navigator.userAgent || ''

    // 1. Parámetros explícitos de atribución
    const explicitParam =
      params.get('utm_source') ||
      params.get('src') ||
      params.get('source') ||
      params.get('from')
    const utmContext = [
      params.get('utm_medium'),
      params.get('utm_campaign'),
      params.get('utm_content'),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    const isGoogleMapsContext =
      /\b(maps|gmaps|gbp|gmb|google_maps|google-maps|googlemaps|local|ficha)\b/.test(utmContext) ||
      utmContext.includes('google_maps') ||
      utmContext.includes('google-maps')

    const normalizedParam = normalizeVisitSource(explicitParam)
    if (normalizedParam) {
      // Si la ficha usa ?utm_source=google&utm_medium=maps (o gbp/gmb/local), atribuir a Google Maps
      if (normalizedParam === 'google_search' && isGoogleMapsContext) {
        return 'google_maps'
      }
      return normalizedParam
    }

    if (isGoogleMapsContext || params.has('rwg_token')) {
      return 'google_maps'
    }

    // Identificadores de click de plataformas
    if (params.has('igshid') || params.has('igsh') || params.has('ig_rid')) {
      return 'instagram'
    }
    if (params.has('ttclid')) {
      return 'tiktok'
    }
    if (params.has('fbclid')) {
      if (/Instagram/i.test(ua)) return 'instagram'
      return 'facebook'
    }
    if (params.has('gclid')) {
      return 'google_search'
    }

    // 2. Origen preservado desde redirección de producto
    try {
      const preservedRaw = sessionStorage.getItem(REDIRECT_SOURCE_STORAGE_KEY)
      if (preservedRaw) {
        sessionStorage.removeItem(REDIRECT_SOURCE_STORAGE_KEY)
        const parsed = JSON.parse(preservedRaw) as { source?: string; ts?: number }
        if (parsed?.source && parsed?.ts && Date.now() - parsed.ts < 15000) {
          const preserved = normalizeVisitSource(parsed.source)
          if (preserved) return preserved
        }
      }
    } catch {
      // ignore storage errors
    }

    // 3. document.referrer
    const referrer = (document.referrer || '').trim()
    if (referrer) {
      const fullRef = referrer.toLowerCase()

      // Referrers nativos de apps Android (Chrome Custom Tabs)
      if (fullRef.startsWith('android-app://')) {
        if (fullRef.includes('com.google.android.apps.maps')) return 'google_maps'
        if (fullRef.includes('com.google.android.googlequicksearchbox')) return 'google_search'
        if (fullRef.includes('com.instagram.android')) return 'instagram'
        if (fullRef.includes('com.whatsapp')) return 'whatsapp'
        if (fullRef.includes('com.facebook.')) return 'facebook'
        if (
          fullRef.includes('com.zhiliaoapp.musically') ||
          fullRef.includes('com.ss.android.ugc.trill')
        ) {
          return 'tiktok'
        }
      }

      try {
        const refUrl = new URL(referrer)
        const host = refUrl.hostname.toLowerCase()

        if (host.includes('instagram.com')) return 'instagram'
        if (host.includes('whatsapp.com') || host === 'wa.me' || host.endsWith('.wa.me')) {
          return 'whatsapp'
        }
        if (
          host.startsWith('maps.google.') ||
          host === 'maps.app.goo.gl' ||
          host === 'g.page' ||
          host.includes('business.google.com') ||
          (host.includes('google.') && (
            refUrl.pathname.toLowerCase().startsWith('/maps') ||
            refUrl.pathname.toLowerCase().includes('/maps/') ||
            refUrl.searchParams.get('source')?.toLowerCase() === 'maps' ||
            refUrl.searchParams.get('src')?.toLowerCase() === 'maps'
          )) ||
          fullRef.includes('goo.gl/maps') ||
          fullRef.includes('source=maps')
        ) {
          return 'google_maps'
        }
        if (host.includes('facebook.com') || host.includes('fb.com') || host.includes('messenger.com')) {
          return 'facebook'
        }
        if (host.includes('tiktok.com')) return 'tiktok'
        if (host.includes('google.')) return 'google_search'

        const currentHost = window.location.hostname.toLowerCase()
        if (host === currentHost || host.endsWith('fuddi.shop')) {
          return 'fuddi'
        }

        return 'other'
      } catch {
        // referrer malformado, continuar con UA
      }
    }

    // 4. User-Agent de navegadores integrados (in-app browsers suelen omitir referrer)
    if (/Instagram/i.test(ua)) return 'instagram'
    if (/WhatsApp/i.test(ua)) return 'whatsapp'
    if (/FBAN|FBAV|FB_IAB|Messenger/i.test(ua)) return 'facebook'
    if (/TikTok|BytedanceWebview|musical_ly/i.test(ua)) return 'tiktok'

    return 'direct'
  } catch {
    return 'direct'
  }
}

/**
 * Guarda temporalmente el origen detectado antes de una redirección interna
 * (por ejemplo de /[username]/[productSlug] hacia /[username]?open=...)
 */
export function preserveVisitSourceForRedirect(): VisitSource {
  const source = detectVisitSource()
  try {
    sessionStorage.setItem(
      REDIRECT_SOURCE_STORAGE_KEY,
      JSON.stringify({ source, ts: Date.now() })
    )
  } catch {
    // ignore storage errors
  }
  return source
}

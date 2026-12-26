'use client'

import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import Link from 'next/link'
import { auth } from '@/lib/firebase'
import { loadGoogleMapsAPI } from '@/components/GoogleMap'
import PreProfileFormModal, {
  PreProfileFormData,
  type SavedPreProfileResult,
} from '@/components/PreProfileFormModal'
import {
  FuddiMatchResult,
  FuddiStoreLite,
  haversineDistanceMeters,
  matchRestaurantWithFuddi,
  ProspectStatus,
} from '@/lib/restaurant-scanner-match'
import { slugifyPreProfileName } from '@/lib/pre-profiles'

interface PhotoAttribution {
  displayName: string
  uri: string
}

interface ScannedRestaurant {
  id: string
  osmId?: string
  sector?: string
  name: string
  address: string
  shortAddress: string
  location: {
    lat: number
    lng: number
  }
  phone: string
  internationalPhone: string
  websiteUri: string
  googleMapsUri: string
  rating: number | null
  userRatingCount: number | null
  category: string
  businessStatus: string
  photoUrl: string
  photoAttribution: PhotoAttribution | null
  email: string
}

type GoogleMapsLinkStatus = 'not_suggested' | 'copied' | 'pending' | 'approved'

interface SavedPreProfile {
  id: string
  slug?: string
  googleMapsLinkStatus?: GoogleMapsLinkStatus
  googleMapsLinkUpdatedAt?: string
  internationalPhone?: string
  shortAddress?: string
  businessStatus?: string
  photoAttribution?: PhotoAttribution | null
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
  otherLinks?: Array<{ label: string; url: string }>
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

type EnrichedRestaurant = ScannedRestaurant & {
  fuddiMatch: FuddiMatchResult | null
  prospectStatus: ProspectStatus
  isSavedAsPreProfile: boolean
}

type PinTone = 'center' | 'fuddi' | 'lead_phone' | 'lead_no_phone'
type ListFilter = 'all' | 'without_fuddi' | 'in_fuddi' | 'phone' | 'email'
type ScannerTab = 'google' | 'osm' | 'saved'

const MAPS_LINK_STATUS_OPTIONS: Array<{
  value: GoogleMapsLinkStatus
  label: string
  className: string
}> = [
  {
    value: 'not_suggested',
    label: 'Maps: Sin sugerir',
    className: 'bg-[#F2ECE0] text-[#6E655D] border-[#E8E1D3]',
  },
  {
    value: 'copied',
    label: 'Maps: Copiado',
    className: 'bg-[#C11640]/10 text-[#A31135] border-[#C11640]/25',
  },
  {
    value: 'pending',
    label: 'Maps: Pendiente',
    className: 'bg-[#D57713]/15 text-[#9A5208] border-[#D57713]/30',
  },
  {
    value: 'approved',
    label: 'Maps: Aprobada',
    className: 'bg-[#465945]/15 text-[#374736] border-[#465945]/30',
  },
]

const DEFAULT_CENTER = { lat: -1.862474, lng: -79.978964 }

const RADIUS_PRESETS = [
  { label: '300 m', value: 300 },
  { label: '500 m', value: 500 },
  { label: '1 km', value: 1000 },
  { label: '2 km', value: 2000 },
  { label: '5 km', value: 5000 },
]

const CATEGORY_OPTIONS = [
  { id: 'restaurant', label: 'Restaurantes' },
  { id: 'fast_food_restaurant', label: 'Comida rápida' },
  { id: 'cafe', label: 'Cafeterías' },
  { id: 'bakery', label: 'Panaderías' },
  { id: 'pizza_restaurant', label: 'Pizzerías' },
  { id: 'hamburger_restaurant', label: 'Hamburguesas' },
  { id: 'ice_cream_shop', label: 'Heladerías' },
  { id: 'bar', label: 'Bares' },
]

const PROSPECT_STATUS_OPTIONS: Array<{
  value: ProspectStatus
  label: string
  badgeClass: string
}> = [
  {
    value: 'none',
    label: 'Sin contactar',
    badgeClass: 'bg-[#F2ECE0] text-[#6E655D] border-[#E8E1D3]',
  },
  {
    value: 'contacted',
    label: 'Contactado',
    badgeClass: 'bg-[#D57713]/15 text-[#9A5208] border-[#D57713]/30',
  },
  {
    value: 'negotiating',
    label: 'En negociación',
    badgeClass: 'bg-[#465945]/15 text-[#374736] border-[#465945]/30',
  },
  {
    value: 'discarded',
    label: 'Descartado',
    badgeClass: 'bg-gray-200/80 text-gray-600 border-gray-300',
  },
]

const PIN_COLORS: Record<Exclude<PinTone, 'center'>, string> = {
  fuddi: '#5B7A5A', // Verde salvia: Ya afiliado a Fuddi
  lead_phone: '#C84B31', // Rojo especia / Terracota: Lead nuevo con celular
  lead_no_phone: '#8E877F', // Gris suave: Sin celular publicado (visita presencial)
}

function formatDistance(meters: number): string {
  if (!Number.isFinite(meters)) return ''
  if (meters < 1000) return `${Math.round(meters)} m`
  return `${(meters / 1000).toFixed(2)} km`
}

function buildWhatsAppUrl(phone: string, restaurantName?: string): string {
  const digits = phone.replace(/[^\d]/g, '')
  if (!digits) return ''
  const normalized =
    digits.length === 10 && digits.startsWith('09') ? `593${digits.slice(1)}` : digits
  if (!restaurantName) return `https://wa.me/${normalized}`

  const message = `¡Hola ${restaurantName}! 👋 Te saludamos desde Fuddi (fuddi.shop). Vimos tu local en la zona y nos encantaría contarte cómo puedes recibir pedidos con delivery y catálogo digital sin complicaciones. ¿Tienes un minuto para conversar?`
  return `https://wa.me/${normalized}?text=${encodeURIComponent(message)}`
}

function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return 'R'
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return `${words[0][0]}${words[1][0]}`.toUpperCase()
}

function createPinElement(
  label: string,
  tone: PinTone,
  isSelected = false
): HTMLDivElement {
  const el = document.createElement('div')
  if (tone === 'center') {
    el.style.cssText =
      'width:36px;height:36px;border-radius:9999px;background:#C11640;border:3px solid #FFFFFF;box-shadow:0 6px 16px rgba(193,22,64,0.45);display:flex;align-items:center;justify-content:center;color:#FFFFFF;font-size:15px;font-weight:800;cursor:grab;'
    el.innerHTML = '<i class="bi bi-crosshair2"></i>'
    el.title = 'Punto central de escaneo (arrastra para mover)'
    return el
  }

  const bg = PIN_COLORS[tone]
  const border = isSelected ? '3px solid #C11640' : '2.5px solid #FFFFFF'
  const shadow = isSelected
    ? '0 0 0 3px rgba(255,255,255,0.95), 0 6px 16px rgba(31,26,23,0.4)'
    : '0 4px 12px rgba(31,26,23,0.24)'

  el.style.cssText = `min-width:28px;height:28px;padding:0 7px;border-radius:9999px;background:${bg};border:${border};box-shadow:${shadow};display:flex;align-items:center;justify-content:center;color:#FFFFFF;font-size:11px;font-weight:800;cursor:pointer;transform:${
    isSelected ? 'scale(1.2)' : 'scale(1)'
  };transition:transform 0.15s ease, background 0.15s ease;`
  el.textContent = label
  return el
}

export default function AdminRestaurantScannerPage() {
  const mapContainerRef = useRef<HTMLDivElement>(null)
  const mapInstanceRef = useRef<any>(null)
  const circleRef = useRef<any>(null)
  const centerMarkerRef = useRef<any>(null)
  const placeMarkersRef = useRef<Array<{ id: string; marker: any }>>([])
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({})

  const [activeTab, setActiveTab] = useState<ScannerTab>('saved')
  const [savedSubFilter, setSavedSubFilter] = useState<'all' | 'created' | 'found'>('all')
  const [mapsLinkFilter, setMapsLinkFilter] = useState<'all' | GoogleMapsLinkStatus>('all')
  const [copiedSlugId, setCopiedSlugId] = useState<string | null>(null)
  const [checkingMapsLinkId, setCheckingMapsLinkId] = useState<string | null>(null)
  const [mapReady, setMapReady] = useState(false)
  const [mapError, setMapError] = useState('')

  const [centerLat, setCenterLat] = useState<number>(DEFAULT_CENTER.lat)
  const [centerLng, setCenterLng] = useState<number>(DEFAULT_CENTER.lng)
  const [radius, setRadius] = useState<number>(2000)
  const [selectedTypes, setSelectedTypes] = useState<string[]>(['restaurant'])
  const [rankPreference, setRankPreference] = useState<'POPULARITY' | 'DISTANCE'>('POPULARITY')
  const [extractEmailsEnabled, setExtractEmailsEnabled] = useState<boolean>(true)
  const [defaultSector, setDefaultSector] = useState('')

  const [locationQuery, setLocationQuery] = useState('')
  const [searchingLocation, setSearchingLocation] = useState(false)
  const [locatingUser, setLocatingUser] = useState(false)

  const [scanning, setScanning] = useState(false)
  const [enrichingEmails, setEnrichingEmails] = useState(false)
  const [scanError, setScanError] = useState('')
  const [scanInfo, setScanInfo] = useState('')

  const [googleResults, setGoogleResults] = useState<ScannedRestaurant[]>([])
  const [osmResults, setOsmResults] = useState<ScannedRestaurant[]>([])
  const [hasScannedGoogle, setHasScannedGoogle] = useState(false)
  const [hasScannedOsm, setHasScannedOsm] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [expandedRestaurantIds, setExpandedRestaurantIds] = useState<Set<string>>(new Set())

  // Contexto de Fuddi + Pre-perfiles guardados
  const [fuddiStores, setFuddiStores] = useState<FuddiStoreLite[]>([])
  const [prospectStatuses, setProspectStatuses] = useState<Record<string, ProspectStatus>>({})
  const [savedProfiles, setSavedProfiles] = useState<SavedPreProfile[]>([])
  const [loadingFuddiContext, setLoadingFuddiContext] = useState(true)
  const [savingPlaceId, setSavingPlaceId] = useState<string | null>(null)
  const [savingBatch, setSavingBatch] = useState(false)

  // Modal crear/editar pre-perfil
  const [modalOpen, setModalOpen] = useState(false)
  const [modalMode, setModalMode] = useState<'create' | 'edit'>('create')
  const [modalInitialData, setModalInitialData] = useState<PreProfileFormData | null>(null)
  const [savingModal, setSavingModal] = useState(false)
  const [enrichingModal, setEnrichingModal] = useState(false)
  const [enrichmentSources, setEnrichmentSources] = useState<string[]>([])

  const [listSearch, setListSearch] = useState('')
  const [activeFilter, setActiveFilter] = useState<ListFilter>('all')
  const [copiedValue, setCopiedValue] = useState<string | null>(null)
  const [profileImageFeedback, setProfileImageFeedback] = useState<{
    profileId: string
    message: string
    isError: boolean
  } | null>(null)

  const loadFuddiContextAndProfiles = useCallback(async () => {
    setLoadingFuddiContext(true)
    try {
      const user = auth.currentUser
      if (!user) return
      const idToken = await user.getIdToken()
      const [ctxRes, preRes] = await Promise.all([
        fetch('/api/admin/restaurant-scanner/fuddi-context', {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: 'no-store',
        }),
        fetch('/api/admin/pre-profiles', {
          headers: { Authorization: `Bearer ${idToken}` },
          cache: 'no-store',
        }),
      ])
      const ctxData = await ctxRes.json().catch(() => null)
      const preData = await preRes.json().catch(() => null)

      if (ctxRes.ok && ctxData?.ok) {
        setFuddiStores(Array.isArray(ctxData.stores) ? ctxData.stores : [])
        setProspectStatuses(ctxData.prospectStatuses || {})
      }
      if (preRes.ok && preData?.ok) {
        setSavedProfiles(Array.isArray(preData.profiles) ? preData.profiles : [])
      }
    } catch {
      // No bloquea el escáner
    } finally {
      setLoadingFuddiContext(false)
    }
  }, [])

  useEffect(() => {
    void loadFuddiContextAndProfiles()
  }, [loadFuddiContextAndProfiles])

  const updateCenter = useCallback((lat: number, lng: number, panMap = false) => {
    setCenterLat(lat)
    setCenterLng(lng)
    if (panMap && mapInstanceRef.current) {
      mapInstanceRef.current.panTo({ lat, lng })
    }
  }, [])

  // Inicializar Google Maps con AdvancedMarkerElement y atribución de uso
  useEffect(() => {
    let cancelled = false

    const initMap = async () => {
      const ok = await loadGoogleMapsAPI()
      if (cancelled) return
      if (!ok || !window.google?.maps) {
        setMapError('No se pudo cargar Google Maps. Verifica tu conexión o la clave NEXT_PUBLIC_GOOGLE_MAPS_API_KEY.')
        return
      }
      if (!mapContainerRef.current || mapInstanceRef.current) return

      try {
        const mapsLib = window.google.maps.importLibrary
          ? await window.google.maps.importLibrary('maps')
          : window.google.maps
        const markerLib = window.google.maps.importLibrary
          ? await window.google.maps.importLibrary('marker')
          : window.google.maps.marker

        if (cancelled || !mapContainerRef.current) return

        const MapCtor = mapsLib?.Map || window.google.maps.Map
        const map = new MapCtor(mapContainerRef.current, {
          center: { lat: DEFAULT_CENTER.lat, lng: DEFAULT_CENTER.lng },
          zoom: 15,
          mapId: 'DEMO_MAP_ID',
          internalUsageAttributionIds: ['gmp_git_agentskills_v1'],
          streetViewControl: false,
          mapTypeControl: false,
          fullscreenControl: true,
          clickableIcons: false,
        })

        mapInstanceRef.current = map

        const circle = new window.google.maps.Circle({
          map,
          center: { lat: DEFAULT_CENTER.lat, lng: DEFAULT_CENTER.lng },
          radius: 2000,
          fillColor: '#C11640',
          fillOpacity: 0.08,
          strokeColor: '#C11640',
          strokeOpacity: 0.65,
          strokeWeight: 2,
          clickable: false,
        })
        circleRef.current = circle

        const AdvancedMarkerElement = markerLib?.AdvancedMarkerElement
        if (AdvancedMarkerElement) {
          const pin = createPinElement('', 'center')
          const centerMarker = new AdvancedMarkerElement({
            map,
            position: { lat: DEFAULT_CENTER.lat, lng: DEFAULT_CENTER.lng },
            gmpDraggable: true,
            title: 'Centro de escaneo',
          })
          centerMarker.append(pin)

          centerMarker.addListener('dragend', () => {
            const pos = centerMarker.position
            const nextLat = typeof pos?.lat === 'function' ? pos.lat() : Number(pos?.lat)
            const nextLng = typeof pos?.lng === 'function' ? pos.lng() : Number(pos?.lng)
            if (Number.isFinite(nextLat) && Number.isFinite(nextLng)) {
              setCenterLat(nextLat)
              setCenterLng(nextLng)
            }
          })

          centerMarkerRef.current = centerMarker
        }

        map.addListener('click', (e: any) => {
          const clickedLat = e?.latLng?.lat?.()
          const clickedLng = e?.latLng?.lng?.()
          if (Number.isFinite(clickedLat) && Number.isFinite(clickedLng)) {
            setCenterLat(clickedLat)
            setCenterLng(clickedLng)
          }
        })

        setMapReady(true)
      } catch (err: any) {
        if (!cancelled) {
          setMapError(err?.message || 'Error al inicializar el mapa')
        }
      }
    }

    void initMap()

    return () => {
      cancelled = true
    }
  }, [])

  // Sincronizar centro y radio
  useEffect(() => {
    if (!mapReady) return
    if (circleRef.current) {
      circleRef.current.setCenter({ lat: centerLat, lng: centerLng })
      circleRef.current.setRadius(radius)
    }
    if (centerMarkerRef.current) {
      centerMarkerRef.current.position = { lat: centerLat, lng: centerLng }
    }
  }, [mapReady, centerLat, centerLng, radius])

  const savedIdsSet = useMemo(() => {
    const s = new Set<string>()
    for (const p of savedProfiles) {
      if (p.id) s.add(p.id)
      if (p.osmId) s.add(p.osmId)
      if (p.googlePlaceId) s.add(p.googlePlaceId)
    }
    return s
  }, [savedProfiles])

  const currentRawResults = activeTab === 'osm' ? osmResults : googleResults
  const hasScannedCurrent = activeTab === 'osm' ? hasScannedOsm : hasScannedGoogle

  const enrichedRestaurants: EnrichedRestaurant[] = useMemo(() => {
    return currentRawResults.map((r) => ({
      ...r,
      fuddiMatch: matchRestaurantWithFuddi(r, fuddiStores),
      prospectStatus: prospectStatuses[r.id] || 'none',
      isSavedAsPreProfile: savedIdsSet.has(r.id) || (r.osmId ? savedIdsSet.has(r.osmId) : false),
    }))
  }, [currentRawResults, fuddiStores, prospectStatuses, savedIdsSet])

  const stats = useMemo(() => {
    const total = enrichedRestaurants.length
    const inFuddi = enrichedRestaurants.filter((r) => Boolean(r.fuddiMatch)).length
    const withoutFuddi = total - inFuddi
    const withPhone = enrichedRestaurants.filter((r) => Boolean(r.phone)).length
    const withEmail = enrichedRestaurants.filter((r) => Boolean(r.email)).length
    const coveragePct = total > 0 ? Math.round((inFuddi / total) * 100) : 0
    return { total, inFuddi, withoutFuddi, withPhone, withEmail, coveragePct }
  }, [enrichedRestaurants])

  const filteredRestaurants = useMemo(() => {
    const q = listSearch.trim().toLowerCase()
    return enrichedRestaurants.filter((r) => {
      if (activeFilter === 'without_fuddi' && r.fuddiMatch) return false
      if (activeFilter === 'in_fuddi' && !r.fuddiMatch) return false
      if (activeFilter === 'phone' && !r.phone) return false
      if (activeFilter === 'email' && !r.email) return false
      if (!q) return true
      return (
        r.name.toLowerCase().includes(q) ||
        r.address.toLowerCase().includes(q) ||
        r.phone.toLowerCase().includes(q) ||
        r.email.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q) ||
        (r.fuddiMatch?.store.name.toLowerCase().includes(q) ?? false)
      )
    })
  }, [enrichedRestaurants, listSearch, activeFilter])

  const savedCounts = useMemo(() => {
    const createdProfiles = savedProfiles.filter((p) => Boolean(p.slug?.trim()))
    const created = createdProfiles.length
    const found = savedProfiles.length - created
    const byMapsStatus: Record<GoogleMapsLinkStatus, number> = {
      not_suggested: 0,
      copied: 0,
      pending: 0,
      approved: 0,
    }
    for (const p of createdProfiles) {
      const st: GoogleMapsLinkStatus = p.googleMapsLinkStatus || 'not_suggested'
      byMapsStatus[st] = (byMapsStatus[st] || 0) + 1
    }
    return {
      all: savedProfiles.length,
      created,
      found,
      byMapsStatus,
    }
  }, [savedProfiles])

  const filteredSavedProfiles = useMemo(() => {
    const q = listSearch.trim().toLowerCase()
    return savedProfiles
      .filter((p) => {
        const isCreated = Boolean(p.slug?.trim())
        if (savedSubFilter === 'created') return isCreated
        if (savedSubFilter === 'found') return !isCreated
        return true
      })
      .filter((p) => {
        if (mapsLinkFilter === 'all') return true
        if (!p.slug?.trim()) return false
        return (p.googleMapsLinkStatus || 'not_suggested') === mapsLinkFilter
      })
      .map((p) => ({
        ...p,
        fuddiMatch: matchRestaurantWithFuddi(
          {
            id: p.googlePlaceId || p.id,
            name: p.name,
            phone: p.phone,
            location: p.location || { lat: 0, lng: 0 },
          },
          fuddiStores
        ),
      }))
      .filter((p) => {
        if (!q) return true
        return (
          p.name.toLowerCase().includes(q) ||
          p.sector.toLowerCase().includes(q) ||
          p.address.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          p.phone.toLowerCase().includes(q)
        )
      })
  }, [savedProfiles, savedSubFilter, mapsLinkFilter, fuddiStores, listSearch])

  // Renderizar pines en el mapa según pestaña activa
  useEffect(() => {
    if (!mapReady || !mapInstanceRef.current) return

    let cancelled = false

    const syncMarkers = async () => {
      for (const item of placeMarkersRef.current) {
        item.marker.map = null
      }
      placeMarkersRef.current = []

      const itemsForMap: Array<{
        id: string
        name: string
        location: { lat: number; lng: number } | null
        hasFuddi: boolean
        hasPhone: boolean
      }> =
        activeTab === 'saved'
          ? filteredSavedProfiles.map((p) => ({
              id: p.id,
              name: p.name,
              location: p.location,
              hasFuddi: Boolean(p.fuddiMatch),
              hasPhone: Boolean(p.phone),
            }))
          : filteredRestaurants.map((r) => ({
              id: r.id,
              name: r.name,
              location: r.location,
              hasFuddi: Boolean(r.fuddiMatch),
              hasPhone: Boolean(r.phone),
            }))

      if (itemsForMap.length === 0) return

      const markerLib = window.google?.maps?.importLibrary
        ? await window.google.maps.importLibrary('marker')
        : window.google?.maps?.marker
      const AdvancedMarkerElement = markerLib?.AdvancedMarkerElement
      if (cancelled || !AdvancedMarkerElement) return

      itemsForMap.forEach((item, idx) => {
        if (!item.location || (!item.location.lat && !item.location.lng)) return
        const isSelected = item.id === selectedId
        const tone: Exclude<PinTone, 'center'> = item.hasFuddi
          ? 'fuddi'
          : item.hasPhone
            ? 'lead_phone'
            : 'lead_no_phone'

        const pin = createPinElement(String(idx + 1), tone, isSelected)
        const marker = new AdvancedMarkerElement({
          map: mapInstanceRef.current,
          position: { lat: item.location.lat, lng: item.location.lng },
          title: `${item.name}${item.hasFuddi ? ' (En Fuddi)' : ''}`,
          zIndex: isSelected ? 60 : tone === 'fuddi' ? 25 : tone === 'lead_phone' ? 20 : 10,
        })
        marker.append(pin)

        pin.addEventListener('click', (ev) => {
          ev.stopPropagation()
          setSelectedId(item.id)
          const card = cardRefs.current[item.id]
          card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        })

        placeMarkersRef.current.push({ id: item.id, marker })
      })
    }

    void syncMarkers()

    return () => {
      cancelled = true
    }
  }, [mapReady, activeTab, filteredRestaurants, filteredSavedProfiles, selectedId])

  const handleToggleType = (typeId: string) => {
    setSelectedTypes((prev) => {
      if (prev.includes(typeId)) {
        if (prev.length === 1) return prev
        return prev.filter((t) => t !== typeId)
      }
      return [...prev, typeId]
    })
  }

  const handleUseCurrentLocation = () => {
    if (!navigator.geolocation) {
      setScanError('Tu navegador no soporta geolocalización.')
      return
    }
    setLocatingUser(true)
    setScanError('')
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocatingUser(false)
        updateCenter(pos.coords.latitude, pos.coords.longitude, true)
      },
      () => {
        setLocatingUser(false)
        setScanError('No se pudo obtener tu ubicación actual. Permite el acceso al GPS o haz clic en el mapa.')
      },
      { enableHighAccuracy: true, timeout: 10000 }
    )
  }

  const handleSearchLocation = async (e: React.FormEvent) => {
    e.preventDefault()
    const query = locationQuery.trim()
    if (!query || !window.google?.maps) return

    setSearchingLocation(true)
    setScanError('')
    try {
      const geocoder = new window.google.maps.Geocoder()
      const res = await geocoder.geocode({ address: query, region: 'EC' })
      const loc = res?.results?.[0]?.geometry?.location
      if (loc) {
        updateCenter(loc.lat(), loc.lng(), true)
        mapInstanceRef.current?.setZoom(15)
        if (!defaultSector) {
          setDefaultSector(query.split(',')[0].trim())
        }
      } else {
        setScanError('No se encontró esa ubicación. Prueba con una ciudad o sector más específico.')
      }
    } catch {
      setScanError('No se pudo buscar esa dirección. Puedes hacer clic directamente en el mapa.')
    } finally {
      setSearchingLocation(false)
    }
  }

  const runClientSidePlacesFallback = async (): Promise<ScannedRestaurant[]> => {
    const placesLib = await window.google.maps.importLibrary('places')
    const Place = placesLib?.Place
    const SearchNearbyRankPreference = placesLib?.SearchNearbyRankPreference

    if (!Place?.searchNearby) {
      throw new Error(
        'Places API (New) no está disponible en el SDK cliente. Habilita Places API (New) en Google Cloud Console.'
      )
    }

    const request = {
      fields: [
        'id',
        'displayName',
        'formattedAddress',
        'location',
        'photos',
        'nationalPhoneNumber',
        'internationalPhoneNumber',
        'websiteURI',
        'googleMapsURI',
        'rating',
        'userRatingCount',
        'primaryTypeDisplayName',
        'businessStatus',
      ],
      locationRestriction: {
        center: { lat: centerLat, lng: centerLng },
        radius,
      },
      includedTypes: selectedTypes,
      maxResultCount: 20,
      rankPreference:
        rankPreference === 'DISTANCE'
          ? SearchNearbyRankPreference?.DISTANCE || 'DISTANCE'
          : SearchNearbyRankPreference?.POPULARITY || 'POPULARITY',
      language: 'es',
      region: 'EC',
    }

    const { places } = await Place.searchNearby(request)
    const list: any[] = Array.isArray(places) ? places : []

    return list.map((p) => {
      const firstPhoto = Array.isArray(p?.photos) && p.photos.length > 0 ? p.photos[0] : null
      const firstAttr =
        firstPhoto && Array.isArray(firstPhoto.authorAttributions) && firstPhoto.authorAttributions.length > 0
          ? firstPhoto.authorAttributions[0]
          : null

      const lat = typeof p?.location?.lat === 'function' ? p.location.lat() : Number(p?.location?.lat || 0)
      const lng = typeof p?.location?.lng === 'function' ? p.location.lng() : Number(p?.location?.lng || 0)

      return {
        id: String(p?.id || ''),
        name: String(p?.displayName || 'Sin nombre'),
        address: String(p?.formattedAddress || 'Sin dirección'),
        shortAddress: String(p?.formattedAddress || ''),
        location: { lat, lng },
        phone: String(p?.nationalPhoneNumber || p?.internationalPhoneNumber || ''),
        internationalPhone: String(p?.internationalPhoneNumber || p?.nationalPhoneNumber || ''),
        websiteUri: String(p?.websiteURI || ''),
        googleMapsUri: String(p?.googleMapsURI || ''),
        rating: typeof p?.rating === 'number' ? p.rating : null,
        userRatingCount: typeof p?.userRatingCount === 'number' ? p.userRatingCount : null,
        category: String(p?.primaryTypeDisplayName || 'Restaurante'),
        businessStatus: String(p?.businessStatus || ''),
        photoUrl: firstPhoto?.getURI ? firstPhoto.getURI({ maxWidth: 400, maxHeight: 400 }) : '',
        photoAttribution: firstAttr
          ? {
              displayName: String(firstAttr.displayName || ''),
              uri: String(firstAttr.uri || ''),
            }
          : null,
        email: '',
      }
    })
  }

  const enrichPublicEmails = async (
    items: ScannedRestaurant[],
    idToken: string,
    target: 'google' | 'osm'
  ) => {
    const withWebsite = items
      .filter((r) => Boolean(r.websiteUri) && !r.email)
      .map((r) => ({ id: r.id, websiteUri: r.websiteUri }))

    if (withWebsite.length === 0) return

    setEnrichingEmails(true)
    try {
      const res = await fetch('/api/admin/restaurant-scanner/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ items: withWebsite }),
      })
      const data = await res.json().catch(() => null)
      if (res.ok && data?.emails) {
        const emailMap: Record<string, string> = data.emails
        const updater = (prev: ScannedRestaurant[]) =>
          prev.map((r) => (emailMap[r.id] ? { ...r, email: emailMap[r.id] } : r))
        if (target === 'osm') {
          setOsmResults(updater)
        } else {
          setGoogleResults(updater)
        }
      }
    } catch {
      // Silencioso
    } finally {
      setEnrichingEmails(false)
    }
  }

  const handleScanArea = async () => {
    if (scanning) return
    const targetMode: 'google' | 'osm' = activeTab === 'osm' ? 'osm' : 'google'
    if (activeTab === 'saved') {
      setActiveTab('osm')
    }

    setScanning(true)
    setScanError('')
    setScanInfo('')
    setSelectedId(null)

    try {
      const user = auth.currentUser
      if (!user) {
        setScanError('Sesión de administrador no encontrada. Recarga la página.')
        return
      }
      const idToken = await user.getIdToken()

      if (targetMode === 'osm') {
        const res = await fetch('/api/admin/restaurant-scanner/osm', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ lat: centerLat, lng: centerLng, radius }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          setScanError(data?.error || 'Error al escanear con OpenStreetMap.')
          return
        }
        const found: ScannedRestaurant[] = Array.isArray(data?.restaurants) ? data.restaurants : []
        setOsmResults(found)
        setHasScannedOsm(true)

        if (found.length === 0) {
          setScanInfo(
            'OpenStreetMap no tiene restaurantes mapeados en este radio. Puedes ampliar el radio o crear pre-perfiles manualmente.'
          )
        } else {
          if (mapInstanceRef.current && circleRef.current) {
            const bounds = circleRef.current.getBounds()
            if (bounds) mapInstanceRef.current.fitBounds(bounds, 36)
          }
          if (extractEmailsEnabled) {
            void enrichPublicEmails(found, idToken, 'osm')
          }
        }
        return
      }

      // Modo Google Maps (En vivo)
      const res = await fetch('/api/admin/restaurant-scanner', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          lat: centerLat,
          lng: centerLng,
          radius,
          types: selectedTypes,
          maxResults: 20,
          rankPreference,
        }),
      })

      const data = await res.json().catch(() => ({}))
      let found: ScannedRestaurant[] = []

      if (!res.ok) {
        if (res.status === 403 && data?.code === 'REFERRER_RESTRICTED') {
          found = await runClientSidePlacesFallback()
        } else {
          setScanError(data?.error || `No se pudo escanear la zona (HTTP ${res.status}).`)
          return
        }
      } else {
        found = Array.isArray(data?.restaurants) ? data.restaurants : []
      }

      setGoogleResults(found)
      setHasScannedGoogle(true)

      if (found.length === 0) {
        setScanInfo('No se encontraron restaurantes en este radio. Prueba ampliando el radio o moviendo el punto.')
      } else {
        if (mapInstanceRef.current && circleRef.current) {
          const bounds = circleRef.current.getBounds()
          if (bounds) mapInstanceRef.current.fitBounds(bounds, 36)
        }
        if (extractEmailsEnabled) {
          void enrichPublicEmails(found, idToken, 'google')
        }
      }
    } catch (err: any) {
      setScanError(err?.message || 'Error al escanear restaurantes en esta zona.')
    } finally {
      setScanning(false)
    }
  }

  // Guardar en lote todos los restaurantes Sin Fuddi escaneados desde OpenStreetMap
  const handleSaveAllOsmLeads = async () => {
    const toSave = enrichedRestaurants.filter(
      (r) => !r.fuddiMatch && !r.isSavedAsPreProfile
    )
    if (toSave.length === 0) return

    setSavingBatch(true)
    try {
      const user = auth.currentUser
      if (!user) return
      const idToken = await user.getIdToken()
      const res = await fetch('/api/admin/pre-profiles', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          items: toSave.map((r) => ({
            name: r.name,
            category: r.category,
            sector: r.sector || defaultSector,
            address: r.address,
            phone: r.phone,
            email: r.email,
            image: '',
            location: r.location,
            source: 'openstreetmap',
            osmId: r.osmId || '',
            published: true,
          })),
        }),
      })
      const data = await res.json().catch(() => null)
      if (res.ok && Array.isArray(data?.profiles)) {
        setSavedProfiles((prev) => {
          const map = new Map(prev.map((p) => [p.id, p]))
          ;(data.profiles as SavedPreProfile[]).forEach((p) => map.set(p.id, p))
          return Array.from(map.values())
        })
        setScanInfo(`Se guardaron ${data.profiles.length} pre-perfiles de OpenStreetMap en Firestore y ya están publicados en la Guía Local.`)
      }
    } finally {
      setSavingBatch(false)
    }
  }

  const fetchClientSidePlaceDetails = async (googlePlaceId: string) => {
    try {
      if (!googlePlaceId || !window.google?.maps?.importLibrary) return null
      const placesLib = await window.google.maps.importLibrary('places')
      const Place = placesLib?.Place
      if (!Place) return null
      const place = new Place({ id: googlePlaceId.replace(/^places\//, '') })
      await place.fetchFields({
        fields: [
          'displayName',
          'formattedAddress',
          'addressComponents',
          'location',
          'nationalPhoneNumber',
          'internationalPhoneNumber',
          'websiteURI',
          'googleMapsURI',
          'rating',
          'userRatingCount',
          'primaryTypeDisplayName',
          'types',
          'editorialSummary',
          'regularOpeningHours',
          'priceLevel',
          'hasDelivery',
          'hasTakeout',
          'hasDineIn',
          'isReservable',
          'servesBreakfast',
          'servesLunch',
          'servesDinner',
          'servesCoffee',
          'servesVegetarianFood',
          'hasOutdoorSeating',
          'isGoodForGroups',
          'isGoodForChildren',
          'parkingOptions',
          'paymentOptions',
        ],
      })

      const services: string[] = []
      if (place.hasDelivery === true) services.push('Delivery')
      if (place.hasTakeout === true) services.push('Para llevar')
      if (place.hasDineIn === true) services.push('Consumo en local')
      if (place.isReservable === true) services.push('Reservas')
      if (place.servesBreakfast === true) services.push('Desayunos')
      if (place.servesLunch === true) services.push('Almuerzos')
      if (place.servesDinner === true) services.push('Cenas')
      if (place.servesCoffee === true) services.push('Café')
      if (place.servesVegetarianFood === true) services.push('Opciones vegetarianas')
      if (place.hasOutdoorSeating === true) services.push('Terraza / Aire libre')
      if (place.isGoodForGroups === true) services.push('Ideal para grupos')
      if (place.isGoodForChildren === true) services.push('Apto para niños')
      if (
        place.parkingOptions &&
        (place.parkingOptions.hasFreeParkingLot ||
          place.parkingOptions.hasFreeStreetParking ||
          place.parkingOptions.hasPaidParkingLot ||
          place.parkingOptions.hasValetParking)
      ) {
        services.push('Parqueadero')
      }
      if (
        place.paymentOptions &&
        (place.paymentOptions.acceptsCreditCards || place.paymentOptions.acceptsDebitCards)
      ) {
        services.push('Acepta tarjeta')
      }

      const priceMap: Record<string, string> = {
        FREE: '$',
        INEXPENSIVE: '$',
        MODERATE: '$$',
        EXPENSIVE: '$$$',
        VERY_EXPENSIVE: '$$$$',
        PRICE_LEVEL_FREE: '$',
        PRICE_LEVEL_INEXPENSIVE: '$',
        PRICE_LEVEL_MODERATE: '$$',
        PRICE_LEVEL_EXPENSIVE: '$$$',
        PRICE_LEVEL_VERY_EXPENSIVE: '$$$$',
      }

      const comps: any[] = Array.isArray(place.addressComponents) ? place.addressComponents : []
      const findComp = (types: string[]) => {
        for (const t of types) {
          const found = comps.find((c) => Array.isArray(c?.types) && c.types.includes(t))
          if (found?.longText || found?.shortText) return String(found.longText || found.shortText).trim()
        }
        return ''
      }
      const sub = findComp(['neighborhood', 'sublocality_level_1', 'sublocality'])
      const city = findComp(['locality', 'administrative_area_level_2'])
      const sector = sub && city && sub.toLowerCase() !== city.toLowerCase() ? `${sub}, ${city}` : sub || city

      return {
        name: place.displayName ? String(place.displayName).trim() : '',
        address: place.formattedAddress ? String(place.formattedAddress).trim() : '',
        sector,
        phone: String(place.nationalPhoneNumber || place.internationalPhoneNumber || '').trim(),
        website: place.websiteURI ? String(place.websiteURI).trim() : '',
        googleMapsUri: place.googleMapsURI ? String(place.googleMapsURI).trim() : '',
        description: place.editorialSummary ? String(place.editorialSummary).trim() : '',
        openingHours: Array.isArray(place.regularOpeningHours?.weekdayDescriptions)
          ? place.regularOpeningHours.weekdayDescriptions.map((l: any) => String(l).trim()).filter(Boolean)
          : [],
        priceLevel: priceMap[String(place.priceLevel || '')] || '',
        services,
        rating: typeof place.rating === 'number' ? place.rating : null,
        userRatingCount: typeof place.userRatingCount === 'number' ? place.userRatingCount : null,
      }
    } catch {
      return null
    }
  }

  const enrichScannedPreProfile = async (
    seed: PreProfileFormData,
    idToken: string
  ): Promise<{ data: PreProfileFormData; enriched: boolean }> => {
    const res = await fetch('/api/admin/restaurant-scanner/enrich', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        googlePlaceId: seed.googlePlaceId || '',
        name: seed.name || '',
        lat: seed.location?.lat,
        lng: seed.location?.lng,
        address: seed.address || '',
        phone: seed.phone || '',
        websiteUri: seed.website || '',
        category: seed.category || '',
      }),
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      throw new Error(data?.error || 'No se pudo completar el enriquecimiento.')
    }

    const srv = data?.ok && data?.enriched ? data.enriched : null
    let clientDetails: Awaited<ReturnType<typeof fetchClientSidePlaceDetails>> = null
    if (data?.needsClientPlaceDetails && seed.googlePlaceId) {
      clientDetails = await fetchClientSidePlaceDetails(seed.googlePlaceId)
    }
    const sources: string[] = Array.isArray(data?.sources) ? data.sources : []
    const isPlusCode = (value: string) =>
      !value || /^[A-Z0-9]{4,8}\+[A-Z0-9]{2,4}(\s*,.*)?$/i.test(value.trim())
    const enrichedAddress =
      (srv?.address && !isPlusCode(srv.address) ? srv.address : '') ||
      (clientDetails?.address && !isPlusCode(clientDetails.address) ? clientDetails.address : '') ||
      srv?.address ||
      clientDetails?.address ||
      seed.address

    return {
      enriched: sources.length > 0 || Boolean(clientDetails),
      data: {
        ...seed,
        name: seed.name || clientDetails?.name || srv?.name || '',
        category: srv?.category || seed.category || 'Restaurante',
        sector: srv?.sector || clientDetails?.sector || seed.sector || '',
        address: enrichedAddress,
        phone: seed.phone || clientDetails?.phone || srv?.phone || '',
        whatsapp: srv?.whatsapp || seed.whatsapp || '',
        email: srv?.email || seed.email || '',
        website: srv?.website || clientDetails?.website || seed.website || '',
        instagram: srv?.instagram || seed.instagram || '',
        facebook: srv?.facebook || seed.facebook || '',
        description: clientDetails?.description || srv?.description || seed.description || '',
        openingHours:
          (clientDetails?.openingHours?.length
            ? clientDetails.openingHours
            : srv?.openingHours?.length
              ? srv.openingHours
              : seed.openingHours) || [],
        priceLevel: clientDetails?.priceLevel || srv?.priceLevel || seed.priceLevel || '',
        services: Array.from(
          new Set([...(seed.services || []), ...(srv?.services || []), ...(clientDetails?.services || [])])
        ),
        googleMapsUri: clientDetails?.googleMapsUri || srv?.googleMapsUri || seed.googleMapsUri || '',
        rating: clientDetails?.rating ?? srv?.rating ?? seed.rating ?? null,
        userRatingCount: clientDetails?.userRatingCount ?? srv?.userRatingCount ?? seed.userRatingCount ?? null,
        image: seed.image || srv?.image || '',
        osmId: seed.osmId || srv?.osmId || '',
        location: srv?.location || seed.location,
      },
    }
  }

  const enrichPreProfileData = async (seed: PreProfileFormData) => {
    setEnrichingModal(true)
    try {
      const user = auth.currentUser
      if (!user) return
      const idToken = await user.getIdToken()
      const res = await fetch('/api/admin/restaurant-scanner/enrich', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          googlePlaceId: seed.googlePlaceId || '',
          name: seed.name || '',
          lat: seed.location?.lat,
          lng: seed.location?.lng,
          address: seed.address || '',
          phone: seed.phone || '',
          websiteUri: seed.website || '',
          category: seed.category || '',
        }),
      })
      const data = await res.json().catch(() => null)
      const srv = data?.ok && data?.enriched ? data.enriched : null
      const sources: string[] = Array.isArray(data?.sources) ? [...data.sources] : []

      let clientDetails: Awaited<ReturnType<typeof fetchClientSidePlaceDetails>> = null
      if (data?.needsClientPlaceDetails && seed.googlePlaceId) {
        clientDetails = await fetchClientSidePlaceDetails(seed.googlePlaceId)
        if (clientDetails) {
          sources.unshift('Google Places')
        }
      }

      if (sources.length > 0) {
        setEnrichmentSources(Array.from(new Set(sources)))
      }

      if (srv || clientDetails) {
        setModalInitialData((prev) => {
          if (!prev) return prev
          const mergedServices = Array.from(
            new Set([
              ...(prev.services || []),
              ...(srv?.services || []),
              ...(clientDetails?.services || []),
            ])
          )
          const mergedHours =
            (clientDetails?.openingHours && clientDetails.openingHours.length > 0
              ? clientDetails.openingHours
              : srv?.openingHours && srv.openingHours.length > 0
                ? srv.openingHours
                : prev.openingHours) || []

          const isPlusCode = (val: string) =>
            !val || /^[A-Z0-9]{4,8}\+[A-Z0-9]{2,4}(\s*,.*)?$/i.test(val.trim())
          const resolvedAddress =
            (srv?.address && !isPlusCode(srv.address) ? srv.address : '') ||
            (clientDetails?.address && !isPlusCode(clientDetails.address) ? clientDetails.address : '') ||
            srv?.address ||
            clientDetails?.address ||
            prev.address

          return {
            ...prev,
            name: prev.name || clientDetails?.name || srv?.name || '',
            category: srv?.category || prev.category || 'Restaurante',
            sector: srv?.sector || clientDetails?.sector || prev.sector || '',
            address: resolvedAddress,
            phone: prev.phone || clientDetails?.phone || srv?.phone || '',
            whatsapp: srv?.whatsapp || prev.whatsapp || '',
            email: srv?.email || prev.email || '',
            website: srv?.website || clientDetails?.website || prev.website || '',
            instagram: srv?.instagram || prev.instagram || '',
            facebook: srv?.facebook || prev.facebook || '',
            description: clientDetails?.description || srv?.description || prev.description || '',
            openingHours: mergedHours,
            priceLevel: clientDetails?.priceLevel || srv?.priceLevel || prev.priceLevel || '',
            services: mergedServices,
            googleMapsUri: clientDetails?.googleMapsUri || srv?.googleMapsUri || prev.googleMapsUri || '',
            rating: clientDetails?.rating ?? srv?.rating ?? prev.rating ?? null,
            userRatingCount: clientDetails?.userRatingCount ?? srv?.userRatingCount ?? prev.userRatingCount ?? null,
            image: prev.image || srv?.image || '',
            osmId: prev.osmId || srv?.osmId || '',
            location: srv?.location || prev.location,
          }
        })
      }
    } finally {
      setEnrichingModal(false)
    }
  }

  const buildPreProfileFromRestaurant = (restaurant: EnrichedRestaurant): PreProfileFormData => {
    const phoneDigits = (restaurant.phone || restaurant.internationalPhone || '').replace(/\D/g, '')
    const guessedWhatsapp =
      phoneDigits.startsWith('5939') && phoneDigits.length >= 12
        ? `0${phoneDigits.slice(3, 12)}`
        : phoneDigits.startsWith('09') && phoneDigits.length === 10
          ? phoneDigits
          : ''

    const webUri = restaurant.websiteUri || ''
    const isIg = /instagram\.com/i.test(webUri)
    const isFb = /facebook\.com/i.test(webUri)

    return {
      id: restaurant.osmId ? undefined : restaurant.id,
      name: restaurant.name || '',
      category: restaurant.category || 'Restaurante',
      sector: restaurant.sector || defaultSector,
      address: restaurant.address || restaurant.shortAddress || '',
      phone: restaurant.phone || restaurant.internationalPhone || '',
      internationalPhone: restaurant.internationalPhone || '',
      shortAddress: restaurant.shortAddress || '',
      businessStatus: restaurant.businessStatus || '',
      photoAttribution: restaurant.photoAttribution,
      whatsapp: guessedWhatsapp,
      email: restaurant.email || '',
      website: !isIg && !isFb ? webUri : '',
      instagram: isIg ? webUri : '',
      facebook: isFb ? webUri : '',
      description: '',
      openingHours: [],
      priceLevel: '',
      services: [],
      googleMapsUri: restaurant.googleMapsUri || '',
      rating: restaurant.rating ?? null,
      userRatingCount: restaurant.userRatingCount ?? null,
      image: restaurant.photoUrl || '',
      location:
        restaurant.location && (restaurant.location.lat || restaurant.location.lng)
          ? restaurant.location
          : { lat: centerLat, lng: centerLng },
      source: restaurant.osmId ? 'openstreetmap' : 'manual',
      osmId: restaurant.osmId || '',
      googlePlaceId: restaurant.osmId ? '' : restaurant.id,
      published: true,
    }
  }

  const mergeScannedImageIntoSavedProfile = (
    scanned: PreProfileFormData,
    saved: SavedPreProfile
  ): PreProfileFormData => ({
    ...scanned,
    id: saved.id,
    name: saved.name || scanned.name,
    category: saved.category || scanned.category,
    sector: saved.sector || scanned.sector,
    address: saved.address || scanned.address,
    phone: saved.phone || scanned.phone,
    internationalPhone: saved.internationalPhone || scanned.internationalPhone,
    shortAddress: saved.shortAddress || scanned.shortAddress,
    businessStatus: saved.businessStatus || scanned.businessStatus,
    photoAttribution: saved.photoAttribution || scanned.photoAttribution,
    whatsapp: saved.whatsapp || scanned.whatsapp,
    email: saved.email || scanned.email,
    website: saved.website || scanned.website,
    instagram: saved.instagram || scanned.instagram,
    facebook: saved.facebook || scanned.facebook,
    description: saved.description || scanned.description,
    openingHours: saved.openingHours?.length ? saved.openingHours : scanned.openingHours,
    priceLevel: saved.priceLevel || scanned.priceLevel,
    services: saved.services?.length ? saved.services : scanned.services,
    googleMapsUri: saved.googleMapsUri || scanned.googleMapsUri,
    rating: saved.rating ?? scanned.rating,
    userRatingCount: saved.userRatingCount ?? scanned.userRatingCount,
    image: scanned.image,
    location: saved.location || scanned.location,
    source: saved.source,
    osmId: saved.osmId || scanned.osmId,
    googlePlaceId: saved.googlePlaceId || scanned.googlePlaceId,
    published: saved.published,
  })

  const handleQuickSavePreProfile = async (restaurant: EnrichedRestaurant) => {
    setSavingPlaceId(restaurant.id)
    setScanError('')
    setScanInfo('')
    try {
      const user = auth.currentUser
      if (!user) {
        throw new Error('Sesión de administrador no encontrada. Recarga la página.')
      }
      const idToken = await user.getIdToken()
      const savedProfile = savedProfiles.find(
        (profile) =>
          profile.googlePlaceId === restaurant.id ||
          Boolean(restaurant.osmId && profile.osmId === restaurant.osmId)
      )
      const scannedProfile = buildPreProfileFromRestaurant(restaurant)
      const seed = savedProfile
        ? mergeScannedImageIntoSavedProfile(scannedProfile, savedProfile)
        : scannedProfile
      let profileData = seed
      let enrichmentCompleted = false
      let enrichmentWarning = ''

      if (!savedProfile) {
        try {
          const enrichment = await enrichScannedPreProfile(seed, idToken)
          profileData = enrichment.data
          enrichmentCompleted = enrichment.enriched
        } catch (err) {
          enrichmentWarning =
            err instanceof Error ? err.message : 'El enriquecimiento adicional no está disponible.'
        }
      }

      const res = await fetch('/api/admin/pre-profiles', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(profileData),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok || !Array.isArray(data?.profiles)) {
        throw new Error(data?.error || 'No se pudo guardar el pre-perfil.')
      }

      setSavedProfiles((prev) => {
        const map = new Map(prev.map((profile) => [profile.id, profile]))
        ;(data.profiles as SavedPreProfile[]).forEach((profile) => map.set(profile.id, profile))
        return Array.from(map.values())
      })
      const imageWarning = data.imageCacheFailed
        ? ' La imagen no se pudo almacenar permanentemente.'
        : ''
      if (savedProfile) {
        setScanInfo(`${restaurant.name}: se actualizó la imagen del pre-perfil.${imageWarning}`)
      } else {
        setScanInfo(
          enrichmentCompleted
            ? `${restaurant.name} se guardó como pre-perfil con los datos del escaneo y el enriquecimiento disponible.${imageWarning}`
            : `${restaurant.name} se guardó como pre-perfil con los datos del escaneo. ${
                enrichmentWarning || 'No se pudo completar el enriquecimiento adicional.'
              }${imageWarning}`
        )
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Error al guardar el pre-perfil.')
    } finally {
      setSavingPlaceId((current) => (current === restaurant.id ? null : current))
    }
  }

  const handleOpenNewManualModal = (restaurant?: EnrichedRestaurant) => {
    setEnrichmentSources([])
    setModalMode('create')
    if (!restaurant) {
      setModalInitialData({
        name: '',
        category: 'Restaurante',
        sector: defaultSector,
        address: '',
        phone: '',
        whatsapp: '',
        email: '',
        website: '',
        instagram: '',
        facebook: '',
        description: '',
        openingHours: [],
        priceLevel: '',
        services: [],
        googleMapsUri: '',
        rating: null,
        userRatingCount: null,
        image: '',
        location: { lat: centerLat, lng: centerLng },
        source: 'manual',
        googlePlaceId: '',
        published: true,
      })
      setModalOpen(true)
      return
    }

    const initial = buildPreProfileFromRestaurant(restaurant)
    setModalInitialData(initial)
    setModalOpen(true)
    void enrichPreProfileData(initial)
  }

  const handleOpenEditModal = (profile: SavedPreProfile, mode: 'create' | 'edit' = 'edit') => {
    setEnrichmentSources([])
    setModalMode(mode)
    const suggestedSlug =
      profile.slug?.trim() ||
      (mode === 'create'
        ? slugifyPreProfileName(profile.name) || profile.id.toLowerCase().replace(/[^a-z0-9]/g, '')
        : '')
    setModalInitialData({
      id: profile.id,
      slug: suggestedSlug,
      internationalPhone: profile.internationalPhone || '',
      shortAddress: profile.shortAddress || '',
      businessStatus: profile.businessStatus || '',
      photoAttribution: profile.photoAttribution || null,
      name: profile.name,
      category: profile.category,
      sector: profile.sector,
      address: profile.address,
      phone: profile.phone,
      whatsapp: profile.whatsapp || '',
      whatsapps: profile.whatsapps || (profile.whatsapp ? [profile.whatsapp] : []),
      email: profile.email,
      website: profile.website || '',
      instagram: profile.instagram || '',
      facebook: profile.facebook || '',
      tiktok: profile.tiktok || '',
      otherLinks: profile.otherLinks || [],
      description: profile.description || '',
      openingHours: profile.openingHours || [],
      priceLevel: profile.priceLevel || '',
      services: profile.services || [],
      googleMapsUri: profile.googleMapsUri || '',
      rating: profile.rating ?? null,
      userRatingCount: profile.userRatingCount ?? null,
      image: profile.image,
      location: profile.location,
      source: profile.source,
      osmId: profile.osmId,
      googlePlaceId: profile.googlePlaceId,
      published: mode === 'create' ? true : profile.published,
    })
    setModalOpen(true)
  }

  const handleSaveModalPreProfile = async (
    formData: PreProfileFormData
  ): Promise<SavedPreProfileResult | null> => {
    setSavingModal(true)
    try {
      const user = auth.currentUser
      if (!user) return null
      const idToken = await user.getIdToken()
      const res = await fetch('/api/admin/pre-profiles', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(formData),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !Array.isArray(data?.profiles)) {
        throw new Error(data?.error || 'No se pudo guardar el pre-perfil.')
      }

      const returnedProfiles = data.profiles as SavedPreProfile[]
      let primarySaved =
        returnedProfiles.find((p) => (formData.id ? p.id === formData.id : true)) ||
        returnedProfiles[0]

      // Si tiene googlePlaceId y aún no tiene foto en Storage, intentar guardarla automáticamente
      if (
        primarySaved?.id &&
        primarySaved.googlePlaceId &&
        (!primarySaved.image || primarySaved.image.startsWith('/api/'))
      ) {
        try {
          const imgRes = await fetch('/api/admin/pre-profiles', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({ action: 'refresh-image', id: primarySaved.id }),
          })
          const imgData = await imgRes.json().catch(() => null)
          if (imgRes.ok && imgData?.ok && imgData?.profile?.image) {
            primarySaved = {
              ...primarySaved,
              image: imgData.profile.image,
              photoAttribution: imgData.profile.photoAttribution || primarySaved.photoAttribution,
            }
          }
        } catch {
          // Continuar aunque falle el refresh de imagen
        }
      }

      setSavedProfiles((prev) => {
        const map = new Map(prev.map((p) => [p.id, p]))
        returnedProfiles.forEach((p) => map.set(p.id, p))
        if (primarySaved?.id) {
          map.set(primarySaved.id, primarySaved)
        }
        return Array.from(map.values())
      })

      if (primarySaved?.slug) {
        setProfileImageFeedback({
          profileId: primarySaved.id,
          message: `Pre-perfil guardado: www.fuddi.shop/${primarySaved.slug}?src=gmaps`,
          isError: false,
        })
        return {
          id: primarySaved.id,
          slug: primarySaved.slug,
          name: primarySaved.name,
        }
      }

      setModalOpen(false)
      setModalInitialData(null)
      return null
    } finally {
      setSavingModal(false)
    }
  }

  const handleRefreshProfileImage = async (profile: SavedPreProfile) => {
    setSavingPlaceId(profile.id)
    setProfileImageFeedback(null)
    try {
      const user = auth.currentUser
      if (!user) {
        throw new Error('Sesión de administrador no encontrada. Recarga la página.')
      }
      const idToken = await user.getIdToken()
      const res = await fetch('/api/admin/pre-profiles', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action: 'refresh-image', id: profile.id }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok || !data?.profile) {
        throw new Error(data?.error || 'No se pudo actualizar la imagen.')
      }

      const updatedProfile = data.profile as SavedPreProfile
      setSavedProfiles((prev) =>
        prev.map((current) => (current.id === updatedProfile.id ? updatedProfile : current))
      )
      setProfileImageFeedback({
        profileId: profile.id,
        message: 'Imagen actualizada correctamente.',
        isError: false,
      })
    } catch (err) {
      setProfileImageFeedback({
        profileId: profile.id,
        message: err instanceof Error ? err.message : 'Error al actualizar la imagen.',
        isError: true,
      })
    } finally {
      setSavingPlaceId((current) => (current === profile.id ? null : current))
    }
  }

  const handlePromoteToCreated = async (profile: SavedPreProfile) => {
    const generatedSlug = slugifyPreProfileName(profile.name) || profile.id.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (!generatedSlug) return

    setSavingPlaceId(profile.id)
    setProfileImageFeedback(null)

    try {
      const user = auth.currentUser
      if (!user) return
      const idToken = await user.getIdToken()

      const patchRes = await fetch('/api/admin/pre-profiles', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          id: profile.id,
          slug: generatedSlug,
          published: true,
        }),
      })
      const patchData = await patchRes.json().catch(() => null)
      if (!patchRes.ok || !patchData?.ok) {
        throw new Error(patchData?.error || 'No se pudo crear el link del pre-perfil.')
      }

      let updatedImage = profile.image
      let updatedAttribution = profile.photoAttribution || null

      // Si no tiene foto en Storage y tiene googlePlaceId, intentar guardarla automáticamente
      if (profile.googlePlaceId && (!profile.image || profile.image.startsWith('/api/'))) {
        try {
          const imgRes = await fetch('/api/admin/pre-profiles', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({ action: 'refresh-image', id: profile.id }),
          })
          const imgData = await imgRes.json().catch(() => null)
          if (imgRes.ok && imgData?.ok && imgData?.profile?.image) {
            updatedImage = imgData.profile.image
            updatedAttribution = imgData.profile.photoAttribution || updatedAttribution
          }
        } catch {
          // Continuar aunque falle el refresh de imagen
        }
      }

      setSavedProfiles((prev) =>
        prev.map((p) =>
          p.id === profile.id
            ? {
                ...p,
                slug: generatedSlug,
                published: true,
                image: updatedImage,
                photoAttribution: updatedAttribution,
              }
            : p
        )
      )
      setProfileImageFeedback({
        profileId: profile.id,
        message: `Pre-perfil creado: fuddi.shop/${generatedSlug}`,
        isError: false,
      })
    } catch (err: any) {
      setProfileImageFeedback({
        profileId: profile.id,
        message: err?.message || 'No se pudo crear el pre-perfil.',
        isError: true,
      })
    } finally {
      setSavingPlaceId(null)
    }
  }

  const handleUpdateMapsLinkStatus = async (
    profile: SavedPreProfile,
    nextStatus: GoogleMapsLinkStatus
  ) => {
    const prevStatus: GoogleMapsLinkStatus = profile.googleMapsLinkStatus || 'not_suggested'
    if (prevStatus === nextStatus) return

    setSavedProfiles((prev) =>
      prev.map((p) =>
        p.id === profile.id ? { ...p, googleMapsLinkStatus: nextStatus } : p
      )
    )
    try {
      const user = auth.currentUser
      if (!user) return
      const idToken = await user.getIdToken()
      const res = await fetch('/api/admin/pre-profiles', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ id: profile.id, googleMapsLinkStatus: nextStatus }),
      })
      if (!res.ok) throw new Error('Error guardando estado')
    } catch {
      setSavedProfiles((prev) =>
        prev.map((p) =>
          p.id === profile.id ? { ...p, googleMapsLinkStatus: prevStatus } : p
        )
      )
    }
  }

  const handleCheckMapsLinkStatus = async (profile: SavedPreProfile) => {
    if (!profile.googlePlaceId) return
    setCheckingMapsLinkId(profile.id)
    setProfileImageFeedback(null)

    try {
      const user = auth.currentUser
      if (!user) return
      const idToken = await user.getIdToken()
      const res = await fetch('/api/admin/pre-profiles', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action: 'check-maps-link', id: profile.id }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'No se pudo consultar Google Maps.')
      }

      if (data.approved && data.profile) {
        setSavedProfiles((prev) =>
          prev.map((p) => (p.id === profile.id ? { ...p, ...data.profile } : p))
        )
        setProfileImageFeedback({
          profileId: profile.id,
          message: `¡Aprobada! Google Maps ya muestra ${data.websiteUri}`,
          isError: false,
        })
      } else {
        setProfileImageFeedback({
          profileId: profile.id,
          message: data.websiteUri
            ? `Aún no aparece tu enlace en Sitio web (actual: ${data.websiteUri}).`
            : 'Google Maps todavía no muestra tu enlace en Sitio web.',
          isError: false,
        })
      }
    } catch (err: any) {
      setProfileImageFeedback({
        profileId: profile.id,
        message: err?.message || 'Error al verificar en Google Maps.',
        isError: true,
      })
    } finally {
      setCheckingMapsLinkId(null)
    }
  }

  const handleTogglePublished = async (profile: SavedPreProfile) => {
    const nextPublished = !profile.published
    setSavedProfiles((prev) =>
      prev.map((p) => (p.id === profile.id ? { ...p, published: nextPublished } : p))
    )
    try {
      const user = auth.currentUser
      if (!user) return
      const idToken = await user.getIdToken()
      await fetch('/api/admin/pre-profiles', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ id: profile.id, published: nextPublished }),
      })
    } catch {
      setSavedProfiles((prev) =>
        prev.map((p) => (p.id === profile.id ? { ...p, published: profile.published } : p))
      )
    }
  }

  const handleDeletePreProfile = async (id: string) => {
    if (!confirm('¿Eliminar este pre-perfil de la Guía Local?')) return
    setSavedProfiles((prev) => prev.filter((p) => p.id !== id))
    try {
      const user = auth.currentUser
      if (!user) return
      const idToken = await user.getIdToken()
      await fetch(`/api/admin/pre-profiles?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${idToken}` },
      })
    } catch {
      void loadFuddiContextAndProfiles()
    }
  }

  const handleUpdateProspectStatus = async (placeId: string, nextStatus: ProspectStatus) => {
    const prevStatus = prospectStatuses[placeId] || 'none'
    setProspectStatuses((prev) => {
      const next = { ...prev }
      if (nextStatus === 'none') {
        delete next[placeId]
      } else {
        next[placeId] = nextStatus
      }
      return next
    })
    setSavingPlaceId(placeId)

    try {
      const user = auth.currentUser
      if (!user) return
      const idToken = await user.getIdToken()
      const res = await fetch('/api/admin/restaurant-scanner/fuddi-context', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'set_status',
          placeId,
          status: nextStatus,
        }),
      })
      if (!res.ok) {
        setProspectStatuses((prev) => ({ ...prev, [placeId]: prevStatus }))
      }
    } catch {
      setProspectStatuses((prev) => ({ ...prev, [placeId]: prevStatus }))
    } finally {
      setSavingPlaceId((curr) => (curr === placeId ? null : curr))
    }
  }

  const handleConfirmFuddiLink = async (businessId: string, placeId: string) => {
    setSavingPlaceId(placeId)
    try {
      const user = auth.currentUser
      if (!user) return
      const idToken = await user.getIdToken()
      const res = await fetch('/api/admin/restaurant-scanner/fuddi-context', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'link_place_id',
          businessId,
          placeId,
        }),
      })
      if (res.ok) {
        setFuddiStores((prev) =>
          prev.map((s) => (s.id === businessId ? { ...s, googlePlaceId: placeId } : s))
        )
      }
    } finally {
      setSavingPlaceId((curr) => (curr === placeId ? null : curr))
    }
  }

  const handleSelectItemOnMap = (id: string, loc: { lat: number; lng: number } | null) => {
    setSelectedId(id)
    if (mapInstanceRef.current && loc && (loc.lat || loc.lng)) {
      mapInstanceRef.current.panTo({ lat: loc.lat, lng: loc.lng })
      if ((mapInstanceRef.current.getZoom() || 15) < 16) {
        mapInstanceRef.current.setZoom(16)
      }
    }
  }

  const handleCopy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedValue(value)
      setTimeout(() => setCopiedValue((prev) => (prev === value ? null : prev)), 1800)
    } catch {
      // ignore
    }
  }

  const unsavedOsmLeadsCount =
    activeTab === 'osm'
      ? enrichedRestaurants.filter((r) => !r.fuddiMatch && !r.isSavedAsPreProfile).length
      : 0

  return (
    <div className="min-h-full bg-[#F9F5E9] text-[#1F1A17] rounded-3xl p-4 md:p-6 border border-[#E8E1D3]">
      {/* Encabezado */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-5">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#465945]/10 text-[#465945] text-xs font-bold mb-2">
            <i className="bi bi-compass-fill"></i>
            <span>Mapa de Cobertura y Guía Local</span>
            {!loadingFuddiContext && (
              <span className="text-[#6E655D] font-semibold">
                · {fuddiStores.length} en Fuddi · {savedProfiles.length} pre-perfiles
              </span>
            )}
          </div>
          <h1 className="text-2xl md:text-3xl font-black tracking-tight leading-tight text-[#1F1A17]">
            Escáner de Restaurantes
          </h1>
          <p className="text-sm font-medium text-[#6E655D] leading-relaxed mt-1">
            Cruza zonas contra tus tiendas Fuddi, importa pre-perfiles guardables con OpenStreetMap o créalos manualmente para la Guía Local de inicio.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleOpenNewManualModal()}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-white border border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0] text-xs font-bold transition-colors"
          >
            <i className="bi bi-plus-circle-fill text-[#465945]"></i>
            <span>Nuevo pre-perfil</span>
          </button>

          <button
            type="button"
            onClick={handleUseCurrentLocation}
            disabled={locatingUser}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-white border border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0] text-xs font-bold transition-colors disabled:opacity-60"
          >
            <i className={`bi ${locatingUser ? 'bi-arrow-repeat animate-spin' : 'bi-geo-alt-fill text-[#C11640]'}`}></i>
            <span>{locatingUser ? 'Ubicando...' : 'Mi ubicación'}</span>
          </button>

          {activeTab !== 'saved' && (
            <button
              type="button"
              onClick={() => void handleScanArea()}
              disabled={scanning || !mapReady}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-sm font-bold shadow-[0_8px_20px_rgba(193,22,64,0.22)] transition-all active:scale-[0.98] disabled:opacity-60"
            >
              <i className={`bi ${scanning ? 'bi-arrow-repeat animate-spin' : 'bi-search'}`}></i>
              <span>
                {scanning
                  ? 'Escaneando...'
                  : activeTab === 'osm'
                    ? 'Escanear con OpenStreetMap'
                    : 'Escanear esta zona'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Selector de fuente / modo */}
      <div className="flex flex-wrap items-center gap-2 mb-5">
        {[
          {
            id: 'saved' as ScannerTab,
            label: `Pre-perfiles guardados (${savedProfiles.length})`,
            icon: 'bi-bookmark-check-fill',
            desc: 'Guía Local en /',
          },
          {
            id: 'google' as ScannerTab,
            label: 'Google Maps (En vivo)',
            icon: 'bi-google',
            desc: 'Prospección en tiempo real',
          },
          {
            id: 'osm' as ScannerTab,
            label: 'OpenStreetMap (Guardable)',
            icon: 'bi-globe-americas',
            desc: 'Importar como pre-perfiles',
          },
        ].map((tab) => {
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id)
                setScanError('')
                setScanInfo('')
              }}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-bold border transition-all ${
                active
                  ? 'bg-[#465945] border-[#465945] text-white shadow-sm'
                  : 'bg-white border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0]'
              }`}
            >
              <i className={`bi ${tab.icon}`}></i>
              <span>{tab.label}</span>
            </button>
          )
        })}
      </div>

      {/* Layout principal */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Columna izquierda: Mapa y controles */}
        <div className="xl:col-span-6 space-y-4">
          <div className="bg-white rounded-2xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] overflow-hidden">
            <form onSubmit={handleSearchLocation} className="p-3.5 border-b border-[#E8E1D3] flex gap-2">
              <div className="relative flex-1">
                <i className="bi bi-search absolute left-3.5 top-1/2 -translate-y-1/2 text-[#6E655D] text-sm"></i>
                <input
                  type="text"
                  value={locationQuery}
                  onChange={(e) => setLocationQuery(e.target.value)}
                  placeholder="Ir a un sector o ciudad (ej. La Aurora, Daule)"
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] placeholder:text-[#6E655D] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                />
              </div>
              <button
                type="submit"
                disabled={searchingLocation || !locationQuery.trim()}
                className="px-4 py-2.5 rounded-xl bg-[#465945] hover:bg-[#374736] text-white text-xs font-bold transition-colors disabled:opacity-50 shrink-0"
              >
                {searchingLocation ? 'Buscando...' : 'Ir'}
              </button>
            </form>

            <div className="relative w-full h-[380px] md:h-[440px] bg-[#F2ECE0]">
              <div ref={mapContainerRef} className="w-full h-full" />

              {!mapReady && !mapError && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#F2ECE0]/90 text-[#6E655D] gap-2">
                  <div className="w-8 h-8 rounded-full border-2 border-[#C11640] border-t-transparent animate-spin" />
                  <span className="text-xs font-semibold">Cargando mapa interactivo...</span>
                </div>
              )}

              {mapError && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#F2ECE0] p-6 text-center">
                  <i className="bi bi-exclamation-triangle-fill text-2xl text-[#C11640] mb-2"></i>
                  <p className="text-sm font-bold text-[#1F1A17]">{mapError}</p>
                </div>
              )}

              {mapReady && (
                <div className="absolute bottom-3 left-3 bg-white/95 backdrop-blur-sm border border-[#E8E1D3] rounded-xl px-3 py-1.5 text-[11px] font-semibold text-[#6E655D] shadow-sm">
                  <span className="text-[#1F1A17] font-bold">Centro:</span> {centerLat.toFixed(5)}, {centerLng.toFixed(5)} · Haz clic o arrastra el pin rojo
                </div>
              )}
            </div>

            {/* Leyenda */}
            <div className="px-4 py-2.5 bg-[#F9F5E9]/70 border-y border-[#E8E1D3] flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] font-bold text-[#6E655D]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-full bg-[#5B7A5A] border border-white shadow-xs"></span>
                <span>En Fuddi</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-full bg-[#C84B31] border border-white shadow-xs"></span>
                <span>Lead con celular (prioridad alta)</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-full bg-[#8E877F] border border-white shadow-xs"></span>
                <span>Sin celular (visita presencial)</span>
              </span>
            </div>

            {/* Controles */}
            <div className="p-4 space-y-4">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-extrabold uppercase tracking-wider text-[#6E655D]">
                    Radio de escaneo
                  </label>
                  <span className="text-xs font-black text-[#C11640] tabular-nums">
                    {formatDistance(radius)}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 mb-2.5">
                  {RADIUS_PRESETS.map((preset) => {
                    const active = radius === preset.value
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        onClick={() => setRadius(preset.value)}
                        className={`px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                          active
                            ? 'bg-[#465945] border-[#465945] text-white'
                            : 'bg-white border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    )
                  })}
                </div>
                <input
                  type="range"
                  min={200}
                  max={10000}
                  step={100}
                  value={radius}
                  onChange={(e) => setRadius(Number(e.target.value))}
                  className="w-full accent-[#C11640] cursor-pointer"
                />
              </div>

              {activeTab === 'osm' && (
                <div>
                  <label className="block text-xs font-extrabold uppercase tracking-wider text-[#6E655D] mb-1.5">
                    Nombre del sector al guardar pre-perfiles
                  </label>
                  <input
                    type="text"
                    value={defaultSector}
                    onChange={(e) => setDefaultSector(e.target.value)}
                    placeholder="Ej. La Aurora, Daule"
                    className="w-full px-3.5 py-2 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                  />
                </div>
              )}

              {activeTab === 'google' && (
                <>
                  <div>
                    <label className="block text-xs font-extrabold uppercase tracking-wider text-[#6E655D] mb-2">
                      Tipos de negocio
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {CATEGORY_OPTIONS.map((cat) => {
                        const active = selectedTypes.includes(cat.id)
                        return (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() => handleToggleType(cat.id)}
                            className={`px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                              active
                                ? 'bg-[#465945] border-[#465945] text-white'
                                : 'bg-white border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0]'
                            }`}
                          >
                            {cat.label}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E8E1D3]">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-[#6E655D]">Ordenar por:</span>
                      <div className="inline-flex rounded-full border border-[#E8E1D3] bg-[#F9F5E9] p-0.5">
                        <button
                          type="button"
                          onClick={() => setRankPreference('POPULARITY')}
                          className={`px-3 py-1 rounded-full text-xs font-bold transition-colors ${
                            rankPreference === 'POPULARITY'
                              ? 'bg-[#465945] text-white'
                              : 'text-[#6E655D] hover:text-[#1F1A17]'
                          }`}
                        >
                          Popularidad
                        </button>
                        <button
                          type="button"
                          onClick={() => setRankPreference('DISTANCE')}
                          className={`px-3 py-1 rounded-full text-xs font-bold transition-colors ${
                            rankPreference === 'DISTANCE'
                              ? 'bg-[#465945] text-white'
                              : 'text-[#6E655D] hover:text-[#1F1A17]'
                          }`}
                        >
                          Distancia
                        </button>
                      </div>
                    </div>

                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#1F1A17] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={extractEmailsEnabled}
                        onChange={(e) => setExtractEmailsEnabled(e.target.checked)}
                        className="w-4 h-4 rounded accent-[#465945]"
                      />
                      <span>Buscar correo en sitio web público</span>
                    </label>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Columna derecha: Listado */}
        <div className="xl:col-span-6 space-y-4">
          {activeTab === 'saved' ? (
            <>
              <div className="bg-white rounded-2xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-extrabold text-[#1F1A17]">
                      Pre-perfiles guardados (Guía Local)
                    </h2>
                    <p className="text-xs font-medium text-[#6E655D]">
                      {savedProfiles.filter((p) => p.published).length} publicados en la página principal · {savedProfiles.length} en total
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleOpenNewManualModal()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-bold"
                  >
                    <i className="bi bi-plus-lg"></i>
                    <span>Agregar local</span>
                  </button>
                </div>

                <div className="relative">
                  <i className="bi bi-search absolute left-3.5 top-1/2 -translate-y-1/2 text-[#6E655D] text-xs"></i>
                  <input
                    type="text"
                    value={listSearch}
                    onChange={(e) => setListSearch(e.target.value)}
                    placeholder="Buscar en pre-perfiles por nombre, sector o dirección..."
                    className="w-full pl-9 pr-3 py-2 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs text-[#1F1A17] placeholder:text-[#6E655D] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                  />
                </div>

                {/* Clasificación: Creados / Encontrados */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    { id: 'all' as const, label: `Todos (${savedCounts.all})` },
                    { id: 'created' as const, label: `Creados (${savedCounts.created})` },
                    { id: 'found' as const, label: `Encontrados (${savedCounts.found})` },
                  ].map((chip) => {
                    const active = savedSubFilter === chip.id
                    return (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={() => {
                          setSavedSubFilter(chip.id)
                          if (chip.id === 'found') setMapsLinkFilter('all')
                        }}
                        className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-[#465945] border-[#465945] text-white'
                            : 'bg-white border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0]'
                        }`}
                      >
                        {chip.label}
                      </button>
                    )
                  })}
                </div>

                {/* Seguimiento de enlace en Google Maps (para pre-perfiles creados) */}
                {savedCounts.created > 0 && savedSubFilter !== 'found' && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#E8E1D3]/70">
                    <span className="text-[11px] font-bold text-[#6E655D] mr-1">
                      Google Maps:
                    </span>
                    {[
                      { id: 'all' as const, label: 'Todos' },
                      { id: 'not_suggested' as const, label: `Sin sugerir (${savedCounts.byMapsStatus.not_suggested})` },
                      { id: 'copied' as const, label: `Copiado (${savedCounts.byMapsStatus.copied})` },
                      { id: 'pending' as const, label: `Pendiente (${savedCounts.byMapsStatus.pending})` },
                      { id: 'approved' as const, label: `Aprobada (${savedCounts.byMapsStatus.approved})` },
                    ].map((chip) => {
                      const active = mapsLinkFilter === chip.id
                      return (
                        <button
                          key={chip.id}
                          type="button"
                          onClick={() => setMapsLinkFilter(chip.id)}
                          className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors whitespace-nowrap ${
                            active
                              ? 'bg-[#C11640] border-[#C11640] text-white'
                              : 'bg-[#F9F5E9] border-[#E8E1D3] text-[#6E655D] hover:text-[#1F1A17]'
                          }`}
                        >
                          {chip.label}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-3 max-h-[680px] overflow-y-auto pr-1">
                {filteredSavedProfiles.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-[#E8E1D3] p-10 text-center">
                    <div className="w-14 h-14 mx-auto rounded-2xl bg-[#F2ECE0] text-[#465945] flex items-center justify-center text-2xl mb-3">
                      <i className="bi bi-bookmark-plus"></i>
                    </div>
                    <h3 className="text-base font-extrabold text-[#1F1A17]">
                      {savedSubFilter === 'created'
                        ? 'No hay pre-perfiles creados'
                        : savedSubFilter === 'found'
                          ? 'No hay pre-perfiles encontrados'
                          : 'Aún no hay pre-perfiles guardados'}
                    </h3>
                    <p className="text-xs font-medium text-[#6E655D] mt-1 max-w-sm mx-auto leading-relaxed">
                      Usa la pestaña <strong className="text-[#1F1A17]">OpenStreetMap (Guardable)</strong> para importar locales de un sector o crea uno manualmente con el botón <strong className="text-[#1F1A17]">Agregar local</strong>.
                    </p>
                  </div>
                ) : (
                  filteredSavedProfiles.map((profile, idx) => (
                    <div
                      key={profile.id}
                      ref={(el) => {
                        cardRefs.current[profile.id] = el
                      }}
                      onClick={() => handleSelectItemOnMap(profile.id, profile.location)}
                      className={`bg-white rounded-2xl border p-4 transition-all cursor-pointer shadow-[0_4px_20px_rgba(38,30,22,0.05)] ${
                        selectedId === profile.id
                          ? 'border-[#C11640] ring-2 ring-[#C11640]/20'
                          : 'border-[#E8E1D3] hover:border-[#465945]/50'
                      }`}
                    >
                      <div className="flex gap-3.5 items-start">
                        <div className="relative shrink-0">
                          {profile.image && !profile.image.startsWith('/api/') ? (
                            <img
                              src={profile.image}
                              alt={profile.name}
                              loading="lazy"
                              className="w-14 h-14 rounded-2xl object-cover bg-[#F2ECE0] border border-[#E8E1D3]"
                            />
                          ) : (
                            <div className="w-14 h-14 rounded-2xl bg-[#F2ECE0] border border-[#E8E1D3] flex items-center justify-center text-base font-black text-[#465945]">
                              {getInitials(profile.name)}
                            </div>
                          )}
                          <span className="absolute -top-2 -left-2 min-w-[22px] h-5 px-1 rounded-full text-[10px] font-black text-white bg-[#465945] border-2 border-white flex items-center justify-center">
                            {idx + 1}
                          </span>
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h3 className="text-base font-black tracking-tight text-[#1F1A17] truncate">
                              {profile.name}
                            </h3>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                                profile.published
                                  ? 'bg-[#465945]/15 text-[#374736]'
                                  : 'bg-gray-100 text-gray-500'
                              }`}
                            >
                              {profile.published ? 'Visible en Guía' : 'Oculto'}
                            </span>
                            {profile.fuddiMatch && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#5B7A5A] text-white">
                                Ya está en Fuddi
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] font-semibold text-[#6E655D]">
                            <span>{profile.category}</span>
                            {profile.sector && <span>· {profile.sector}</span>}
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                profile.slug?.trim()
                                  ? 'bg-[#C11640]/10 text-[#A31135]'
                                  : 'bg-[#D57713]/15 text-[#9A5208]'
                              }`}
                            >
                              {profile.slug?.trim() ? 'Creado' : 'Encontrado'}
                            </span>
                          </div>

                          {profile.address && (() => {
                            const mapsHref =
                              profile.googleMapsUri ||
                              (profile.location
                                ? `https://www.google.com/maps/search/?api=1&query=${profile.location.lat},${profile.location.lng}`
                                : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${profile.name} ${profile.address}`)}`)
                            return (
                              <a
                                href={mapsHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                title="Abrir ficha en Google Maps"
                                className="text-xs text-[#6E655D] hover:text-[#C11640] hover:underline mt-1.5 inline-flex items-start gap-1.5 transition-colors"
                              >
                                <i className="bi bi-geo-alt-fill text-[#C11640] mt-0.5 shrink-0"></i>
                                <span>{profile.address}</span>
                                <i className="bi bi-box-arrow-up-right text-[10px] mt-0.5 shrink-0 opacity-70"></i>
                              </a>
                            )
                          })()}

                          <div
                            className="mt-3 pt-2.5 border-t border-[#E8E1D3] flex flex-wrap items-center justify-between gap-2"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-[#1F1A17]">
                              {profile.slug && (
                                <div className="inline-flex items-center gap-1">
                                  <a
                                    href={`/${profile.slug}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#C11640]/10 text-[#C11640] hover:bg-[#C11640]/20"
                                    title="Abrir página pública del pre-perfil"
                                  >
                                    <i className="bi bi-link-45deg"></i>
                                    <span>fuddi.shop/{profile.slug}</span>
                                  </a>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const fullUrl = `https://www.fuddi.shop/${profile.slug}?src=gmaps`
                                      navigator.clipboard?.writeText(fullUrl).catch(() => {})
                                      setCopiedSlugId(profile.id)
                                      if ((profile.googleMapsLinkStatus || 'not_suggested') === 'not_suggested') {
                                        void handleUpdateMapsLinkStatus(profile, 'copied')
                                      }
                                      setTimeout(() => {
                                        setCopiedSlugId((curr) => (curr === profile.id ? null : curr))
                                      }, 1800)
                                    }}
                                    className="w-7 h-7 rounded-full bg-[#F9F5E9] hover:bg-[#F2ECE0] border border-[#E8E1D3] text-[#1F1A17] flex items-center justify-center transition-colors"
                                    title={copiedSlugId === profile.id ? 'Enlace copiado (?src=gmaps)' : 'Copiar enlace para Google Maps (?src=gmaps)'}
                                    aria-label="Copiar enlace del pre-perfil para Google Maps"
                                  >
                                    <i
                                      className={`bi ${
                                        copiedSlugId === profile.id
                                          ? 'bi-check2 text-[#465945]'
                                          : 'bi-clipboard text-[11px]'
                                      }`}
                                    ></i>
                                  </button>
                                </div>
                              )}
                              {profile.slug && (() => {
                                const currentStatus: GoogleMapsLinkStatus =
                                  profile.googleMapsLinkStatus || 'not_suggested'
                                const statusMeta =
                                  MAPS_LINK_STATUS_OPTIONS.find((o) => o.value === currentStatus) ||
                                  MAPS_LINK_STATUS_OPTIONS[0]
                                return (
                                  <div className="inline-flex items-center gap-1">
                                    <select
                                      value={currentStatus}
                                      onChange={(e) =>
                                        void handleUpdateMapsLinkStatus(
                                          profile,
                                          e.target.value as GoogleMapsLinkStatus
                                        )
                                      }
                                      aria-label="Estado del enlace en Google Maps"
                                      className={`px-2.5 py-1 rounded-full text-[11px] font-bold border cursor-pointer focus:outline-none ${statusMeta.className}`}
                                    >
                                      {MAPS_LINK_STATUS_OPTIONS.map((opt) => (
                                        <option key={opt.value} value={opt.value}>
                                          {opt.label}
                                        </option>
                                      ))}
                                    </select>
                                    {profile.googlePlaceId && currentStatus !== 'approved' && (
                                      <button
                                        type="button"
                                        disabled={checkingMapsLinkId === profile.id}
                                        onClick={() => void handleCheckMapsLinkStatus(profile)}
                                        title="Verificar si Google Maps ya aprobó el enlace en Sitio web"
                                        className="w-7 h-7 rounded-full bg-[#F9F5E9] hover:bg-[#F2ECE0] border border-[#E8E1D3] text-[#465945] flex items-center justify-center transition-colors disabled:opacity-60"
                                      >
                                        <i
                                          className={`bi ${
                                            checkingMapsLinkId === profile.id
                                              ? 'bi-arrow-repeat animate-spin text-xs'
                                              : 'bi-patch-check text-xs'
                                          }`}
                                        ></i>
                                      </button>
                                    )}
                                  </div>
                                )
                              })()}
                              {(profile.whatsapps && profile.whatsapps.length > 0
                                ? profile.whatsapps
                                : profile.whatsapp || profile.phone
                                  ? [profile.whatsapp || profile.phone]
                                  : []
                              ).map((num) => (
                                <a
                                  key={num}
                                  href={buildWhatsAppUrl(num, profile.name)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#465945]/10 text-[#465945] hover:bg-[#465945]/20"
                                >
                                  <i className="bi bi-whatsapp"></i>
                                  <span>{num}</span>
                                </a>
                              ))}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {!profile.slug?.trim() && (
                                <button
                                  type="button"
                                  disabled={savingPlaceId === profile.id}
                                  onClick={() => handleOpenEditModal(profile, 'create')}
                                  title="Revisar datos, ajustar el slug y crear pre-perfil público"
                                  className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-[11px] font-bold shadow-[0_4px_12px_rgba(193,22,64,0.2)] disabled:opacity-60 transition-colors"
                                >
                                  <i className="bi bi-plus-lg"></i>
                                  <span>Crear</span>
                                </button>
                              )}
                              {profile.googlePlaceId && (
                                <button
                                  type="button"
                                  disabled={savingPlaceId === profile.id}
                                  onClick={() => void handleRefreshProfileImage(profile)}
                                  title="Obtener y guardar una foto actualizada desde Google Places"
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#465945]/10 hover:bg-[#465945]/20 border border-[#465945]/20 text-[11px] font-bold text-[#465945] disabled:opacity-60"
                                >
                                  <i
                                    className={`bi ${
                                      savingPlaceId === profile.id
                                        ? 'bi-arrow-repeat animate-spin'
                                        : 'bi-image'
                                    }`}
                                  ></i>
                                  <span>
                                    {savingPlaceId === profile.id ? 'Actualizando...' : 'Actualizar imagen'}
                                  </span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={savingPlaceId === profile.id}
                                onClick={() => void handleTogglePublished(profile)}
                                className="px-3 py-1.5 rounded-full bg-[#F9F5E9] hover:bg-[#F2ECE0] border border-[#E8E1D3] text-[11px] font-bold text-[#1F1A17]"
                              >
                                {profile.published ? 'Ocultar' : 'Publicar'}
                              </button>
                              <button
                                type="button"
                                disabled={savingPlaceId === profile.id}
                                onClick={() => handleOpenEditModal(profile)}
                                className="px-3 py-1.5 rounded-full bg-[#F9F5E9] hover:bg-[#F2ECE0] border border-[#E8E1D3] text-[11px] font-bold text-[#1F1A17]"
                              >
                                Editar
                              </button>
                              <button
                                type="button"
                                disabled={savingPlaceId === profile.id}
                                onClick={() => void handleDeletePreProfile(profile.id)}
                                className="w-7 h-7 rounded-full bg-red-50 hover:bg-red-100 text-red-600 flex items-center justify-center text-xs"
                                title="Eliminar pre-perfil"
                              >
                                <i className="bi bi-trash3"></i>
                              </button>
                            </div>
                          </div>
                          {profileImageFeedback?.profileId === profile.id && (
                            <p
                              role={profileImageFeedback.isError ? 'alert' : 'status'}
                              className={`mt-2 text-[11px] font-semibold ${
                                profileImageFeedback.isError ? 'text-[#A31135]' : 'text-[#465945]'
                              }`}
                            >
                              {profileImageFeedback.message}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <>
              {/* Resumen y filtros de escaneo (Google u OSM) */}
              <div className="bg-white rounded-2xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-extrabold text-[#1F1A17]">
                      {activeTab === 'osm' ? 'Resultados de OpenStreetMap' : 'Restaurantes encontrados'}
                    </h2>
                    <p className="text-xs font-medium text-[#6E655D]">
                      {hasScannedCurrent
                        ? `${stats.total} locales · ${stats.inFuddi} en Fuddi (${stats.coveragePct}% cobertura) · ${stats.withoutFuddi} leads nuevos`
                        : activeTab === 'osm'
                          ? 'Escanea con OpenStreetMap para importar y guardar pre-perfiles en tu Guía Local'
                          : 'Selecciona un punto en el mapa y presiona "Escanear esta zona"'}
                    </p>
                  </div>

                  {enrichingEmails && (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#D57713]/15 text-[#9A5208] text-xs font-bold">
                      <i className="bi bi-arrow-repeat animate-spin"></i>
                      Buscando correos...
                    </span>
                  )}
                </div>

                {/* Botón de guardado en lote para OpenStreetMap */}
                {activeTab === 'osm' && unsavedOsmLeadsCount > 0 && (
                  <div className="rounded-xl bg-[#465945]/10 border border-[#465945]/25 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#374736]">
                      {unsavedOsmLeadsCount} locales nuevos de OpenStreetMap listos para tu Guía Local
                    </span>
                    <button
                      type="button"
                      disabled={savingBatch}
                      onClick={() => void handleSaveAllOsmLeads()}
                      className="px-4 py-1.5 rounded-full bg-[#465945] hover:bg-[#374736] text-white text-xs font-bold disabled:opacity-60"
                    >
                      {savingBatch ? 'Guardando...' : `Guardar ${unsavedOsmLeadsCount} como Pre-perfiles`}
                    </button>
                  </div>
                )}

                {hasScannedCurrent && stats.total > 0 && (
                  <div className="w-full h-2 rounded-full bg-[#F2ECE0] overflow-hidden flex">
                    <div
                      className="h-full bg-[#5B7A5A] transition-all duration-300"
                      style={{ width: `${stats.coveragePct}%` }}
                    />
                  </div>
                )}

                {currentRawResults.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="relative">
                      <i className="bi bi-funnel absolute left-3.5 top-1/2 -translate-y-1/2 text-[#6E655D] text-xs"></i>
                      <input
                        type="text"
                        value={listSearch}
                        onChange={(e) => setListSearch(e.target.value)}
                        placeholder="Filtrar por nombre, dirección, celular o correo..."
                        className="w-full pl-9 pr-3 py-2 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs text-[#1F1A17] placeholder:text-[#6E655D] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {[
                        { id: 'all', label: `Todos (${stats.total})` },
                        { id: 'without_fuddi', label: `Sin Fuddi (${stats.withoutFuddi})` },
                        { id: 'in_fuddi', label: `En Fuddi (${stats.inFuddi})` },
                        { id: 'phone', label: `Celular (${stats.withPhone})` },
                        { id: 'email', label: `Correo (${stats.withEmail})` },
                      ].map((tab) => {
                        const active = activeFilter === tab.id
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setActiveFilter(tab.id as ListFilter)}
                            className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors whitespace-nowrap ${
                              active
                                ? 'bg-[#465945] border-[#465945] text-white'
                                : 'bg-white border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0]'
                            }`}
                          >
                            {tab.label}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}

                {scanError && (
                  <div className="rounded-xl bg-[#C11640]/10 border border-[#C11640]/25 px-3.5 py-2.5 text-xs font-bold text-[#A31135] flex items-start gap-2">
                    <i className="bi bi-exclamation-circle-fill mt-0.5 shrink-0"></i>
                    <span>{scanError}</span>
                  </div>
                )}

                {scanInfo && !scanError && (
                  <div className="rounded-xl bg-[#F2ECE0] border border-[#E8E1D3] px-3.5 py-2.5 text-xs font-semibold text-[#6E655D] flex items-start gap-2">
                    <i className="bi bi-info-circle-fill mt-0.5 shrink-0 text-[#465945]"></i>
                    <span>{scanInfo}</span>
                  </div>
                )}
              </div>

              {/* Lista de tarjetas de escaneo */}
              <div className="space-y-3 max-h-[680px] overflow-y-auto pr-1">
                {!hasScannedCurrent && !scanning && (
                  <div className="bg-white rounded-2xl border border-[#E8E1D3] p-10 text-center">
                    <div className="w-14 h-14 mx-auto rounded-2xl bg-[#F2ECE0] text-[#465945] flex items-center justify-center text-2xl mb-3">
                      <i className={`bi ${activeTab === 'osm' ? 'bi-globe-americas' : 'bi-shop-window'}`}></i>
                    </div>
                    <h3 className="text-base font-extrabold text-[#1F1A17]">
                      {activeTab === 'osm' ? 'Escáner OpenStreetMap listo' : 'Listo para escanear'}
                    </h3>
                    <p className="text-xs font-medium text-[#6E655D] mt-1 max-w-sm mx-auto leading-relaxed">
                      {activeTab === 'osm'
                        ? 'Los datos de OpenStreetMap (licencia ODbL) se pueden guardar directamente en Firestore como pre-perfiles para la Guía Local.'
                        : 'Ubica el pin rojo en la zona que deseas explorar y haz clic en Escanear esta zona para cruzar contra tus tiendas de Fuddi.'}
                    </p>
                  </div>
                )}

                {scanning && (
                  <div className="bg-white rounded-2xl border border-[#E8E1D3] p-10 text-center">
                    <div className="w-10 h-10 mx-auto rounded-full border-3 border-[#C11640] border-t-transparent animate-spin mb-3" />
                    <h3 className="text-sm font-extrabold text-[#1F1A17]">Escaneando restaurantes alrededor del punto...</h3>
                    <p className="text-xs font-medium text-[#6E655D] mt-1">
                      Consultando locales y cruzando con tu base de tiendas Fuddi dentro de {formatDistance(radius)}.
                    </p>
                  </div>
                )}

                {!scanning &&
                  filteredRestaurants.map((restaurant, idx) => {
                    const isSelected = selectedId === restaurant.id
                    const isDetailsExpanded = expandedRestaurantIds.has(restaurant.id)
                    const distanceMeters = haversineDistanceMeters(
                      centerLat,
                      centerLng,
                      restaurant.location.lat,
                      restaurant.location.lng
                    )
                    const match = restaurant.fuddiMatch
                    const isConfirmedFuddi = match && match.confidence !== 'possible'
                    const isPossibleFuddi = match && match.confidence === 'possible'
                    const savedProfile = savedProfiles.find(
                      (profile) =>
                        profile.googlePlaceId === restaurant.id ||
                        Boolean(restaurant.osmId && profile.osmId === restaurant.osmId)
                    )
                    const canRefreshSavedImage = Boolean(
                      savedProfile &&
                        restaurant.photoUrl &&
                        (!savedProfile.image ||
                          savedProfile.image.startsWith('/api/admin/restaurant-scanner/photo'))
                    )
                    const waLeadUrl = buildWhatsAppUrl(
                      restaurant.internationalPhone || restaurant.phone,
                      restaurant.name
                    )
                    const pinBgClass = match
                      ? 'bg-[#5B7A5A]'
                      : restaurant.phone
                        ? 'bg-[#C84B31]'
                        : 'bg-[#8E877F]'

                    const incompleteHints: string[] = []
                    if (match) {
                      if (match.store.isHidden) incompleteHints.push('Oculta')
                      if (!match.store.hasImage) incompleteHints.push('Sin logo')
                      if (!match.store.hasLocation) incompleteHints.push('Sin pin GPS')
                    }

                    return (
                      <div
                        key={restaurant.id}
                        ref={(el) => {
                          cardRefs.current[restaurant.id] = el
                        }}
                        onClick={() => handleSelectItemOnMap(restaurant.id, restaurant.location)}
                        className={`bg-white rounded-2xl border p-4 transition-all cursor-pointer shadow-[0_4px_20px_rgba(38,30,22,0.05)] ${
                          isSelected
                            ? 'border-[#C11640] ring-2 ring-[#C11640]/20'
                            : match
                              ? 'border-[#5B7A5A]/40 hover:border-[#5B7A5A]'
                              : 'border-[#E8E1D3] hover:border-[#C84B31]/50'
                        }`}
                      >
                        <div className="flex gap-3.5 items-start">
                          <div className="relative shrink-0">
                            {restaurant.photoUrl ? (
                              <img
                                src={restaurant.photoUrl}
                                alt={restaurant.name}
                                loading="lazy"
                                className="w-16 h-16 md:w-20 md:h-20 rounded-2xl object-cover bg-[#F2ECE0] border border-[#E8E1D3]"
                              />
                            ) : (
                              <div className="w-16 h-16 md:w-20 md:h-20 rounded-2xl bg-[#F2ECE0] border border-[#E8E1D3] flex items-center justify-center text-lg font-black text-[#465945]">
                                {getInitials(restaurant.name)}
                              </div>
                            )}
                            <span
                              className={`absolute -top-2 -left-2 min-w-[24px] h-6 px-1.5 rounded-full text-[11px] font-black text-white flex items-center justify-center border-2 border-white shadow-sm ${pinBgClass}`}
                            >
                              {idx + 1}
                            </span>
                          </div>

                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <h3 className="text-base font-black tracking-tight leading-tight text-[#1F1A17] truncate">
                                    {restaurant.name}
                                  </h3>
                                  {isConfirmedFuddi && (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#5B7A5A] text-white text-[10px] font-extrabold">
                                      <i className="bi bi-check-circle-fill"></i>
                                      <span>Activo en Fuddi</span>
                                    </span>
                                  )}
                                  {isPossibleFuddi && (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#D57713]/15 text-[#9A5208] border border-[#D57713]/30 text-[10px] font-extrabold">
                                      <i className="bi bi-question-circle-fill"></i>
                                      <span>Posible coincidencia</span>
                                    </span>
                                  )}
                                  {restaurant.isSavedAsPreProfile && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#465945]/10 text-[#465945] text-[10px] font-extrabold">
                                      <i className="bi bi-bookmark-check-fill"></i>
                                      <span>En Guía Local</span>
                                    </span>
                                  )}
                                </div>

                                <div className="flex flex-wrap items-center gap-2 mt-1">
                                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#465945] text-[11px] font-bold">
                                    {restaurant.category}
                                  </span>
                                  <span className="text-[11px] font-bold text-[#6E655D] tabular-nums">
                                    <i className="bi bi-signpost-2 mr-1"></i>
                                    {formatDistance(distanceMeters)}
                                  </span>
                                  {restaurant.rating !== null && (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-[#1F1A17] tabular-nums">
                                      <i className="bi bi-star-fill text-[#D57713]"></i>
                                      {restaurant.rating.toFixed(1)}
                                      {restaurant.userRatingCount ? (
                                        <span className="text-[#6E655D] font-medium">
                                          ({restaurant.userRatingCount})
                                        </span>
                                      ) : null}
                                    </span>
                                  )}
                                </div>
                              </div>

                              {restaurant.googleMapsUri && (
                                <a
                                  href={restaurant.googleMapsUri}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F9F5E9] hover:bg-[#F2ECE0] border border-[#E8E1D3] text-[11px] font-bold text-[#1F1A17] shrink-0"
                                >
                                  <i className="bi bi-map text-[#C11640]"></i>
                                  <span>{activeTab === 'osm' ? 'OSM' : 'Maps'}</span>
                                </a>
                              )}
                            </div>

                            <p className="text-xs font-medium text-[#6E655D] leading-relaxed mt-2 flex items-start gap-1.5">
                              <i className="bi bi-geo-alt-fill text-[#C11640] mt-0.5 shrink-0"></i>
                              <span className="break-words">{restaurant.address}</span>
                            </p>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3 pt-3 border-t border-[#E8E1D3]">
                              <div className="flex items-center justify-between gap-2 rounded-xl bg-[#F9F5E9] px-3 py-2 border border-[#E8E1D3]/80">
                                <div className="min-w-0">
                                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                                    Celular / Teléfono
                                  </p>
                                  {restaurant.phone ? (
                                    <p className="text-xs font-extrabold text-[#1F1A17] truncate tabular-nums">
                                      {restaurant.phone}
                                    </p>
                                  ) : (
                                    <p className="text-xs font-medium text-[#6E655D] italic">No publicado</p>
                                  )}
                                </div>
                                {restaurant.phone && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      void handleCopy(restaurant.phone)
                                    }}
                                    title="Copiar número"
                                    className="w-7 h-7 rounded-lg bg-white border border-[#E8E1D3] text-[#6E655D] hover:text-[#1F1A17] flex items-center justify-center text-xs shrink-0"
                                  >
                                    <i className={`bi ${copiedValue === restaurant.phone ? 'bi-check2 text-[#465945]' : 'bi-copy'}`}></i>
                                  </button>
                                )}
                              </div>

                              <div className="flex items-center justify-between gap-2 rounded-xl bg-[#F9F5E9] px-3 py-2 border border-[#E8E1D3]/80">
                                <div className="min-w-0">
                                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                                    Correo electrónico
                                  </p>
                                  {restaurant.email ? (
                                    <p className="text-xs font-extrabold text-[#1F1A17] truncate" title={restaurant.email}>
                                      {restaurant.email}
                                    </p>
                                  ) : enrichingEmails && restaurant.websiteUri ? (
                                    <p className="text-xs font-medium text-[#9A5208]">Buscando en web...</p>
                                  ) : (
                                    <p className="text-xs font-medium text-[#6E655D] italic">No publicado</p>
                                  )}
                                </div>
                                <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                                  {restaurant.email ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => void handleCopy(restaurant.email)}
                                        title="Copiar correo"
                                        className="w-7 h-7 rounded-lg bg-white border border-[#E8E1D3] text-[#6E655D] hover:text-[#1F1A17] flex items-center justify-center text-xs"
                                      >
                                        <i className={`bi ${copiedValue === restaurant.email ? 'bi-check2 text-[#465945]' : 'bi-copy'}`}></i>
                                      </button>
                                      <a
                                        href={`mailto:${restaurant.email}`}
                                        title="Enviar correo"
                                        className="w-7 h-7 rounded-lg bg-[#C11640] hover:bg-[#A31135] text-white flex items-center justify-center text-xs"
                                      >
                                        <i className="bi bi-envelope-fill"></i>
                                      </a>
                                    </>
                                  ) : restaurant.websiteUri ? (
                                    <a
                                      href={restaurant.websiteUri}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="px-2 py-1 rounded-lg bg-white border border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0] text-[11px] font-bold inline-flex items-center gap-1"
                                    >
                                      <i className="bi bi-globe2"></i>
                                      <span>Web</span>
                                    </a>
                                  ) : null}
                                </div>
                              </div>
                            </div>

                            {/* Acciones según estado */}
                            <div
                              className="mt-3 pt-3 border-t border-[#E8E1D3] flex flex-wrap items-center justify-between gap-2"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {isConfirmedFuddi && match ? (
                                <>
                                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                    <span className="font-extrabold text-[#465945]">
                                      En Fuddi como: {match.store.name}
                                    </span>
                                    {incompleteHints.length > 0 && (
                                      <span className="px-2 py-0.5 rounded-full bg-[#D57713]/15 text-[#9A5208] font-bold text-[10px]">
                                        Ficha: {incompleteHints.join(' · ')}
                                      </span>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-1.5">
                                    {match.store.username && (
                                      <Link
                                        href={`/${match.store.username}`}
                                        target="_blank"
                                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#F9F5E9] hover:bg-[#F2ECE0] border border-[#E8E1D3] text-xs font-bold text-[#1F1A17]"
                                      >
                                        <i className="bi bi-box-arrow-up-right text-[11px]"></i>
                                        <span>Catálogo</span>
                                      </Link>
                                    )}
                                    <Link
                                      href={`/admin/stores/${match.store.id}`}
                                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#465945] hover:bg-[#374736] text-white text-xs font-bold"
                                    >
                                      <i className="bi bi-shop"></i>
                                      <span>Ver en Negocios</span>
                                    </Link>
                                  </div>
                                </>
                              ) : (
                                <>
                                  {isPossibleFuddi && match && (
                                    <div className="w-full mb-1.5 rounded-xl bg-[#D57713]/10 border border-[#D57713]/25 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                                      <span className="text-[11px] font-bold text-[#9A5208]">
                                        ¿Es <strong className="text-[#1F1A17]">{match.store.name}</strong>? (~{match.distanceMeters} m)
                                      </span>
                                      <div className="flex items-center gap-1.5">
                                        {activeTab === 'google' && (
                                          <button
                                            type="button"
                                            disabled={savingPlaceId === restaurant.id}
                                            onClick={() => void handleConfirmFuddiLink(match.store.id, restaurant.id)}
                                            className="px-2.5 py-1 rounded-full bg-[#465945] hover:bg-[#374736] text-white text-[11px] font-bold disabled:opacity-60"
                                          >
                                            Confirmar vínculo
                                          </button>
                                        )}
                                        <Link
                                          href={`/admin/stores/${match.store.id}`}
                                          className="px-2.5 py-1 rounded-full bg-white border border-[#E8E1D3] text-[#1F1A17] text-[11px] font-bold"
                                        >
                                          Ver ficha
                                        </Link>
                                      </div>
                                    </div>
                                  )}

                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {waLeadUrl ? (
                                      <a
                                        href={waLeadUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={() => {
                                          if (restaurant.prospectStatus === 'none') {
                                            void handleUpdateProspectStatus(restaurant.id, 'contacted')
                                          }
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-bold shadow-sm transition-colors"
                                      >
                                        <i className="bi bi-whatsapp"></i>
                                        <span>Prospectar</span>
                                      </a>
                                    ) : (
                                      <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#F2ECE0] text-[#6E655D] text-xs font-bold">
                                        <i className="bi bi-person-walking"></i>
                                        <span>Visita presencial</span>
                                      </span>
                                    )}

                                    {activeTab === 'osm' &&
                                      (!restaurant.isSavedAsPreProfile || canRefreshSavedImage) && (
                                        <button
                                          type="button"
                                          disabled={savingPlaceId === restaurant.id}
                                          onClick={() => void handleQuickSavePreProfile(restaurant)}
                                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#465945] hover:bg-[#374736] text-white text-xs font-bold disabled:opacity-60"
                                        >
                                          <i className="bi bi-bookmark-plus"></i>
                                          <span>
                                            {savingPlaceId === restaurant.id ? 'Guardando...' : 'Guardar pre-perfil'}
                                          </span>
                                        </button>
                                      )}

                                    {activeTab === 'google' &&
                                      (!restaurant.isSavedAsPreProfile || canRefreshSavedImage) && (
                                        <button
                                          type="button"
                                          disabled={savingPlaceId === restaurant.id}
                                          onClick={() => void handleQuickSavePreProfile(restaurant)}
                                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-white hover:bg-[#F2ECE0] border border-[#E8E1D3] text-[#1F1A17] text-xs font-bold disabled:opacity-60"
                                        >
                                          <i className="bi bi-plus-circle"></i>
                                          <span>
                                            {savingPlaceId === restaurant.id
                                              ? 'Guardando...'
                                              : canRefreshSavedImage
                                                ? 'Actualizar imagen'
                                                : 'Guardar Pre-perfil manual'}
                                          </span>
                                        </button>
                                      )}
                                  </div>

                                  <select
                                    aria-label="Estado de prospección"
                                    value={restaurant.prospectStatus}
                                    disabled={savingPlaceId === restaurant.id}
                                    onChange={(e) =>
                                      void handleUpdateProspectStatus(
                                        restaurant.id,
                                        e.target.value as ProspectStatus
                                      )
                                    }
                                    className={`px-3 py-1.5 rounded-full text-xs font-bold border cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 ${
                                      PROSPECT_STATUS_OPTIONS.find(
                                        (opt) => opt.value === restaurant.prospectStatus
                                      )?.badgeClass || 'bg-[#F2ECE0] text-[#6E655D] border-[#E8E1D3]'
                                    }`}
                                  >
                                    {PROSPECT_STATUS_OPTIONS.map((opt) => (
                                      <option key={opt.value} value={opt.value} className="bg-white text-[#1F1A17]">
                                        {opt.label}
                                      </option>
                                    ))}
                                  </select>
                                </>
                              )}
                            </div>

                            <div className="mt-2" onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                aria-expanded={isDetailsExpanded}
                                aria-controls={`restaurant-details-${restaurant.id}`}
                                onClick={() =>
                                  setExpandedRestaurantIds((current) => {
                                    const next = new Set(current)
                                    if (next.has(restaurant.id)) {
                                      next.delete(restaurant.id)
                                    } else {
                                      next.add(restaurant.id)
                                    }
                                    return next
                                  })
                                }
                                className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold text-[#465945] hover:bg-[#465945]/10 focus:outline-none focus:ring-2 focus:ring-[#C11640]/25"
                              >
                                <i className={`bi bi-chevron-${isDetailsExpanded ? 'up' : 'down'}`}></i>
                                {isDetailsExpanded ? 'Ocultar información' : 'Ver toda la información'}
                              </button>

                              <div
                                id={`restaurant-details-${restaurant.id}`}
                                className={`${isDetailsExpanded ? 'grid' : 'hidden'} mt-2 grid-cols-1 sm:grid-cols-2 gap-2 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] p-3`}
                              >
                                  <div className="min-w-0">
                                    <p className="text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                                      {restaurant.osmId ? 'Identificador de OpenStreetMap' : 'Identificador de Google'}
                                    </p>
                                    <p className="text-xs font-semibold text-[#1F1A17] break-all">
                                      {restaurant.osmId || restaurant.id || 'No disponible'}
                                    </p>
                                  </div>

                                  {restaurant.shortAddress && restaurant.shortAddress !== restaurant.address && (
                                    <div className="min-w-0">
                                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                                        Dirección breve
                                      </p>
                                      <p className="text-xs font-semibold text-[#1F1A17] break-words">
                                        {restaurant.shortAddress}
                                      </p>
                                    </div>
                                  )}

                                  {restaurant.sector && (
                                    <div className="min-w-0">
                                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                                        Sector
                                      </p>
                                      <p className="text-xs font-semibold text-[#1F1A17] break-words">
                                        {restaurant.sector}
                                      </p>
                                    </div>
                                  )}

                                  {restaurant.internationalPhone &&
                                    restaurant.internationalPhone !== restaurant.phone && (
                                      <div className="min-w-0">
                                        <p className="text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                                          Teléfono internacional
                                        </p>
                                        <p className="text-xs font-semibold text-[#1F1A17]">
                                          {restaurant.internationalPhone}
                                        </p>
                                      </div>
                                    )}

                                  <div className="min-w-0">
                                    <p className="text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                                      Estado del negocio
                                    </p>
                                    <p className="text-xs font-semibold text-[#1F1A17]">
                                      {restaurant.businessStatus === 'OPERATIONAL'
                                        ? 'Operativo'
                                        : restaurant.businessStatus === 'CLOSED_TEMPORARILY'
                                          ? 'Cerrado temporalmente'
                                          : restaurant.businessStatus === 'CLOSED_PERMANENTLY'
                                            ? 'Cerrado permanentemente'
                                            : restaurant.businessStatus || 'No disponible'}
                                    </p>
                                  </div>

                                  <div className="min-w-0">
                                    <p className="text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                                      Coordenadas
                                    </p>
                                    <p className="text-xs font-semibold text-[#1F1A17] tabular-nums">
                                      {restaurant.location.lat.toFixed(6)}, {restaurant.location.lng.toFixed(6)}
                                    </p>
                                  </div>

                                  <div className="min-w-0">
                                    <p className="text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                                      Sitio web
                                    </p>
                                    {restaurant.websiteUri ? (
                                      <a
                                        href={restaurant.websiteUri}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="text-xs font-semibold text-[#465945] underline break-all"
                                      >
                                        {restaurant.websiteUri}
                                      </a>
                                    ) : (
                                      <p className="text-xs font-medium text-[#6E655D] italic">No publicado</p>
                                    )}
                                  </div>
                              </div>
                            </div>

                            {restaurant.photoAttribution?.displayName && (
                              <p className="text-[10px] text-[#6E655D] mt-2">
                                Foto por{' '}
                                {restaurant.photoAttribution.uri ? (
                                  <a
                                    href={
                                      restaurant.photoAttribution.uri.startsWith('//')
                                        ? `https:${restaurant.photoAttribution.uri}`
                                        : restaurant.photoAttribution.uri
                                    }
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="underline hover:text-[#1F1A17]"
                                  >
                                    {restaurant.photoAttribution.displayName}
                                  </a>
                                ) : (
                                  restaurant.photoAttribution.displayName
                                )}
                              </p>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
              </div>

              {activeTab === 'osm' && hasScannedOsm && (
                <p className="text-[11px] text-[#6E655D] text-center">
                  Datos de directorio obtenidos de{' '}
                  <a
                    href="https://www.openstreetmap.org/copyright"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline hover:text-[#1F1A17]"
                  >
                    © OpenStreetMap contributors (ODbL)
                  </a>
                </p>
              )}
            </>
          )}
        </div>
      </div>

      <PreProfileFormModal
        isOpen={modalOpen}
        initialData={modalInitialData}
        mode={modalMode}
        saving={savingModal}
        enriching={enrichingModal}
        enrichmentSources={enrichmentSources}
        onEnrich={enrichPreProfileData}
        onClose={() => {
          setModalOpen(false)
          setModalInitialData(null)
          setEnrichmentSources([])
        }}
        onSave={handleSaveModalPreProfile}
        onCopyCreatedLink={(saved) => {
          const target = savedProfiles.find((p) => p.id === saved.id)
          if (target && (target.googleMapsLinkStatus || 'not_suggested') === 'not_suggested') {
            void handleUpdateMapsLinkStatus(target, 'copied')
          }
        }}
      />
    </div>
  )
}

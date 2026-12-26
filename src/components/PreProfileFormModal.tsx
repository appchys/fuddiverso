'use client'

import { useState, useEffect, useRef } from 'react'
import {
  sanitizeWhatsAppList,
  slugifyPreProfileName,
  type PreProfileOtherLink,
} from '@/lib/pre-profiles'

export interface PreProfileFormData {
  id?: string
  slug?: string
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
  osmId?: string
  googlePlaceId?: string
  published: boolean
}

export interface SavedPreProfileResult {
  id?: string
  slug: string
  name: string
}

interface PreProfileFormModalProps {
  isOpen: boolean
  initialData: PreProfileFormData | null
  mode?: 'create' | 'edit'
  saving: boolean
  enriching?: boolean
  enrichmentSources?: string[]
  onEnrich?: (currentData: PreProfileFormData) => Promise<void>
  onClose: () => void
  onSave: (data: PreProfileFormData) => Promise<SavedPreProfileResult | null | void>
  onCopyCreatedLink?: (saved: SavedPreProfileResult) => void
}

export const PRE_PROFILE_CATEGORIES = [
  'Restaurante',
  'Asadero / Parrillada',
  'Comida típica',
  'Comida rápida',
  'Mariscos',
  'Pollo / Broaster',
  'Hamburguesas',
  'Pizzería',
  'Comida asiática',
  'Comida mexicana',
  'Cafetería',
  'Panadería',
  'Heladería',
  'Bar',
]

const SERVICE_OPTIONS = [
  'Delivery',
  'Para llevar',
  'Consumo en local',
  'Reservas',
  'Desayunos',
  'Almuerzos',
  'Cenas',
  'Café',
  'Parqueadero',
  'Acepta tarjeta',
  'Terraza / Aire libre',
  'Ideal para grupos',
  'Apto para niños',
  'Opciones vegetarianas',
]

const PRICE_LEVELS = ['', '$', '$$', '$$$', '$$$$']

export default function PreProfileFormModal({
  isOpen,
  initialData,
  mode,
  saving,
  enriching = false,
  enrichmentSources = [],
  onEnrich,
  onClose,
  onSave,
  onCopyCreatedLink,
}: PreProfileFormModalProps) {
  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const [category, setCategory] = useState('Restaurante')
  const [sector, setSector] = useState('')
  const [address, setAddress] = useState('')
  const [phone, setPhone] = useState('')
  const [whatsapp, setWhatsapp] = useState('')
  const [extraWhatsapps, setExtraWhatsapps] = useState<string[]>([])
  const [email, setEmail] = useState('')
  const [website, setWebsite] = useState('')
  const [instagram, setInstagram] = useState('')
  const [facebook, setFacebook] = useState('')
  const [tiktok, setTiktok] = useState('')
  const [otherLinks, setOtherLinks] = useState<PreProfileOtherLink[]>([])
  const [googleMapsUri, setGoogleMapsUri] = useState('')
  const [latText, setLatText] = useState('')
  const [lngText, setLngText] = useState('')
  const [description, setDescription] = useState('')
  const [openingHoursText, setOpeningHoursText] = useState('')
  const [priceLevel, setPriceLevel] = useState('')
  const [services, setServices] = useState<string[]>([])
  const [image, setImage] = useState('')
  const [published, setPublished] = useState(true)
  const [error, setError] = useState('')
  const [copiedLink, setCopiedLink] = useState(false)
  const [createdResult, setCreatedResult] = useState<SavedPreProfileResult | null>(null)
  const [copiedCreatedLink, setCopiedCreatedLink] = useState(false)

  const dirtyRef = useRef<Set<string>>(new Set())
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false
      dirtyRef.current.clear()
      setCreatedResult(null)
      setCopiedCreatedLink(false)
      return
    }
    if (!initialData) return

    const isFreshOpen = !wasOpenRef.current
    if (isFreshOpen) {
      wasOpenRef.current = true
      dirtyRef.current.clear()
      setCreatedResult(null)
      setCopiedCreatedLink(false)
      setName(initialData.name || '')
      setSlug(initialData.slug || slugifyPreProfileName(initialData.name || ''))
      setCategory(initialData.category || 'Restaurante')
      setSector(initialData.sector || '')
      setAddress(initialData.address || '')
      const allMobiles = sanitizeWhatsAppList(initialData.whatsapps, initialData.whatsapp)
      setPhone(initialData.phone || '')
      setWhatsapp(allMobiles[0] || initialData.whatsapp || '')
      setExtraWhatsapps(allMobiles.slice(1))
      setEmail(initialData.email || '')
      setWebsite(initialData.website || '')
      setInstagram(initialData.instagram || '')
      setFacebook(initialData.facebook || '')
      setTiktok(initialData.tiktok || '')
      setOtherLinks(Array.isArray(initialData.otherLinks) ? initialData.otherLinks : [])
      setGoogleMapsUri(initialData.googleMapsUri || '')
      setLatText(
        initialData.location && Number.isFinite(initialData.location.lat)
          ? String(initialData.location.lat)
          : ''
      )
      setLngText(
        initialData.location && Number.isFinite(initialData.location.lng)
          ? String(initialData.location.lng)
          : ''
      )
      setDescription(initialData.description || '')
      setOpeningHoursText((initialData.openingHours || []).join('\n'))
      setPriceLevel(initialData.priceLevel || '')
      setServices(initialData.services || [])
      setImage(initialData.image || '')
      setPublished(initialData.published !== false)
      setError('')
      setCopiedLink(false)
      return
    }

    // Actualización incremental cuando llega el enriquecimiento asíncrono sin pisar campos editados manualmente
    const d = dirtyRef.current
    if (!d.has('name') && initialData.name) setName(initialData.name)
    if (!d.has('category') && initialData.category) setCategory(initialData.category)
    if (!d.has('sector') && initialData.sector) setSector(initialData.sector)
    if (!d.has('address') && initialData.address) setAddress(initialData.address)
    if (!d.has('phone') && initialData.phone) setPhone(initialData.phone)
    if (!d.has('whatsapp') && initialData.whatsapp) setWhatsapp(initialData.whatsapp)
    if (!d.has('email') && initialData.email) setEmail(initialData.email)
    if (!d.has('website') && initialData.website) setWebsite(initialData.website)
    if (!d.has('instagram') && initialData.instagram) setInstagram(initialData.instagram)
    if (!d.has('facebook') && initialData.facebook) setFacebook(initialData.facebook)
    if (!d.has('description') && initialData.description) setDescription(initialData.description)
    if (!d.has('openingHours') && initialData.openingHours && initialData.openingHours.length > 0) {
      setOpeningHoursText(initialData.openingHours.join('\n'))
    }
    if (!d.has('priceLevel') && initialData.priceLevel) setPriceLevel(initialData.priceLevel)
    if (!d.has('services') && initialData.services && initialData.services.length > 0) {
      setServices(initialData.services)
    }
    if (!d.has('image') && initialData.image) setImage(initialData.image)
  }, [isOpen, initialData])

  if (!isOpen || !initialData) return null

  const markDirty = (field: string) => {
    dirtyRef.current.add(field)
  }

  const toggleService = (service: string) => {
    markDirty('services')
    setServices((prev) =>
      prev.includes(service) ? prev.filter((s) => s !== service) : [...prev, service]
    )
  }

  const buildPayload = (): PreProfileFormData => {
    const openingHours = openingHoursText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)

    const parsedLat = Number(latText.trim())
    const parsedLng = Number(lngText.trim())
    const resolvedLocation =
      latText.trim() !== '' &&
      lngText.trim() !== '' &&
      Number.isFinite(parsedLat) &&
      Number.isFinite(parsedLng)
        ? { lat: parsedLat, lng: parsedLng }
        : initialData.location || null

    const cleanSlug = slugifyPreProfileName(slug.trim() || name.trim())

    const allWhatsapps = sanitizeWhatsAppList([whatsapp.trim(), ...extraWhatsapps])

    return {
      ...initialData,
      slug: cleanSlug,
      name: name.trim(),
      category: category.trim() || 'Restaurante',
      sector: sector.trim(),
      address: address.trim(),
      phone: phone.trim(),
      whatsapp: allWhatsapps[0] || whatsapp.trim(),
      whatsapps: allWhatsapps,
      email: email.trim(),
      website: website.trim(),
      instagram: instagram.trim(),
      facebook: facebook.trim(),
      tiktok: tiktok.trim(),
      otherLinks: otherLinks
        .map((l) => ({ label: l.label.trim(), url: l.url.trim() }))
        .filter((l) => Boolean(l.url)),
      googleMapsUri: googleMapsUri.trim(),
      location: resolvedLocation,
      description: description.trim(),
      openingHours,
      priceLevel: priceLevel.trim(),
      services,
      image: image.trim(),
      published,
    }
  }

  const effectiveMode: 'create' | 'edit' =
    mode || (!initialData.id || !initialData.slug?.trim() ? 'create' : 'edit')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) {
      setError('El nombre del restaurante es obligatorio.')
      return
    }
    setError('')
    try {
      const result = await onSave(buildPayload())
      if (result && result.slug) {
        setCreatedResult(result)
        setCopiedCreatedLink(false)
      }
    } catch (err: any) {
      setError(err?.message || 'No se pudo guardar el pre-perfil.')
    }
  }

  const categoryOptions = PRE_PROFILE_CATEGORIES.includes(category)
    ? PRE_PROFILE_CATEGORIES
    : [category, ...PRE_PROFILE_CATEGORIES]

  const allServiceOptions = Array.from(new Set([...SERVICE_OPTIONS, ...services]))

  const createdFullUrl = createdResult
    ? `https://www.fuddi.shop/${createdResult.slug}?src=gmaps`
    : ''

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] flex flex-col bg-white rounded-3xl border border-[#E8E1D3] shadow-2xl overflow-hidden my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-6 py-4 border-b border-[#E8E1D3] flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-black tracking-tight text-[#1F1A17]">
              {createdResult
                ? effectiveMode === 'create'
                  ? 'Pre-perfil creado'
                  : 'Pre-perfil actualizado'
                : effectiveMode === 'create'
                  ? 'Crear pre-perfil local'
                  : 'Editar pre-perfil local'}
            </h2>
            <p className="text-xs font-medium text-[#6E655D] mt-0.5">
              {createdResult
                ? 'Copia el enlace con seguimiento para pegarlo en la ficha de Google Maps.'
                : effectiveMode === 'create'
                  ? 'Revisa o ajusta la información y el slug antes de crearlo.'
                  : 'Se guarda en Firestore para mostrarlo en la Guía Local de la página principal.'}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onEnrich && !createdResult && (
              <button
                type="button"
                disabled={enriching}
                onClick={() => void onEnrich(buildPayload())}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#465945] hover:bg-[#374736] text-white text-xs font-bold disabled:opacity-60 transition-colors"
              >
                <i className={`bi ${enriching ? 'bi-arrow-repeat animate-spin' : 'bi-stars'}`}></i>
                <span>{enriching ? 'Recolectando...' : 'Ampliar info'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-full hover:bg-[#F2ECE0] text-[#6E655D] flex items-center justify-center"
            >
              <i className="bi bi-x-lg text-xs"></i>
            </button>
          </div>
        </div>

        {createdResult ? (
          <div className="p-6 space-y-5">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-[#465945]/10 text-[#465945] flex items-center justify-center shrink-0">
                <i className="bi bi-check-lg text-xl"></i>
              </div>
              <div className="min-w-0">
                <p className="text-base font-black text-[#1F1A17] tracking-tight leading-tight">
                  {createdResult.name}
                </p>
                <p className="text-xs font-medium text-[#6E655D] mt-1">
                  El enlace ya está activo y listo para pegar en Google Maps.
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-bold text-[#1F1A17]">
                Enlace para Google Maps
              </label>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={createdFullUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  className="flex-1 px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs font-semibold text-[#1F1A17] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(createdFullUrl).catch(() => {})
                    setCopiedCreatedLink(true)
                    onCopyCreatedLink?.(createdResult)
                    setTimeout(() => setCopiedCreatedLink(false), 2200)
                  }}
                  className={`inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-full text-xs font-bold transition-colors shrink-0 ${
                    copiedCreatedLink
                      ? 'bg-[#465945] text-white'
                      : 'bg-[#C11640] hover:bg-[#A31135] text-white shadow-[0_6px_16px_rgba(193,22,64,0.22)]'
                  }`}
                >
                  <i className={`bi ${copiedCreatedLink ? 'bi-check2' : 'bi-clipboard'}`}></i>
                  <span>{copiedCreatedLink ? '¡Enlace copiado!' : 'Copiar enlace'}</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#E8E1D3]">
              <div className="flex items-center gap-2">
                <a
                  href={`https://www.fuddi.shop/${createdResult.slug}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#F9F5E9] hover:bg-[#F2ECE0] border border-[#E8E1D3] text-xs font-bold text-[#1F1A17]"
                >
                  <i className="bi bi-box-arrow-up-right text-[11px]"></i>
                  <span>Abrir página</span>
                </a>
                <button
                  type="button"
                  onClick={() => setCreatedResult(null)}
                  className="px-3.5 py-2 rounded-full text-xs font-bold text-[#6E655D] hover:text-[#1F1A17] hover:bg-[#F2ECE0]"
                >
                  Seguir editando
                </button>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="px-5 py-2 rounded-full bg-[#465945] hover:bg-[#374736] text-white text-xs font-bold"
              >
                Listo
              </button>
            </div>
          </div>
        ) : (
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-6 space-y-4">
          {error && (
            <div className="rounded-xl bg-[#C11640]/10 border border-[#C11640]/25 px-3.5 py-2.5 text-xs font-bold text-[#A31135]">
              {error}
            </div>
          )}

          {(enriching || enrichmentSources.length > 0 || initialData.rating) && (
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E8E1D3] text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                {enriching ? (
                  <span className="inline-flex items-center gap-1.5 text-[#465945] font-bold">
                    <i className="bi bi-arrow-repeat animate-spin"></i>
                    <span>Recolectando dirección exacta, horarios, redes y servicios...</span>
                  </span>
                ) : enrichmentSources.length > 0 ? (
                  <>
                    <span className="font-bold text-[#465945]">
                      <i className="bi bi-check-circle-fill mr-1"></i>
                      Pre-llenado desde:
                    </span>
                    {enrichmentSources.map((src) => (
                      <span
                        key={src}
                        className="px-2 py-0.5 rounded-full bg-[#465945]/10 text-[#465945] text-[11px] font-bold"
                      >
                        {src}
                      </span>
                    ))}
                  </>
                ) : null}
              </div>

              {typeof initialData.rating === 'number' && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-[#1F1A17] text-[11px] font-bold">
                  <i className="bi bi-star-fill text-amber-500"></i>
                  <span>{initialData.rating.toFixed(1)}</span>
                  {typeof initialData.userRatingCount === 'number' && (
                    <span className="text-[#6E655D]">({initialData.userRatingCount})</span>
                  )}
                </span>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="sm:col-span-2">
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Nombre del restaurante *
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => {
                  markDirty('name')
                  const nextName = e.target.value
                  setName(nextName)
                  if (!dirtyRef.current.has('slug') && !initialData.id) {
                    setSlug(slugifyPreProfileName(nextName))
                  }
                }}
                placeholder="Ej. Parrillada Don Justo"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Nivel de precio
              </label>
              <select
                value={priceLevel}
                onChange={(e) => {
                  markDirty('priceLevel')
                  setPriceLevel(e.target.value)
                }}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              >
                {PRICE_LEVELS.map((lvl) => (
                  <option key={lvl || 'none'} value={lvl}>
                    {lvl ? lvl : 'Sin especificar'}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-[#1F1A17] mb-1">
              Link directo en Fuddi (para Google Maps)
            </label>
            <div className="flex items-center gap-2">
              <div className="flex-1 flex items-center rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] focus-within:ring-2 focus-within:ring-[#C11640]/25 focus-within:border-[#C11640] overflow-hidden">
                <span className="pl-3.5 pr-1 text-xs font-bold text-[#6E655D] select-none">
                  fuddi.shop/
                </span>
                <input
                  type="text"
                  value={slug}
                  onChange={(e) => {
                    markDirty('slug')
                    setSlug(slugifyPreProfileName(e.target.value))
                  }}
                  placeholder="chifaestrelladaule"
                  className="flex-1 pr-3.5 py-2.5 bg-transparent text-sm font-semibold text-[#1F1A17] focus:outline-none"
                />
              </div>
              {slug && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(`https://www.fuddi.shop/${slug}?src=gmaps`).catch(() => {})
                      setCopiedLink(true)
                      setTimeout(() => setCopiedLink(false), 1800)
                    }}
                    className="px-3 py-2.5 rounded-xl bg-[#F2ECE0] hover:bg-[#E8E1D3] text-xs font-bold text-[#1F1A17] shrink-0"
                    title="Copiar link directo para Google Maps (?src=gmaps)"
                  >
                    <i className={`bi ${copiedLink ? 'bi-check2 text-[#465945]' : 'bi-clipboard'}`}></i>
                  </button>
                  <a
                    href={`/${slug}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-2.5 rounded-xl bg-[#465945]/10 hover:bg-[#465945]/20 text-xs font-bold text-[#465945] shrink-0"
                    title="Ver pre-perfil público"
                  >
                    <i className="bi bi-box-arrow-up-right"></i>
                  </a>
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Categoría
              </label>
              <select
                value={category}
                onChange={(e) => {
                  markDirty('category')
                  setCategory(e.target.value)
                }}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              >
                {categoryOptions.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Sector / Ciudad
              </label>
              <input
                type="text"
                value={sector}
                onChange={(e) => {
                  markDirty('sector')
                  setSector(e.target.value)
                }}
                placeholder="Ej. Centro, Daule"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-[#1F1A17] mb-1">
              Dirección o referencia
            </label>
            <input
              type="text"
              value={address}
              onChange={(e) => {
                markDirty('address')
                setAddress(e.target.value)
              }}
              placeholder="Ej. Av. León Febres Cordero, frente a..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-[#1F1A17] mb-1">
              Descripción corta
            </label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => {
                markDirty('description')
                setDescription(e.target.value)
              }}
              placeholder="Especialidad, ambiente o platos destacados del restaurante..."
              className="w-full px-3.5 py-2 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640] resize-none"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Teléfono
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => {
                  markDirty('phone')
                  setPhone(e.target.value)
                }}
                placeholder="(04) 279-8050"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                WhatsApp / Celular
              </label>
              <input
                type="text"
                value={whatsapp}
                onChange={(e) => {
                  markDirty('whatsapp')
                  setWhatsapp(e.target.value)
                }}
                placeholder="0991234567"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Correo electrónico
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => {
                  markDirty('email')
                  setEmail(e.target.value)
                }}
                placeholder="contacto@local.com"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-bold text-[#1F1A17]">
                Celulares / WhatsApp adicionales (opcional)
              </label>
              <button
                type="button"
                onClick={() => setExtraWhatsapps((prev) => [...prev, ''])}
                className="text-[11px] font-bold text-[#465945] hover:underline"
              >
                + Agregar celular
              </button>
            </div>
            {extraWhatsapps.length > 0 && (
              <div className="space-y-2">
                {extraWhatsapps.map((num, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={num}
                      onChange={(e) => {
                        const val = e.target.value
                        setExtraWhatsapps((prev) =>
                          prev.map((row, i) => (i === idx ? val : row))
                        )
                      }}
                      placeholder="09XXXXXXXX"
                      className="flex-1 px-3.5 py-2 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setExtraWhatsapps((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="w-8 h-8 rounded-lg hover:bg-red-50 text-red-600 flex items-center justify-center shrink-0"
                      title="Eliminar celular"
                    >
                      <i className="bi bi-trash3 text-xs"></i>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Sitio web
              </label>
              <input
                type="url"
                value={website}
                onChange={(e) => {
                  markDirty('website')
                  setWebsite(e.target.value)
                }}
                placeholder="https://..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Instagram
              </label>
              <input
                type="text"
                value={instagram}
                onChange={(e) => {
                  markDirty('instagram')
                  setInstagram(e.target.value)
                }}
                placeholder="https://instagram.com/..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Facebook
              </label>
              <input
                type="text"
                value={facebook}
                onChange={(e) => {
                  markDirty('facebook')
                  setFacebook(e.target.value)
                }}
                placeholder="https://facebook.com/..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                TikTok
              </label>
              <input
                type="text"
                value={tiktok}
                onChange={(e) => {
                  markDirty('tiktok')
                  setTiktok(e.target.value)
                }}
                placeholder="https://tiktok.com/@..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Enlace de Google Maps
              </label>
              <input
                type="url"
                value={googleMapsUri}
                onChange={(e) => {
                  markDirty('googleMapsUri')
                  setGoogleMapsUri(e.target.value)
                }}
                placeholder="https://www.google.com/maps/place/..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Latitud (Static Map)
              </label>
              <input
                type="text"
                value={latText}
                onChange={(e) => {
                  markDirty('location')
                  setLatText(e.target.value)
                }}
                placeholder="-1.8595537"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Longitud (Static Map)
              </label>
              <input
                type="text"
                value={lngText}
                onChange={(e) => {
                  markDirty('location')
                  setLngText(e.target.value)
                }}
                placeholder="-79.9758471"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-bold text-[#1F1A17]">
                Otras redes o enlaces (opcional)
              </label>
              <button
                type="button"
                onClick={() => setOtherLinks((prev) => [...prev, { label: '', url: '' }])}
                className="text-[11px] font-bold text-[#465945] hover:underline"
              >
                + Agregar enlace
              </button>
            </div>
            {otherLinks.length > 0 && (
              <div className="space-y-2">
                {otherLinks.map((item, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={item.label}
                      onChange={(e) => {
                        const val = e.target.value
                        setOtherLinks((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, label: val } : row))
                        )
                      }}
                      placeholder="Etiqueta (ej. Menú PDF)"
                      className="w-36 px-3 py-2 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs text-[#1F1A17] focus:outline-none focus:border-[#C11640]"
                    />
                    <input
                      type="url"
                      value={item.url}
                      onChange={(e) => {
                        const val = e.target.value
                        setOtherLinks((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, url: val } : row))
                        )
                      }}
                      placeholder="https://..."
                      className="flex-1 px-3 py-2 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs text-[#1F1A17] focus:outline-none focus:border-[#C11640]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setOtherLinks((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="w-8 h-8 rounded-lg hover:bg-red-50 text-red-600 flex items-center justify-center shrink-0"
                    >
                      <i className="bi bi-trash3 text-xs"></i>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-bold text-[#1F1A17] mb-1">
              Horarios de atención (uno por línea)
            </label>
            <textarea
              rows={3}
              value={openingHoursText}
              onChange={(e) => {
                markDirty('openingHours')
                setOpeningHoursText(e.target.value)
              }}
              placeholder={'lunes: 11:00–22:00\nmartes: 11:00–22:00'}
              className="w-full px-3.5 py-2 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-xs text-[#1F1A17] font-mono focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-[#1F1A17] mb-1.5">
              Servicios y atributos
            </label>
            <div className="flex flex-wrap gap-1.5">
              {allServiceOptions.map((srv) => {
                const active = services.includes(srv)
                return (
                  <button
                    key={srv}
                    type="button"
                    onClick={() => toggleService(srv)}
                    className={`px-3 py-1 rounded-full text-xs font-semibold border transition-colors ${
                      active
                        ? 'bg-[#465945] border-[#465945] text-white'
                        : 'bg-[#F9F5E9] border-[#E8E1D3] text-[#6E655D] hover:text-[#1F1A17]'
                    }`}
                  >
                    {active && <i className="bi bi-check2 mr-1"></i>}
                    {srv}
                  </button>
                )
              })}
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-[#1F1A17] mb-1">
              URL de imagen propia (opcional)
            </label>
            <input
              type="url"
              value={image}
              onChange={(e) => {
                markDirty('image')
                setImage(e.target.value)
              }}
              placeholder="https://..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
            />
          </div>

          <label className="flex items-center justify-between pt-2 border-t border-[#E8E1D3] cursor-pointer">
            <div>
              <p className="text-xs font-extrabold text-[#1F1A17]">
                Publicar en la Guía Local de inicio
              </p>
              <p className="text-[11px] font-medium text-[#6E655D]">
                Los clientes verán este pre-perfil en la sección inferior de la página principal.
              </p>
            </div>
            <input
              type="checkbox"
              checked={published}
              onChange={(e) => setPublished(e.target.checked)}
              className="w-5 h-5 accent-[#465945] rounded"
            />
          </label>

          </div>

          <div className="shrink-0 flex items-center justify-end gap-2 px-6 py-4 border-t border-[#E8E1D3] bg-white">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-full bg-white border border-[#E8E1D3] hover:bg-[#F2ECE0] text-xs font-bold text-[#1F1A17]"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-6 py-2.5 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-bold shadow-[0_6px_16px_rgba(193,22,64,0.22)] disabled:opacity-60"
            >
              {saving
                ? effectiveMode === 'create'
                  ? 'Creando...'
                  : 'Guardando...'
                : effectiveMode === 'create'
                  ? 'Crear pre-perfil'
                  : 'Guardar cambios'}
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  )
}

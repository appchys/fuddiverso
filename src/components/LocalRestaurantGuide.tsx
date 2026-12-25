'use client'

import { useState, useEffect, useMemo } from 'react'
import Link from 'next/link'
import { Business } from '@/types'
import { formatBusinessName, isStoreOpen } from '@/lib/store-utils'
import { normalizePhoneForMatch } from '@/lib/restaurant-scanner-match'

interface DirectoryPreProfile {
  id: string
  slug?: string
  name: string
  category: string
  sector: string
  address: string
  phone: string
  whatsapp?: string
  website?: string
  instagram?: string
  facebook?: string
  description?: string
  openingHours?: string[]
  priceLevel?: string
  services?: string[]
  googleMapsUri?: string
  rating?: number | null
  userRatingCount?: number | null
  image: string
  photoAttribution?: { displayName: string; uri: string } | null
  location: { lat: number; lng: number } | null
  source: 'manual' | 'openstreetmap'
  googlePlaceId?: string
}

interface LocalRestaurantGuideProps {
  businesses: Business[]
}

type GuideFilter = 'all' | 'fuddi' | 'directory'

function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return 'R'
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return `${words[0][0]}${words[1][0]}`.toUpperCase()
}

export default function LocalRestaurantGuide({ businesses }: LocalRestaurantGuideProps) {
  const [preProfiles, setPreProfiles] = useState<DirectoryPreProfile[]>([])
  const [loaded, setLoaded] = useState(false)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<GuideFilter>('all')
  const [selectedSector, setSelectedSector] = useState<string>('all')
  const [visibleCount, setVisibleCount] = useState<number>(12)

  useEffect(() => {
    let cancelled = false
    fetch('/api/directory')
      .then((res) => res.json().catch(() => null))
      .then((data) => {
        if (cancelled) return
        if (data?.ok && Array.isArray(data.profiles)) {
          setPreProfiles(data.profiles)
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Tiendas visibles y activas en Fuddi
  const activeFuddiStores = useMemo(() => {
    return businesses.filter((b) => !b.isHidden && b.isActive !== false && b.id !== 'fuddi_admin')
  }, [businesses])

  // Deduplicar pre-perfiles que ya correspondan a una tienda activa en Fuddi
  const deduplicatedPreProfiles = useMemo(() => {
    const fuddiPhones = new Set(
      activeFuddiStores.map((b) => normalizePhoneForMatch(b.phone || '')).filter(Boolean)
    )
    const fuddiPlaceIds = new Set(
      activeFuddiStores.map((b) => (b.googlePlaceId || '').trim()).filter(Boolean)
    )
    const fuddiNames = new Set(
      activeFuddiStores.map((b) => b.name.trim().toLowerCase())
    )

    return preProfiles.filter((p) => {
      if (p.googlePlaceId && fuddiPlaceIds.has(p.googlePlaceId)) return false
      const normPhone = normalizePhoneForMatch(p.phone || '')
      if (normPhone && fuddiPhones.has(normPhone)) return false
      if (fuddiNames.has(p.name.trim().toLowerCase())) return false
      return true
    })
  }, [preProfiles, activeFuddiStores])

  const availableSectors = useMemo(() => {
    const set = new Set<string>()
    for (const p of deduplicatedPreProfiles) {
      if (p.sector.trim()) set.add(p.sector.trim())
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'))
  }, [deduplicatedPreProfiles])

  const hasOsmEntries = useMemo(
    () => deduplicatedPreProfiles.some((p) => p.source === 'openstreetmap'),
    [deduplicatedPreProfiles]
  )

  const combinedItems = useMemo(() => {
    const q = search.trim().toLowerCase()

    const fuddiEntries = activeFuddiStores
      .filter((b) => {
        if (filter === 'directory') return false
        if (selectedSector !== 'all') return false
        if (!q) return true
        return (
          b.name.toLowerCase().includes(q) ||
          (b.description || '').toLowerCase().includes(q) ||
          (b.categories || []).some((c) => c.toLowerCase().includes(q))
        )
      })
      .map((b) => ({
        kind: 'fuddi' as const,
        id: `fuddi_${b.id}`,
        business: b,
        isOpen: isStoreOpen(b),
      }))
      .sort((a, b) => Number(b.isOpen) - Number(a.isOpen))

    const directoryEntries = deduplicatedPreProfiles
      .filter((p) => {
        if (filter === 'fuddi') return false
        if (selectedSector !== 'all' && p.sector !== selectedSector) return false
        if (!q) return true
        return (
          p.name.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          p.sector.toLowerCase().includes(q) ||
          p.address.toLowerCase().includes(q)
        )
      })
      .map((p) => ({
        kind: 'directory' as const,
        id: `dir_${p.id}`,
        profile: p,
      }))

    return [...fuddiEntries, ...directoryEntries]
  }, [activeFuddiStores, deduplicatedPreProfiles, filter, selectedSector, search])

  // No renderizar si no hay nada que mostrar todavía
  if (loaded && activeFuddiStores.length === 0 && deduplicatedPreProfiles.length === 0) {
    return null
  }

  const displayedItems = combinedItems.slice(0, visibleCount)
  const remaining = combinedItems.length - displayedItems.length

  return (
    <section
      id="guia-local"
      className="bg-[#F9F5E9] border-t border-[#E8E1D3] py-12 md:py-16 px-4 sm:px-6"
    >
      <div className="max-w-6xl mx-auto">
        {/* Encabezado */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
          <div>
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#465945] text-white text-xs font-bold mb-2.5">
              <i className="bi bi-compass-fill"></i>
              <span>Guía de restaurantes locales</span>
            </span>
            <h2 className="text-2xl sm:text-3xl font-black tracking-tight leading-tight text-[#1F1A17]">
              Explora los sabores de tu zona
            </h2>
            <p className="text-sm font-medium text-[#6E655D] leading-relaxed mt-1.5 max-w-2xl">
              Encuentra restaurantes locales en un solo lugar. Los destacados con{' '}
              <strong className="text-[#465945]">Disponible en Fuddi</strong> tienen catálogo activo para pedir ahora mismo.
            </p>
          </div>

          <div className="relative w-full md:w-72">
            <i className="bi bi-search absolute left-3.5 top-1/2 -translate-y-1/2 text-[#6E655D] text-sm"></i>
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setVisibleCount(12)
              }}
              placeholder="Buscar restaurante o sector..."
              className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-white border border-[#E8E1D3] text-sm text-[#1F1A17] placeholder:text-[#6E655D] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
            />
          </div>
        </div>

        {/* Chips de filtro */}
        <div className="flex flex-wrap items-center gap-2 mb-6">
          {[
            {
              id: 'all' as GuideFilter,
              label: `Todos (${activeFuddiStores.length + deduplicatedPreProfiles.length})`,
            },
            {
              id: 'fuddi' as GuideFilter,
              label: `Pide en Fuddi (${activeFuddiStores.length})`,
            },
            ...(deduplicatedPreProfiles.length > 0
              ? [
                  {
                    id: 'directory' as GuideFilter,
                    label: `Guía local (${deduplicatedPreProfiles.length})`,
                  },
                ]
              : []),
          ].map((tab) => {
            const active = filter === tab.id && selectedSector === 'all'
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setFilter(tab.id)
                  setSelectedSector('all')
                  setVisibleCount(12)
                }}
                className={`px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                  active
                    ? 'bg-[#465945] border-[#465945] text-white'
                    : 'bg-white border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0]'
                }`}
              >
                {tab.label}
              </button>
            )
          })}

          {availableSectors.length > 0 && (
            <>
              <span className="text-[#E8E1D3] mx-1 hidden sm:inline">|</span>
              {availableSectors.map((sector) => {
                const active = selectedSector === sector
                return (
                  <button
                    key={sector}
                    type="button"
                    onClick={() => {
                      setSelectedSector(active ? 'all' : sector)
                      setFilter('all')
                      setVisibleCount(12)
                    }}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                      active
                        ? 'bg-[#465945] border-[#465945] text-white'
                        : 'bg-white border-[#E8E1D3] text-[#6E655D] hover:bg-[#F2ECE0] hover:text-[#1F1A17]'
                    }`}
                  >
                    <i className="bi bi-geo-alt mr-1"></i>
                    {sector}
                  </button>
                )
              })}
            </>
          )}
        </div>

        {/* Grid de restaurantes */}
        {displayedItems.length === 0 ? (
          <div className="bg-white rounded-2xl border border-[#E8E1D3] p-8 text-center">
            <p className="text-sm font-bold text-[#1F1A17]">
              No encontramos restaurantes con ese filtro.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearch('')
                setFilter('all')
                setSelectedSector('all')
              }}
              className="mt-3 px-4 py-2 rounded-full bg-[#F2ECE0] hover:bg-[#E8E1D3] text-xs font-bold text-[#1F1A17]"
            >
              Limpiar filtros
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {displayedItems.map((entry) => {
              if (entry.kind === 'fuddi') {
                const { business, isOpen } = entry
                const href = business.username
                  ? `/${business.username}`
                  : `/restaurant/${business.id}`

                return (
                  <div
                    key={entry.id}
                    className="bg-white rounded-2xl border-2 border-[#465945]/30 shadow-[0_4px_20px_rgba(38,30,22,0.06)] p-4 flex flex-col justify-between gap-4 hover:border-[#465945] transition-all"
                  >
                    <div className="flex items-start gap-3.5">
                      <div className="w-16 h-16 rounded-2xl overflow-hidden bg-[#F2ECE0] border border-[#E8E1D3] shrink-0">
                        {business.image ? (
                          <img
                            src={business.image}
                            alt={business.name}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-base font-black text-[#465945]">
                            {getInitials(business.name)}
                          </div>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 mb-1">
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#465945] text-white text-[10px] font-extrabold">
                            <i className="bi bi-bag-check-fill"></i>
                            <span>Disponible en Fuddi</span>
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              isOpen
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-[#F2ECE0] text-[#6E655D]'
                            }`}
                          >
                            {isOpen ? 'Abierto' : 'Cerrado'}
                          </span>
                        </div>

                        <h3 className="text-base font-black tracking-tight leading-tight text-[#1F1A17] truncate">
                          {formatBusinessName(business.name)}
                        </h3>
                        {business.description && (
                          <p className="text-xs font-medium text-[#6E655D] leading-relaxed line-clamp-2 mt-1">
                            {business.description}
                          </p>
                        )}
                      </div>
                    </div>

                    <Link
                      href={href}
                      className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-bold shadow-[0_6px_16px_rgba(193,22,64,0.2)] transition-all active:scale-[0.98]"
                    >
                      <span>Ver menú y pedir</span>
                      <i className="bi bi-arrow-right"></i>
                    </Link>
                  </div>
                )
              }

              // Pre-perfil de la Guía Local
              const { profile } = entry
              const photoAttributionUri = profile.photoAttribution?.uri
                ? profile.photoAttribution.uri.startsWith('//')
                  ? `https:${profile.photoAttribution.uri}`
                  : profile.photoAttribution.uri
                : ''
              const mapHref = profile.location
                ? `https://www.openstreetmap.org/?mlat=${profile.location.lat}&mlon=${profile.location.lng}#map=17/${profile.location.lat}/${profile.location.lng}`
                : ''
              const claimWaUrl = `https://wa.me/593984612236?text=${encodeURIComponent(
                `¡Hola Fuddi! Soy dueño de "${profile.name}"${profile.slug ? ` (fuddi.shop/${profile.slug})` : ''} y quiero reclamar mi local para activar mi menú y pedidos en Fuddi.`
              )}`
              const preProfileHref = profile.slug ? `/${profile.slug}` : ''

              return (
                <div
                  key={entry.id}
                  className="bg-white rounded-2xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.04)] p-4 flex flex-col justify-between gap-3.5"
                >
                  <div className="flex items-start gap-3.5">
                    <div className="w-14 h-14 rounded-2xl overflow-hidden bg-[#F2ECE0] border border-[#E8E1D3] shrink-0">
                      {profile.image ? (
                        <img
                          src={profile.image}
                          alt={profile.name}
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-sm font-black text-[#6E655D]">
                          {getInitials(profile.name)}
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      {profile.photoAttribution?.displayName && (
                        <p className="text-[9px] text-[#6E655D] mb-1">
                          Foto por{' '}
                          {photoAttributionUri ? (
                            <a
                              href={photoAttributionUri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="underline hover:text-[#1F1A17]"
                            >
                              {profile.photoAttribution.displayName}
                            </a>
                          ) : (
                            profile.photoAttribution.displayName
                          )}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-1.5 mb-1">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D] text-[10px] font-bold">
                          {profile.category}
                        </span>
                        {profile.priceLevel && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-[#1F1A17] text-[10px] font-bold">
                            {profile.priceLevel}
                          </span>
                        )}
                        {profile.sector && (
                          <span className="text-[10px] font-bold text-[#6E655D]">
                            · {profile.sector}
                          </span>
                        )}
                      </div>

                      <h3 className="text-base font-black tracking-tight leading-tight text-[#1F1A17] truncate">
                        {preProfileHref ? (
                          <Link href={preProfileHref} className="hover:text-[#C11640] transition-colors">
                            {profile.name}
                          </Link>
                        ) : (
                          profile.name
                        )}
                      </h3>

                      {profile.description && (
                        <p className="text-xs font-medium text-[#6E655D] leading-relaxed line-clamp-2 mt-1">
                          {profile.description}
                        </p>
                      )}

                      {profile.address && (
                        <p className="text-xs font-medium text-[#6E655D] leading-relaxed line-clamp-2 mt-1 flex items-start gap-1">
                          <i className="bi bi-geo-alt text-[#C11640] mt-0.5 shrink-0"></i>
                          <span>{profile.address}</span>
                        </p>
                      )}

                      {profile.services && profile.services.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-2">
                          {profile.services.slice(0, 4).map((srv) => (
                            <span
                              key={srv}
                              className="px-2 py-0.5 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-[#6E655D] text-[10px] font-semibold"
                            >
                              {srv}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-[#E8E1D3]">
                    <a
                      href={claimWaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] font-bold text-[#465945] hover:underline"
                    >
                      ¿Es tu local? Únete a Fuddi
                    </a>

                    <div className="flex items-center gap-1.5">
                      {preProfileHref && (
                        <Link
                          href={preProfileHref}
                          className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#465945] hover:bg-[#374736] text-[11px] font-bold text-white transition-colors"
                        >
                          <span>Ver ficha</span>
                          <i className="bi bi-arrow-right text-[10px]"></i>
                        </Link>
                      )}
                      {profile.instagram && (
                        <a
                          href={profile.instagram}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label="Instagram"
                          className="w-7 h-7 rounded-full bg-[#F9F5E9] hover:bg-[#F2ECE0] border border-[#E8E1D3] text-[#1F1A17] flex items-center justify-center text-xs"
                        >
                          <i className="bi bi-instagram"></i>
                        </a>
                      )}
                      {profile.website && (
                        <a
                          href={profile.website}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label="Sitio web"
                          className="w-7 h-7 rounded-full bg-[#F9F5E9] hover:bg-[#F2ECE0] border border-[#E8E1D3] text-[#1F1A17] flex items-center justify-center text-xs"
                        >
                          <i className="bi bi-globe2"></i>
                        </a>
                      )}
                      {mapHref && (
                        <a
                          href={mapHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#F9F5E9] hover:bg-[#F2ECE0] border border-[#E8E1D3] text-[11px] font-bold text-[#1F1A17]"
                        >
                          <i className="bi bi-map"></i>
                          <span>Ubicación</span>
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* Botón ver más */}
        {remaining > 0 && (
          <div className="mt-6 text-center">
            <button
              type="button"
              onClick={() => setVisibleCount((prev) => prev + 12)}
              className="px-6 py-2.5 rounded-full bg-white hover:bg-[#F2ECE0] border border-[#E8E1D3] text-xs font-bold text-[#1F1A17] transition-colors"
            >
              Ver más restaurantes ({remaining} restantes)
            </button>
          </div>
        )}

        {/* Atribución OpenStreetMap cuando aplique */}
        {hasOsmEntries && (
          <p className="mt-6 text-center text-[11px] text-[#6E655D]">
            Información de referencia local vía{' '}
            <a
              href="https://www.openstreetmap.org/copyright"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-[#1F1A17]"
            >
              © OpenStreetMap contributors
            </a>
          </p>
        )}
      </div>
    </section>
  )
}

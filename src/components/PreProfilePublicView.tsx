'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  buildBusinessMenuWhatsAppUrl,
  buildClaimBusinessWhatsAppUrl,
  getProfileMobileNumbers,
  phonesMatch,
  type PublicPreProfile,
  type SuggestedFuddiProduct,
} from '@/lib/pre-profiles'
import { incrementVisitFirestore } from '@/lib/database'
import { detectVisitSource } from '@/lib/visit-source'

interface PreProfilePublicViewProps {
  profile: PublicPreProfile
  suggestedProducts: SuggestedFuddiProduct[]
}

function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return 'R'
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return `${words[0][0]}${words[1][0]}`.toUpperCase()
}

function ensureHttpsUrl(raw: string): string {
  const clean = raw.trim()
  if (!clean) return ''
  if (/^https?:\/\//i.test(clean)) return clean
  if (clean.startsWith('//')) return `https:${clean}`
  return `https://${clean}`
}

export default function PreProfilePublicView({
  profile,
  suggestedProducts,
}: PreProfilePublicViewProps) {
  const [staticMapFailed, setStaticMapFailed] = useState(false)
  const [showHours, setShowHours] = useState(false)

  // Registrar visita del pre-perfil con su origen (Google Maps, Instagram, WhatsApp, etc.)
  useEffect(() => {
    if (!profile?.id) return
    const visitSource = detectVisitSource()
    try {
      const sessionKey = `visited:preprofile:${profile.id}`
      if (!sessionStorage.getItem(sessionKey)) {
        sessionStorage.setItem(sessionKey, '1')
        incrementVisitFirestore(profile.id, 1, visitSource).catch(() => {
          const pendingRaw = localStorage.getItem('pendingVisits')
          const pending = pendingRaw ? JSON.parse(pendingRaw) : {}
          const prev = pending[profile.id]
          if (typeof prev === 'number') {
            pending[profile.id] = { count: prev + 1, sources: { [visitSource]: 1 } }
          } else {
            const prevObj = prev && typeof prev === 'object' ? prev : { count: 0, sources: {} }
            const sources = { ...(prevObj.sources || {}) }
            sources[visitSource] = (sources[visitSource] || 0) + 1
            pending[profile.id] = { count: (prevObj.count || 0) + 1, sources }
          }
          localStorage.setItem('pendingVisits', JSON.stringify(pending))
        })
      }
    } catch (e) {
      console.error('Error registrando visita en pre-perfil:', e)
    }
  }, [profile?.id])

  // Determinar todos los celulares de WhatsApp (sin duplicados)
  const mobileNumbers = getProfileMobileNumbers(profile)
  const primaryMobile = mobileNumbers[0] || ''
  const extraMobiles = mobileNumbers.slice(1)

  const menuWhatsAppUrl = primaryMobile
    ? buildBusinessMenuWhatsAppUrl(primaryMobile, profile.name)
    : ''

  const fallbackPhone = profile.phone || profile.internationalPhone || ''
  const isFallbackAlreadyMobile = Boolean(
    fallbackPhone && mobileNumbers.some((m) => phonesMatch(m, fallbackPhone))
  )
  const telHref = fallbackPhone ? `tel:${fallbackPhone.replace(/[^\d+]/g, '')}` : ''

  const claimWhatsAppUrl = buildClaimBusinessWhatsAppUrl(profile.name, profile.slug)

  const googleMapsHref =
    profile.googleMapsUri ||
    (profile.location
      ? `https://www.google.com/maps/search/?api=1&query=${profile.location.lat},${profile.location.lng}`
      : '')

  const staticMapUrl = profile.location
    ? `/api/maps/static?lat=${encodeURIComponent(profile.location.lat)}&lng=${encodeURIComponent(profile.location.lng)}&zoom=16`
    : ''

  const photoAttributionUri = profile.photoAttribution?.uri
    ? ensureHttpsUrl(profile.photoAttribution.uri)
    : ''

  // Enlaces sociales y externos configurados
  const socialLinks: Array<{ label: string; url: string; icon: string }> = []
  if (profile.facebook) {
    socialLinks.push({
      label: 'Facebook',
      url: ensureHttpsUrl(profile.facebook),
      icon: 'bi-facebook',
    })
  }
  if (profile.instagram) {
    socialLinks.push({
      label: 'Instagram',
      url: ensureHttpsUrl(profile.instagram),
      icon: 'bi-instagram',
    })
  }
  if (profile.tiktok) {
    socialLinks.push({
      label: 'TikTok',
      url: ensureHttpsUrl(profile.tiktok),
      icon: 'bi-tiktok',
    })
  }
  if (profile.website) {
    socialLinks.push({
      label: 'Sitio web',
      url: ensureHttpsUrl(profile.website),
      icon: 'bi-globe2',
    })
  }
  if (Array.isArray(profile.otherLinks)) {
    for (const extra of profile.otherLinks) {
      if (!extra?.url) continue
      socialLinks.push({
        label: extra.label || 'Enlace',
        url: ensureHttpsUrl(extra.url),
        icon: 'bi-link-45deg',
      })
    }
  }

  return (
    <div className="min-h-screen bg-[#F9F5E9] text-[#1F1A17] pb-16">
      {/* Barra superior minimalista Fuddi */}
      <header className="sticky top-0 z-30 bg-[#F9F5E9]/95 backdrop-blur-md border-b border-[#E8E1D3]">
        <div className="max-w-3xl mx-auto px-4 h-14 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2 group">
            <span className="text-xl font-black tracking-tight text-[#C11640]">fuddi</span>
            <span className="hidden sm:inline-flex items-center px-2.5 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D] text-[11px] font-bold">
              Guía local
            </span>
          </Link>

          <Link
            href="/"
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white border border-[#E8E1D3] hover:bg-[#F2ECE0] text-xs font-bold text-[#1F1A17] transition-colors"
          >
            <i className="bi bi-shop"></i>
            <span>Explorar tiendas</span>
          </Link>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 pt-6 space-y-6">
        {/* Tarjeta principal del Pre-perfil */}
        <article className="bg-white rounded-3xl border border-[#E8E1D3] shadow-[0_6px_28px_rgba(38,30,22,0.06)] overflow-hidden">
          {/* Imagen de portada (obtenida de Google Maps) */}
          <div className="relative h-56 sm:h-72 w-full bg-[#F2ECE0]">
            {profile.image ? (
              <img
                src={profile.image}
                alt={profile.name}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-[#F2ECE0] to-[#E8E1D3] text-[#6E655D]">
                <div className="w-20 h-20 rounded-3xl bg-white/80 border border-[#E8E1D3] flex items-center justify-center text-2xl font-black text-[#1F1A17] shadow-sm">
                  {getInitials(profile.name)}
                </div>
              </div>
            )}

            {/* Degradado sutil inferior para legibilidad de badges */}
            <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/45 to-transparent pointer-events-none" />

            {/* Badges sobre la imagen */}
            <div className="absolute top-3.5 left-3.5 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center px-3 py-1 rounded-full bg-white/95 backdrop-blur-sm text-[#1F1A17] text-xs font-bold shadow-sm">
                {profile.category}
              </span>
              {profile.priceLevel && (
                <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-white/95 backdrop-blur-sm text-[#1F1A17] text-xs font-extrabold shadow-sm">
                  {profile.priceLevel}
                </span>
              )}
            </div>

            {typeof profile.rating === 'number' && (
              <div className="absolute top-3.5 right-3.5 inline-flex items-center gap-1 px-3 py-1 rounded-full bg-white/95 backdrop-blur-sm text-[#1F1A17] text-xs font-extrabold shadow-sm">
                <i className="bi bi-star-fill text-[#D57713]"></i>
                <span>{profile.rating.toFixed(1)}</span>
                {typeof profile.userRatingCount === 'number' && (
                  <span className="text-[#6E655D] font-semibold">({profile.userRatingCount})</span>
                )}
              </div>
            )}

            {profile.photoAttribution?.displayName && (
              <div className="absolute bottom-2.5 right-3 text-[10px] text-white/90 font-medium drop-shadow">
                Foto:{' '}
                {photoAttributionUri ? (
                  <a
                    href={photoAttributionUri}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline hover:text-white"
                  >
                    {profile.photoAttribution.displayName}
                  </a>
                ) : (
                  profile.photoAttribution.displayName
                )}
              </div>
            )}
          </div>

          {/* Contenido principal */}
          <div className="p-5 sm:p-7 space-y-5">
            <div>
              {profile.sector && (
                <p className="text-xs font-bold text-[#465945] uppercase tracking-wider mb-1 flex items-center gap-1">
                  <i className="bi bi-geo-alt-fill"></i>
                  <span>{profile.sector}</span>
                </p>
              )}
              <h1 className="text-2xl sm:text-3xl font-black tracking-tight leading-tight text-[#1F1A17]">
                {profile.name}
              </h1>
              {profile.description && (
                <p className="text-sm font-medium text-[#6E655D] leading-relaxed mt-2">
                  {profile.description}
                </p>
              )}
              {profile.address && (
                <p className="text-sm font-medium text-[#6E655D] mt-2 flex items-start gap-1.5">
                  <i className="bi bi-pin-map-fill text-[#C11640] mt-0.5 shrink-0"></i>
                  <span>{profile.address}</span>
                </p>
              )}
            </div>

            {/* Atributos / Servicios */}
            {profile.services && profile.services.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {profile.services.map((srv) => (
                  <span
                    key={srv}
                    className="inline-flex items-center px-3 py-1 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-[#1F1A17] text-xs font-semibold"
                  >
                    {srv}
                  </span>
                ))}
              </div>
            )}

            {/* Contacto principal (WhatsApp si es celular, o llamada si es fijo) */}
            <div className="space-y-2.5 pt-1">
              <div className="flex flex-col sm:flex-row gap-2.5">
                {menuWhatsAppUrl ? (
                  <a
                    href={menuWhatsAppUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 inline-flex items-center justify-center gap-2.5 py-3.5 px-6 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-sm font-bold shadow-[0_8px_20px_rgba(193,22,64,0.22)] transition-all active:scale-[0.98]"
                  >
                    <i className="bi bi-whatsapp text-lg"></i>
                    <span>
                      {extraMobiles.length > 0
                        ? `Pedir menú · ${primaryMobile}`
                        : 'Pedir menú por WhatsApp'}
                    </span>
                  </a>
                ) : telHref ? (
                  <a
                    href={telHref}
                    className="flex-1 inline-flex items-center justify-center gap-2.5 py-3.5 px-6 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-sm font-bold shadow-[0_8px_20px_rgba(193,22,64,0.22)] transition-all active:scale-[0.98]"
                  >
                    <i className="bi bi-telephone-fill"></i>
                    <span>Llamar ({fallbackPhone})</span>
                  </a>
                ) : null}

                {/* Botón secundario de llamada (si es un teléfono fijo o distinto del celular principal) */}
                {menuWhatsAppUrl && telHref && (!isFallbackAlreadyMobile || extraMobiles.length === 0) && (
                  <a
                    href={telHref}
                    className="inline-flex items-center justify-center gap-2 py-3.5 px-5 rounded-full bg-[#F9F5E9] hover:bg-[#F2ECE0] border border-[#E8E1D3] text-[#1F1A17] text-sm font-bold transition-colors"
                  >
                    <i className="bi bi-telephone"></i>
                    <span>{fallbackPhone}</span>
                  </a>
                )}
              </div>

              {/* Celulares adicionales de WhatsApp */}
              {extraMobiles.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {extraMobiles.map((num) => (
                    <a
                      key={num}
                      href={buildBusinessMenuWhatsAppUrl(num, profile.name)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-[#465945]/10 hover:bg-[#465945]/20 border border-[#465945]/25 text-[#374736] text-xs font-bold transition-colors"
                    >
                      <i className="bi bi-whatsapp text-sm text-[#465945]"></i>
                      <span>WhatsApp · {num}</span>
                    </a>
                  ))}
                </div>
              )}
            </div>

            {/* Redes sociales y otros enlaces */}
            {socialLinks.length > 0 && (
              <div className="pt-2 border-t border-[#E8E1D3]">
                <p className="text-xs font-extrabold text-[#6E655D] uppercase tracking-wider mb-2.5">
                  Redes y enlaces
                </p>
                <div className="flex flex-wrap gap-2">
                  {socialLinks.map((link) => (
                    <a
                      key={`${link.label}-${link.url}`}
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#F9F5E9] hover:bg-[#F2ECE0] border border-[#E8E1D3] text-xs font-bold text-[#1F1A17] transition-colors"
                    >
                      <i className={`bi ${link.icon} text-sm text-[#465945]`}></i>
                      <span>{link.label}</span>
                      <i className="bi bi-box-arrow-up-right text-[10px] text-[#6E655D]"></i>
                    </a>
                  ))}
                </div>
              </div>
            )}

            {/* Horarios (si existen) */}
            {profile.openingHours && profile.openingHours.length > 0 && (
              <div className="pt-2 border-t border-[#E8E1D3]">
                <button
                  type="button"
                  onClick={() => setShowHours((prev) => !prev)}
                  className="w-full flex items-center justify-between text-left py-1"
                >
                  <span className="text-xs font-extrabold text-[#1F1A17] flex items-center gap-2">
                    <i className="bi bi-clock text-[#465945]"></i>
                    <span>Horarios de atención</span>
                  </span>
                  <i
                    className={`bi bi-chevron-down text-xs text-[#6E655D] transition-transform ${
                      showHours ? 'rotate-180' : ''
                    }`}
                  ></i>
                </button>
                {showHours && (
                  <ul className="mt-2 space-y-1 text-xs font-medium text-[#6E655D]">
                    {profile.openingHours.map((line) => (
                      <li key={line} className="capitalize">
                        {line}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* Ubicación (Static Map) */}
            {profile.location && (
              <div className="pt-3 border-t border-[#E8E1D3] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-extrabold text-[#1F1A17] flex items-center gap-1.5">
                    <i className="bi bi-geo-alt-fill text-[#C11640]"></i>
                    <span>Ubicación</span>
                  </h2>
                  {googleMapsHref && (
                    <a
                      href={googleMapsHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-bold text-[#465945] hover:underline"
                    >
                      <span>Abrir en Google Maps</span>
                      <i className="bi bi-box-arrow-up-right text-[10px]"></i>
                    </a>
                  )}
                </div>

                {!staticMapFailed ? (
                  <a
                    href={googleMapsHref || '#'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block relative rounded-2xl overflow-hidden border border-[#E8E1D3] bg-[#F2ECE0] group"
                  >
                    <img
                      src={staticMapUrl}
                      alt={`Mapa de ubicación de ${profile.name}`}
                      onError={() => setStaticMapFailed(true)}
                      className="w-full h-48 sm:h-56 object-cover group-hover:scale-[1.01] transition-transform duration-300"
                    />
                    <span className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/95 backdrop-blur-sm border border-[#E8E1D3] text-xs font-bold text-[#1F1A17] shadow-sm">
                      <i className="bi bi-compass text-[#C11640]"></i>
                      <span>Cómo llegar</span>
                    </span>
                  </a>
                ) : (
                  <a
                    href={googleMapsHref || '#'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-between gap-3 p-4 rounded-2xl bg-[#F9F5E9] hover:bg-[#F2ECE0] border border-[#E8E1D3] transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-full bg-[#C11640]/10 text-[#C11640] flex items-center justify-center shrink-0">
                        <i className="bi bi-geo-alt-fill text-lg"></i>
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-extrabold text-[#1F1A17]">
                          Ver ubicación exacta en Google Maps
                        </p>
                        {profile.address && (
                          <p className="text-xs text-[#6E655D] truncate mt-0.5">
                            {profile.address}
                          </p>
                        )}
                      </div>
                    </div>
                    <i className="bi bi-arrow-right text-[#6E655D]"></i>
                  </a>
                )}
              </div>
            )}

            {/* Bloque "¿Es tu local?" -> WhatsApp de Fuddi Administrador */}
            <div className="rounded-2xl bg-[#F9F5E9] border border-[#E8E1D3] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5">
              <div className="space-y-0.5">
                <p className="text-sm font-black text-[#1F1A17] flex items-center gap-1.5">
                  <i className="bi bi-patch-check-fill text-[#465945]"></i>
                  <span>¿Es tu local?</span>
                </p>
                <p className="text-xs font-medium text-[#6E655D] leading-relaxed">
                  Reclama este perfil gratis para publicar tu menú digital y recibir pedidos por Fuddi.
                </p>
              </div>
              <a
                href={claimWhatsAppUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0 inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full bg-[#465945] hover:bg-[#374736] text-white text-xs font-bold transition-colors active:scale-[0.98]"
              >
                <i className="bi bi-whatsapp"></i>
                <span>Reclamar negocio</span>
              </a>
            </div>
          </div>
        </article>

        {/* Sección inferior: Sugerencias de productos de negocios activos en Fuddi */}
        {suggestedProducts.length > 0 && (
          <section className="space-y-4 pt-2">
            <div className="flex items-end justify-between gap-3">
              <div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#465945] text-white text-[11px] font-bold mb-2">
                  <i className="bi bi-bag-heart-fill"></i>
                  <span>Disponible para pedir ahora</span>
                </span>
                <h2 className="text-xl sm:text-2xl font-black tracking-tight text-[#1F1A17]">
                  Sugerencias en Fuddi
                </h2>
                <p className="text-xs sm:text-sm font-medium text-[#6E655D] mt-0.5">
                  Platos listos para ordenar con delivery en negocios afiliados.
                </p>
              </div>
              <Link
                href="/"
                className="shrink-0 text-xs font-bold text-[#C11640] hover:underline"
              >
                Ver todo →
              </Link>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
              {suggestedProducts.map((product) => {
                const productHref = `/${product.businessUsername}${
                  product.slug ? `?open=${encodeURIComponent(product.slug)}` : ''
                }`
                return (
                  <Link
                    key={product.id}
                    href={productHref}
                    className="group bg-white rounded-2xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] overflow-hidden flex flex-col hover:border-[#C11640]/40 transition-all"
                  >
                    <div className="aspect-square w-full bg-[#F2ECE0] overflow-hidden relative">
                      {product.image ? (
                        <img
                          src={product.image}
                          alt={product.name}
                          loading="lazy"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-[#6E655D]">
                          <i className="bi bi-egg-fried text-2xl"></i>
                        </div>
                      )}
                    </div>

                    <div className="p-3 flex flex-col flex-1 justify-between gap-2">
                      <div>
                        <p className="text-[10px] font-bold text-[#465945] truncate">
                          {product.businessName}
                        </p>
                        <h3 className="text-xs sm:text-sm font-extrabold tracking-tight leading-snug text-[#1F1A17] line-clamp-2 mt-0.5">
                          {product.name}
                        </h3>
                      </div>

                      <div className="flex items-center justify-between pt-1">
                        <span className="text-sm font-black tabular-nums text-[#1F1A17]">
                          ${product.price.toFixed(2)}
                        </span>
                        <span className="w-7 h-7 rounded-full bg-[#465945] group-hover:bg-[#374736] text-white flex items-center justify-center text-xs transition-colors">
                          <i className="bi bi-arrow-right"></i>
                        </span>
                      </div>
                    </div>
                  </Link>
                )
              })}
            </div>
          </section>
        )}
      </main>
    </div>
  )
}

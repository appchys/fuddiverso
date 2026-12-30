'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import Link from 'next/link'
import { Store, LayoutGrid, Share2, Settings, Star, Heart } from 'lucide-react'
import type { Business } from '@/types'

interface StoreHeroProps {
  business: Business
  activeTab: 'catalogo' | 'perfil' | 'calificaciones'
  onTabChange: (tab: 'catalogo' | 'perfil' | 'calificaciones') => void
  onPrefetchRatings: () => void
  isFavorite: boolean
  onToggleFavorite: () => void
  onShare: () => void
  isOwner: boolean
  branchesCount: number
  onOpenBranchModal: () => void
  hasMounted: boolean
  storeIsOpen: boolean
  nextOpeningMsg: string | null
}

export default function StoreHero({
  business,
  activeTab,
  onTabChange,
  onPrefetchRatings,
  isFavorite,
  onToggleFavorite,
  onShare,
  isOwner,
  branchesCount,
  onOpenBranchModal,
  hasMounted,
  storeIsOpen,
  nextOpeningMsg,
}: StoreHeroProps) {
  const [isDescriptionExpanded, setIsDescriptionExpanded] = useState(false)
  const [showStatusPopover, setShowStatusPopover] = useState(false)
  const statusPopoverRef = useRef<HTMLDivElement>(null)
  const statusBubbleRef = useRef<HTMLDivElement | null>(null)
  const statusArrowRef = useRef<HTMLDivElement | null>(null)
  const [popoverShift, setPopoverShift] = useState<{ shiftX: number; arrowLeft: number | null }>({
    shiftX: 0,
    arrowLeft: null,
  })
  const hasInitializedStatusPopoverRef = useRef(false)

  const adjustPopoverPosition = useCallback(() => {
    const anchor = statusPopoverRef.current
    const bubble = statusBubbleRef.current
    if (!anchor || !bubble) return

    const anchorRect = anchor.getBoundingClientRect()
    const bubbleRect = bubble.getBoundingClientRect()
    const vw = window.innerWidth || document.documentElement.clientWidth
    const margin = 12

    const bubbleWidth = bubbleRect.width
    const anchorCenterX = anchorRect.left + anchorRect.width / 2

    const theoreticalLeft = anchorCenterX - bubbleWidth / 2
    const theoreticalRight = anchorCenterX + bubbleWidth / 2

    let shiftX = 0
    if (theoreticalRight > vw - margin) {
      shiftX = -(theoreticalRight - (vw - margin))
    } else if (theoreticalLeft < margin) {
      shiftX = margin - theoreticalLeft
    }

    if (theoreticalLeft + shiftX < margin) {
      shiftX = margin - theoreticalLeft
    }

    const rawArrowLeft = bubbleWidth / 2 - shiftX
    const arrowLeft = Math.max(14, Math.min(bubbleWidth - 14, rawArrowLeft))

    bubble.style.left = `calc(50% + ${shiftX}px)`
    if (statusArrowRef.current) {
      statusArrowRef.current.style.left = `${arrowLeft}px`
    }

    setPopoverShift((prev) => {
      if (prev.shiftX === shiftX && prev.arrowLeft === arrowLeft) return prev
      return { shiftX, arrowLeft }
    })
  }, [])

  // Abrir popover automáticamente solo tras hidratar si la tienda está cerrada
  useEffect(() => {
    if (hasMounted && !hasInitializedStatusPopoverRef.current) {
      hasInitializedStatusPopoverRef.current = true
      if (!storeIsOpen) {
        setShowStatusPopover(true)
      }
    }
  }, [hasMounted, storeIsOpen])

  useEffect(() => {
    if (!showStatusPopover) return
    const handleClickOutside = (e: MouseEvent) => {
      if (statusPopoverRef.current && !statusPopoverRef.current.contains(e.target as Node)) {
        setShowStatusPopover(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [showStatusPopover])

  useEffect(() => {
    if (!showStatusPopover) return
    const frameId = requestAnimationFrame(() => {
      adjustPopoverPosition()
    })
    window.addEventListener('resize', adjustPopoverPosition)
    window.addEventListener('scroll', adjustPopoverPosition, { passive: true })
    return () => {
      cancelAnimationFrame(frameId)
      window.removeEventListener('resize', adjustPopoverPosition)
      window.removeEventListener('scroll', adjustPopoverPosition)
    }
  }, [showStatusPopover, adjustPopoverPosition])

  return (
    <div className="bg-white shadow-sm">
      {/* Portada con logo superpuesto */}
      <div className="relative w-full h-36 sm:h-48 md:h-64 lg:h-72 xl:h-80 bg-gray-200">
        {business.coverImage ? (
          <img
            src={business.coverImage}
            alt={`Portada de ${business.name}`}
            className="w-full h-full object-cover"
            loading="eager"
            fetchPriority="high"
            decoding="async"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-orange-100 to-orange-200" />
        )}
        <div className="absolute left-1/2 bottom-0 -translate-x-1/2 translate-y-1/2 z-10">
          {business.image && (
            <div className="relative">
              <div className="absolute inset-0 rounded-full bg-white/20 blur-md translate-y-1"></div>
              <img
                src={business.image}
                alt={business.name}
                className="w-24 h-24 sm:w-32 sm:h-32 md:w-36 md:h-36 lg:w-40 lg:h-40 xl:w-44 xl:h-44 rounded-full border-[5px] md:border-[6px] lg:border-[7px] border-white shadow-2xl object-cover relative z-10 bg-white"
                loading="eager"
                fetchPriority="high"
                decoding="async"
              />
            </div>
          )}
        </div>
      </div>

      {/* Contenido debajo de la portada */}
      <div className="max-w-3xl lg:max-w-4xl xl:max-w-5xl mx-auto px-4 pt-16 sm:pt-20 md:pt-24 lg:pt-28 pb-4 sm:pb-6 md:pb-7 text-center relative">
        {/* Botones Favorito y Compartir */}
        <div className="absolute right-4 sm:right-6 md:right-8 top-3 sm:top-4 md:top-6 z-10 flex items-center gap-2 md:gap-3">
          <button
            type="button"
            onClick={onToggleFavorite}
            className={`w-8 h-8 sm:w-9 sm:h-9 md:w-11 md:h-11 flex items-center justify-center rounded-full bg-white/90 hover:bg-white transition-all active:scale-95 cursor-pointer shadow-xs hover:shadow-md border border-gray-100 ${
              isFavorite ? 'text-red-600' : 'text-gray-400 hover:text-gray-900'
            }`}
            title={isFavorite ? 'Quitar de favoritos' : 'Guardar en favoritos'}
            aria-label={isFavorite ? 'Quitar de favoritos' : 'Guardar en favoritos'}
          >
            <Heart
              size={16}
              className={`md:w-5 md:h-5 ${isFavorite ? 'fill-red-600 text-red-600' : 'text-gray-400'}`}
            />
          </button>

          <button
            type="button"
            onClick={onShare}
            className="w-8 h-8 sm:w-9 sm:h-9 md:w-11 md:h-11 flex items-center justify-center rounded-full bg-white/90 hover:bg-white text-gray-400 hover:text-gray-900 transition-all active:scale-95 cursor-pointer shadow-xs hover:shadow-md border border-gray-100"
            title="Compartir tienda"
            aria-label="Compartir tienda"
          >
            <Share2 size={16} className="md:w-5 md:h-5" />
          </button>
        </div>

        <div className="flex flex-col items-center">
          <div className="w-full">
            <div className="relative inline-flex items-center justify-center mb-1 md:mb-2">
              <div
                className="invisible shrink-0 pointer-events-none p-1 translate-y-[4px] md:translate-y-[6px]"
                aria-hidden="true"
              >
                <span className="w-3.5 h-3.5 md:w-4 md:h-4 block" />
              </div>

              <h1 className="text-3xl sm:text-4xl md:text-4xl lg:text-5xl font-black text-gray-900 tracking-tight leading-tight text-center px-1.5 md:px-3">
                {business.name}
              </h1>

              {/* Indicador de estado horario: neutro en SSR para evitar hydration mismatch */}
              <div
                className="relative inline-flex items-center shrink-0 translate-y-[4px] md:translate-y-[6px]"
                ref={statusPopoverRef}
              >
                <button
                  type="button"
                  onClick={() => hasMounted && setShowStatusPopover((prev) => !prev)}
                  onMouseEnter={() => hasMounted && setShowStatusPopover(true)}
                  className="relative flex items-center justify-center p-1 rounded-full hover:bg-gray-100/80 transition-all cursor-pointer focus:outline-none"
                  aria-label={
                    !hasMounted
                      ? 'Estado de la tienda'
                      : storeIsOpen
                        ? 'Tienda abierta'
                        : 'Tienda cerrada'
                  }
                  title={
                    !hasMounted
                      ? 'Consultando horario'
                      : storeIsOpen
                        ? 'Abierto ahora'
                        : 'Cerrado ahora'
                  }
                >
                  <span
                    className={`w-3.5 h-3.5 md:w-4 md:h-4 rounded-full transition-all ${
                      !hasMounted
                        ? 'bg-gray-200 ring-4 ring-gray-100'
                        : storeIsOpen
                          ? 'bg-emerald-500 ring-4 ring-emerald-100 animate-pulse'
                          : 'bg-rose-500 ring-4 ring-rose-100'
                    }`}
                  />
                </button>

                {hasMounted && showStatusPopover && (
                  <div
                    ref={statusBubbleRef}
                    onMouseLeave={() => setShowStatusPopover(false)}
                    style={
                      popoverShift.shiftX !== 0
                        ? { left: `calc(50% + ${popoverShift.shiftX}px)` }
                        : undefined
                    }
                    className={`absolute top-full mt-2 left-1/2 -translate-x-1/2 z-40 w-max min-w-[170px] max-w-[min(260px,calc(100vw-24px))] backdrop-blur-xs rounded-xl px-3 py-2 shadow-md text-left animate-in fade-in zoom-in-95 duration-150 border transition-[left] ${
                      storeIsOpen
                        ? 'bg-emerald-50/95 border-emerald-200 text-emerald-800'
                        : 'bg-rose-50/95 border-rose-200 text-rose-700'
                    }`}
                  >
                    <div
                      ref={statusArrowRef}
                      style={
                        popoverShift.arrowLeft !== null
                          ? { left: `${popoverShift.arrowLeft}px` }
                          : undefined
                      }
                      className={`absolute -top-1.5 left-1/2 -translate-x-1/2 w-2.5 h-2.5 rotate-45 border-t border-l transition-[left] ${
                        storeIsOpen
                          ? 'bg-emerald-50 border-emerald-200'
                          : 'bg-rose-50 border-rose-200'
                      }`}
                    />

                    {storeIsOpen ? (
                      <div className="relative z-10 flex items-center gap-1.5 text-xs font-bold text-emerald-800">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                        <span>Abierto ahora</span>
                      </div>
                    ) : (
                      <div className="relative z-10 space-y-0.5">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-rose-700">
                          <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" />
                          <span>Cerrado ahora</span>
                        </div>
                        {nextOpeningMsg && (
                          <div className="flex items-center gap-1 text-[11px] font-semibold text-rose-600/90 pt-0.5">
                            <i className="bi bi-clock text-[10px] text-rose-400 shrink-0"></i>
                            <span>{nextOpeningMsg}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {business.description && (
              <div className="mt-2 md:mt-3 max-w-2xl md:max-w-3xl mx-auto text-center">
                <p
                  onClick={() =>
                    business.description.length > 120 && setIsDescriptionExpanded((prev) => !prev)
                  }
                  className={`text-gray-500 font-medium text-sm sm:text-base md:text-lg leading-relaxed ${
                    business.description.length > 120
                      ? 'cursor-pointer select-none hover:text-gray-700 transition-colors'
                      : ''
                  }`}
                >
                  {business.description.length > 120 ? (
                    <>
                      <span>
                        {isDescriptionExpanded
                          ? business.description
                          : `${business.description.slice(0, 120)}...`}
                      </span>
                      <i
                        className={`bi bi-chevron-down text-xs ml-1.5 inline-block text-gray-400 align-middle transition-transform duration-200 ${
                          isDescriptionExpanded ? 'rotate-180 text-gray-700' : ''
                        }`}
                      />
                    </>
                  ) : (
                    <span>{business.description}</span>
                  )}
                </p>
              </div>
            )}

            {branchesCount > 1 && (
              <div className="flex justify-center mt-3 md:mt-4">
                <button
                  type="button"
                  onClick={onOpenBranchModal}
                  className="inline-flex items-center gap-1.5 md:gap-2 px-3.5 md:px-4 py-1 md:py-1.5 rounded-full text-xs md:text-sm font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 shadow-sm transition-all cursor-pointer"
                >
                  <i className="bi bi-geo-alt-fill text-rose-500"></i>
                  <span>{business.branchName || (business.isBranch ? 'Sucursal' : 'Matriz')}</span>
                  <i className="bi bi-chevron-down text-[10px] md:text-xs ml-0.5 opacity-70"></i>
                </button>
              </div>
            )}

            <div
              className={`grid ${isOwner ? 'grid-cols-4' : 'grid-cols-3'} gap-1.5 sm:gap-2 md:gap-3 mt-3.5 sm:mt-5 md:mt-6 max-w-lg sm:max-w-xl md:max-w-2xl mx-auto`}
            >
              <button
                type="button"
                onClick={() => onTabChange('catalogo')}
                className={`py-2 sm:py-2.5 md:py-3 px-2 sm:px-3 md:px-4 rounded-2xl text-[11px] sm:text-xs md:text-sm font-black transition-all flex flex-col items-center justify-center gap-1 md:gap-1.5 active:scale-95 cursor-pointer ${
                  activeTab === 'catalogo'
                    ? 'bg-gray-100 text-gray-900 shadow-2xs'
                    : 'text-gray-400 hover:text-gray-900 hover:bg-gray-50'
                }`}
              >
                <LayoutGrid
                  size={17}
                  className={`transition-colors ${activeTab === 'catalogo' ? 'text-gray-900' : 'text-gray-400'} md:w-5 md:h-5`}
                />
                <span>Catálogo</span>
              </button>
              <button
                type="button"
                onClick={() => onTabChange('perfil')}
                className={`py-2 sm:py-2.5 md:py-3 px-2 sm:px-3 md:px-4 rounded-2xl text-[11px] sm:text-xs md:text-sm font-black transition-all flex flex-col items-center justify-center gap-1 md:gap-1.5 active:scale-95 cursor-pointer ${
                  activeTab === 'perfil'
                    ? 'bg-gray-100 text-gray-900 shadow-2xs'
                    : 'text-gray-400 hover:text-gray-900 hover:bg-gray-50'
                }`}
              >
                <Store
                  size={17}
                  className={`transition-colors ${activeTab === 'perfil' ? 'text-gray-900' : 'text-gray-400'} md:w-5 md:h-5`}
                />
                <span>Perfil</span>
              </button>
              <button
                type="button"
                onClick={() => onTabChange('calificaciones')}
                onPointerEnter={onPrefetchRatings}
                onTouchStart={onPrefetchRatings}
                className={`py-2 sm:py-2.5 md:py-3 px-2 sm:px-3 md:px-4 rounded-2xl text-[11px] sm:text-xs md:text-sm font-black transition-all flex flex-col items-center justify-center gap-1 md:gap-1.5 active:scale-95 cursor-pointer ${
                  activeTab === 'calificaciones'
                    ? 'bg-gray-100 text-gray-900 shadow-2xs'
                    : 'text-gray-400 hover:text-gray-900 hover:bg-gray-50'
                }`}
              >
                <div className="relative flex items-center justify-center">
                  <Star
                    size={17}
                    className={`md:w-5 md:h-5 ${activeTab === 'calificaciones' || (business.ratingAverage || 0) > 0 ? 'fill-amber-400 text-amber-400' : 'text-gray-400'}`}
                  />
                  {(business.ratingAverage || 0) > 0 && (
                    <span className="absolute -top-1.5 -right-3 text-[9px] md:text-[10px] text-amber-700 font-extrabold bg-amber-100 px-1 md:px-1.5 py-0.2 rounded-full leading-none">
                      {business.ratingAverage?.toFixed(1)}
                    </span>
                  )}
                </div>
                <span>Opiniones</span>
              </button>
              {isOwner && (
                <Link
                  href="/business/dashboard"
                  className="py-2 sm:py-2.5 md:py-3 px-2 sm:px-3 md:px-4 rounded-2xl text-[11px] sm:text-xs md:text-sm font-black text-gray-400 hover:text-gray-900 hover:bg-gray-50 transition-all flex flex-col items-center justify-center gap-1 md:gap-1.5 active:scale-95"
                >
                  <Settings size={17} className="text-gray-400 md:w-5 md:h-5" />
                  <span>Administrar</span>
                </Link>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

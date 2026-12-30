'use client'

import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Sparkles } from 'lucide-react'
import type { Business } from '@/types'
import { getWrappedYear, type StoreWrappedGeneralStats } from '@/lib/store-wrapped'

interface StoreWrappedBannerProps {
  business: Business
  userName?: string | null
  onOpenWrapped: (prefetchedStore: StoreWrappedGeneralStats, fromAutoOpen?: boolean) => void
  autoOpenOnReady?: boolean
}

const SESSION_TTL_MS = 10 * 60 * 1000

export default function StoreWrappedBanner({
  business,
  userName,
  onOpenWrapped,
  autoOpenOnReady = false,
}: StoreWrappedBannerProps) {
  const year = getWrappedYear()
  const [storeStats, setStoreStats] = useState<StoreWrappedGeneralStats | null>(null)
  const autoOpenedRef = useRef(false)
  const onOpenRef = useRef(onOpenWrapped)
  onOpenRef.current = onOpenWrapped

  useEffect(() => {
    if (!business?.id) return
    const cacheKey = `fuddi_store_wrapped_v1_${business.id}_${year}`

    try {
      const raw = sessionStorage.getItem(cacheKey)
      if (raw) {
        const parsed = JSON.parse(raw) as { store: StoreWrappedGeneralStats; ts: number }
        if (parsed?.store && typeof parsed.ts === 'number' && Date.now() - parsed.ts < SESSION_TTL_MS) {
          setStoreStats(parsed.store)
          if (autoOpenOnReady && parsed.store.available && !autoOpenedRef.current) {
            autoOpenedRef.current = true
            onOpenRef.current(parsed.store, true)
          }
          return
        }
      }
    } catch {
      // Ignorar errores de storage
    }

    const controller = new AbortController()
    let isMounted = true

    // Diferir fetch 250ms para no competir con el LCP de la portada/logo
    const timerId = setTimeout(() => {
      fetch(`/api/store/wrapped?businessId=${encodeURIComponent(business.id)}`, {
        signal: controller.signal,
      })
        .then(async (res) => {
          if (!res.ok) return null
          return res.json()
        })
        .then((payload) => {
          if (!isMounted || !payload?.ok || !payload?.store) return
          const store = payload.store as StoreWrappedGeneralStats
          setStoreStats(store)
          try {
            sessionStorage.setItem(cacheKey, JSON.stringify({ store, ts: Date.now() }))
          } catch {
            // Ignorar cuota de storage
          }
          if (autoOpenOnReady && store.available && !autoOpenedRef.current) {
            autoOpenedRef.current = true
            onOpenRef.current(store, true)
          }
        })
        .catch(() => {
          // Silencioso si se aborta o falla
        })
    }, 250)

    return () => {
      isMounted = false
      clearTimeout(timerId)
      controller.abort()
    }
  }, [business.id, year, autoOpenOnReady])

  if (!storeStats || !storeStats.available) return null

  const firstName = userName ? userName.trim().split(/\s+/)[0] : null

  return (
    <div className="mb-6">
      <button
        type="button"
        onClick={() => onOpenWrapped(storeStats, false)}
        className="w-full text-left relative overflow-hidden rounded-3xl bg-gradient-to-r from-[#C11640] via-[#B4193B] to-[#D57713] p-4 sm:p-5 text-white shadow-[0_10px_28px_rgba(193,22,64,0.22)] hover:shadow-[0_14px_34px_rgba(193,22,64,0.3)] transition-all active:scale-[0.99] group"
      >
        {/* Destello decorativo sutil */}
        <div
          className="pointer-events-none absolute -right-8 -top-8 w-32 h-32 rounded-full bg-white/15 blur-2xl"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute left-1/3 -bottom-10 w-28 h-28 rounded-full bg-[#F5C26B]/20 blur-2xl"
          aria-hidden="true"
        />

        <div className="relative z-10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-white/20 backdrop-blur-sm border border-white/25 flex items-center justify-center flex-shrink-0 group-hover:scale-105 transition-transform">
              <Sparkles size={20} strokeWidth={2.2} className="text-white" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] font-black uppercase tracking-[0.16em] text-white/90 leading-none mb-1">
                Wrapped {storeStats.year}
              </p>
              <p className="text-sm sm:text-base font-black tracking-tight leading-snug text-white truncate">
                {firstName
                  ? `¡${firstName}, tu Wrapped ${storeStats.year} está listo!`
                  : `Wrapped ${storeStats.year} de ${business.name}`}
              </p>
              <p className="text-[11px] sm:text-xs font-medium text-white/90 leading-snug truncate mt-0.5">
                {firstName
                  ? `Descubre tus antojos y los récords de ${business.name}`
                  : 'Mira lo que disfrutamos juntos este año'}
              </p>
            </div>
          </div>

          <span className="flex-shrink-0 inline-flex items-center gap-1 px-3.5 py-2 rounded-full bg-white text-[#C11640] text-xs font-black shadow-sm group-hover:translate-x-0.5 transition-transform">
            <span>Ver</span>
            <ChevronRight size={14} strokeWidth={2.5} />
          </span>
        </div>
      </button>
    </div>
  )
}

'use client'

import React, { useEffect, useRef, useState } from 'react'
import { Crown, Trophy } from 'lucide-react'
import { getGoogleAvatarColor } from '@/lib/avatar-utils'
import {
  TopClientEntry,
  TopClientPeriod,
  TopClientsPayload,
  formatShortClientName,
  getEcuadorCurrentMonthInfo,
} from '@/lib/top-clients'

const SESSION_CACHE_KEY = 'fuddiverso_top_clients_cache_v2'
const SESSION_CACHE_TTL_MS = 5 * 60 * 1000
const STALE_REFRESH_THRESHOLD_MS = 10 * 60 * 1000

const PODIUM_ORDER: Array<1 | 2 | 3> = [2, 1, 3]

function readSessionCache(): TopClientsPayload | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = sessionStorage.getItem(SESSION_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as TopClientsPayload
    const { monthKey } = getEcuadorCurrentMonthInfo()
    if (
      !parsed ||
      parsed.monthKey !== monthKey ||
      typeof parsed.updatedAtMs !== 'number' ||
      Date.now() - parsed.updatedAtMs > SESSION_CACHE_TTL_MS ||
      !Array.isArray(parsed.monthly) ||
      !Array.isArray(parsed.allTime)
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function writeSessionCache(payload: TopClientsPayload) {
  if (typeof window === 'undefined') return
  try {
    sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(payload))
  } catch {
    // Ignorar errores de cuota de almacenamiento
  }
}

function isPayloadFresh(payload: TopClientsPayload): boolean {
  const { monthKey } = getEcuadorCurrentMonthInfo()
  if (payload.monthKey !== monthKey) return false
  return Date.now() - payload.updatedAtMs <= STALE_REFRESH_THRESHOLD_MS
}

function PodiumSlot({
  rank,
  entry,
  failedPhotos,
  onPhotoError,
}: {
  rank: 1 | 2 | 3
  entry?: TopClientEntry
  failedPhotos: Set<string>
  onPhotoError: (url: string) => void
}) {
  const isFirst = rank === 1
  const isSecond = rank === 2

  const avatarSizeClass = isFirst ? 'w-14 h-14 sm:w-16 sm:h-16' : 'w-11 h-11 sm:w-12 sm:h-12'
  const ringClass = isFirst
    ? 'ring-2 ring-[#D57713] ring-offset-2 ring-offset-white'
    : isSecond
    ? 'ring-2 ring-[#465945]/45 ring-offset-2 ring-offset-white'
    : 'ring-2 ring-[#D57713]/35 ring-offset-2 ring-offset-white'

  const badgeBgClass = isFirst
    ? 'bg-[#C11640] text-white'
    : isSecond
    ? 'bg-[#465945] text-white'
    : 'bg-[#6E655D] text-white'

  const pedestalClass = isFirst
    ? 'bg-[#F9F5E9] border border-[#E8E1D3] pt-4 pb-3 px-2'
    : isSecond
    ? 'bg-[#F9F5E9]/70 border border-[#E8E1D3]/85 pt-3 pb-2.5 px-2'
    : 'bg-[#F9F5E9]/50 border border-[#E8E1D3]/75 pt-2.5 pb-2 px-2'

  const countColorClass = isFirst
    ? 'text-[#C11640]'
    : isSecond
    ? 'text-[#465945]'
    : 'text-[#6E655D]'

  if (!entry) {
    return (
      <div className="flex flex-col items-center justify-end min-w-0">
        <div
          className={`${avatarSizeClass} rounded-full border border-dashed border-[#E8E1D3] bg-[#F9F5E9]/50 flex items-center justify-center mb-2 text-[11px] font-bold text-[#6E655D]`}
        >
          #{rank}
        </div>
        <div
          className={`w-full rounded-2xl border border-dashed border-[#E8E1D3] bg-[#F9F5E9]/30 text-center px-2 ${
            isFirst ? 'py-4' : isSecond ? 'py-3' : 'py-2.5'
          }`}
        >
          <p className="text-[11px] font-semibold text-[#6E655D]">Tu lugar</p>
        </div>
      </div>
    )
  }

  const showPhoto = Boolean(entry.photoURL && !failedPhotos.has(entry.photoURL))
  const firstName = formatShortClientName(entry.displayName)

  return (
    <div className="flex flex-col items-center justify-end min-w-0">
      {/* Corona + Avatar + Badge */}
      <div className="relative flex flex-col items-center mb-2.5">
        {isFirst && (
          <Crown
            size={18}
            strokeWidth={2.2}
            className="text-[#D57713] fill-[#D57713]/25 mb-0.5 drop-shadow-xs"
            aria-hidden="true"
          />
        )}
        <div className="relative">
          <div
            className={`${avatarSizeClass} rounded-full overflow-hidden flex items-center justify-center shadow-xs ${ringClass}`}
            style={
              showPhoto
                ? undefined
                : { backgroundColor: getGoogleAvatarColor(entry.avatarSeed) }
            }
          >
            {showPhoto && entry.photoURL ? (
              <img
                src={entry.photoURL}
                alt={firstName}
                className="w-full h-full object-cover"
                loading="lazy"
                decoding="async"
                onError={() => onPhotoError(entry.photoURL!)}
              />
            ) : (
              <span
                className={`text-white font-black tracking-tight select-none ${
                  isFirst ? 'text-base sm:text-lg' : 'text-xs sm:text-sm'
                }`}
              >
                {entry.initials}
              </span>
            )}
          </div>
          <span
            className={`absolute -bottom-2 left-1/2 -translate-x-1/2 min-w-[24px] h-[18px] px-1.5 rounded-full text-[10px] font-black leading-none flex items-center justify-center border border-white shadow-xs tabular-nums ${badgeBgClass}`}
          >
            #{rank}
          </span>
        </div>
      </div>

      {/* Pedestal */}
      <div className={`w-full rounded-2xl text-center min-w-0 ${pedestalClass}`}>
        <p
          className={`text-[#1F1A17] truncate tracking-tight leading-snug ${
            isFirst ? 'text-xs sm:text-[13px] font-black' : 'text-[11px] sm:text-xs font-extrabold'
          }`}
          title={firstName}
        >
          {firstName}
        </p>
        <p
          className={`mt-0.5 tabular-nums leading-tight ${
            isFirst ? 'text-[11px] sm:text-xs font-black' : 'text-[11px] font-extrabold'
          } ${countColorClass}`}
        >
          {entry.ordersCount} {entry.ordersCount === 1 ? 'pedido' : 'pedidos'}
        </p>
        {entry.storesCount > 1 && (
          <p className="text-[10px] font-medium text-[#6E655D] mt-0.5 truncate">
            {entry.storesCount} tiendas
          </p>
        )}
      </div>
    </div>
  )
}

function TopClientsSkeleton() {
  return (
    <section
      aria-label="Cargando top 3 de clientes"
      className="bg-white rounded-3xl p-4 sm:p-5 border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] space-y-4 animate-pulse"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-full bg-[#F2ECE0]" />
          <div className="space-y-1.5">
            <div className="w-24 h-3.5 rounded-md bg-[#F2ECE0]" />
            <div className="w-32 h-2.5 rounded-md bg-[#F9F5E9]" />
          </div>
        </div>
        <div className="w-36 h-8 rounded-full bg-[#F2ECE0]" />
      </div>

      <div className="grid grid-cols-3 items-end gap-2 sm:gap-3 pt-1">
        <div className="flex flex-col items-center gap-2">
          <div className="w-11 h-11 rounded-full bg-[#F2ECE0]" />
          <div className="w-full h-16 rounded-2xl bg-[#F9F5E9]" />
        </div>
        <div className="flex flex-col items-center gap-2">
          <div className="w-14 h-14 rounded-full bg-[#F2ECE0]" />
          <div className="w-full h-20 rounded-2xl bg-[#F9F5E9]" />
        </div>
        <div className="flex flex-col items-center gap-2">
          <div className="w-11 h-11 rounded-full bg-[#F2ECE0]" />
          <div className="w-full h-14 rounded-2xl bg-[#F9F5E9]" />
        </div>
      </div>
    </section>
  )
}

interface FuddiversoTopClientsProps {
  initialData?: TopClientsPayload | null
}

function FuddiversoTopClients({ initialData = null }: FuddiversoTopClientsProps) {
  const [data, setData] = useState<TopClientsPayload | null>(initialData)
  const [loading, setLoading] = useState(!initialData)
  const [period, setPeriod] = useState<TopClientPeriod>(() =>
    initialData ? (initialData.monthly.length > 0 ? 'month' : 'all_time') : 'month'
  )
  const [failedPhotos, setFailedPhotos] = useState<Set<string>>(() => new Set())
  const hasUserSelectedPeriodRef = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    let isMounted = true
    let timerId: ReturnType<typeof setTimeout> | null = null

    const fetchTopClients = async () => {
      try {
        const res = await fetch('/api/fuddiverso/top-clients', {
          signal: controller.signal,
        })
        if (!res.ok) return
        const payload = (await res.json()) as TopClientsPayload
        if (!isMounted || !payload || !Array.isArray(payload.monthly) || !Array.isArray(payload.allTime)) {
          return
        }
        setData(payload)
        writeSessionCache(payload)
        if (!hasUserSelectedPeriodRef.current) {
          setPeriod(payload.monthly.length > 0 ? 'month' : 'all_time')
        }
      } catch (err: unknown) {
        if ((err as { name?: string })?.name !== 'AbortError') {
          console.warn('No se pudo cargar el top 3 de clientes:', err)
        }
      } finally {
        if (isMounted) setLoading(false)
      }
    }

    if (initialData) {
      writeSessionCache(initialData)
      // Si el snapshot SSR ya está fresco, no hacer peticiones de red desde el cliente
      if (!isPayloadFresh(initialData)) {
        timerId = setTimeout(() => {
          void fetchTopClients()
        }, 1500)
      }
    } else {
      const cached = readSessionCache()
      if (cached) {
        setData(cached)
        if (!hasUserSelectedPeriodRef.current) {
          setPeriod(cached.monthly.length > 0 ? 'month' : 'all_time')
        }
        setLoading(false)
        if (!isPayloadFresh(cached)) {
          timerId = setTimeout(() => {
            void fetchTopClients()
          }, 1500)
        }
      } else {
        void fetchTopClients()
      }
    }

    return () => {
      isMounted = false
      if (timerId) clearTimeout(timerId)
      controller.abort()
    }
  }, [initialData])

  const handleSelectPeriod = (next: TopClientPeriod) => {
    hasUserSelectedPeriodRef.current = true
    setPeriod(next)
  }

  const handlePhotoError = (url: string) => {
    setFailedPhotos((prev) => {
      if (prev.has(url)) return prev
      const next = new Set(prev)
      next.add(url)
      return next
    })
  }

  if (loading && !data) {
    return <TopClientsSkeleton />
  }

  if (!data || (data.monthly.length === 0 && data.allTime.length === 0)) {
    return null
  }

  const activeEntries = period === 'month' ? data.monthly : data.allTime
  const entryByRank = new Map<1 | 2 | 3, TopClientEntry>()
  for (let i = 0; i < activeEntries.length; i++) {
    const entry = activeEntries[i]
    entryByRank.set(entry.rank, entry)
  }

  return (
    <section
      aria-label="Top 3 clientes con más pedidos"
      className="bg-white rounded-3xl p-4 sm:p-5 border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] space-y-4"
    >
      {/* Cabecera */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-[#D57713] flex items-center justify-center flex-shrink-0">
            <Trophy size={17} strokeWidth={2.2} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm sm:text-[15px] font-black tracking-tight leading-tight text-[#1F1A17]">
              Top 3 clientes
            </h2>
            <p className="text-[11px] font-medium text-[#6E655D] leading-snug truncate">
              {period === 'month'
                ? `Más pedidos • ${data.monthLabel}`
                : 'Más pedidos • Todos los tiempos'}
            </p>
          </div>
        </div>

        {/* Selector segmentado */}
        <div
          role="tablist"
          aria-label="Período del ranking"
          className="bg-[#F2ECE0] p-1 rounded-full inline-flex items-center gap-0.5 flex-shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={period === 'month'}
            onClick={() => handleSelectPeriod('month')}
            className={`!min-h-[30px] px-3 py-1 rounded-full text-[11px] font-bold transition-all whitespace-nowrap cursor-pointer ${
              period === 'month'
                ? 'bg-[#465945] text-white shadow-xs'
                : 'text-[#6E655D] hover:text-[#1F1A17]'
            }`}
          >
            Este mes
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={period === 'all_time'}
            onClick={() => handleSelectPeriod('all_time')}
            className={`!min-h-[30px] px-3 py-1 rounded-full text-[11px] font-bold transition-all whitespace-nowrap cursor-pointer ${
              period === 'all_time'
                ? 'bg-[#465945] text-white shadow-xs'
                : 'text-[#6E655D] hover:text-[#1F1A17]'
            }`}
          >
            Histórico
          </button>
        </div>
      </div>

      {/* Podio o estado vacío del mes */}
      {activeEntries.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#E8E1D3] bg-[#F9F5E9]/60 px-4 py-5 text-center">
          <p className="text-xs font-semibold text-[#6E655D] leading-relaxed">
            Aún no hay pedidos entregados en {data.monthLabel}. ¡Haz tu pedido y lidera el podio!
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-3 items-end gap-2 sm:gap-3 pt-1">
          {PODIUM_ORDER.map((rank) => (
            <PodiumSlot
              key={`${period}-${rank}`}
              rank={rank}
              entry={entryByRank.get(rank)}
              failedPhotos={failedPhotos}
              onPhotoError={handlePhotoError}
            />
          ))}
        </div>
      )}
    </section>
  )
}

export default React.memo(FuddiversoTopClients)

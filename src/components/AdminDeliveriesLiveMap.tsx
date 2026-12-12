'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { collection, onSnapshot, Timestamp } from 'firebase/firestore'
import { db } from '@/lib/firebase'
import { Delivery } from '@/types'
import { loadGoogleMapsAPI } from '@/components/GoogleMap'

type DriverLocationInfo = {
  delivery: Delivery
  lat: number | null
  lng: number | null
  accuracy: number | null
  speedKmh: number | null
  updatedAtMs: number | null
  freshness: 'live' | 'recent' | 'stale' | 'none'
  activeOrdersCount: number
}

const DEFAULT_CENTER = { lat: -1.8312, lng: -78.1834 } // Ecuador fallback

function getUpdatedAtMs(liveLocation: Delivery['liveLocation']): number | null {
  if (!liveLocation) return null
  if (typeof liveLocation.updatedAtMillis === 'number' && liveLocation.updatedAtMillis > 0) {
    return liveLocation.updatedAtMillis
  }
  const raw = liveLocation.updatedAt as any
  if (!raw) return null
  if (raw instanceof Timestamp) return raw.toMillis()
  if (typeof raw?.toMillis === 'function') return raw.toMillis()
  if (typeof raw?.seconds === 'number') return raw.seconds * 1000
  if (raw instanceof Date) return raw.getTime()
  return null
}

function formatRelativeTime(updatedAtMs: number | null, nowMs: number): string {
  if (!updatedAtMs) return 'Sin ubicación'
  const diffSec = Math.max(0, Math.floor((nowMs - updatedAtMs) / 1000))
  if (diffSec < 15) return 'Hace unos segundos'
  if (diffSec < 60) return `Hace ${diffSec}s`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `Hace ${diffMin} min`
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return `Hace ${diffHours}h`
  const diffDays = Math.floor(diffHours / 24)
  return `Hace ${diffDays}d`
}

function getFreshness(updatedAtMs: number | null, nowMs: number): 'live' | 'recent' | 'stale' | 'none' {
  if (!updatedAtMs) return 'none'
  const diffMs = nowMs - updatedAtMs
  if (diffMs <= 3 * 60 * 1000) return 'live'
  if (diffMs <= 15 * 60 * 1000) return 'recent'
  return 'stale'
}

export default function AdminDeliveriesLiveMap() {
  const [deliveries, setDeliveries] = useState<Delivery[]>([])
  const [activeOrderCounts, setActiveOrderCounts] = useState<Record<string, number>>({})
  const [selectedDeliveryId, setSelectedDeliveryId] = useState<string | null>(null)
  const [mapReady, setMapReady] = useState(false)
  const [mapError, setMapError] = useState('')
  const [nowMs, setNowMs] = useState(() => Date.now())

  const mapContainerRef = useRef<HTMLDivElement>(null)
  const mapInstanceRef = useRef<any>(null)
  const markersRef = useRef<Map<string, any>>(new Map())
  const infoWindowRef = useRef<any>(null)
  const hasAutoFittedRef = useRef(false)

  // Refrescar etiquetas de tiempo relativo cada 15s
  useEffect(() => {
    const interval = setInterval(() => setNowMs(Date.now()), 15_000)
    return () => clearInterval(interval)
  }, [])

  // Suscripción en tiempo real a deliveries
  useEffect(() => {
    const unsubscribe = onSnapshot(
      collection(db, 'deliveries'),
      (snapshot) => {
        const list = snapshot.docs.map((docSnap) => ({
          id: docSnap.id,
          ...docSnap.data(),
        })) as Delivery[]
        setDeliveries(list)
      },
      (err) => {
        console.error('Error escuchando ubicaciones de deliveries:', err)
      }
    )
    return () => unsubscribe()
  }, [])

  // Suscripción en tiempo real a pedidos activos para contar cuántos lleva cada repartidor
  useEffect(() => {
    const unsubscribe = onSnapshot(
      collection(db, 'orders'),
      (snapshot) => {
        const counts: Record<string, number> = {}
        snapshot.docs.forEach((docSnap) => {
          const data = docSnap.data()
          const status = String(data.status || '').toLowerCase()
          if (status === 'delivered' || status === 'entregado' || status === 'cancelled' || status === 'cancelado' || status === 'borrador') {
            return
          }
          const assigned = data.delivery?.assignedDelivery
          const assignedId = typeof assigned === 'string'
            ? assigned
            : assigned?.id || data.delivery?.assignedDeliveryData?.id || ''
          if (assignedId) {
            counts[assignedId] = (counts[assignedId] || 0) + 1
          }
        })
        setActiveOrderCounts(counts)
      },
      (err) => {
        console.error('Error escuchando pedidos activos:', err)
      }
    )
    return () => unsubscribe()
  }, [])

  const driverInfos: DriverLocationInfo[] = useMemo(() => {
    return deliveries
      .map((delivery) => {
        const loc = delivery.liveLocation
        const hasValidCoords =
          loc &&
          typeof loc.lat === 'number' &&
          typeof loc.lng === 'number' &&
          !Number.isNaN(loc.lat) &&
          !Number.isNaN(loc.lng) &&
          (loc.lat !== 0 || loc.lng !== 0)

        const updatedAtMs = hasValidCoords ? getUpdatedAtMs(loc) : null
        const freshness = hasValidCoords ? getFreshness(updatedAtMs, nowMs) : 'none'
        const speedKmh =
          hasValidCoords && typeof loc.speed === 'number' && loc.speed > 0.4
            ? Math.round(loc.speed * 3.6)
            : null

        return {
          delivery,
          lat: hasValidCoords ? loc.lat : null,
          lng: hasValidCoords ? loc.lng : null,
          accuracy: hasValidCoords && typeof loc.accuracy === 'number' ? Math.round(loc.accuracy) : null,
          speedKmh,
          updatedAtMs,
          freshness,
          activeOrdersCount: activeOrderCounts[delivery.id] || 0,
        }
      })
      .sort((a, b) => {
        const rank = { live: 3, recent: 2, stale: 1, none: 0 }
        if (rank[a.freshness] !== rank[b.freshness]) {
          return rank[b.freshness] - rank[a.freshness]
        }
        return (b.updatedAtMs || 0) - (a.updatedAtMs || 0)
      })
  }, [deliveries, activeOrderCounts, nowMs])

  const liveCount = useMemo(
    () => driverInfos.filter((d) => d.freshness === 'live').length,
    [driverInfos]
  )

  const withLocationCount = useMemo(
    () => driverInfos.filter((d) => d.lat !== null && d.lng !== null).length,
    [driverInfos]
  )

  // Inicializar Google Maps
  useEffect(() => {
    let cancelled = false

    loadGoogleMapsAPI()
      .then(() => {
        if (cancelled || !mapContainerRef.current || mapInstanceRef.current) return
        const maps = (window as any).google?.maps
        if (!maps) return

        const map = new maps.Map(mapContainerRef.current, {
          center: DEFAULT_CENTER,
          zoom: 13,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: true,
        })

        mapInstanceRef.current = map
        infoWindowRef.current = new maps.InfoWindow()
        setMapReady(true)
      })
      .catch((err) => {
        console.error('Error cargando Google Maps en AdminDeliveriesLiveMap:', err)
        if (!cancelled) setMapError('No se pudo cargar Google Maps.')
      })

    return () => {
      cancelled = true
    }
  }, [])

  const openInfoForDriver = (info: DriverLocationInfo, marker: any) => {
    const maps = (window as any).google?.maps
    if (!maps || !infoWindowRef.current || !mapInstanceRef.current || info.lat === null || info.lng === null) return

    const freshnessLabel =
      info.freshness === 'live'
        ? '<span style="color:#15803d;font-weight:700;">● En vivo</span>'
        : info.freshness === 'recent'
          ? '<span style="color:#b45309;font-weight:700;">● Reciente</span>'
          : '<span style="color:#6b7280;font-weight:600;">● Sin señal reciente</span>'

    const relTime = formatRelativeTime(info.updatedAtMs, Date.now())
    const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${info.lat},${info.lng}`
    const cleanPhone = (info.delivery.celular || '').replace(/\D/g, '')
    const waPhone = cleanPhone.startsWith('0') ? `593${cleanPhone.slice(1)}` : cleanPhone
    const waUrl = waPhone ? `https://wa.me/${waPhone}` : ''

    const html = `
      <div style="font-family:system-ui,sans-serif;min-width:210px;padding:4px 2px;">
        <div style="font-weight:800;font-size:14px;color:#1F1A17;">${info.delivery.nombres || 'Repartidor'}</div>
        <div style="font-size:12px;margin-top:2px;">${freshnessLabel} · ${relTime}</div>
        <div style="font-size:12px;color:#4b5563;margin-top:6px;">
          📦 Pedidos activos: <strong>${info.activeOrdersCount}</strong>
          ${info.speedKmh !== null ? `<br/>🛵 Velocidad: <strong>${info.speedKmh} km/h</strong>` : ''}
          ${info.accuracy !== null ? `<br/>🎯 Precisión: ±${info.accuracy}m` : ''}
        </div>
        <div style="display:flex;gap:8px;margin-top:10px;">
          <a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" style="font-size:12px;font-weight:700;color:#C11640;text-decoration:none;">Abrir en Maps ↗</a>
          ${waUrl ? `<a href="${waUrl}" target="_blank" rel="noopener noreferrer" style="font-size:12px;font-weight:700;color:#15803d;text-decoration:none;">WhatsApp ↗</a>` : ''}
        </div>
      </div>
    `
    infoWindowRef.current.setContent(html)
    infoWindowRef.current.open({ anchor: marker, map: mapInstanceRef.current })
  }

  // Sincronizar marcadores con driverInfos
  useEffect(() => {
    if (!mapReady || !mapInstanceRef.current) return
    const maps = (window as any).google?.maps
    if (!maps) return

    const map = mapInstanceRef.current
    const activeIds = new Set<string>()
    const bounds = new maps.LatLngBounds()
    let boundedCount = 0

    driverInfos.forEach((info) => {
      if (info.lat === null || info.lng === null) return
      activeIds.add(info.delivery.id)
      const position = { lat: info.lat, lng: info.lng }
      bounds.extend(position)
      boundedCount += 1

      const pinColor =
        info.freshness === 'live'
          ? '#16A34A'
          : info.freshness === 'recent'
            ? '#D57713'
            : '#6B7280'

      const iconConfig = {
        path: maps.SymbolPath.CIRCLE,
        scale: info.freshness === 'live' ? 11 : 9,
        fillColor: pinColor,
        fillOpacity: 1,
        strokeColor: '#FFFFFF',
        strokeWeight: 3,
      }

      const existingMarker = markersRef.current.get(info.delivery.id)
      if (existingMarker) {
        existingMarker.setPosition(position)
        existingMarker.setIcon(iconConfig)
        existingMarker.setTitle(info.delivery.nombres || 'Repartidor')
        maps.event.clearListeners(existingMarker, 'click')
        existingMarker.addListener('click', () => {
          setSelectedDeliveryId(info.delivery.id)
          openInfoForDriver(info, existingMarker)
        })
      } else {
        const marker = new maps.Marker({
          position,
          map,
          title: info.delivery.nombres || 'Repartidor',
          icon: iconConfig,
          label: {
            text: (info.delivery.nombres || 'R').trim().slice(0, 1).toUpperCase(),
            color: '#FFFFFF',
            fontSize: '11px',
            fontWeight: 'bold',
          },
        })
        marker.addListener('click', () => {
          setSelectedDeliveryId(info.delivery.id)
          openInfoForDriver(info, marker)
        })
        markersRef.current.set(info.delivery.id, marker)
      }
    })

    // Remover marcadores de repartidores eliminados o sin ubicación
    markersRef.current.forEach((marker, id) => {
      if (!activeIds.has(id)) {
        marker.setMap(null)
        markersRef.current.delete(id)
      }
    })

    if (!hasAutoFittedRef.current && boundedCount > 0) {
      hasAutoFittedRef.current = true
      if (boundedCount === 1) {
        map.setCenter(bounds.getCenter())
        map.setZoom(15)
      } else {
        map.fitBounds(bounds, 60)
      }
    }
  }, [driverInfos, mapReady])

  const handleFocusDriver = (info: DriverLocationInfo) => {
    setSelectedDeliveryId(info.delivery.id)
    if (info.lat === null || info.lng === null || !mapInstanceRef.current) return
    mapInstanceRef.current.panTo({ lat: info.lat, lng: info.lng })
    mapInstanceRef.current.setZoom(16)
    const marker = markersRef.current.get(info.delivery.id)
    if (marker) {
      openInfoForDriver(info, marker)
    }
  }

  const handleFitAll = () => {
    const maps = (window as any).google?.maps
    if (!maps || !mapInstanceRef.current) return
    const bounds = new maps.LatLngBounds()
    let count = 0
    driverInfos.forEach((info) => {
      if (info.lat !== null && info.lng !== null) {
        bounds.extend({ lat: info.lat, lng: info.lng })
        count += 1
      }
    })
    if (count === 1) {
      mapInstanceRef.current.setCenter(bounds.getCenter())
      mapInstanceRef.current.setZoom(15)
    } else if (count > 1) {
      mapInstanceRef.current.fitBounds(bounds, 60)
    }
  }

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-500 animate-pulse" />
            <h2 className="text-base font-bold text-gray-900">Monitoreo GPS en Tiempo Real</h2>
          </div>
          <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-bold text-emerald-700 border border-emerald-200">
            {liveCount} en vivo
          </span>
          <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-semibold text-gray-600">
            {withLocationCount} con ubicación
          </span>
        </div>

        <button
          type="button"
          onClick={handleFitAll}
          disabled={withLocationCount === 0}
          className="inline-flex items-center gap-1.5 rounded-full border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-bold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          <i className="bi bi-crosshair"></i>
          Centrar todos
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr]">
        {/* Lista lateral de repartidores */}
        <div className="border-b lg:border-b-0 lg:border-r border-gray-200 max-h-[540px] overflow-y-auto divide-y divide-gray-100">
          {driverInfos.length === 0 ? (
            <div className="p-6 text-center text-sm text-gray-500">
              No hay repartidores registrados.
            </div>
          ) : (
            driverInfos.map((info) => {
              const isSelected = selectedDeliveryId === info.delivery.id
              const dotClass =
                info.freshness === 'live'
                  ? 'bg-emerald-500'
                  : info.freshness === 'recent'
                    ? 'bg-amber-500'
                    : info.freshness === 'stale'
                      ? 'bg-gray-400'
                      : 'bg-gray-200'

              return (
                <button
                  key={info.delivery.id}
                  type="button"
                  onClick={() => handleFocusDriver(info)}
                  className={`w-full text-left px-4 py-3.5 transition-colors flex items-start justify-between gap-3 ${
                    isSelected ? 'bg-rose-50/70' : 'hover:bg-gray-50'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${dotClass}`} />
                      <span className="font-bold text-sm text-gray-900 truncate">
                        {info.delivery.nombres || 'Repartidor'}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5">
                      {formatRelativeTime(info.updatedAtMs, nowMs)}
                      {info.speedKmh !== null ? ` · ${info.speedKmh} km/h` : ''}
                    </p>
                    {info.delivery.celular && (
                      <p className="text-[11px] text-gray-400 mt-0.5">{info.delivery.celular}</p>
                    )}
                  </div>

                  <div className="flex flex-col items-end gap-1 shrink-0">
                    {info.activeOrdersCount > 0 && (
                      <span className="rounded-full bg-[#465945] text-white text-[11px] font-bold px-2 py-0.5">
                        {info.activeOrdersCount} {info.activeOrdersCount === 1 ? 'pedido' : 'pedidos'}
                      </span>
                    )}
                    {info.lat === null && (
                      <span className="text-[10px] font-semibold text-gray-400">Sin GPS</span>
                    )}
                  </div>
                </button>
              )
            })
          )}
        </div>

        {/* Mapa de Google Maps */}
        <div className="relative h-[460px] lg:h-[540px] bg-gray-100">
          {mapError ? (
            <div className="flex h-full items-center justify-center p-6 text-sm font-medium text-red-600">
              {mapError}
            </div>
          ) : (
            <div ref={mapContainerRef} className="h-full w-full" />
          )}

          {mapReady && withLocationCount === 0 && (
            <div className="pointer-events-none absolute inset-x-4 bottom-4 flex justify-center">
              <div className="rounded-full bg-white/95 px-4 py-2 text-xs font-semibold text-gray-700 shadow-md border border-gray-200">
                Esperando que los repartidores abran Fuddi Delivery con GPS activo…
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

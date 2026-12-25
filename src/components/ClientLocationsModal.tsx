'use client'

import React, { useCallback, useEffect, useState } from 'react'
import { GoogleMap, GOOGLE_MAPS_API_KEY } from '@/components/GoogleMap'
import {
  createClientLocation,
  deleteLocation,
  getDeliveryDetailsForLocation,
  updateLocation,
} from '@/lib/database'
import { storage } from '@/lib/firebase'
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage'
import { optimizeImage } from '@/lib/image-utils'

export interface ClientLocationItem {
  id: string
  id_cliente: string
  referencia: string
  sector?: string
  tarifa: string
  latlong?: string
  label?: string
  photo?: string
  isFavorite?: boolean
  createdBy?: 'client' | 'admin'
}

interface ClientLocationsListProps {
  locations: ClientLocationItem[]
  selectedLocationId?: string | null
  loading?: boolean
  onSelectLocation: (location: ClientLocationItem) => void
  onEditLocation?: (location: ClientLocationItem) => void
  onDeleteLocation?: (locationId: string) => void
  onAddNewLocation?: () => void
}

function validateCoordinates(coords: string): boolean {
  const parts = coords.split(',').map((p) => p.trim())
  if (parts.length !== 2) return false
  const lat = parseFloat(parts[0])
  const lng = parseFloat(parts[1])
  if (isNaN(lat) || isNaN(lng)) return false
  return lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180
}

function normalizeLatLong(raw: string): string {
  const parts = raw.split(',').map((p) => parseFloat(p.trim()))
  if (parts.length !== 2 || isNaN(parts[0]) || isNaN(parts[1])) return raw.trim()
  return `${parts[0]},${parts[1]}`
}

function extractPlusCode(text: string): string | null {
  const match = text.match(/\b([23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3})\b/i)
  return match ? match[1].toUpperCase() : null
}

function isPlusCode(text: string): boolean {
  return Boolean(extractPlusCode(text))
}

function isValidLocation(location: string): boolean {
  if (!location) return false
  if (location.startsWith('pluscode:') && location.length > 9) return true
  if (isPlusCode(location)) return true
  return validateCoordinates(location)
}

function extractCoordinatesFromGoogleMaps(link: string): string {
  try {
    const patterns = [
      /@(-?\d+\.\d+),(-?\d+\.\d+)/,
      /[?&]q=(-?\d+\.\d+),(-?\d+\.\d+)/,
      /[?&]ll=(-?\d+\.\d+),(-?\d+\.\d+)/,
      /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,
      /\/place\/(-?\d+\.\d+),(-?\d+\.\d+)/,
      /(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/,
    ]
    for (const pattern of patterns) {
      const m = link.match(pattern)
      if (m) {
        const candidate = `${m[1]},${m[2]}`
        if (validateCoordinates(candidate)) return candidate
      }
    }
  } catch {
    // ignore
  }
  return ''
}

export function ClientLocationsList({
  locations,
  selectedLocationId,
  loading = false,
  onSelectLocation,
  onEditLocation,
  onDeleteLocation,
  onAddNewLocation,
}: ClientLocationsListProps) {
  return (
    <div>
      {loading ? (
        <div className="text-center py-8">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
          <p className="text-sm text-gray-500 mt-2">Cargando ubicaciones...</p>
        </div>
      ) : locations.length > 0 ? (
        <div className="space-y-3 mb-4">
          {locations.map((location) => (
            <label
              key={location.id}
              className="flex items-start p-3 border border-gray-200 rounded-lg hover:bg-gray-50 cursor-pointer"
            >
              <input
                type="radio"
                name="selectedLocation"
                checked={selectedLocationId === location.id}
                onChange={() => onSelectLocation(location)}
                className="mr-3 mt-1 flex-shrink-0"
              />

              {/* Mapa estático */}
              {location.latlong && (
                <a
                  href={
                    location.latlong.startsWith('pluscode:')
                      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location.latlong.replace('pluscode:', ''))}`
                      : `https://www.google.com/maps/search/?api=1&query=${location.latlong}`
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="w-16 h-16 mr-3 flex-shrink-0 bg-gray-200 rounded-md overflow-hidden relative block hover:opacity-80 transition-opacity"
                  title="Abrir en Google Maps"
                >
                  <img
                    src={`https://maps.googleapis.com/maps/api/staticmap?center=${location.latlong}&zoom=13&size=64x64&maptype=roadmap&markers=color:red%7C${location.latlong}&key=${GOOGLE_MAPS_API_KEY}`}
                    alt="Ubicación en mapa"
                    className="w-full h-full object-cover"
                    loading="lazy"
                    decoding="async"
                    onError={(e) => {
                      const target = e.target as HTMLImageElement
                      target.style.display = 'none'
                      const parent = target.parentElement
                      if (parent) {
                        const fallback = parent.querySelector('.map-fallback') as HTMLElement
                        if (fallback) {
                          fallback.style.display = 'flex'
                        }
                      }
                    }}
                  />
                  <div className="map-fallback absolute inset-0 hidden w-full h-full flex items-center justify-center bg-gray-200">
                    <i className="bi bi-geo-alt text-gray-400 text-lg"></i>
                  </div>
                </a>
              )}

              {/* Foto de ubicación */}
              {location.photo && (
                <div className="w-16 h-16 mr-3 flex-shrink-0 bg-gray-200 rounded-md overflow-hidden relative">
                  <img
                    src={location.photo}
                    alt="Foto de ubicación"
                    className="w-full h-full object-cover"
                    loading="lazy"
                    decoding="async"
                  />
                </div>
              )}

              <div className="flex-1 min-w-0">
                {location.label && (
                  <span className="inline-flex items-center px-2 py-0.5 mb-1 rounded-full text-[11px] font-semibold bg-[#465945]/10 text-[#465945]">
                    {location.label}
                  </span>
                )}
                <p className="text-sm font-medium text-gray-900 break-words">
                  {location.referencia || location.sector || 'Ubicación guardada'}
                </p>
                {location.sector && location.referencia && (
                  <p className="text-xs text-gray-500 mt-0.5">{location.sector}</p>
                )}
              </div>

              {(onEditLocation || onDeleteLocation) && (
                <div className="ml-3 flex flex-col items-end gap-2">
                  {onEditLocation && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        onEditLocation(location)
                      }}
                      className="text-sm text-blue-600 hover:text-blue-700 p-1"
                      type="button"
                    >
                      <i className="bi bi-pencil"></i>
                    </button>
                  )}
                  {onDeleteLocation && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        onDeleteLocation(location.id)
                      }}
                      className="text-sm text-red-600 hover:text-red-700 p-1"
                      type="button"
                    >
                      <i className="bi bi-trash"></i>
                    </button>
                  )}
                </div>
              )}
            </label>
          ))}
        </div>
      ) : (
        <div className="text-center py-8">
          <i className="bi bi-geo-alt text-gray-400 text-4xl mb-3"></i>
          <p className="text-sm text-gray-500 mb-4">No hay ubicaciones registradas para este cliente</p>
        </div>
      )}

      {onAddNewLocation && (
        <div className="flex space-x-3">
          <button
            type="button"
            onClick={onAddNewLocation}
            className="w-full bg-blue-600 text-white py-2 px-4 rounded-md hover:bg-blue-700 transition-colors cursor-pointer"
          >
            <i className="bi bi-plus-lg mr-2"></i>
            Nueva ubicación
          </button>
        </div>
      )}
    </div>
  )
}

interface ClientLocationsModalProps extends ClientLocationsListProps {
  isOpen: boolean
  title?: string
  subtitle?: string
  onClose: () => void
  clientId?: string
  businessId?: string
  initialOpenNewForm?: boolean
  initialLocationInput?: string
  onLocationCreated?: (location: ClientLocationItem) => void
  onLocationUpdated?: (location: ClientLocationItem) => void
  onLocationDeleted?: (locationId: string) => void
}

export function ClientLocationsModal({
  isOpen,
  title = 'Seleccionar ubicación',
  subtitle,
  onClose,
  clientId,
  businessId,
  initialOpenNewForm = false,
  initialLocationInput,
  onLocationCreated,
  onLocationUpdated,
  onLocationDeleted,
  ...listProps
}: ClientLocationsModalProps) {
  const canManageLocations = Boolean(clientId)
  const [showNewLocationForm, setShowNewLocationForm] = useState(false)
  const [editingLocationId, setEditingLocationId] = useState<string | null>(null)
  const [showMapSelection, setShowMapSelection] = useState(false)
  const [isRequestingLocation, setIsRequestingLocation] = useState(false)
  const [savingLocation, setSavingLocation] = useState(false)
  const [locationImageFile, setLocationImageFile] = useState<File | null>(null)
  const [locationImagePreview, setLocationImagePreview] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [newLocationData, setNewLocationData] = useState<{
    referencia: string
    tarifa: string
    latlong: string
    photo: string
    sector: string
    label: string
    isInactiveZone?: boolean
  }>({
    referencia: '',
    tarifa: '1.25',
    latlong: '',
    photo: '',
    sector: '',
    label: '',
    isInactiveZone: false,
  })

  const calculateDeliveryFee = useCallback(
    async ({ lat, lng }: { lat: number; lng: number }) => {
      if (!businessId) {
        return { fee: 1.25, zoneName: '', isInactiveZone: false }
      }
      try {
        const details = await getDeliveryDetailsForLocation({ lat, lng }, businessId)
        return {
          fee: typeof details.fee === 'number' ? details.fee : 1.25,
          zoneName: details.zoneName || '',
          isInactiveZone: Boolean(details.isInactiveZone),
        }
      } catch {
        return { fee: 1.25, zoneName: '', isInactiveZone: false }
      }
    },
    [businessId]
  )

  const handleLocationInputChange = useCallback(
    async (value: string) => {
      setFormError(null)
      setNewLocationData((prev) => ({ ...prev, latlong: value }))

      if (!value.trim()) return

      let resolvedLatLong = ''
      let updatedReferencia = ''

      if (isPlusCode(value)) {
        const plusCode = extractPlusCode(value)
        if (plusCode) {
          resolvedLatLong = `pluscode:${plusCode}`
          updatedReferencia = value.replace(plusCode, '').trim()
        }
      } else {
        const coordinates = extractCoordinatesFromGoogleMaps(value)
        if (coordinates) {
          resolvedLatLong = normalizeLatLong(coordinates)
        } else if (validateCoordinates(value)) {
          resolvedLatLong = normalizeLatLong(value)
        }
      }

      if (resolvedLatLong) {
        setNewLocationData((prev) => ({
          ...prev,
          latlong: resolvedLatLong,
          ...(updatedReferencia && !prev.referencia ? { referencia: updatedReferencia } : {}),
        }))

        if (businessId) {
          if (resolvedLatLong.startsWith('pluscode:')) {
            setNewLocationData((prev) => ({
              ...prev,
              sector: 'Plus Code (Revisar en Maps)',
              isInactiveZone: false,
            }))
          } else {
            const [lat, lng] = resolvedLatLong.split(',').map((p) => parseFloat(p.trim()))
            if (!isNaN(lat) && !isNaN(lng)) {
              const { fee, zoneName, isInactiveZone } = await calculateDeliveryFee({ lat, lng })
              setNewLocationData((prev) => ({
                ...prev,
                tarifa: fee.toString(),
                sector: zoneName,
                isInactiveZone,
              }))
            }
          }
        }
      }
    },
    [businessId, calculateDeliveryFee]
  )

  const resetForm = useCallback(() => {
    setShowNewLocationForm(false)
    setEditingLocationId(null)
    setShowMapSelection(false)
    setLocationImageFile(null)
    setLocationImagePreview('')
    setFormError(null)
    setNewLocationData({
      referencia: '',
      tarifa: '1.25',
      latlong: '',
      photo: '',
      sector: '',
      label: '',
      isInactiveZone: false,
    })
  }, [])

  useEffect(() => {
    if (!isOpen) {
      resetForm()
      return
    }
    if (canManageLocations && initialOpenNewForm) {
      setShowNewLocationForm(true)
      setEditingLocationId(null)
      if (initialLocationInput?.trim()) {
        void handleLocationInputChange(initialLocationInput.trim())
      }
    }
  }, [isOpen, canManageLocations, initialOpenNewForm, initialLocationInput, resetForm, handleLocationInputChange])

  const handleMapLocationChange = useCallback(
    async (lat: number, lng: number) => {
      const latlongValue = `${lat.toFixed(6)},${lng.toFixed(6)}`
      if (businessId) {
        const { fee, zoneName, isInactiveZone } = await calculateDeliveryFee({ lat, lng })
        setNewLocationData((prev) => ({
          ...prev,
          latlong: latlongValue,
          tarifa: fee.toString(),
          sector: zoneName,
          isInactiveZone,
        }))
      } else {
        setNewLocationData((prev) => ({
          ...prev,
          latlong: latlongValue,
        }))
      }
    },
    [businessId, calculateDeliveryFee]
  )

  const getCurrentGpsLocation = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setFormError('Tu navegador no soporta geolocalización.')
      return
    }
    setIsRequestingLocation(true)
    setFormError(null)
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude } = position.coords
        void handleMapLocationChange(latitude, longitude)
        setIsRequestingLocation(false)
      },
      () => {
        setFormError('No se pudo obtener tu ubicación GPS.')
        setIsRequestingLocation(false)
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    )
  }

  const handlePasteLocationFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (text?.trim()) {
        await handleLocationInputChange(text.trim())
      }
    } catch {
      setFormError('No se pudo leer el portapapeles. Pega el texto manualmente en el campo.')
    }
  }

  const handleEditLocationClick = (loc: ClientLocationItem) => {
    setEditingLocationId(loc.id)
    setNewLocationData({
      referencia: loc.referencia || '',
      tarifa: loc.tarifa || '1.25',
      latlong: loc.latlong || '',
      photo: loc.photo || '',
      sector: loc.sector || '',
      label: loc.label || '',
      isInactiveZone: false,
    })
    setLocationImageFile(null)
    setLocationImagePreview(loc.photo || '')
    setShowMapSelection(false)
    setFormError(null)
    setShowNewLocationForm(true)
  }

  const handleDeleteLocationClick = async (locationId: string) => {
    if (!window.confirm('¿Eliminar esta ubicación?')) return
    try {
      await deleteLocation(locationId)
      onLocationDeleted?.(locationId)
    } catch (err) {
      console.error('Error deleting location:', err)
    }
  }

  const handleSubmitLocation = async () => {
    if (!clientId) {
      setFormError('Identifica al cliente primero para guardar una ubicación.')
      return
    }
    if (!newLocationData.referencia.trim()) {
      setFormError('Por favor ingresa una referencia para la ubicación.')
      return
    }
    const latlongValue = newLocationData.latlong.trim()
    if (latlongValue && !isValidLocation(latlongValue)) {
      setFormError('Ingresa coordenadas válidas (lat,lng) o un Plus Code.')
      return
    }

    setSavingLocation(true)
    setFormError(null)
    try {
      let photoUrl = newLocationData.photo || ''
      if (locationImageFile) {
        const timestamp = Date.now()
        const optimizedBlob = await optimizeImage(locationImageFile, 1000, 0.8, 'image/jpeg')
        const optimizedFile = new File(
          [optimizedBlob],
          `${timestamp}_${locationImageFile.name.split('.')[0]}.jpg`,
          { type: optimizedBlob.type || 'image/jpeg' }
        )
        const fileName = `locations/${clientId}_${optimizedFile.name}`
        const storageRef = ref(storage, fileName)
        await uploadBytes(storageRef, optimizedFile)
        photoUrl = await getDownloadURL(storageRef)
      }

      const referral = newLocationData.referencia.trim()
      const tariff = newLocationData.tarifa || '1.25'
      const sector = newLocationData.sector || ''
      const locationLabel = newLocationData.label.trim()

      if (editingLocationId) {
        await updateLocation(editingLocationId, {
          latlong: latlongValue,
          referencia: referral,
          tarifa: tariff,
          sector,
          ...(locationLabel ? { label: locationLabel } : { label: '' }),
          ...(photoUrl ? { photo: photoUrl } : {}),
        })
        const updated: ClientLocationItem = {
          id: editingLocationId,
          id_cliente: clientId,
          latlong: latlongValue,
          referencia: referral,
          tarifa: tariff,
          sector,
          ...(locationLabel ? { label: locationLabel } : {}),
          ...(photoUrl ? { photo: photoUrl } : {}),
        }
        onLocationUpdated?.(updated)
        listProps.onSelectLocation(updated)
      } else {
        const newId = await createClientLocation({
          id_cliente: clientId,
          latlong: latlongValue,
          referencia: referral,
          tarifa: tariff,
          sector,
          ...(locationLabel ? { label: locationLabel } : {}),
          createdBy: 'admin',
          ...(photoUrl ? { photo: photoUrl } : {}),
        })
        const created: ClientLocationItem = {
          id: newId,
          id_cliente: clientId,
          latlong: latlongValue,
          referencia: referral,
          tarifa: tariff,
          sector,
          ...(locationLabel ? { label: locationLabel } : {}),
          ...(photoUrl ? { photo: photoUrl } : {}),
          createdBy: 'admin',
        }
        onLocationCreated?.(created)
        listProps.onSelectLocation(created)
      }
      resetForm()
      onClose()
    } catch (err) {
      console.error('Error saving location:', err)
      setFormError('Error al guardar la ubicación. Intenta nuevamente.')
    } finally {
      setSavingLocation(false)
    }
  }

  if (!isOpen) return null

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-[120] p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-xl p-5 w-full max-w-md max-h-[85vh] overflow-y-auto shadow-2xl"
        style={{ overscrollBehavior: 'contain' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-start mb-4 gap-3">
          <div className="min-w-0">
            <h3 className="text-lg font-bold text-gray-900">
              {showNewLocationForm
                ? editingLocationId
                  ? 'Editar ubicación'
                  : 'Nueva ubicación'
                : title}
            </h3>
            {subtitle && <p className="text-xs text-gray-500 truncate mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 p-1 rounded hover:bg-gray-100 transition-colors shrink-0 cursor-pointer"
          >
            <i className="bi bi-x-lg"></i>
          </button>
        </div>

        {showNewLocationForm ? (
          <div className="space-y-4">
            {/* Etiqueta opcional */}
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">
                Etiqueta (opcional)
              </label>
              <input
                type="text"
                value={newLocationData.label}
                onChange={(e) => setNewLocationData((prev) => ({ ...prev, label: e.target.value }))}
                placeholder="Ej: Casa, Trabajo, Oficina..."
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
              />
            </div>

            {/* Referencia obligatoria */}
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">
                Referencia *
              </label>
              <textarea
                rows={2}
                value={newLocationData.referencia}
                onChange={(e) => {
                  setFormError(null)
                  setNewLocationData((prev) => ({ ...prev, referencia: e.target.value }))
                }}
                placeholder="Ej: Casa color crema, portón negro, frente al parque..."
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
              />
            </div>

            {/* Ubicación (Enlace, Coordenadas o Plus Code) + Mapa + Portapapeles */}
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">
                Ubicación (Link de Google Maps, coordenadas o Plus Code)
              </label>
              <div className="flex items-center border border-gray-300 rounded-lg overflow-hidden focus-within:ring-2 focus-within:ring-blue-500/30 focus-within:border-blue-500 bg-white">
                <input
                  type="text"
                  value={newLocationData.latlong}
                  onChange={(e) => void handleLocationInputChange(e.target.value)}
                  placeholder="Pegar link de Maps o lat,lng..."
                  className="flex-1 min-w-0 px-3 py-2 text-sm focus:outline-none"
                />
                <div className="flex gap-1 pr-1.5 pl-1 py-1 border-l border-gray-100 bg-gray-50/40">
                  <button
                    onClick={() => setShowMapSelection(!showMapSelection)}
                    className={`h-8 w-8 flex items-center justify-center rounded-md transition-all cursor-pointer ${
                      showMapSelection
                        ? 'bg-gray-800 text-white shadow-inner'
                        : 'bg-gray-100 text-gray-500 hover:bg-gray-200 hover:text-gray-900'
                    }`}
                    type="button"
                    title="Seleccionar en mapa"
                  >
                    <i className={`bi ${showMapSelection ? 'bi-map-fill' : 'bi-map'} text-sm`}></i>
                  </button>
                  <button
                    onClick={() => void handlePasteLocationFromClipboard()}
                    className="h-8 w-8 flex items-center justify-center bg-gray-100 text-gray-500 rounded-md hover:bg-gray-200 hover:text-gray-900 transition-all cursor-pointer"
                    type="button"
                    title="Pegar desde portapapeles"
                  >
                    <i className="bi bi-clipboard text-sm"></i>
                  </button>
                </div>
              </div>

              {/* Selector de Mapa interactivo */}
              {showMapSelection && (
                <div className="mt-3 space-y-2">
                  <div className="h-56 rounded-xl overflow-hidden border border-gray-300 relative bg-gray-50">
                    {(() => {
                      let lat = -1.861343
                      let lng = -79.974945
                      if (newLocationData.latlong && !newLocationData.latlong.startsWith('pluscode:')) {
                        const parts = newLocationData.latlong.split(',').map((p) => parseFloat(p.trim()))
                        if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
                          lat = parts[0]
                          lng = parts[1]
                        }
                      }
                      return (
                        <GoogleMap
                          latitude={lat}
                          longitude={lng}
                          fixedCenterMarker={true}
                          onLocationChange={handleMapLocationChange}
                          height="100%"
                          zoom={17}
                        />
                      )
                    })()}
                    <button
                      type="button"
                      onClick={getCurrentGpsLocation}
                      disabled={isRequestingLocation}
                      className="absolute bottom-3 right-3 bg-white p-2 rounded-full shadow-lg text-gray-700 hover:bg-gray-100 transition-all z-20 disabled:opacity-50 cursor-pointer"
                      title="Mi ubicación actual"
                    >
                      {isRequestingLocation ? (
                        <div className="w-5 h-5 border-2 border-gray-400 border-t-gray-800 rounded-full animate-spin"></div>
                      ) : (
                        <i className="bi bi-crosshair text-lg"></i>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Vista previa del mapa estático */}
            {newLocationData.latlong && !showMapSelection && (
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1.5">
                  Vista previa de ubicación
                </label>
                <div className="w-full h-40 bg-gray-100 rounded-lg overflow-hidden border border-gray-200">
                  {newLocationData.latlong.startsWith('pluscode:') ? (
                    <a
                      href={`https://www.google.com/maps/pluscodes/${newLocationData.latlong.replace('pluscode:', '')}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full h-full flex flex-col items-center justify-center bg-blue-50 hover:bg-blue-100 transition-colors"
                    >
                      <i className="bi bi-geo-alt text-blue-500 text-2xl mb-1"></i>
                      <p className="text-blue-700 text-xs font-bold">Ver en Google Maps</p>
                      <p className="text-xs text-gray-600 mt-0.5 font-mono">
                        {newLocationData.latlong.replace('pluscode:', '')}
                      </p>
                    </a>
                  ) : validateCoordinates(newLocationData.latlong) ? (
                    <img
                      src={`https://maps.googleapis.com/maps/api/staticmap?center=${newLocationData.latlong}&zoom=15&size=400x192&maptype=roadmap&markers=color:red%7C${newLocationData.latlong}&key=${GOOGLE_MAPS_API_KEY}`}
                      alt="Vista previa de ubicación"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-yellow-50 p-3 text-center">
                      <p className="text-xs text-yellow-700 font-medium">
                        Formato de coordenadas no reconocido
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Zona y Costo Envío */}
            <div className="flex justify-between items-center bg-gray-50 p-3 rounded-lg border border-gray-200">
              <div className="flex flex-col min-w-0">
                <span className="text-[10px] text-gray-500 uppercase font-black tracking-widest mb-1">Zona</span>
                <div className="flex items-center gap-2 flex-wrap">
                  <div
                    className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${
                      newLocationData.isInactiveZone
                        ? 'bg-yellow-400 ring-2 ring-yellow-200'
                        : newLocationData.sector && newLocationData.sector !== 'Fuera de cobertura'
                          ? 'bg-green-500 animate-pulse'
                          : 'bg-red-500'
                    }`}
                  ></div>
                  <span className="text-sm font-bold text-gray-900 truncate">
                    {newLocationData.sector || 'Pendiente de ubicación'}
                  </span>
                  {newLocationData.isInactiveZone && (
                    <span className="px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wider bg-amber-100 text-amber-800 rounded border border-amber-300">
                      Inactiva
                    </span>
                  )}
                </div>
              </div>
              <div className="text-right border-l border-gray-200 pl-4 shrink-0">
                <span className="text-[10px] text-gray-500 uppercase font-black tracking-widest mb-1">Costo Envío</span>
                <div className="text-lg font-black text-blue-600">${newLocationData.tarifa}</div>
              </div>
            </div>

            {/* Foto de referencia */}
            <div>
              <label className="block text-xs font-bold text-gray-700 mb-1">
                Foto de referencia (opcional)
              </label>
              <input
                type="file"
                accept="image/*"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) {
                    setLocationImageFile(file)
                    const reader = new FileReader()
                    reader.onloadend = () => {
                      setLocationImagePreview(reader.result as string)
                    }
                    reader.readAsDataURL(file)
                  }
                }}
                className="w-full text-xs px-3 py-2 border border-gray-300 rounded-lg"
              />
              {locationImagePreview && (
                <div className="mt-2 relative w-full h-36 bg-gray-100 rounded-lg overflow-hidden">
                  <img src={locationImagePreview} alt="Vista previa" className="w-full h-full object-cover" />
                  <button
                    onClick={() => {
                      setLocationImageFile(null)
                      setLocationImagePreview('')
                    }}
                    className="absolute top-2 right-2 bg-red-500 text-white w-7 h-7 rounded-full flex items-center justify-center hover:bg-red-600 cursor-pointer"
                    type="button"
                  >
                    <i className="bi bi-x text-base"></i>
                  </button>
                </div>
              )}
            </div>

            {formError && (
              <p className="text-xs font-semibold text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                {formError}
              </p>
            )}

            {/* Botones del formulario */}
            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={resetForm}
                disabled={savingLocation}
                className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-xs py-2.5 px-4 rounded-full transition-colors cursor-pointer"
              >
                Volver
              </button>
              <button
                type="button"
                onClick={() => void handleSubmitLocation()}
                disabled={savingLocation}
                className="flex-1 bg-[#C11640] hover:bg-[#A31135] disabled:opacity-50 text-white font-bold text-xs py-2.5 px-4 rounded-full transition-colors cursor-pointer"
              >
                {savingLocation
                  ? 'Guardando...'
                  : editingLocationId
                    ? 'Actualizar ubicación'
                    : 'Guardar ubicación'}
              </button>
            </div>
          </div>
        ) : (
          <ClientLocationsList
            {...listProps}
            onEditLocation={
              listProps.onEditLocation || (canManageLocations ? handleEditLocationClick : undefined)
            }
            onDeleteLocation={
              listProps.onDeleteLocation || (canManageLocations ? (id) => void handleDeleteLocationClick(id) : undefined)
            }
            onAddNewLocation={
              listProps.onAddNewLocation ||
              (canManageLocations
                ? () => {
                    setEditingLocationId(null)
                    setShowNewLocationForm(true)
                  }
                : undefined)
            }
          />
        )}
      </div>
    </div>
  )
}

'use client'

import { useState, useEffect, useCallback, useMemo } from 'react'
import { GoogleMap, useJsApiLoader, Polygon, Marker } from '@react-google-maps/api'
import { getCoverageZones, createCoverageZone, updateCoverageZone, deleteCoverageZone, getAllDeliveries, getCoverageGroups, createCoverageGroup, updateCoverageGroup, deleteCoverageGroup } from '@/lib/database'
import { CoverageZone, Delivery, CoverageGroup } from '@/types'
import { isDeliveryAvailable, isDeliveryOnRequest, evaluateZoneDeliveryStatus } from '@/lib/store-utils'

// Define libraries as a constant outside the component to prevent reloading
const GOOGLE_MAPS_LIBRARIES: ("drawing" | "geometry" | "places" | "visualization")[] = ["drawing", "geometry"]

const defaultCenter = {
  lat: -1.862870,
  lng: -79.977040
}

export default function CoverageZonesPage() {
  const [zones, setZones] = useState<CoverageZone[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedZone, setSelectedZone] = useState<CoverageZone | null>(null)
  const [formData, setFormData] = useState({
    name: '',
    deliveryFee: 0,
    isActive: true,
    assignedDeliveryId: '', // Legacy - mantener para compatibilidad
    assignedDeliveryIds: [] as string[], // Nuevo: múltiples deliveries
    groupId: '', // Nuevo: grupo de cobertura
    feeMode: 'flat' as 'flat' | 'distance',
    baseFee: 1.50,
    baseDistance: 2,
    extraKmFee: 0.25
  })
  const [coverageGroups, setCoverageGroups] = useState<CoverageGroup[]>([])
  const [deliveries, setDeliveries] = useState<Delivery[]>([])
  const [currentPolygon, setCurrentPolygon] = useState<{ lat: number; lng: number }[]>([])
  const [markers, setMarkers] = useState<{ lat: number; lng: number }[]>([])
  const [isDrawingMode, setIsDrawingMode] = useState(false)
  const [notification, setNotification] = useState<{ show: boolean; message: string; type: 'success' | 'error' }>({
    show: false,
    message: '',
    type: 'success'
  })

  // New states for the restructured layout
  const [activeView, setActiveView] = useState<'zones' | 'groups'>('zones')
  const [searchQuery, setSearchQuery] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [modalOpen, setModalOpen] = useState(false)

  // Group modal state
  const [groupModalOpen, setGroupModalOpen] = useState(false)
  const [editingGroup, setEditingGroup] = useState<CoverageGroup | null>(null)
  const [groupFormData, setGroupFormData] = useState({
    name: '',
    description: '',
    isActive: true
  })
  const [isGroupModalSaving, setIsGroupModalSaving] = useState(false)

  // Inline group creation state
  const [isCreatingGroup, setIsCreatingGroup] = useState(false)
  const [newGroupName, setNewGroupName] = useState('')
  const [isGroupSaving, setIsGroupSaving] = useState(false)

  const { isLoaded, loadError } = useJsApiLoader({
    id: 'google-map-script',
    googleMapsApiKey: process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || 'AIzaSyAgOiLYPpzxlUHkX3lCmp5KK4UF7wx7zMs',
    libraries: GOOGLE_MAPS_LIBRARIES
  })

  const [map, setMap] = useState<google.maps.Map | null>(null)
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})

  const toggleGroup = (groupId: string) => {
    setCollapsedGroups(prev => ({
      ...prev,
      [groupId]: !prev[groupId]
    }))
  }

  const groupedZones = useMemo(() => {
    const groups: Record<string, { id: string; name: string; isActive?: boolean; groupObj?: CoverageGroup; zones: CoverageZone[] }> = {}

    // Inicializar con grupos existentes
    coverageGroups.forEach(g => {
      groups[g.id] = { id: g.id, name: g.name, isActive: g.isActive, groupObj: g, zones: [] }
    })

    // Grupo para zonas sin grupo
    const unassignedId = 'unassigned'
    groups[unassignedId] = { id: unassignedId, name: 'Zonas Globales', isActive: true, zones: [] }

    const query = searchQuery.trim().toLowerCase()

    // Asignar zonas
    zones.forEach(z => {
      const gid = z.groupId && groups[z.groupId] ? z.groupId : unassignedId
      const targetGroup = groups[gid]
      if (query) {
        const matchesZone = z.name.toLowerCase().includes(query)
        const matchesGroup = targetGroup.name.toLowerCase().includes(query)
        if (!matchesZone && !matchesGroup) return
      }
      targetGroup.zones.push(z)
    })

    // Filtrar grupos vacíos (excepto si son el de "unassigned" y tienen zonas)
    return Object.values(groups).filter(g => g.zones.length > 0)
  }, [zones, coverageGroups, searchQuery])

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search)
      if (params.get('view') === 'groups') {
        setActiveView('groups')
      }
    }
    loadZones()
    loadDeliveries()
    loadGroups()
  }, [])

  const loadGroups = async () => {
    try {
      const groups = await getCoverageGroups()
      setCoverageGroups(groups)
    } catch (error) {
      console.error('Error loading groups:', error)
    }
  }

  const loadZones = async () => {
    try {
      setLoading(true)
      const zonesData = await getCoverageZones()
      setZones(zonesData)
    } catch (error) {
      console.error('Error loading zones:', error)
      showNotification('Error al cargar las zonas', 'error')
    } finally {
      setLoading(false)
    }
  }

  const loadDeliveries = async () => {
    try {
      const deliveriesData = await getAllDeliveries()
      setDeliveries(deliveriesData.filter(d => d.estado === 'activo'))
    } catch (error) {
      console.error('Error loading deliveries:', error)
    }
  }

  const showNotification = (message: string, type: 'success' | 'error' = 'success') => {
    setNotification({ show: true, message, type })
    setTimeout(() => {
      setNotification({ show: false, message: '', type: 'success' })
    }, 3000)
  }

  // Función para manejar clics en el mapa
  const handleMapClick = useCallback((event: google.maps.MapMouseEvent) => {
    if (!isDrawingMode || !event.latLng) return

    const lat = event.latLng.lat()
    const lng = event.latLng.lng()
    const newPoint = { lat, lng }

    setMarkers(prev => [...prev, newPoint])
    setCurrentPolygon(prev => [...prev, newPoint])
  }, [isDrawingMode])

  // Función para iniciar modo dibujo
  const startDrawing = () => {
    setIsDrawingMode(true)
    setMarkers([])
    setCurrentPolygon([])
  }

  // Función para terminar el dibujo
  const finishDrawing = () => {
    setIsDrawingMode(false)
    if (markers.length >= 3) {
      // Cerrar el polígono conectando el último punto con el primero
      setCurrentPolygon([...markers])
    } else {
      showNotification('Necesitas al menos 3 puntos para crear un polígono', 'error')
      setMarkers([])
      setCurrentPolygon([])
    }
  }

  // Función para limpiar el dibujo
  const clearDrawing = () => {
    setIsDrawingMode(false)
    setMarkers([])
    setCurrentPolygon([])
  }

  const handleSaveZone = async () => {
    if (!formData.name.trim()) {
      showNotification('El nombre de la zona es requerido', 'error')
      return
    }

    if (currentPolygon.length < 3) {
      showNotification('Se requieren al menos 3 puntos para formar un polígono válido', 'error')
      return
    }

    try {
      // Determinar estrategia basada en cantidad de deliveries
      const strategy = formData.assignedDeliveryIds.length > 1 ? 'round-robin' : 'single';

      if (selectedZone) {
        // Actualizar zona existente
        await updateCoverageZone(selectedZone.id, {
          name: formData.name,
          deliveryFee: formData.deliveryFee,
          isActive: formData.isActive,
          assignedDeliveryId: formData.assignedDeliveryIds[0] || undefined, // Legacy
          assignedDeliveryIds: formData.assignedDeliveryIds,
          deliveryAssignmentStrategy: strategy,
          lastAssignedIndex: 0, // Resetear al actualizar
          polygon: currentPolygon,
          groupId: formData.groupId,
          feeMode: formData.feeMode,
          distanceSettings: formData.feeMode === 'distance' ? {
            baseFee: formData.baseFee,
            baseDistance: formData.baseDistance,
            extraKmFee: formData.extraKmFee
          } : undefined
        })
        showNotification('Zona actualizada correctamente', 'success')
      } else {
        // Crear nueva zona
        await createCoverageZone({
          name: formData.name,
          deliveryFee: formData.deliveryFee,
          isActive: formData.isActive,
          assignedDeliveryId: formData.assignedDeliveryIds[0] || undefined, // Legacy
          assignedDeliveryIds: formData.assignedDeliveryIds,
          deliveryAssignmentStrategy: strategy,
          lastAssignedIndex: 0,
          polygon: currentPolygon,
          groupId: formData.groupId,
          feeMode: formData.feeMode,
          distanceSettings: formData.feeMode === 'distance' ? {
            baseFee: formData.baseFee,
            baseDistance: formData.baseDistance,
            extraKmFee: formData.extraKmFee
          } : undefined
        })
        showNotification('Zona creada correctamente', 'success')
      }

      loadZones()
      resetForm()
      setModalOpen(false)
    } catch (error) {
      console.error('Error saving zone:', error)
      showNotification('Error al guardar la zona', 'error')
    }
  }

  const handleCreateGroup = async () => {
    if (!newGroupName.trim()) return
    setIsGroupSaving(true)
    try {
      const groupId = await createCoverageGroup({
        name: newGroupName.trim(),
        isActive: true
      })
      await loadGroups()
      setFormData(prev => ({ ...prev, groupId }))
      setNewGroupName('')
      setIsCreatingGroup(false)
      showNotification('Grupo creado y seleccionado', 'success')
    } catch (error) {
      console.error('Error creating group:', error)
      showNotification('Error al crear el grupo', 'error')
    } finally {
      setIsGroupSaving(false)
    }
  }

  const openGroupModal = (group: CoverageGroup | null = null) => {
    if (group) {
      setEditingGroup(group)
      setGroupFormData({
        name: group.name,
        description: group.description || '',
        isActive: group.isActive
      })
    } else {
      setEditingGroup(null)
      setGroupFormData({
        name: '',
        description: '',
        isActive: true
      })
    }
    setGroupModalOpen(true)
  }

  const handleSaveGroupModal = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!groupFormData.name.trim()) {
      showNotification('El nombre del grupo es requerido', 'error')
      return
    }
    setIsGroupModalSaving(true)
    try {
      const payload = {
        name: groupFormData.name.trim(),
        description: groupFormData.description.trim(),
        isActive: groupFormData.isActive
      }
      if (editingGroup) {
        await updateCoverageGroup(editingGroup.id, payload)
        showNotification('Grupo actualizado correctamente', 'success')
      } else {
        await createCoverageGroup(payload)
        showNotification('Grupo creado correctamente', 'success')
      }
      await loadGroups()
      setGroupModalOpen(false)
      setEditingGroup(null)
    } catch (error) {
      console.error('Error saving group:', error)
      showNotification('Error al guardar el grupo', 'error')
    } finally {
      setIsGroupModalSaving(false)
    }
  }

  const handleDeleteGroup = async (group: CoverageGroup) => {
    const zoneCount = zones.filter(z => z.groupId === group.id).length
    const message = zoneCount > 0
      ? `¿Estás seguro de eliminar el grupo "${group.name}"? Tiene ${zoneCount} zona${zoneCount !== 1 ? 's' : ''} asignada${zoneCount !== 1 ? 's' : ''}, que pasarán a mostrarse en "Zonas Globales".`
      : `¿Estás seguro de que deseas eliminar el grupo "${group.name}"?`
    if (!window.confirm(message)) return

    try {
      await deleteCoverageGroup(group.id)
      await loadGroups()
      showNotification('Grupo eliminado correctamente', 'success')
    } catch (error) {
      console.error('Error deleting group:', error)
      showNotification('Error al eliminar el grupo', 'error')
    }
  }

  const handleDeleteZone = async (zoneId: string) => {
    if (!confirm('¿Estás seguro de que quieres eliminar esta zona?')) {
      return
    }

    try {
      await deleteCoverageZone(zoneId)
      showNotification('Zona eliminada correctamente', 'success')
      loadZones()
      if (selectedZone?.id === zoneId) {
        resetForm()
        setModalOpen(false)
      }
    } catch (error) {
      console.error('Error deleting zone:', error)
      showNotification('Error al eliminar la zona', 'error')
    }
  }

  const resetForm = () => {
    setSelectedZone(null)
    setFormData({
      name: '',
      deliveryFee: 0,
      isActive: true,
      assignedDeliveryId: '',
      assignedDeliveryIds: [],
      groupId: '',
      feeMode: 'flat',
      baseFee: 1.50,
      baseDistance: 2,
      extraKmFee: 0.25
    })
    setCurrentPolygon([])
    setMarkers([])
    setIsDrawingMode(false)
    setIsCreatingGroup(false)
    setNewGroupName('')
  }

  const startCreating = () => {
    resetForm()
    setModalOpen(true)
  }

  const editZone = (zone: CoverageZone) => {
    setSelectedZone(zone)
    setFormData({
      name: zone.name,
      deliveryFee: zone.deliveryFee,
      isActive: zone.isActive,
      assignedDeliveryId: zone.assignedDeliveryId || '',
      assignedDeliveryIds: zone.assignedDeliveryIds || (zone.assignedDeliveryId ? [zone.assignedDeliveryId] : []),
      groupId: zone.groupId || '',
      feeMode: zone.feeMode || 'flat',
      baseFee: zone.distanceSettings?.baseFee ?? 1.50,
      baseDistance: zone.distanceSettings?.baseDistance ?? 2,
      extraKmFee: zone.distanceSettings?.extraKmFee ?? 0.25
    })
    setCurrentPolygon(zone.polygon)
    setMarkers(zone.polygon)
    setIsDrawingMode(false)
    setModalOpen(true)

    // Center map on zone
    if (map && zone.polygon.length > 0) {
      const bounds = new google.maps.LatLngBounds()
      zone.polygon.forEach(point => bounds.extend(point))
      map.fitBounds(bounds, 100)
    }
  }

  const removePoint = (index: number) => {
    const newPoints = [...markers]
    newPoints.splice(index, 1)
    setMarkers(newPoints)
    setCurrentPolygon(newPoints)
  }

  const handleMarkerDrag = useCallback((index: number, latLng: google.maps.LatLng) => {
    const lat = latLng.lat()
    const lng = latLng.lng()
    const newPoint = { lat, lng }

    setMarkers(prev => {
      const next = [...prev]
      next[index] = newPoint
      return next
    })
    setCurrentPolygon(prev => {
      const next = [...prev]
      next[index] = newPoint
      return next
    })
  }, [])

  const handlePolygonClick = useCallback((event: google.maps.MapMouseEvent) => {
    if (!modalOpen || isDrawingMode || !event.latLng || currentPolygon.length < 2) return

    const clickLatLng = event.latLng
    let bestIndex = -1
    let minExcess = Infinity

    // Encontrar el borde más cercano al clic
    for (let i = 0; i < currentPolygon.length; i++) {
      const p1 = currentPolygon[i]
      const p2 = currentPolygon[(i + 1) % currentPolygon.length]

      const pos1 = new google.maps.LatLng(p1.lat, p1.lng)
      const pos2 = new google.maps.LatLng(p2.lat, p2.lng)

      // Calcular la distancia total p1 -> clic -> p2
      const d12 = google.maps.geometry.spherical.computeDistanceBetween(pos1, pos2)
      const d1c = google.maps.geometry.spherical.computeDistanceBetween(pos1, clickLatLng)
      const dc2 = google.maps.geometry.spherical.computeDistanceBetween(clickLatLng, pos2)

      // El "exceso" nos dice qué tan cerca del segmento está el clic
      const excess = (d1c + dc2) - d12
      if (excess < minExcess) {
        minExcess = excess
        bestIndex = i + 1
      }
    }

    // Si el clic está razonablemente cerca de una línea (ej. menos de 50 metros de "exceso")
    // O si simplemente hacemos clic en el polígono, insertamos el punto
    if (bestIndex !== -1) {
      const newPoint = { lat: clickLatLng.lat(), lng: clickLatLng.lng() }
      const newPath = [...currentPolygon]
      newPath.splice(bestIndex, 0, newPoint)
      setMarkers(newPath)
      setCurrentPolygon(newPath)
    }
  }, [modalOpen, isDrawingMode, currentPolygon])

  const onLoad = useCallback((map: google.maps.Map) => {
    setMap(map)
  }, [])

  const onUnmount = useCallback(() => {
    setMap(null)
  }, [])

  const closeModal = () => {
    setModalOpen(false)
    resetForm()
  }

  if (loading) {
    return (
      <div className="h-full min-h-0 w-full bg-gray-900 flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-16 w-16 border-b-2 border-red-500 mx-auto"></div>
          <p className="mt-4 text-gray-300">Cargando zonas de cobertura...</p>
        </div>
      </div>
    )
  }

  return (
    <div className="h-full min-h-0 w-full flex flex-col bg-gray-900 overflow-hidden">
      {/* Header */}
      <header className="min-h-16 py-2 bg-gray-800 border-b border-gray-700 flex flex-wrap items-center justify-between gap-3 px-4 shrink-0 z-20">
        <div className="flex items-center gap-3">
          {activeView === 'zones' && (
            <button
              onClick={() => setSidebarOpen(!sidebarOpen)}
              className="p-2 hover:bg-gray-700 rounded-lg transition-colors text-gray-300"
              title={sidebarOpen ? 'Ocultar panel' : 'Mostrar panel'}
            >
              <i className={`bi ${sidebarOpen ? 'bi-layout-sidebar-inset' : 'bi-layout-sidebar'} text-xl`}></i>
            </button>
          )}
          <div>
            <h1 className="text-lg font-semibold text-white">Zonas de Cobertura</h1>
            <p className="text-xs text-gray-400">
              {zones.length} zona{zones.length !== 1 ? 's' : ''} · {coverageGroups.length} grupo{coverageGroups.length !== 1 ? 's' : ''}
            </p>
          </div>
        </div>

        {/* View switcher */}
        <div className="flex items-center gap-1 p-1 bg-gray-900/70 border border-gray-700 rounded-lg">
          <button
            type="button"
            onClick={() => setActiveView('zones')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors ${
              activeView === 'zones'
                ? 'bg-red-500 text-white shadow-sm'
                : 'text-gray-400 hover:text-white hover:bg-gray-800'
            }`}
          >
            <i className="bi bi-geo-alt-fill"></i>
            Mapa y Zonas
          </button>
          <button
            type="button"
            onClick={() => setActiveView('groups')}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors ${
              activeView === 'groups'
                ? 'bg-red-500 text-white shadow-sm'
                : 'text-gray-400 hover:text-white hover:bg-gray-800'
            }`}
          >
            <i className="bi bi-tags-fill"></i>
            Grupos
            <span className={`px-1.5 py-0.5 rounded-full text-[10px] leading-none ${
              activeView === 'groups' ? 'bg-white/20 text-white' : 'bg-gray-700 text-gray-300'
            }`}>
              {coverageGroups.length}
            </span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openGroupModal(null)}
            className="bg-gray-700 text-gray-100 border border-gray-600 px-3.5 py-2 rounded-lg hover:bg-gray-600 flex items-center gap-2 text-sm font-medium transition-colors"
          >
            <i className="bi bi-tags-fill"></i>
            Nuevo Grupo
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveView('zones')
              startCreating()
            }}
            className="bg-red-500 text-white px-4 py-2 rounded-lg hover:bg-red-600 flex items-center gap-2 text-sm font-medium transition-colors"
          >
            <i className="bi bi-plus-circle"></i>
            Nueva Zona
          </button>
        </div>
      </header>

      {/* Main content: Mapa y Zonas (kept mounted to preserve Google Maps instance) */}
      <div className={activeView === 'zones' ? 'flex flex-1 overflow-hidden relative' : 'hidden'}>
        {/* Sidebar */}
        <aside
          className={`${sidebarOpen ? 'w-80' : 'w-0'} bg-gray-800 border-r border-gray-700 transition-all duration-300 overflow-hidden shrink-0 z-10`}
        >
          <div className="w-80 h-full flex flex-col">
            {/* Sidebar header */}
            <div className="p-4 border-b border-gray-700">
              <div className="relative">
                <i className="bi bi-search absolute left-3 top-1/2 -translate-y-1/2 text-gray-500"></i>
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar zona o grupo..."
                  className="w-full pl-10 pr-8 py-2 bg-gray-700 border border-gray-600 rounded-lg text-sm text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-red-500"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white"
                    title="Limpiar búsqueda"
                  >
                    <i className="bi bi-x-lg text-xs"></i>
                  </button>
                )}
              </div>
            </div>

            {/* Zones list */}
            <div className="flex-1 overflow-y-auto scrollbar-hide">
              {zones.length === 0 ? (
                <div className="text-center py-12 px-4">
                  <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-gray-700 flex items-center justify-center">
                    <i className="bi bi-geo text-3xl text-gray-500"></i>
                  </div>
                  <p className="text-gray-400 font-medium">No hay zonas configuradas</p>
                  <p className="text-sm text-gray-500 mt-1">Crea tu primera zona para comenzar</p>
                  <button
                    onClick={startCreating}
                    className="mt-4 text-red-400 hover:text-red-300 text-sm font-medium"
                  >
                    + Crear zona
                  </button>
                </div>
              ) : groupedZones.length === 0 ? (
                <div className="text-center py-12 px-4">
                  <i className="bi bi-search text-2xl text-gray-500 mb-2 block"></i>
                  <p className="text-sm text-gray-400">Sin resultados para "{searchQuery}"</p>
                </div>
              ) : (
                <div className="p-2 space-y-4">
                  {groupedZones.map((group) => {
                    const isCollapsed = collapsedGroups[group.id] || false;

                    return (
                      <div key={group.id} className="space-y-1">
                        {/* Group Header */}
                        <div className="w-full flex items-center justify-between px-2 py-1.5 hover:bg-gray-700/30 rounded-lg transition-colors group/header">
                          <button
                            type="button"
                            onClick={() => toggleGroup(group.id)}
                            className="flex items-center gap-2 min-w-0 flex-1 text-left"
                          >
                            <i className={`bi bi-chevron-${isCollapsed ? 'right' : 'down'} text-[10px] text-gray-500 shrink-0`}></i>
                            <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest truncate">
                              {group.name}
                            </span>
                            <span className="text-[9px] bg-gray-700 text-gray-400 px-1.5 py-0.5 rounded-full shrink-0">
                              {group.zones.length}
                            </span>
                            {group.groupObj && !group.isActive && (
                              <span className="text-[9px] bg-gray-700/80 text-amber-400 border border-amber-500/30 px-1.5 py-0.5 rounded-full shrink-0 uppercase font-bold">
                                Inactivo
                              </span>
                            )}
                          </button>
                          {group.groupObj && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                openGroupModal(group.groupObj!)
                              }}
                              className="opacity-0 group-hover/header:opacity-100 p-1 text-gray-400 hover:text-white rounded transition-all shrink-0"
                              title={`Editar grupo ${group.name}`}
                            >
                              <i className="bi bi-pencil text-[11px]"></i>
                            </button>
                          )}
                        </div>

                        {/* Group Zones List */}
                        {!isCollapsed && (
                          <div className="space-y-1 animate-in slide-in-from-top-1 duration-200">
                            {group.zones.map((zone) => {
                              const zoneEval = evaluateZoneDeliveryStatus(zone, deliveries);
                              const isOnRequestZone = zone.isActive && zoneEval.status === 'on_request';
                              const noAvailable = zone.isActive && (zoneEval.status === 'none' || zoneEval.status === 'scheduled_off');

                              return (
                                <div
                                  key={zone.id}
                                  className={`group p-3 rounded-lg cursor-pointer transition-all ${selectedZone?.id === zone.id
                                    ? 'bg-red-500/20 border border-red-500/50'
                                    : 'hover:bg-gray-700/50 border border-transparent'
                                    } ${isOnRequestZone ? 'ring-1 ring-purple-500/40' : noAvailable ? 'ring-1 ring-amber-500/30' : ''}`}
                                  onClick={() => editZone(zone)}
                                >
                                  <div className="flex items-start justify-between">
                                    <div className="flex-1 min-w-0">
                                      <div className="flex items-center justify-between gap-2 mb-1">
                                        <div className="flex items-center gap-2 truncate">
                                          <div className={`w-3 h-3 rounded-full shrink-0 ${!zone.isActive ? 'bg-gray-500' : isOnRequestZone ? 'bg-purple-500' : noAvailable ? 'bg-amber-500' : 'bg-green-500'}`}></div>
                                          <h3 className="font-medium text-white truncate">{zone.name}</h3>
                                        </div>
                                        {isOnRequestZone ? (
                                          <span className="flex items-center gap-1 bg-purple-500/20 text-purple-300 text-[9px] font-bold uppercase px-1.5 py-0.5 rounded-full border border-purple-500/40 shrink-0" title="Requiere confirmar disponibilidad de delivery antes">
                                            <i className="bi bi-telephone-outbound-fill"></i>
                                            Por solicitud
                                          </span>
                                        ) : noAvailable && (
                                          <span className="flex items-center gap-1 bg-amber-500/20 text-amber-500 text-[9px] font-bold uppercase px-1.5 py-0.5 rounded-full border border-amber-500/30 shrink-0">
                                            <i className="bi bi-exclamation-triangle-fill"></i>
                                            {zoneEval.status === 'scheduled_off' ? 'Fuera de horario' : 'Sin Repartidores'}
                                          </span>
                                        )}
                                      </div>
                                      <div className="mt-1 flex items-center gap-3 text-sm text-gray-400">
                                        <span>${zone.deliveryFee.toFixed(2)}</span>
                                        <span>•</span>
                                        <span>{zone.polygon.length} puntos</span>
                                      </div>
                                      
                                      {/* Deliveries asignados */}
                                      {zone.assignedDeliveryIds && zone.assignedDeliveryIds.length > 0 ? (
                                        <div className="mt-2 space-y-1">
                                          {zone.assignedDeliveryIds.length > 1 && (
                                            <span className="inline-flex items-center text-xs px-2 py-0.5 bg-blue-500/20 text-blue-400 rounded-full border border-blue-500/50 mb-1">
                                              <i className="bi bi-arrow-repeat mr-1"></i>
                                              Round Robin
                                            </span>
                                          )}
                                          <div className="flex items-center gap-1 flex-wrap">
                                            {zone.assignedDeliveryIds.slice(0, 2).map((deliveryId) => {
                                              const delivery = deliveries.find(d => d.id === deliveryId);
                                              if (!delivery) return null;
                                              const available = isDeliveryAvailable(delivery);
                                              const onRequest = isDeliveryOnRequest(delivery);
                                              return (
                                                <div
                                                  key={deliveryId}
                                                  className={`flex items-center gap-1 bg-gray-700/50 rounded px-1.5 py-0.5 border ${available ? 'border-green-500/30' : onRequest ? 'border-purple-500/40' : 'border-red-500/30'
                                                    }`}
                                                  title={available ? 'Disponible' : onRequest ? 'Por solicitud (Confirmar antes)' : 'No disponible'}
                                                >
                                                  {delivery.fotoUrl ? (
                                                    <img
                                                      src={delivery.fotoUrl}
                                                      alt=""
                                                      className={`w-4 h-4 rounded-full object-cover ${!available && !onRequest ? 'grayscale opacity-60' : ''}`}
                                                    />
                                                  ) : (
                                                    <div className="w-4 h-4 rounded-full bg-gray-600 flex items-center justify-center">
                                                      <i className={`bi bi-person text-xs ${available ? 'text-green-400' : onRequest ? 'text-purple-300' : 'text-gray-400'}`}></i>
                                                    </div>
                                                  )}
                                                  <span className={`text-[10px] truncate max-w-[60px] ${available ? 'text-gray-200' : onRequest ? 'text-purple-200' : 'text-gray-500'}`}>
                                                    {delivery.nombres.split(' ')[0]}
                                                  </span>
                                                </div>
                                              );
                                            })}
                                            {zone.assignedDeliveryIds.length > 2 && (
                                              <span className="text-xs text-gray-500">
                                                +{zone.assignedDeliveryIds.length - 2}
                                              </span>
                                            )}
                                          </div>
                                        </div>
                                      ) : zone.assignedDeliveryId ? (
                                        <div className="mt-2 flex items-center gap-2">
                                          {deliveries.find(d => d.id === zone.assignedDeliveryId)?.fotoUrl ? (
                                            <img
                                              src={deliveries.find(d => d.id === zone.assignedDeliveryId)?.fotoUrl}
                                              alt=""
                                              className="w-5 h-5 rounded-full object-cover"
                                            />
                                          ) : (
                                            <div className="w-5 h-5 rounded-full bg-gray-600 flex items-center justify-center">
                                              <i className="bi bi-person text-gray-400 text-xs"></i>
                                            </div>
                                          )}
                                          <span className="text-xs text-gray-400 truncate">
                                            {deliveries.find(d => d.id === zone.assignedDeliveryId)?.nombres || 'Delivery'}
                                          </span>
                                        </div>
                                      ) : (
                                        <div className="mt-2 flex items-center gap-1 text-xs text-gray-500">
                                          <i className="bi bi-person-dash"></i>
                                          <span>Sin delivery</span>
                                        </div>
                                      )}
                                    </div>
                                    <button
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        handleDeleteZone(zone.id)
                                      }}
                                      className="opacity-0 group-hover:opacity-100 p-1 text-gray-400 hover:text-red-400 transition-all"
                                      title="Eliminar zona"
                                    >
                                      <i className="bi bi-trash"></i>
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </aside>

        {/* Map container */}
        <div className="flex-1 relative">
          {isLoaded ? (
            <GoogleMap
              mapContainerStyle={{ width: '100%', height: '100%' }}
              center={defaultCenter}
              zoom={12}
              onLoad={onLoad}
              onUnmount={onUnmount}
              onClick={handleMapClick}
              options={{
                streetViewControl: false,
                mapTypeControl: true,
                fullscreenControl: true,
                zoomControl: true,
                styles: [
                  { elementType: 'geometry', stylers: [{ color: '#242f3e' }] },
                  { elementType: 'labels.text.stroke', stylers: [{ color: '#242f3e' }] },
                  { elementType: 'labels.text.fill', stylers: [{ color: '#746855' }] },
                  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#38414e' }] },
                  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#212a37' }] },
                  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#746855' }] },
                  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#17263c' }] },
                ]
              }}
            >
              {/* Mostrar todas las zonas existentes */}
              {zones.map((zone) => {
                const zoneEval = evaluateZoneDeliveryStatus(zone, deliveries);
                const isOnRequestZone = zone.isActive && zoneEval.status === 'on_request';
                const noAvailable = zone.isActive && (zoneEval.status === 'none' || zoneEval.status === 'scheduled_off');
                const zoneColor =
                  selectedZone?.id === zone.id
                    ? '#ef4444'
                    : isOnRequestZone
                      ? '#8b5cf6'
                      : noAvailable
                        ? '#f59e0b'
                        : '#3b82f6';

                return (
                  <Polygon
                    key={zone.id}
                    paths={zone.polygon}
                    options={{
                      fillColor: zoneColor,
                      fillOpacity: selectedZone?.id === zone.id ? 0.4 : (isOnRequestZone || noAvailable ? 0.35 : 0.2),
                      strokeColor: zoneColor,
                      strokeOpacity: 1,
                      strokeWeight: selectedZone?.id === zone.id ? 3 : 2
                    }}
                  />
                );
              })}

              {/* Mostrar marcadores del polígono en edición */}
              {modalOpen && markers.map((marker, index) => (
                <Marker
                  key={`point-${index}`}
                  position={marker}
                  draggable={true}
                  onDrag={(e) => e.latLng && handleMarkerDrag(index, e.latLng)}
                  onDragEnd={(e) => e.latLng && handleMarkerDrag(index, e.latLng)}
                  icon={{
                    url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(`
                      <svg width="28" height="28" viewBox="0 0 28 28" xmlns="http://www.w3.org/2000/svg">
                        <circle cx="14" cy="14" r="12" fill="#ef4444" stroke="#ffffff" stroke-width="2"/>
                        <text x="14" y="18" text-anchor="middle" fill="white" font-family="Arial" font-size="11" font-weight="bold">${index + 1}</text>
                      </svg>
                    `),
                    scaledSize: new window.google.maps.Size(28, 28)
                  }}
                />
              ))}

              {/* Mostrar polígono actual en tiempo real */}
              {modalOpen && currentPolygon.length > 2 && (
                <Polygon
                  paths={currentPolygon}
                  onClick={handlePolygonClick}
                  options={{
                    fillColor: '#ef4444',
                    fillOpacity: 0.35,
                    strokeColor: '#ef4444',
                    strokeOpacity: 1,
                    strokeWeight: 3,
                    clickable: true
                  }}
                />
              )}

            </GoogleMap>
          ) : loadError ? (
            <div className="w-full h-full bg-gray-800 flex items-center justify-center">
              <div className="text-center max-w-md px-8">
                <i className="bi bi-exclamation-triangle text-5xl text-red-400 mb-4"></i>
                <h3 className="text-xl font-medium text-white mb-2">Error al cargar Google Maps</h3>
                <p className="text-gray-400 mb-4">No se pudo cargar la API de Google Maps.</p>
                <div className="bg-gray-700/50 rounded-lg p-4 text-left">
                  <p className="text-sm text-gray-300 mb-2 font-medium">Posibles soluciones:</p>
                  <ul className="text-xs text-gray-400 space-y-1">
                    <li>• Verifica que la API key esté configurada</li>
                    <li>• Asegúrate de tener permisos para Maps JavaScript API</li>
                    <li>• Verifica tu conexión a internet</li>
                  </ul>
                </div>
              </div>
            </div>
          ) : (
            <div className="w-full h-full bg-gray-800 flex items-center justify-center">
              <div className="text-center">
                <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-red-500 mx-auto mb-4"></div>
                <p className="text-gray-400">Cargando mapa...</p>
              </div>
            </div>
          )}

          {/* Drawing mode instructions overlay */}
          {isDrawingMode && (
            <div className="absolute top-4 left-4 bg-gray-800/95 backdrop-blur-sm p-4 rounded-xl shadow-2xl border border-gray-700 max-w-sm animate-in fade-in slide-in-from-top-2">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-full bg-blue-500/20 flex items-center justify-center shrink-0">
                  <i className="bi bi-pencil-fill text-blue-400"></i>
                </div>
                <div>
                  <p className="font-semibold text-white">Modo Dibujo Activo</p>
                  <p className="text-sm text-gray-400 mt-1">
                    Haz clic en el mapa para colocar puntos. Necesitas mínimo 3 puntos.
                  </p>
                  <div className="mt-3 flex items-center gap-2">
                    <span className="px-2 py-1 bg-gray-700 rounded text-xs text-gray-300">
                      {markers.length} punto{markers.length !== 1 ? 's' : ''}
                    </span>
                    {markers.length >= 3 && (
                      <span className="text-xs text-green-400">
                        <i className="bi bi-check-circle mr-1"></i>Listo para guardar
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Editing mode instructions overlay */}
          {modalOpen && !isDrawingMode && markers.length > 0 && (
            <div className="absolute top-4 left-4 bg-gray-800/95 backdrop-blur-sm p-4 rounded-xl shadow-2xl border border-gray-700 max-w-sm animate-in fade-in slide-in-from-top-2">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-full bg-green-500/20 flex items-center justify-center shrink-0">
                  <i className="bi bi-arrows-move text-green-400"></i>
                </div>
                <div>
                  <p className="font-semibold text-white">Modo Edición</p>
                  <ul className="text-sm text-gray-400 mt-1 space-y-1">
                    <li>• Arrastra los puntos para moverlos</li>
                    <li>• Clic en línea para añadir punto</li>
                  </ul>
                  <span className="inline-block mt-2 px-2 py-1 bg-gray-700 rounded text-xs text-gray-300">
                    {markers.length} puntos
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Empty state overlay */}
          {!modalOpen && zones.length === 0 && (
            <div className="absolute inset-0 flex items-center justify-center bg-gray-900/80 backdrop-blur-sm">
              <div className="text-center">
                <div className="w-20 h-20 mx-auto mb-4 rounded-full bg-gray-800 flex items-center justify-center">
                  <i className="bi bi-geo text-4xl text-gray-500"></i>
                </div>
                <h3 className="text-xl font-medium text-white mb-2">Sin zonas configuradas</h3>
                <p className="text-gray-400 mb-4">Crea tu primera zona de cobertura</p>
                <button
                  onClick={startCreating}
                  className="bg-red-500 text-white px-6 py-3 rounded-lg hover:bg-red-600 transition-colors"
                >
                  <i className="bi bi-plus-circle mr-2"></i>
                  Crear zona
                </button>
              </div>
            </div>
          )}
        </div>
      </div >

      {/* Main content: Grupos de Cobertura */}
      {activeView === 'groups' && (
        <div className="flex-1 overflow-y-auto bg-gray-900 p-6">
          <div className="max-w-6xl mx-auto">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
              <div>
                <h2 className="text-xl font-bold text-white tracking-tight">Grupos de Cobertura</h2>
                <p className="text-sm text-gray-400">Gestiona las ciudades o regiones principales que agrupan tus zonas.</p>
              </div>
              <button
                type="button"
                onClick={() => openGroupModal(null)}
                className="bg-red-500 hover:bg-red-600 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-2 self-start sm:self-auto"
              >
                <i className="bi bi-plus-lg"></i>
                Nuevo Grupo
              </button>
            </div>

            {coverageGroups.length === 0 ? (
              <div className="py-20 text-center bg-gray-800/50 rounded-2xl border border-dashed border-gray-700">
                <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-gray-800 flex items-center justify-center">
                  <i className="bi bi-tags-fill text-3xl text-gray-500"></i>
                </div>
                <p className="text-gray-300 font-semibold">No hay grupos creados aún</p>
                <p className="text-sm text-gray-500 mt-1 mb-5">Crea un grupo (ciudad o región) para organizar tus zonas de cobertura.</p>
                <button
                  type="button"
                  onClick={() => openGroupModal(null)}
                  className="bg-red-500 hover:bg-red-600 text-white px-5 py-2.5 rounded-lg text-sm font-medium transition-colors inline-flex items-center gap-2"
                >
                  <i className="bi bi-plus-lg"></i>
                  Crear primer grupo
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {coverageGroups.map((group) => {
                  const zoneCount = zones.filter(z => z.groupId === group.id).length
                  return (
                    <div
                      key={group.id}
                      className="bg-gray-800 border border-gray-700 rounded-xl p-5 hover:border-gray-600 transition-colors flex flex-col justify-between gap-4"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-3 mb-3">
                          <div className={`w-11 h-11 rounded-xl flex items-center justify-center text-lg shrink-0 ${
                            group.isActive ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30' : 'bg-gray-700 text-gray-400 border border-gray-600'
                          }`}>
                            <i className="bi bi-tags-fill"></i>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openGroupModal(group)}
                              className="w-9 h-9 rounded-lg bg-gray-700/70 text-gray-300 hover:bg-blue-500/20 hover:text-blue-300 transition-colors flex items-center justify-center"
                              title="Editar grupo"
                            >
                              <i className="bi bi-pencil text-sm"></i>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteGroup(group)}
                              className="w-9 h-9 rounded-lg bg-gray-700/70 text-gray-300 hover:bg-red-500/20 hover:text-red-300 transition-colors flex items-center justify-center"
                              title="Eliminar grupo"
                            >
                              <i className="bi bi-trash text-sm"></i>
                            </button>
                          </div>
                        </div>

                        <h3 className="text-lg font-bold text-white tracking-tight">{group.name}</h3>
                        <p className="text-sm text-gray-400 mt-1 line-clamp-2 min-h-[2.5rem]">
                          {group.description || 'Sin descripción'}
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-3 border-t border-gray-700/80">
                        <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                          group.isActive
                            ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            : 'bg-gray-700 text-gray-400 border border-gray-600'
                        }`}>
                          {group.isActive ? 'Activo' : 'Inactivo'}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery(group.name)
                            setActiveView('zones')
                          }}
                          className="text-xs font-medium text-gray-300 hover:text-white flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-gray-700/50 hover:bg-gray-700 transition-colors"
                          title="Ver zonas de este grupo en el mapa"
                        >
                          <i className="bi bi-geo-alt-fill text-red-400"></i>
                          {zoneCount} zona{zoneCount !== 1 ? 's' : ''}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal for creating/editing coverage groups */}
      {groupModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveGroupModal}
            className="bg-gray-800 border border-gray-700 rounded-2xl w-full max-w-md shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200"
          >
            <div className="p-5 border-b border-gray-700 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-white">
                {editingGroup ? 'Editar Grupo' : 'Nuevo Grupo'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setGroupModalOpen(false)
                  setEditingGroup(null)
                }}
                className="p-1.5 hover:bg-gray-700 rounded-lg transition-colors text-gray-400 hover:text-white"
              >
                <i className="bi bi-x-lg"></i>
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1.5">
                  Nombre del Grupo (Ciudad) *
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={groupFormData.name}
                  onChange={(e) => setGroupFormData({ ...groupFormData, name: e.target.value })}
                  placeholder="Ej: Quito, Samborondón..."
                  className="w-full px-3.5 py-2.5 bg-gray-700 border border-gray-600 rounded-lg text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-red-500"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1.5">
                  Descripción
                </label>
                <textarea
                  value={groupFormData.description}
                  onChange={(e) => setGroupFormData({ ...groupFormData, description: e.target.value })}
                  placeholder="Opcional..."
                  rows={3}
                  className="w-full px-3.5 py-2.5 bg-gray-700 border border-gray-600 rounded-lg text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-red-500 resize-none"
                />
              </div>

              <div className="flex items-center justify-between pt-2">
                <span className="text-sm font-medium text-gray-300">Estatus activo</span>
                <button
                  type="button"
                  onClick={() => setGroupFormData({ ...groupFormData, isActive: !groupFormData.isActive })}
                  className={`relative w-12 h-6 rounded-full transition-colors ${
                    groupFormData.isActive ? 'bg-emerald-500' : 'bg-gray-600'
                  }`}
                >
                  <span
                    className={`absolute top-1 left-1 w-4 h-4 bg-white rounded-full transition-transform ${
                      groupFormData.isActive ? 'translate-x-6' : ''
                    }`}
                  ></span>
                </button>
              </div>
            </div>

            <div className="p-4 border-t border-gray-700 flex gap-3">
              <button
                type="button"
                onClick={() => {
                  setGroupModalOpen(false)
                  setEditingGroup(null)
                }}
                className="flex-1 px-4 py-2 text-gray-300 border border-gray-600 rounded-lg hover:bg-gray-700 transition-colors text-sm font-medium"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isGroupModalSaving || !groupFormData.name.trim()}
                className="flex-1 px-4 py-2 bg-red-500 text-white rounded-lg hover:bg-red-600 disabled:bg-gray-600 disabled:cursor-not-allowed transition-colors text-sm font-medium flex items-center justify-center gap-2"
              >
                {isGroupModalSaving && (
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                )}
                {editingGroup ? 'Guardar Cambios' : 'Crear Grupo'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal for creating/editing zones */}
      {
        modalOpen && (
          <div className="fixed inset-0 z-50 flex items-start justify-end p-4 pointer-events-none">
            {/* Modal panel - positioned on the right */}
            <div className="bg-gray-800 rounded-xl shadow-2xl border border-gray-700 w-96 max-h-[calc(100vh-2rem)] overflow-hidden flex flex-col pointer-events-auto animate-in slide-in-from-right-4 fade-in">
              {/* Modal header */}
              <div className="p-4 border-b border-gray-700 flex items-center justify-between shrink-0">
                <h3 className="text-lg font-semibold text-white">
                  {selectedZone ? 'Editar Zona' : 'Nueva Zona'}
                </h3>
                <button
                  onClick={closeModal}
                  className="p-1 hover:bg-gray-700 rounded-lg transition-colors text-gray-400 hover:text-white"
                >
                  <i className="bi bi-x-lg"></i>
                </button>
              </div>

              {/* Modal body */}
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {/* Zone name */}
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-2">
                    Nombre de la zona *
                  </label>
                  <input
                    type="text"
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-red-500"
                    placeholder="Ej: Centro Norte, Samborondón..."
                  />
                </div>

                {/* Coverage Group */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between ml-1">
                    <label className="block text-[10px] font-black text-gray-400 uppercase tracking-widest">
                      <i className="bi bi-tags-fill mr-2 text-red-500/50"></i>
                      Grupo de Cobertura (Ciudad)
                    </label>
                    <button
                      onClick={() => setIsCreatingGroup(!isCreatingGroup)}
                      className="text-[10px] font-black text-blue-500 hover:text-blue-400 uppercase tracking-widest flex items-center gap-1 transition-colors"
                    >
                      <i className={`bi bi-${isCreatingGroup ? 'dash-circle' : 'plus-circle'}`}></i>
                      {isCreatingGroup ? 'Cancelar' : 'Nuevo'}
                    </button>
                  </div>

                  {!isCreatingGroup ? (
                    <select
                      value={formData.groupId}
                      onChange={(e) => setFormData({ ...formData, groupId: e.target.value })}
                      className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-red-500 font-bold"
                    >
                      <option value="">Zona Global (Sin Grupo)</option>
                      {coverageGroups.map(group => (
                        <option key={group.id} value={group.id}>
                          {group.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="flex gap-2 animate-in slide-in-from-top-1 duration-200">
                      <input
                        type="text"
                        value={newGroupName}
                        onChange={(e) => setNewGroupName(e.target.value)}
                        placeholder="Nombre de la ciudad..."
                        className="flex-1 px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm font-bold"
                        autoFocus
                        onKeyPress={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleCreateGroup();
                          }
                        }}
                      />
                      <button
                        onClick={handleCreateGroup}
                        disabled={isGroupSaving || !newGroupName.trim()}
                        className="px-3 py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-gray-600 text-white rounded-lg transition-colors flex items-center justify-center min-w-[40px]"
                        title="Guardar Ciudad"
                      >
                        {isGroupSaving ? (
                          <div className="w-4 h-4 border-2 border-white/20 border-t-white rounded-full animate-spin"></div>
                        ) : (
                          <i className="bi bi-check-lg"></i>
                        )}
                      </button>
                    </div>
                  )}
                </div>

                {/* Delivery fee mode selection */}
                <div className="space-y-3 border-t border-gray-700 pt-4">
                  <label className="block text-sm font-medium text-gray-300">
                    Configuración de Tarifa
                  </label>
                  <div className="flex gap-2 p-1 bg-gray-900/50 rounded-lg border border-gray-700">
                    <button
                      type="button"
                      onClick={() => setFormData({ ...formData, feeMode: 'flat' })}
                      className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-md text-xs font-bold transition-all ${formData.feeMode === 'flat'
                        ? 'bg-red-500 text-white shadow-lg shadow-red-500/20'
                        : 'text-gray-400 hover:text-gray-300 hover:bg-gray-800'
                        }`}
                    >
                      <i className="bi bi-tag-fill"></i>
                      Tarifa Plana
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormData({ ...formData, feeMode: 'distance' })}
                      className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-md text-xs font-bold transition-all ${formData.feeMode === 'distance'
                        ? 'bg-blue-600 text-white shadow-lg shadow-blue-600/20'
                        : 'text-gray-400 hover:text-gray-300 hover:bg-gray-800'
                        }`}
                    >
                      <i className="bi bi-geo-fill"></i>
                      Por Distancia
                    </button>
                  </div>

                  {formData.feeMode === 'flat' ? (
                    <div className="animate-in fade-in slide-in-from-top-2 duration-200">
                      <label className="block text-[10px] font-black text-gray-500 uppercase tracking-widest mb-1 ml-1">
                        Costo de envío fijo ($)
                      </label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 font-bold">$</span>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={formData.deliveryFee}
                          onChange={(e) => setFormData({ ...formData, deliveryFee: parseFloat(e.target.value) || 0 })}
                          className="w-full pl-7 pr-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white font-bold focus:outline-none focus:ring-2 focus:ring-red-500"
                          placeholder="0.00"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3 animate-in fade-in slide-in-from-top-2 duration-200">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[10px] font-black text-gray-500 uppercase tracking-widest mb-1 ml-1">
                            Tarifa Base ($)
                          </label>
                          <div className="relative">
                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 font-bold">$</span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={formData.baseFee}
                              onChange={(e) => setFormData({ ...formData, baseFee: parseFloat(e.target.value) || 0 })}
                              className="w-full pl-7 pr-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white font-bold focus:outline-none focus:ring-2 focus:ring-blue-500"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block text-[10px] font-black text-gray-500 uppercase tracking-widest mb-1 ml-1">
                            Distancia Base (km)
                          </label>
                          <div className="relative">
                            <input
                              type="number"
                              step="0.5"
                              min="0"
                              value={formData.baseDistance}
                              onChange={(e) => setFormData({ ...formData, baseDistance: parseFloat(e.target.value) || 0 })}
                              className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white font-bold focus:outline-none focus:ring-2 focus:ring-blue-500 text-right pr-10"
                            />
                            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 font-bold text-[10px]">km</span>
                          </div>
                        </div>
                      </div>
                      <div>
                        <label className="block text-[10px] font-black text-gray-500 uppercase tracking-widest mb-1 ml-1">
                          Tarifa por km adicional ($)
                        </label>
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 font-bold">$</span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={formData.extraKmFee}
                            onChange={(e) => setFormData({ ...formData, extraKmFee: parseFloat(e.target.value) || 0 })}
                            className="w-full pl-7 pr-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white font-bold focus:outline-none focus:ring-2 focus:ring-blue-500"
                          />
                        </div>
                        <p className="text-[9px] text-gray-400 mt-1 ml-1 italic">
                          Se cobrará cada km adicional o fracción después de los {formData.baseDistance}km.
                        </p>
                      </div>
                    </div>
                  )}
                </div>

                {/* Active toggle */}
                <div className="flex items-center justify-between py-2">
                  <span className="text-sm font-medium text-gray-300">Zona activa</span>
                  <button
                    onClick={() => setFormData({ ...formData, isActive: !formData.isActive })}
                    className={`relative w-12 h-6 rounded-full transition-colors ${formData.isActive ? 'bg-green-500' : 'bg-gray-600'
                      }`}
                  >
                    <span
                      className={`absolute top-1 left-1 w-4 h-4 bg-white rounded-full transition-transform ${formData.isActive ? 'translate-x-6' : ''
                        }`}
                    ></span>
                  </button>
                </div>

                {/* Delivery assignment - Multiple selection */}
                <div className="border-t border-gray-700 pt-4">
                  <div className="flex items-center justify-between mb-3">
                    <label className="block text-sm font-medium text-gray-300">
                      <i className="bi bi-scooter mr-2"></i>
                      Deliveries asignados
                    </label>
                    {formData.assignedDeliveryIds.length > 1 && (
                      <span className="text-xs px-2 py-1 bg-blue-500/20 text-blue-400 rounded-full border border-blue-500/50">
                        <i className="bi bi-arrow-repeat mr-1"></i>
                        Round Robin
                      </span>
                    )}
                  </div>

                  {deliveries.length === 0 ? (
                    <div className="p-3 bg-gray-700/30 rounded-lg text-center text-sm text-gray-400">
                      No hay deliveries activos disponibles
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-48 overflow-y-auto">
                      {deliveries.map((delivery) => {
                        const isSelected = formData.assignedDeliveryIds.includes(delivery.id);
                        return (
                          <label
                            key={delivery.id}
                            className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer transition-all ${isSelected
                              ? 'bg-red-500/20 border border-red-500/50'
                              : 'bg-gray-700/30 border border-gray-600 hover:bg-gray-700/50'
                              }`}
                          >
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setFormData({
                                    ...formData,
                                    assignedDeliveryIds: [...formData.assignedDeliveryIds, delivery.id]
                                  });
                                } else {
                                  setFormData({
                                    ...formData,
                                    assignedDeliveryIds: formData.assignedDeliveryIds.filter(id => id !== delivery.id)
                                  });
                                }
                              }}
                              className="w-4 h-4 text-red-500 bg-gray-700 border-gray-600 rounded focus:ring-red-500 focus:ring-2"
                            />
                            {delivery.fotoUrl ? (
                              <img
                                src={delivery.fotoUrl}
                                alt={delivery.nombres}
                                className="w-8 h-8 rounded-full object-cover"
                              />
                            ) : (
                              <div className="w-8 h-8 rounded-full bg-gray-600 flex items-center justify-center">
                                <i className="bi bi-person text-gray-400"></i>
                              </div>
                            )}
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-white truncate">{delivery.nombres}</p>
                              <div className="flex items-center gap-2">
                                <p className="text-xs text-gray-400">{delivery.celular}</p>
                                <div className="flex items-center gap-1">
                                  <div className={`w-1.5 h-1.5 rounded-full ${isDeliveryAvailable(delivery) ? 'bg-green-500 animate-pulse' : isDeliveryOnRequest(delivery) ? 'bg-purple-500' : 'bg-red-500'}`}></div>
                                  <span className={`text-[10px] uppercase font-bold tracking-tighter ${isDeliveryOnRequest(delivery) ? 'text-purple-300' : 'text-gray-500'}`}>
                                    {isDeliveryAvailable(delivery) ? 'Disponible' : isDeliveryOnRequest(delivery) ? 'Por solicitud' : 'No disponible'}
                                  </span>
                                </div>
                              </div>
                            </div>
                            {isSelected && (
                              <i className="bi bi-check-circle-fill text-red-400"></i>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  )}

                  {formData.assignedDeliveryIds.length > 0 && (
                    <div className="mt-3 p-3 bg-gray-700/30 rounded-lg">
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-gray-400">
                          {formData.assignedDeliveryIds.length} delivery{formData.assignedDeliveryIds.length !== 1 ? 's' : ''} seleccionado{formData.assignedDeliveryIds.length !== 1 ? 's' : ''}
                        </span>
                        {formData.assignedDeliveryIds.length > 1 && (
                          <span className="text-blue-400 text-xs">
                            Rotación entre deliveries seleccionados
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Drawing controls */}
                <div className="border-t border-gray-700 pt-4">
                  <label className="block text-sm font-medium text-gray-300 mb-3">
                    Área de cobertura
                  </label>
                  <div className="flex gap-2">
                    {!isDrawingMode ? (
                      <button
                        onClick={startDrawing}
                        className="flex-1 bg-blue-500/20 text-blue-400 border border-blue-500/50 px-3 py-2 text-sm rounded-lg hover:bg-blue-500/30 transition-colors"
                      >
                        <i className="bi bi-pencil mr-2"></i>
                        {currentPolygon.length > 0 ? 'Redibujar' : 'Dibujar'}
                      </button>
                    ) : (
                      <>
                        <button
                          onClick={finishDrawing}
                          disabled={markers.length < 3}
                          className="flex-1 bg-green-500/20 text-green-400 border border-green-500/50 px-3 py-2 text-sm rounded-lg hover:bg-green-500/30 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <i className="bi bi-check-circle mr-1"></i>
                          Terminar
                        </button>
                        <button
                          onClick={clearDrawing}
                          className="bg-red-500/20 text-red-400 border border-red-500/50 px-3 py-2 text-sm rounded-lg hover:bg-red-500/30 transition-colors"
                        >
                          <i className="bi bi-x-circle"></i>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Points list */}
                {currentPolygon.length > 0 && (
                  <div className="bg-gray-700/50 rounded-lg p-3">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-sm font-medium text-gray-300">
                        <i className="bi bi-geo-alt mr-1"></i>
                        {currentPolygon.length} puntos
                      </span>
                      <span className="text-xs text-green-400">
                        <i className="bi bi-check-circle mr-1"></i>Polígono válido
                      </span>
                    </div>
                    <div className="max-h-32 overflow-y-auto space-y-1">
                      {currentPolygon.map((point, index) => (
                        <div
                          key={index}
                          className="flex items-center justify-between text-xs py-1 px-2 rounded bg-gray-700/50 group"
                        >
                          <span className="text-gray-400">
                            <span className="text-white font-medium">{index + 1}.</span>{' '}
                            {point.lat.toFixed(5)}, {point.lng.toFixed(5)}
                          </span>
                          <button
                            onClick={() => removePoint(index)}
                            className="opacity-0 group-hover:opacity-100 text-red-400 hover:text-red-300 transition-all"
                          >
                            <i className="bi bi-trash"></i>
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {currentPolygon.length === 0 && !isDrawingMode && (
                  <div className="bg-gray-700/30 rounded-lg p-4 text-center">
                    <i className="bi bi-geo text-2xl text-gray-500 mb-2"></i>
                    <p className="text-sm text-gray-400">
                      Usa el botón "Dibujar" para definir el área de cobertura en el mapa
                    </p>
                  </div>
                )}
              </div>

              {/* Modal footer */}
              <div className="p-4 border-t border-gray-700 flex gap-3 shrink-0">
                <button
                  onClick={closeModal}
                  className="flex-1 px-4 py-2 text-gray-300 border border-gray-600 rounded-lg hover:bg-gray-700 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleSaveZone}
                  disabled={!formData.name.trim() || currentPolygon.length < 3}
                  className="flex-1 px-4 py-2 bg-red-500 text-white rounded-lg hover:bg-red-600 disabled:bg-gray-600 disabled:cursor-not-allowed transition-colors"
                >
                  {selectedZone ? 'Actualizar' : 'Guardar'}
                </button>
              </div>
            </div>
          </div>
        )
      }

      {/* Notifications */}
      {
        notification.show && (
          <div className={`fixed bottom-4 right-4 z-50 p-4 rounded-lg shadow-lg ${notification.type === 'success' ? 'bg-green-500' : 'bg-red-500'
            } text-white animate-in slide-in-from-bottom-4 fade-in`}>
            <div className="flex items-center gap-2">
              <i className={`bi ${notification.type === 'success' ? 'bi-check-circle' : 'bi-exclamation-circle'}`}></i>
              {notification.message}
            </div>
          </div>
        )
      }
    </div >
  )
}

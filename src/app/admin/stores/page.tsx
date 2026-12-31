'use client'

import { useState, useEffect, useMemo, useTransition } from 'react'
import Link from 'next/link'
import { useSearchParams, useRouter } from 'next/navigation'
import {
  getAllBusinesses,
  getAllDeliveries,
  updateBusiness,
  createBusinessFromForm,
  getCoverageGroups,
  invalidateBusinessCache
} from '@/lib/database'
import {
  isStoreOpen,
  calculateManualStatusExpiry,
  isManualStoreStatusActive
} from '@/lib/store-utils'
import { normalizeEcuadorianPhone } from '@/lib/validation'
import { Business, Delivery } from '@/types'
import AdminStoresMap, { extractBusinessCoords, StoreCoordinates } from '@/components/AdminStoresMap'

export default function AdminBusinessesPage() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const [businesses, setBusinesses] = useState<Business[]>([])
  const [deliveries, setDeliveries] = useState<Delivery[]>([])
  const [coverageGroups, setCoverageGroups] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<'list' | 'map'>(() =>
    searchParams?.get('tab') === 'map' || searchParams?.get('view') === 'map' ? 'map' : 'list'
  )
  const [searchTerm, setSearchTerm] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'visible' | 'hidden' | 'open' | 'closed' | 'featured'>('all')
  const [deliveryFilter, setDeliveryFilter] = useState<'all' | 'fuddi' | 'self'>('all')
  const [groupFilter, setGroupFilter] = useState<string>('all')
  const [expandedGroups, setExpandedGroups] = useState<{ visible: boolean; hidden: boolean }>({
    visible: true,
    hidden: false
  })
  const [updatingBusinessId, setUpdatingBusinessId] = useState<string | null>(null)
  const [showNewStoreModal, setShowNewStoreModal] = useState(false)
  const [openPopover, setOpenPopover] = useState<{
    businessId: string
    top: number
    right: number
    openUpwards: boolean
  } | null>(null)
  const [, startTransition] = useTransition()

  // Estado del formulario de nuevo negocio
  const [newStoreData, setNewStoreData] = useState({
    name: '',
    username: '',
    phone: '',
    email: '',
    description: '',
    groupId: '',
    deliveryServiceType: 'fuddi' as 'fuddi' | 'self'
  })
  const [creatingStore, setCreatingStore] = useState(false)
  const [formError, setFormError] = useState('')

  // Toast feedback
  const [toast, setToast] = useState<{ show: boolean; message: string; type: 'success' | 'error' }>({
    show: false,
    message: '',
    type: 'success'
  })

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ show: true, message, type })
    setTimeout(() => {
      setToast(prev => ({ ...prev, show: false }))
    }, 3200)
  }

  // Carga ultra rápida: negocios, deliveries activos y grupos de cobertura
  const loadData = async (isInitial = false) => {
    if (isInitial) setLoading(true)
    else setRefreshing(true)
    setLoadError(null)

    try {
      if (!isInitial) {
        invalidateBusinessCache()
      }

      const [businessesData, groupsData, deliveriesData] = await Promise.all([
        getAllBusinesses(),
        getCoverageGroups(),
        getAllDeliveries()
      ])

      const validBusinesses = businessesData
        .filter(b => b && b.id && b.name)
        .map(b => ({
          ...b,
          isOpen: isStoreOpen(b)
        }))
        .sort((a, b) => a.name.localeCompare(b.name))

      const activeDeliveries = (deliveriesData || [])
        .filter(d => d.estado === 'activo')
        .sort((a, b) => (a.nombres || '').localeCompare(b.nombres || ''))

      setBusinesses(validBusinesses)
      setCoverageGroups(groupsData || [])
      setDeliveries(activeDeliveries)
    } catch (error: any) {
      console.error('Error al cargar negocios:', error)
      const msg = error?.message || 'No se pudo conectar con la base de datos'
      setLoadError(msg)
      showToast('Error al conectar con la base de datos', 'error')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }

  useEffect(() => {
    const tabParam = searchParams?.get('tab') || searchParams?.get('view')
    if (tabParam === 'map') {
      setViewMode('map')
    } else {
      setViewMode('list')
    }
  }, [searchParams])

  const handleSwitchViewMode = (mode: 'list' | 'map') => {
    setViewMode(mode)
    if (mode === 'map') {
      router.replace('/admin?tab=map', { scroll: false })
    } else {
      router.replace('/admin', { scroll: false })
    }
  }

  useEffect(() => {
    loadData(true)

    // Recalcular estado abierto/cerrado cada 60s en base al horario local sin volver a consultar la BD
    const interval = setInterval(() => {
      setBusinesses(prev => prev.map(b => ({
        ...b,
        isOpen: isStoreOpen(b)
      })))
    }, 60000)

    return () => clearInterval(interval)
  }, [])

  // Cerrar popover al hacer scroll, redimensionar o presionar Escape
  useEffect(() => {
    if (!openPopover) return
    const handleClose = () => setOpenPopover(null)
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenPopover(null)
    }
    window.addEventListener('scroll', handleClose, true)
    window.addEventListener('resize', handleClose)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('scroll', handleClose, true)
      window.removeEventListener('resize', handleClose)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [openPopover])

  // Auto-generación de slug amigable al escribir el nombre
  const handleNameChange = (name: string) => {
    const generatedSlug = name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')

    setNewStoreData(prev => ({
      ...prev,
      name,
      username: prev.username === '' || prev.username === generatedSlug.slice(0, -1) ? generatedSlug : prev.username
    }))
  }

  // Toggle rápido de Destacada (interno) con actualización optimista
  const handleToggleFeatured = async (business: Business) => {
    if (updatingBusinessId === business.id) return

    const nextFeatured = !business.isFeatured
    setUpdatingBusinessId(business.id)
    setOpenPopover(null)

    setBusinesses(prev => prev.map(b => (b.id === business.id ? { ...b, isFeatured: nextFeatured } : b)))

    try {
      await updateBusiness(business.id, {
        isFeatured: nextFeatured
      })
      showToast(
        nextFeatured
          ? `⭐ "${business.name}" marcada como destacada`
          : `"${business.name}" quitada de destacadas`,
        'success'
      )
    } catch (error) {
      console.error('Error al actualizar tienda destacada:', error)
      setBusinesses(prev => prev.map(b => (b.id === business.id ? { ...b, isFeatured: business.isFeatured } : b)))
      showToast(`No se pudo actualizar destacada para ${business.name}`, 'error')
    } finally {
      setUpdatingBusinessId(null)
    }
  }

  // Toggle rápido de Mostrar / Ocultar tienda con actualización optimista
  const handleToggleStoreVisibility = async (business: Business) => {
    if (updatingBusinessId === business.id) return

    const nextHidden = !business.isHidden
    setUpdatingBusinessId(business.id)
    setOpenPopover(null)

    setBusinesses(prev => prev.map(b => (b.id === business.id ? { ...b, isHidden: nextHidden } : b)))

    try {
      await updateBusiness(business.id, {
        isHidden: nextHidden
      })
      showToast(
        nextHidden
          ? `🙈 "${business.name}" oculta del catálogo`
          : `👁️ "${business.name}" visible en el catálogo`,
        'success'
      )
    } catch (error) {
      console.error('Error al actualizar visibilidad:', error)
      setBusinesses(prev => prev.map(b => (b.id === business.id ? { ...b, isHidden: business.isHidden } : b)))
      showToast(`No se pudo cambiar la visibilidad de ${business.name}`, 'error')
    } finally {
      setUpdatingBusinessId(null)
    }
  }

  // Toggle rápido de Apertura / Cierre manual con actualización optimista
  const handleToggleStoreStatus = async (business: Business) => {
    if (updatingBusinessId === business.id) return

    const currentlyOpen = business.isOpen
    const nextManualStatus: 'open' | 'closed' = currentlyOpen ? 'closed' : 'open'
    const nextManualExpiry = calculateManualStatusExpiry(business, nextManualStatus)

    // Actualización optimista inmediata en UI (0ms)
    setUpdatingBusinessId(business.id)
    setOpenPopover(null)
    setBusinesses(prev => prev.map(b => {
      if (b.id !== business.id) return b
      return {
        ...b,
        manualStoreStatus: nextManualStatus,
        manualStatusExpiry: nextManualExpiry || undefined,
        isOpen: nextManualStatus === 'open'
      }
    }))

    try {
      await updateBusiness(business.id, {
        manualStoreStatus: nextManualStatus,
        manualStatusExpiry: nextManualExpiry || undefined,
        ...(nextManualStatus === 'open' ? { manualCloseReason: null as any } : {})
      })
      showToast(
        nextManualStatus === 'open'
          ? `🟢 "${business.name}" abierta manualmente`
          : `⚪ "${business.name}" cerrada manualmente`,
        'success'
      )
    } catch (error) {
      console.error('Error al actualizar estado:', error)
      // Revertir optimismo en caso de fallo
      setBusinesses(prev => prev.map(b => {
        if (b.id !== business.id) return b
        return {
          ...b,
          manualStoreStatus: business.manualStoreStatus,
          isOpen: isStoreOpen(business)
        }
      }))
      showToast(`No se pudo cambiar el estado de ${business.name}`, 'error')
    } finally {
      setUpdatingBusinessId(null)
    }
  }

  // Restablecer al horario automático
  const handleResetToAutomaticSchedule = async (business: Business) => {
    if (updatingBusinessId === business.id) return

    setUpdatingBusinessId(business.id)
    setOpenPopover(null)
    try {
      await updateBusiness(business.id, {
        manualStoreStatus: null,
        manualStatusExpiry: null as any,
        manualCloseReason: null as any
      })

      setBusinesses(prev => prev.map(b => {
        if (b.id !== business.id) return b
        const updated = {
          ...b,
          manualStoreStatus: null,
          manualStatusExpiry: undefined,
          manualCloseReason: null
        }
        return {
          ...updated,
          isOpen: isStoreOpen(updated)
        }
      }))

      showToast(`"${business.name}" volvió al horario automático`, 'success')
    } catch (error) {
      console.error('Error al restablecer horario:', error)
      showToast('Error al restablecer horario automático', 'error')
    } finally {
      setUpdatingBusinessId(null)
    }
  }

  // Cambiar Zona / Grupo directamente desde la tabla
  const handleChangeBusinessGroup = async (business: Business, nextGroupId: string) => {
    if (updatingBusinessId === business.id) return
    const previousGroupId = business.groupId || 'external'
    if (previousGroupId === nextGroupId) return

    setUpdatingBusinessId(business.id)
    setBusinesses(prev => prev.map(b => (b.id === business.id ? { ...b, groupId: nextGroupId } : b)))

    try {
      await updateBusiness(business.id, {
        groupId: nextGroupId
      })
      const label = groupNameMap[nextGroupId] || 'Otras Ubicaciones'
      showToast(`📍 "${business.name}" asignada a ${label}`, 'success')
    } catch (error) {
      console.error('Error al actualizar zona:', error)
      setBusinesses(prev => prev.map(b => (b.id === business.id ? { ...b, groupId: previousGroupId } : b)))
      showToast(`No se pudo cambiar la zona de ${business.name}`, 'error')
    } finally {
      setUpdatingBusinessId(null)
    }
  }

  // Toggle rápido de Métodos de Pago (Efectivo / Transferencia) desde la tabla
  const handleTogglePaymentMethod = async (business: Business, method: 'cash' | 'transfer') => {
    if (updatingBusinessId === business.id) return

    const currentCash = business.paymentMethods?.cash ?? true
    const currentTransfer = business.paymentMethods?.transfer ?? true
    const nextPaymentMethods = {
      cash: method === 'cash' ? !currentCash : currentCash,
      transfer: method === 'transfer' ? !currentTransfer : currentTransfer
    }

    setUpdatingBusinessId(business.id)
    setBusinesses(prev =>
      prev.map(b => (b.id === business.id ? { ...b, paymentMethods: nextPaymentMethods } : b))
    )

    try {
      await updateBusiness(business.id, {
        paymentMethods: nextPaymentMethods
      })
      const methodLabel = method === 'cash' ? 'Efectivo' : 'Transferencia'
      const isEnabled = nextPaymentMethods[method]
      showToast(
        `${isEnabled ? '✅' : '⚪'} ${methodLabel} ${isEnabled ? 'activado' : 'desactivado'} en "${business.name}"`,
        'success'
      )
    } catch (error) {
      console.error('Error al actualizar métodos de pago:', error)
      setBusinesses(prev =>
        prev.map(b => (b.id === business.id ? { ...b, paymentMethods: business.paymentMethods } : b))
      )
      showToast(`No se pudo actualizar métodos de pago de ${business.name}`, 'error')
    } finally {
      setUpdatingBusinessId(null)
    }
  }

  // Crear nuevo negocio
  const handleCreateBusiness = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError('')

    if (!newStoreData.name.trim()) {
      setFormError('Ingresa el nombre del negocio')
      return
    }
    if (!newStoreData.phone.trim()) {
      setFormError('Ingresa el teléfono del negocio')
      return
    }
    if (!newStoreData.username.trim()) {
      setFormError('Ingresa el usuario / enlace de la tienda')
      return
    }

    const email = newStoreData.email.trim() || `${newStoreData.username}@fuddi.shop`

    setCreatingStore(true)
    try {
      const createdId = await createBusinessFromForm({
        name: newStoreData.name.trim(),
        username: newStoreData.username.trim(),
        phone: newStoreData.phone.trim(),
        email: email,
        description: newStoreData.description.trim() || 'Negocio registrado en Fuddi',
        category: 'Restaurante'
      })

      // Actualizar campos adicionales como groupId y tipo de delivery
      if (newStoreData.groupId || newStoreData.deliveryServiceType) {
        await updateBusiness(createdId, {
          groupId: newStoreData.groupId || 'external',
          deliveryServiceType: newStoreData.deliveryServiceType
        })
      }

      showToast(`¡Tienda "${newStoreData.name}" creada con éxito!`, 'success')
      setShowNewStoreModal(false)
      setNewStoreData({
        name: '',
        username: '',
        phone: '',
        email: '',
        description: '',
        groupId: '',
        deliveryServiceType: 'fuddi'
      })

      // Recargar negocios
      loadData()
    } catch (err: any) {
      console.error('Error al crear tienda:', err)
      setFormError(err.message || 'No se pudo crear la tienda. Verifica los datos.')
    } finally {
      setCreatingStore(false)
    }
  }

  // Guardar ubicación GPS o solo Grupo de Cobertura de una tienda desde el mapa de administración
  const handleSaveStoreLocation = async (
    business: Business,
    coords: StoreCoordinates | null,
    references: string,
    groupId?: string
  ) => {
    const nextGroupId = groupId || business.groupId || 'external'

    // Si se eligió solo el Grupo de Cobertura (sin referencias ni coordenadas)
    if (!coords) {
      try {
        await updateBusiness(business.id, {
          groupId: nextGroupId
        })

        setBusinesses(prev =>
          prev.map(b =>
            b.id === business.id
              ? {
                  ...b,
                  groupId: nextGroupId
                }
              : b
          )
        )

        const groupLabel = groupNameMap[nextGroupId] || 'Otras Ubicaciones'
        showToast(`🏷️ "${business.name}" asignada a ${groupLabel}`, 'success')
        return
      } catch (error) {
        console.error('Error al actualizar grupo de cobertura de la tienda:', error)
        showToast(`No se pudo guardar el grupo de ${business.name}`, 'error')
        throw error
      }
    }

    const latlongStr = `${coords.lat}, ${coords.lng}`
    const nextPickupSettings = {
      enabled: business.pickupSettings?.enabled ?? false,
      restrictToPrevious: business.pickupSettings?.restrictToPrevious ?? false,
      storePhotoUrl: business.pickupSettings?.storePhotoUrl || '',
      references: references || business.pickupSettings?.references || '',
      latlong: latlongStr
    }
    const nextMapLocation = {
      lat: coords.lat,
      lng: coords.lng
    }

    try {
      await updateBusiness(business.id, {
        pickupSettings: nextPickupSettings,
        mapLocation: nextMapLocation,
        groupId: nextGroupId
      })

      setBusinesses(prev =>
        prev.map(b =>
          b.id === business.id
            ? {
                ...b,
                pickupSettings: nextPickupSettings,
                mapLocation: nextMapLocation,
                groupId: nextGroupId
              }
            : b
        )
      )

      showToast(`📍 Ubicación de "${business.name}" guardada correctamente`, 'success')
    } catch (error) {
      console.error('Error al actualizar ubicación de la tienda:', error)
      showToast(`No se pudo guardar la ubicación de ${business.name}`, 'error')
      throw error
    }
  }

  // Modificar tipo de servicio de delivery (Fuddi / Autogestión)
  const handleUpdateServiceType = async (business: Business, type: 'fuddi' | 'self') => {
    if (updatingBusinessId === business.id) return
    const previousType = business.deliveryServiceType ?? 'fuddi'
    if (previousType === type) return

    setUpdatingBusinessId(business.id)
    setBusinesses(prev => prev.map(b => (b.id === business.id ? { ...b, deliveryServiceType: type } : b)))

    try {
      await updateBusiness(business.id, { deliveryServiceType: type })
      showToast(
        type === 'fuddi'
          ? `🛵 "${business.name}" usa Delivery Fuddi`
          : `🏪 "${business.name}" usa Autogestión`,
        'success'
      )
    } catch (error) {
      console.error('Error al actualizar tipo de servicio:', error)
      setBusinesses(prev => prev.map(b => (b.id === business.id ? { ...b, deliveryServiceType: previousType } : b)))
      showToast('No se pudo actualizar el tipo de servicio', 'error')
    } finally {
      setUpdatingBusinessId(null)
    }
  }

  // Modificar repartidor predeterminado
  const handleUpdateDefaultDelivery = async (business: Business, deliveryId: string) => {
    if (updatingBusinessId === business.id) return
    const previousDeliveryId = business.defaultDeliveryId || ''
    const nextDeliveryId = deliveryId === 'none' ? '' : deliveryId
    if (previousDeliveryId === nextDeliveryId) return

    setUpdatingBusinessId(business.id)
    setBusinesses(prev => prev.map(b => (b.id === business.id ? { ...b, defaultDeliveryId: nextDeliveryId } : b)))

    try {
      await updateBusiness(business.id, { defaultDeliveryId: nextDeliveryId })
      showToast('Repartidor predeterminado actualizado', 'success')
    } catch (error) {
      console.error('Error al actualizar repartidor predeterminado:', error)
      setBusinesses(prev => prev.map(b => (b.id === business.id ? { ...b, defaultDeliveryId: previousDeliveryId } : b)))
      showToast('No se pudo actualizar el repartidor', 'error')
    } finally {
      setUpdatingBusinessId(null)
    }
  }

  // Toggle Check-in Diario obligatorio
  const handleToggleDailyCheckIn = async (business: Business) => {
    if (updatingBusinessId === business.id) return
    const previousValue = !!business.requireDailyCheckIn
    const nextValue = !previousValue

    setUpdatingBusinessId(business.id)
    setBusinesses(prev => prev.map(b => (b.id === business.id ? { ...b, requireDailyCheckIn: nextValue } : b)))

    try {
      await updateBusiness(business.id, { requireDailyCheckIn: nextValue })
      showToast(
        nextValue
          ? `Check-in diario activado en "${business.name}"`
          : `Check-in diario desactivado en "${business.name}"`,
        'success'
      )
    } catch (error) {
      console.error('Error al actualizar check-in diario:', error)
      setBusinesses(prev => prev.map(b => (b.id === business.id ? { ...b, requireDailyCheckIn: previousValue } : b)))
      showToast('No se pudo actualizar el check-in diario', 'error')
    } finally {
      setUpdatingBusinessId(null)
    }
  }

  // Toggle Recargo Empaque
  const handleTogglePackagingFee = async (business: Business) => {
    if (updatingBusinessId === business.id) return
    const previousHasFee = !!business.hasPackagingFee
    const previousFee = business.packagingFee
    const nextHasFee = !previousHasFee
    const feeAmount = typeof previousFee === 'number' && previousFee > 0 ? previousFee : 0.50

    setUpdatingBusinessId(business.id)
    setBusinesses(prev =>
      prev.map(b => (b.id === business.id ? { ...b, hasPackagingFee: nextHasFee, packagingFee: feeAmount } : b))
    )

    try {
      await updateBusiness(business.id, {
        hasPackagingFee: nextHasFee,
        packagingFee: feeAmount
      })
      showToast(
        nextHasFee
          ? `Empaque activado en "${business.name}" ($${feeAmount.toFixed(2)})`
          : `Empaque desactivado en "${business.name}"`,
        'success'
      )
    } catch (error) {
      console.error('Error al actualizar recargo por empaque:', error)
      setBusinesses(prev =>
        prev.map(b => (b.id === business.id ? { ...b, hasPackagingFee: previousHasFee, packagingFee: previousFee } : b))
      )
      showToast('No se pudo actualizar el recargo por empaque', 'error')
    } finally {
      setUpdatingBusinessId(null)
    }
  }

  // Actualizar monto de Recargo Empaque
  const handleUpdatePackagingFeeAmount = async (business: Business, amount: number) => {
    if (updatingBusinessId === business.id) return
    const validAmount = Math.max(0, amount)
    const previousFee = business.packagingFee

    setUpdatingBusinessId(business.id)
    setBusinesses(prev =>
      prev.map(b => (b.id === business.id ? { ...b, hasPackagingFee: true, packagingFee: validAmount } : b))
    )

    try {
      await updateBusiness(business.id, {
        hasPackagingFee: true,
        packagingFee: validAmount
      })
      showToast(`Empaque de "${business.name}": $${validAmount.toFixed(2)}`, 'success')
    } catch (error) {
      console.error('Error al actualizar monto de recargo por empaque:', error)
      setBusinesses(prev =>
        prev.map(b => (b.id === business.id ? { ...b, packagingFee: previousFee } : b))
      )
      showToast('No se pudo actualizar el monto de empaque', 'error')
    } finally {
      setUpdatingBusinessId(null)
    }
  }

  // Estadísticas para las cards de resumen
  const stats = useMemo(() => {
    const total = businesses.length
    const visibleCount = businesses.filter(b => !b.isHidden).length
    const hiddenCount = total - visibleCount
    const openCount = businesses.filter(b => !b.isHidden && b.isOpen).length
    const closedCount = businesses.filter(b => !b.isHidden && !b.isOpen).length
    const featuredCount = businesses.filter(b => !!b.isFeatured).length
    const fuddiDeliveryCount = businesses.filter(b => !b.isHidden && (b.deliveryServiceType ?? 'fuddi') === 'fuddi').length
    const checkInRequiredCount = businesses.filter(b => !!b.requireDailyCheckIn).length
    const withLocationCount = businesses.filter(b => !!extractBusinessCoords(b)).length
    const withoutLocationCount = total - withLocationCount
    return {
      total,
      visibleCount,
      hiddenCount,
      openCount,
      closedCount,
      featuredCount,
      fuddiDeliveryCount,
      checkInRequiredCount,
      withLocationCount,
      withoutLocationCount
    }
  }, [businesses])

  // Filtrado reactivo en 0ms
  const filteredBusinesses = useMemo(() => {
    const query = searchTerm.toLowerCase().trim()

    return businesses.filter(business => {
      const matchesSearch =
        !query ||
        business.name.toLowerCase().includes(query) ||
        (business.username && business.username.toLowerCase().includes(query)) ||
        (business.phone && business.phone.includes(query))

      const matchesStatus =
        statusFilter === 'all' ||
        (statusFilter === 'visible' && !business.isHidden) ||
        (statusFilter === 'hidden' && !!business.isHidden) ||
        (statusFilter === 'open' && !business.isHidden && business.isOpen) ||
        (statusFilter === 'closed' && !business.isHidden && !business.isOpen) ||
        (statusFilter === 'featured' && !!business.isFeatured)

      const currentServiceType = business.deliveryServiceType ?? 'fuddi'
      const matchesDelivery =
        deliveryFilter === 'all' || currentServiceType === deliveryFilter

      const matchesGroup =
        groupFilter === 'all' ||
        (business.groupId || 'external') === groupFilter

      return matchesSearch && matchesStatus && matchesDelivery && matchesGroup
    })
  }, [businesses, searchTerm, statusFilter, deliveryFilter, groupFilter])

  // Expandir automáticamente el grupo de Ocultas cuando el usuario elige el filtro "Ocultas"
  useEffect(() => {
    if (statusFilter === 'hidden') {
      setExpandedGroups(prev => (prev.hidden ? prev : { ...prev, hidden: true }))
    }
  }, [statusFilter])

  // Agrupar negocios filtrados según visibilidad (Visible / Oculta)
  const groupedBusinesses = useMemo(() => {
    const visible: Business[] = []
    const hidden: Business[] = []

    filteredBusinesses.forEach(business => {
      if (business.isHidden) hidden.push(business)
      else visible.push(business)
    })

    return [
      {
        key: 'visible' as const,
        label: 'Visibles',
        icon: 'bi-eye-fill',
        iconColor: 'text-[#465945]',
        badgeClass: 'bg-[#465945]/10 text-[#465945]',
        items: visible
      },
      {
        key: 'hidden' as const,
        label: 'Ocultas',
        icon: 'bi-eye-slash-fill',
        iconColor: 'text-amber-600',
        badgeClass: 'bg-amber-100/80 text-amber-800',
        items: hidden
      }
    ].filter(group => group.items.length > 0)
  }, [filteredBusinesses])

  const toggleVisibilityGroup = (key: 'visible' | 'hidden') => {
    setExpandedGroups(prev => ({
      ...prev,
      [key]: !prev[key]
    }))
  }

  // Mapa de nombres de grupos
  const groupNameMap = useMemo(() => {
    const map: Record<string, string> = { external: 'Otras Ubicaciones' }
    coverageGroups.forEach(g => {
      if (g.id && g.name) map[g.id] = g.name
    })
    return map
  }, [coverageGroups])

  return (
    <div className="space-y-3 animate-fadeIn w-full">
      {/* Toast Notification */}
      {toast.show && (
        <div className={`fixed top-4 right-4 z-[90] flex items-center gap-2 px-3.5 py-2 rounded-xl shadow-lg border text-xs font-bold transition-all duration-200 animate-in slide-in-from-top-2 ${
          toast.type === 'success'
            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
            : 'bg-rose-50 border-rose-200 text-rose-800'
        }`}>
          <i className={`bi ${toast.type === 'success' ? 'bi-check-circle-fill text-emerald-500' : 'bi-exclamation-triangle-fill text-rose-500'} text-sm`}></i>
          {toast.message}
        </div>
      )}

      {/* Header Compacto */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 min-w-0">
          <h1 className="text-xl font-black text-[#1F1A17] tracking-tight leading-tight">
            Negocios
          </h1>
          <div className="flex items-center gap-2 text-xs font-medium text-[#6E655D] tabular-nums">
            <span>
              <strong className="font-bold text-[#1F1A17]">{loading ? '-' : stats.total}</strong> total
            </span>
            <span className="text-[#E8E1D3]">•</span>
            <span className="inline-flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
              <strong className="font-bold text-emerald-700">{loading ? '-' : stats.openCount}</strong> abiertas
            </span>
            <span className="text-[#E8E1D3]">•</span>
            <span className="inline-flex items-center gap-1">
              <i className="bi bi-star-fill text-[10px] text-[#D57713]"></i>
              <strong className="font-bold text-[#1F1A17]">{loading ? '-' : stats.featuredCount}</strong> destacadas
            </span>
            <span className="text-[#E8E1D3] hidden sm:inline">•</span>
            <span className="hidden sm:inline">
              <strong className="font-bold text-[#1F1A17]">{loading ? '-' : stats.fuddiDeliveryCount}</strong> Fuddi
            </span>
            <span className="text-[#E8E1D3] hidden md:inline">•</span>
            <span className="hidden md:inline">
              <strong className="font-bold text-[#1F1A17]">{loading ? '-' : stats.checkInRequiredCount}</strong> check-in
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Switch Lista / Mapa compacto */}
          <div className="inline-flex bg-[#F2ECE0] p-0.5 rounded-lg border border-[#E8E1D3]">
            <button
              type="button"
              onClick={() => handleSwitchViewMode('list')}
              className={`h-7 px-2.5 rounded-md text-xs font-bold flex items-center gap-1.5 transition-all ${
                viewMode === 'list'
                  ? 'bg-white text-[#1F1A17] shadow-2xs'
                  : 'text-[#6E655D] hover:text-[#1F1A17]'
              }`}
            >
              <i className="bi bi-table text-[11px]"></i>
              <span>Lista</span>
            </button>

            <button
              type="button"
              onClick={() => handleSwitchViewMode('map')}
              className={`h-7 px-2.5 rounded-md text-xs font-bold flex items-center gap-1.5 transition-all ${
                viewMode === 'map'
                  ? 'bg-white text-[#C11640] shadow-2xs'
                  : 'text-[#6E655D] hover:text-[#1F1A17]'
              }`}
            >
              <i className="bi bi-geo-alt-fill text-[11px]"></i>
              <span>Mapa</span>
              {!loading && stats.withoutLocationCount > 0 && (
                <span
                  className="px-1.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 tabular-nums"
                  title={`${stats.withoutLocationCount} tiendas sin ubicación GPS`}
                >
                  {stats.withoutLocationCount}
                </span>
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={() => loadData(false)}
            disabled={refreshing || loading}
            className="h-8 w-8 flex items-center justify-center bg-white border border-[#E8E1D3] hover:bg-[#F9F5E9] text-[#6E655D] hover:text-[#1F1A17] rounded-lg text-xs transition-all active:scale-95 disabled:opacity-50"
            title="Refrescar lista"
            aria-label="Refrescar lista"
          >
            <i className={`bi bi-arrow-clockwise text-sm ${refreshing ? 'animate-spin text-[#C11640]' : ''}`}></i>
          </button>

          <button
            type="button"
            onClick={() => setShowNewStoreModal(true)}
            className="h-8 px-3.5 inline-flex items-center justify-center gap-1.5 bg-[#C11640] hover:bg-[#A31135] text-white rounded-full text-xs font-bold shadow-xs active:scale-95 transition-all"
          >
            <i className="bi bi-plus-lg text-xs"></i>
            <span>Nuevo</span>
          </button>
        </div>
      </div>

      {/* Barra Unificada: Buscador + Filtros + Zona */}
      <div className="bg-white px-3 py-2 rounded-2xl border border-[#E8E1D3] shadow-[0_2px_10px_rgba(38,30,22,0.03)] flex flex-wrap items-center gap-2">
        {/* Buscador compacto */}
        <div className="relative flex-1 min-w-[200px] sm:max-w-xs">
          <i className="bi bi-search absolute left-2.5 top-1/2 -translate-y-1/2 text-[#6E655D] text-xs"></i>
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Buscar nombre, @usuario o teléfono..."
            className="w-full h-8 bg-[#F9F5E9]/70 border border-[#E8E1D3] rounded-lg pl-8 pr-7 text-xs font-medium text-[#1F1A17] placeholder-[#6E655D]/70 focus:outline-none focus:bg-white focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/15 transition-all"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-[#E8E1D3] text-[#1F1A17] flex items-center justify-center text-[10px]"
              aria-label="Limpiar búsqueda"
            >
              <i className="bi bi-x"></i>
            </button>
          )}
        </div>

        <div className="hidden md:block h-5 w-px bg-[#E8E1D3]"></div>

        {/* Chips de Filtro compactos */}
        <div className="flex items-center gap-1 overflow-x-auto scrollbar-none">
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className={`h-7 px-2.5 rounded-full text-[11px] font-bold whitespace-nowrap border transition-all tabular-nums ${
              statusFilter === 'all'
                ? 'bg-[#465945] border-[#465945] text-white'
                : 'bg-white border-[#E8E1D3] text-[#6E655D] hover:bg-[#F2ECE0] hover:text-[#1F1A17]'
            }`}
          >
            Todas ({businesses.length})
          </button>

          <button
            type="button"
            onClick={() => setStatusFilter('visible')}
            className={`h-7 px-2.5 rounded-full text-[11px] font-bold whitespace-nowrap border inline-flex items-center gap-1 transition-all tabular-nums ${
              statusFilter === 'visible'
                ? 'bg-[#465945] border-[#465945] text-white'
                : 'bg-white border-[#E8E1D3] text-[#6E655D] hover:bg-[#F2ECE0] hover:text-[#1F1A17]'
            }`}
          >
            <i className="bi bi-eye-fill text-[10px]"></i>
            <span>Visibles ({stats.visibleCount})</span>
          </button>

          <button
            type="button"
            onClick={() => setStatusFilter('hidden')}
            className={`h-7 px-2.5 rounded-full text-[11px] font-bold whitespace-nowrap border inline-flex items-center gap-1 transition-all tabular-nums ${
              statusFilter === 'hidden'
                ? 'bg-[#465945] border-[#465945] text-white'
                : 'bg-white border-[#E8E1D3] text-[#6E655D] hover:bg-[#F2ECE0] hover:text-[#1F1A17]'
            }`}
          >
            <i className="bi bi-eye-slash-fill text-[10px]"></i>
            <span>Ocultas ({stats.hiddenCount})</span>
          </button>

          <button
            type="button"
            onClick={() => setStatusFilter('open')}
            className={`h-7 px-2.5 rounded-full text-[11px] font-bold whitespace-nowrap border inline-flex items-center gap-1 transition-all tabular-nums ${
              statusFilter === 'open'
                ? 'bg-[#465945] border-[#465945] text-white'
                : 'bg-white border-[#E8E1D3] text-[#6E655D] hover:bg-[#F2ECE0] hover:text-[#1F1A17]'
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${statusFilter === 'open' ? 'bg-emerald-300' : 'bg-emerald-500'}`}></span>
            <span>Abiertas ({stats.openCount})</span>
          </button>

          <button
            type="button"
            onClick={() => setStatusFilter('closed')}
            className={`h-7 px-2.5 rounded-full text-[11px] font-bold whitespace-nowrap border inline-flex items-center gap-1 transition-all tabular-nums ${
              statusFilter === 'closed'
                ? 'bg-[#465945] border-[#465945] text-white'
                : 'bg-white border-[#E8E1D3] text-[#6E655D] hover:bg-[#F2ECE0] hover:text-[#1F1A17]'
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${statusFilter === 'closed' ? 'bg-gray-300' : 'bg-gray-400'}`}></span>
            <span>Cerradas ({stats.closedCount})</span>
          </button>

          <button
            type="button"
            onClick={() => setStatusFilter('featured')}
            className={`h-7 px-2.5 rounded-full text-[11px] font-bold whitespace-nowrap border inline-flex items-center gap-1 transition-all tabular-nums ${
              statusFilter === 'featured'
                ? 'bg-[#D57713] border-[#D57713] text-white'
                : 'bg-white border-[#E8E1D3] text-[#6E655D] hover:bg-[#F2ECE0] hover:text-[#1F1A17]'
            }`}
          >
            <i className={`bi bi-star-fill text-[10px] ${statusFilter === 'featured' ? 'text-white' : 'text-[#D57713]'}`}></i>
            <span>Destacadas ({stats.featuredCount})</span>
          </button>
        </div>

        {/* Selectores de Delivery y Zona */}
        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          <select
            value={deliveryFilter}
            onChange={(e) => setDeliveryFilter(e.target.value as 'all' | 'fuddi' | 'self')}
            className="h-7 bg-[#F9F5E9] border border-[#E8E1D3] text-[11px] font-bold text-[#1F1A17] rounded-lg px-2 focus:outline-none focus:border-[#C11640] cursor-pointer"
            title="Filtrar por tipo de delivery"
          >
            <option value="all">Delivery: Todos</option>
            <option value="fuddi">Delivery Fuddi</option>
            <option value="self">Autogestión</option>
          </select>

          {coverageGroups.length > 0 && (
            <select
              value={groupFilter}
              onChange={(e) => setGroupFilter(e.target.value)}
              className="h-7 bg-[#F9F5E9] border border-[#E8E1D3] text-[11px] font-bold text-[#1F1A17] rounded-lg px-2 focus:outline-none focus:border-[#C11640] cursor-pointer"
              title="Filtrar por zona"
            >
              <option value="all">Todas las zonas</option>
              {coverageGroups.map(g => (
                <option key={g.id} value={g.id}>{g.name}</option>
              ))}
              <option value="external">Otras Ubicaciones</option>
            </select>
          )}
        </div>
      </div>

      {/* Vista de Mapa o Lista de Negocios */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-[#E8E1D3] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E8E1D3]/80 bg-[#F9F5E9]/60">
                  <th className="px-3 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D]">Negocio</th>
                  <th className="px-2 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D] text-center">Dest.</th>
                  <th className="px-2 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D]">Estado</th>
                  <th className="px-2 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D]">Delivery</th>
                  <th className="px-2 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D]">Empaque</th>
                  <th className="px-2 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D]">Check-in</th>
                  <th className="px-2 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D]">Pagos</th>
                  <th className="px-2 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D]">Zona</th>
                  <th className="px-3 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D] text-right"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E8E1D3]/60">
                {[1, 2, 3, 4, 5, 6].map(idx => (
                  <tr key={idx} className="animate-pulse">
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 bg-[#F2ECE0] rounded-lg shrink-0"></div>
                        <div className="space-y-1">
                          <div className="w-28 h-3 bg-[#F2ECE0] rounded"></div>
                          <div className="w-20 h-2.5 bg-[#F9F5E9] rounded"></div>
                        </div>
                      </div>
                    </td>
                    <td className="px-2 py-2 text-center"><div className="w-7 h-7 bg-[#F2ECE0] rounded-lg mx-auto"></div></td>
                    <td className="px-2 py-2"><div className="w-20 h-5 bg-[#F2ECE0] rounded-md"></div></td>
                    <td className="px-2 py-2"><div className="w-28 h-5 bg-[#F2ECE0] rounded-md"></div></td>
                    <td className="px-2 py-2"><div className="w-16 h-5 bg-[#F2ECE0] rounded-md"></div></td>
                    <td className="px-2 py-2"><div className="w-14 h-5 bg-[#F2ECE0] rounded-md"></div></td>
                    <td className="px-2 py-2"><div className="w-24 h-5 bg-[#F2ECE0] rounded-md"></div></td>
                    <td className="px-2 py-2"><div className="w-20 h-6 bg-[#F2ECE0] rounded-md"></div></td>
                    <td className="px-3 py-2 text-right"><div className="w-7 h-7 bg-[#F2ECE0] rounded-lg ml-auto"></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : viewMode === 'map' ? (
        <AdminStoresMap
          businesses={filteredBusinesses}
          coverageGroups={coverageGroups}
          groupNameMap={groupNameMap}
          onSaveStoreLocation={handleSaveStoreLocation}
        />
      ) : loadError && businesses.length === 0 ? (
        <div className="bg-white rounded-2xl p-6 border border-rose-200 text-center space-y-2.5">
          <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto text-lg">
            <i className="bi bi-wifi-off"></i>
          </div>
          <h3 className="text-sm font-black text-[#1F1A17] tracking-tight">No se pudieron cargar los negocios</h3>
          <p className="text-xs font-medium text-[#6E655D] max-w-sm mx-auto break-words">
            {loadError}
          </p>
          <button
            type="button"
            onClick={() => loadData(false)}
            className="h-8 px-4 bg-[#C11640] hover:bg-[#A31135] text-white rounded-full text-xs font-bold transition-all active:scale-95"
          >
            Reintentar
          </button>
        </div>
      ) : filteredBusinesses.length === 0 ? (
        <div className="bg-white rounded-2xl p-6 border border-[#E8E1D3] text-center space-y-2">
          <div className="w-10 h-10 rounded-xl bg-[#F9F5E9] text-[#6E655D] flex items-center justify-center mx-auto text-lg">
            <i className="bi bi-shop"></i>
          </div>
          <h3 className="text-sm font-black text-[#1F1A17] tracking-tight">No se encontraron negocios</h3>
          <p className="text-xs font-medium text-[#6E655D] max-w-sm mx-auto">
            {searchTerm || statusFilter !== 'all' || deliveryFilter !== 'all' || groupFilter !== 'all'
              ? 'Prueba ajustando los filtros o el término de búsqueda.'
              : 'Aún no tienes ningún negocio registrado en la plataforma.'}
          </p>
          {(searchTerm || statusFilter !== 'all' || deliveryFilter !== 'all' || groupFilter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSearchTerm('')
                setStatusFilter('all')
                setDeliveryFilter('all')
                setGroupFilter('all')
              }}
              className="h-7 px-3 bg-[#F2ECE0] hover:bg-[#E8E1D3] text-[#1F1A17] rounded-full text-xs font-bold transition-all"
            >
              Limpiar filtros
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          {groupedBusinesses.map(group => {
            const isExpanded = expandedGroups[group.key]
            const openInGroup = group.items.filter(b => b.isOpen).length

            return (
              <div
                key={group.key}
                className="bg-white rounded-2xl border border-[#E8E1D3] shadow-[0_2px_10px_rgba(38,30,22,0.03)] overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => toggleVisibilityGroup(group.key)}
                  aria-expanded={isExpanded}
                  className="w-full px-3.5 py-2 flex items-center justify-between gap-2 bg-[#F9F5E9]/60 hover:bg-[#F2ECE0]/70 transition-colors text-left"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <i
                      className={`bi bi-chevron-right text-[11px] text-[#6E655D] transition-transform duration-150 ${
                        isExpanded ? 'rotate-90' : ''
                      }`}
                    ></i>
                    <i className={`bi ${group.icon} text-xs ${group.iconColor}`}></i>
                    <h2 className="text-xs font-extrabold text-[#1F1A17] uppercase tracking-wider">
                      {group.label}
                    </h2>
                    <span className={`text-[11px] font-black px-1.5 py-0.2 rounded-full tabular-nums ${group.badgeClass}`}>
                      {group.items.length}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 text-[11px] font-medium text-[#6E655D] shrink-0 tabular-nums">
                    {group.key === 'visible' && (
                      <span className="hidden sm:inline">
                        {openInGroup} abiertas · {group.items.length - openInGroup} cerradas
                      </span>
                    )}
                    <span className="text-[10px] font-bold text-[#6E655D]/80">
                      {isExpanded ? 'Ocultar lista' : 'Mostrar lista'}
                    </span>
                  </div>
                </button>

                {isExpanded && (
                  <div className="overflow-x-auto border-t border-[#E8E1D3]/80">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#E8E1D3]/70 bg-white">
                          <th className="px-3 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D]">Negocio</th>
                          <th className="px-2 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D] text-center" title="Destacada internamente en el inicio">Dest.</th>
                          <th className="px-2 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D]">Estado</th>
                          <th className="px-2 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D]">Delivery</th>
                          <th className="px-2 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D]">Empaque</th>
                          <th className="px-2 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D]">Check-in</th>
                          <th className="px-2 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D]">Pagos</th>
                          <th className="px-2 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D]">Zona</th>
                          <th className="px-3 py-2 text-[10px] font-extrabold uppercase tracking-wider text-[#6E655D] text-right"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E8E1D3]/50">
                        {group.items.map(business => {
                          const isUpdating = updatingBusinessId === business.id
                          const hasManualOverride = isManualStoreStatusActive(business)
                          const phoneDigits = business.phone ? normalizeEcuadorianPhone(business.phone) : ''
                          const isPopoverOpen = openPopover?.businessId === business.id
                          const acceptsCash = business.paymentMethods?.cash ?? true
                          const acceptsTransfer = business.paymentMethods?.transfer ?? true
                          const currentServiceType = business.deliveryServiceType ?? 'fuddi'

                          return (
                            <tr
                              key={business.id}
                              className={`hover:bg-[#F9F5E9]/50 transition-colors group ${business.isHidden ? 'bg-[#F9F5E9]/25' : ''}`}
                            >
                              {/* Negocio (Logo + Nombre + Enlace + WhatsApp) */}
                              <td className="px-3 py-2">
                                <div className="flex items-center gap-2.5 min-w-[185px]">
                                  <div className={`relative w-8 h-8 rounded-lg overflow-hidden bg-[#F9F5E9] border border-[#E8E1D3] shrink-0 aspect-square ${business.isHidden ? 'opacity-60' : ''}`}>
                                    {business.image ? (
                                      <img
                                        src={business.image}
                                        alt={business.name}
                                        className="w-full h-full object-cover aspect-square"
                                        loading="lazy"
                                      />
                                    ) : (
                                      <div className="w-full h-full flex items-center justify-center text-[#6E655D] text-xs">
                                        <i className="bi bi-shop"></i>
                                      </div>
                                    )}
                                    <span
                                      className={`absolute bottom-0 right-0 w-2 h-2 rounded-full border border-white ${
                                        business.isOpen ? 'bg-emerald-500' : 'bg-gray-400'
                                      }`}
                                      title={business.isOpen ? 'Abierta' : 'Cerrada'}
                                    ></span>
                                  </div>

                                  <div className="min-w-0">
                                    <Link
                                      href={`/admin/stores/${business.id}`}
                                      className={`text-[13px] font-extrabold tracking-tight leading-tight hover:text-[#C11640] transition-colors truncate block max-w-[175px] ${
                                        business.isHidden ? 'text-[#6E655D]' : 'text-[#1F1A17]'
                                      }`}
                                    >
                                      {business.name}
                                    </Link>
                                    <div className="flex items-center gap-2 mt-0.5 leading-none">
                                      {business.username && (
                                        <a
                                          href={`/${business.username}`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="text-[11px] font-semibold text-[#465945] hover:underline inline-flex items-center gap-0.5 truncate max-w-[110px]"
                                          title="Abrir tienda pública"
                                        >
                                          <span className="truncate">@{business.username}</span>
                                          <i className="bi bi-arrow-up-right text-[9px] shrink-0"></i>
                                        </a>
                                      )}
                                      {business.phone && (
                                        <a
                                          href={`https://wa.me/593${phoneDigits.startsWith('0') ? phoneDigits.slice(1) : phoneDigits}`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-emerald-700 hover:underline shrink-0 tabular-nums"
                                          title={`WhatsApp: ${business.phone}`}
                                        >
                                          <i className="bi bi-whatsapp"></i>
                                          <span>{business.phone}</span>
                                        </a>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </td>

                              {/* Destacada (Interno) */}
                              <td className="px-2 py-2 whitespace-nowrap text-center">
                                <button
                                  type="button"
                                  disabled={isUpdating}
                                  onClick={() => handleToggleFeatured(business)}
                                  className={`w-7 h-7 rounded-lg inline-flex items-center justify-center border transition-all active:scale-90 ${
                                    business.isFeatured
                                      ? 'bg-amber-50 border-[#D57713]/40 text-[#D57713] shadow-2xs hover:bg-amber-100'
                                      : 'bg-white border-[#E8E1D3] text-[#6E655D]/40 hover:text-[#D57713] hover:border-[#D57713]/40 hover:bg-[#F9F5E9]'
                                  }`}
                                  title={business.isFeatured ? 'Tienda destacada (clic para quitar)' : 'Marcar como destacada'}
                                  aria-label={business.isFeatured ? 'Quitar de destacadas' : 'Marcar como destacada'}
                                >
                                  <i className={`bi ${business.isFeatured ? 'bi-star-fill' : 'bi-star'} text-xs`}></i>
                                </button>
                              </td>

                              {/* Estado + Visibilidad compactos */}
                              <td className="px-2 py-2 whitespace-nowrap">
                                <div className="flex flex-col gap-1 items-start">
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => handleToggleStoreStatus(business)}
                                      disabled={isUpdating}
                                      className={`h-5 px-1.5 rounded inline-flex items-center gap-1 text-[10px] font-bold border transition-all active:scale-95 ${
                                        business.isOpen
                                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200/80 hover:bg-emerald-100'
                                          : 'bg-[#F2ECE0]/70 text-[#6E655D] border-[#E8E1D3] hover:bg-[#E8E1D3]/70'
                                      }`}
                                      title={business.isOpen ? 'Clic para cerrar manualmente' : 'Clic para abrir manualmente'}
                                    >
                                      {isUpdating ? (
                                        <div className="animate-spin rounded-full h-2 w-2 border border-current border-t-transparent"></div>
                                      ) : (
                                        <span className={`w-1.5 h-1.5 rounded-full ${business.isOpen ? 'bg-emerald-500' : 'bg-gray-400'}`}></span>
                                      )}
                                      <span>{business.isOpen ? 'Abierto' : 'Cerrado'}</span>
                                    </button>

                                    {hasManualOverride && (
                                      <button
                                        type="button"
                                        onClick={() => handleResetToAutomaticSchedule(business)}
                                        className="h-5 px-1 rounded text-[10px] font-bold text-[#6E655D] hover:text-[#C11640] hover:bg-[#F2ECE0] inline-flex items-center gap-0.5 transition-colors"
                                        title="Estado manual activo. Clic para volver al horario automático"
                                      >
                                        <i className="bi bi-clock-history text-[10px]"></i>
                                      </button>
                                    )}
                                  </div>

                                  <button
                                    type="button"
                                    onClick={() => handleToggleStoreVisibility(business)}
                                    disabled={isUpdating}
                                    className={`h-5 px-1.5 rounded inline-flex items-center gap-1 text-[10px] font-bold border transition-all active:scale-95 ${
                                      business.isHidden
                                        ? 'bg-amber-50 text-amber-800 border-amber-200/80 hover:bg-amber-100'
                                        : 'bg-[#465945]/10 text-[#465945] border-[#465945]/20 hover:bg-[#465945]/15'
                                    }`}
                                    title={business.isHidden ? 'Clic para mostrar tienda en el inicio' : 'Clic para ocultar tienda del inicio'}
                                  >
                                    <i className={`bi ${business.isHidden ? 'bi-eye-slash-fill' : 'bi-eye-fill'} text-[9px]`}></i>
                                    <span>{business.isHidden ? 'Oculta' : 'Visible'}</span>
                                  </button>
                                </div>
                              </td>

                              {/* Delivery (Tipo Fuddi/Propio + Repartidor predeterminado) */}
                              <td className="px-2 py-2 whitespace-nowrap">
                                <div className="flex flex-col gap-1 items-start">
                                  <div className="inline-flex bg-[#F2ECE0] p-0.5 rounded-md border border-[#E8E1D3]">
                                    <button
                                      type="button"
                                      disabled={isUpdating}
                                      onClick={() => handleUpdateServiceType(business, 'fuddi')}
                                      className={`h-4 px-1.5 rounded text-[10px] font-bold transition-all ${
                                        currentServiceType === 'fuddi'
                                          ? 'bg-[#465945] text-white'
                                          : 'text-[#6E655D] hover:text-[#1F1A17]'
                                      }`}
                                      title="Red de repartidores Fuddi"
                                    >
                                      Fuddi
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isUpdating}
                                      onClick={() => handleUpdateServiceType(business, 'self')}
                                      className={`h-4 px-1.5 rounded text-[10px] font-bold transition-all ${
                                        currentServiceType === 'self'
                                          ? 'bg-amber-600 text-white'
                                          : 'text-[#6E655D] hover:text-[#1F1A17]'
                                      }`}
                                      title="Autogestión (tienda entrega por su cuenta)"
                                    >
                                      Propio
                                    </button>
                                  </div>

                                  <select
                                    disabled={isUpdating}
                                    value={business.defaultDeliveryId || 'none'}
                                    onChange={(e) => handleUpdateDefaultDelivery(business, e.target.value)}
                                    className="h-5 bg-[#F9F5E9]/80 hover:bg-[#F2ECE0] border border-[#E8E1D3] text-[10px] font-semibold text-[#1F1A17] rounded px-1 focus:outline-none focus:border-[#C11640] cursor-pointer disabled:opacity-50 w-[132px]"
                                    title="Repartidor predeterminado"
                                  >
                                    <option value="none">Sin asignar</option>
                                    {deliveries.map((delivery) => (
                                      <option key={delivery.id} value={delivery.id}>
                                        {delivery.nombres}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </td>

                              {/* Recargo Empaque */}
                              <td className="px-2 py-2 whitespace-nowrap">
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={isUpdating}
                                    onClick={() => handleTogglePackagingFee(business)}
                                    className={`h-6 px-1.5 rounded-md inline-flex items-center gap-1 text-[10px] font-bold border transition-all active:scale-95 ${
                                      business.hasPackagingFee
                                        ? 'bg-amber-50 text-amber-800 border-amber-200/80 hover:bg-amber-100'
                                        : 'bg-white text-[#6E655D]/70 border-[#E8E1D3] hover:bg-[#F9F5E9] hover:text-[#1F1A17]'
                                    }`}
                                    title={business.hasPackagingFee ? 'Recargo por empaque activo (clic para desactivar)' : 'Sin recargo por empaque (clic para activar)'}
                                  >
                                    <i className="bi bi-box-seam text-[10px]"></i>
                                    {!business.hasPackagingFee && <span>No</span>}
                                  </button>

                                  {business.hasPackagingFee && (
                                    <div className="flex items-center h-6 bg-amber-50/70 border border-amber-200 rounded-md px-1">
                                      <span className="text-[10px] font-bold text-amber-800">$</span>
                                      <input
                                        type="number"
                                        min={0}
                                        step={0.05}
                                        disabled={isUpdating}
                                        key={`${business.id}-${business.packagingFee}`}
                                        defaultValue={business.packagingFee ?? 0.50}
                                        onBlur={(e) => {
                                          const val = parseFloat(e.target.value)
                                          if (!Number.isNaN(val) && val !== business.packagingFee) {
                                            handleUpdatePackagingFeeAmount(business, val)
                                          }
                                        }}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            e.currentTarget.blur()
                                          }
                                        }}
                                        className="w-11 bg-transparent text-[11px] font-bold text-amber-900 focus:outline-none tabular-nums pl-0.5"
                                        title="Monto de recargo por empaque"
                                      />
                                    </div>
                                  )}
                                </div>
                              </td>

                              {/* Check-in Diario */}
                              <td className="px-2 py-2 whitespace-nowrap">
                                <button
                                  type="button"
                                  disabled={isUpdating}
                                  onClick={() => handleToggleDailyCheckIn(business)}
                                  className={`h-6 px-2 rounded-md inline-flex items-center gap-1 text-[10px] font-bold border transition-all active:scale-95 ${
                                    business.requireDailyCheckIn
                                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200/80 hover:bg-emerald-100'
                                      : 'bg-white text-[#6E655D]/70 border-[#E8E1D3] hover:bg-[#F9F5E9] hover:text-[#1F1A17]'
                                  }`}
                                  title={business.requireDailyCheckIn ? 'Requiere confirmación diaria para abrir' : 'Apertura automática por horario'}
                                >
                                  <i className={`bi ${business.requireDailyCheckIn ? 'bi-shield-check' : 'bi-clock'} text-[10px]`}></i>
                                  <span>{business.requireDailyCheckIn ? 'Req.' : 'Auto'}</span>
                                </button>
                              </td>

                              {/* Métodos de Pago (Micro-toggles compactos) */}
                              <td className="px-2 py-2 whitespace-nowrap">
                                <div className="flex flex-col gap-1 items-start">
                                  <button
                                    type="button"
                                    onClick={() => handleTogglePaymentMethod(business, 'cash')}
                                    disabled={isUpdating}
                                    className={`h-5 px-1.5 rounded inline-flex items-center gap-1 text-[10px] font-bold border transition-all active:scale-95 ${
                                      acceptsCash
                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200/80 hover:bg-emerald-100'
                                        : 'bg-white text-[#6E655D]/60 border-[#E8E1D3] hover:bg-[#F9F5E9] hover:text-[#1F1A17]'
                                    }`}
                                    title={acceptsCash ? 'Efectivo activado (clic para desactivar)' : 'Efectivo desactivado (clic para activar)'}
                                  >
                                    <i className="bi bi-cash-coin text-[10px]"></i>
                                    <span>Efectivo</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => handleTogglePaymentMethod(business, 'transfer')}
                                    disabled={isUpdating}
                                    className={`h-5 px-1.5 rounded inline-flex items-center gap-1 text-[10px] font-bold border transition-all active:scale-95 ${
                                      acceptsTransfer
                                        ? 'bg-indigo-50 text-indigo-700 border-indigo-200/80 hover:bg-indigo-100'
                                        : 'bg-white text-[#6E655D]/60 border-[#E8E1D3] hover:bg-[#F9F5E9] hover:text-[#1F1A17]'
                                    }`}
                                    title={acceptsTransfer ? 'Transferencia activada (clic para desactivar)' : 'Transferencia desactivada (clic para activar)'}
                                  >
                                    <i className="bi bi-bank text-[10px]"></i>
                                    <span>Transf.</span>
                                  </button>
                                </div>
                              </td>

                              {/* Zona / Ciudad */}
                              <td className="px-2 py-2 whitespace-nowrap">
                                <select
                                  value={business.groupId || 'external'}
                                  disabled={isUpdating}
                                  onChange={(e) => handleChangeBusinessGroup(business, e.target.value)}
                                  className="h-6 bg-[#F9F5E9]/80 hover:bg-[#F2ECE0] border border-[#E8E1D3] text-[10px] font-semibold text-[#1F1A17] rounded-md px-1.5 focus:outline-none focus:border-[#C11640] transition-colors cursor-pointer disabled:opacity-50 max-w-[120px]"
                                  title="Cambiar zona a la que pertenece la tienda"
                                >
                                  {coverageGroups.map(g => (
                                    <option key={g.id} value={g.id}>{g.name}</option>
                                  ))}
                                  <option value="external">Otras Ubicaciones</option>
                                </select>
                              </td>

                              {/* Acciones */}
                              <td className="px-2.5 py-2 whitespace-nowrap text-right">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    if (isPopoverOpen) {
                                      setOpenPopover(null)
                                      return
                                    }
                                    const rect = e.currentTarget.getBoundingClientRect()
                                    const openUpwards = window.innerHeight - rect.bottom < 220
                                    setOpenPopover({
                                      businessId: business.id,
                                      top: openUpwards ? rect.top - 6 : rect.bottom + 6,
                                      right: Math.max(12, window.innerWidth - rect.right),
                                      openUpwards
                                    })
                                  }}
                                  className={`w-7 h-7 rounded-lg inline-flex items-center justify-center transition-all active:scale-95 ${
                                    isPopoverOpen
                                      ? 'bg-[#465945] text-white'
                                      : 'text-[#6E655D] hover:bg-[#F2ECE0] hover:text-[#1F1A17]'
                                  }`}
                                  title="Acciones de la tienda"
                                  aria-label="Acciones de la tienda"
                                >
                                  <i className="bi bi-three-dots-vertical text-xs"></i>
                                </button>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Popover Flotante de Acciones de Tienda */}
      {openPopover && (() => {
        const targetBusiness = businesses.find(b => b.id === openPopover.businessId)
        if (!targetBusiness) return null
        const isUpdating = updatingBusinessId === targetBusiness.id
        const hasManualOverride = isManualStoreStatusActive(targetBusiness)

        return (
          <>
            <div
              className="fixed inset-0 z-[70]"
              onClick={() => setOpenPopover(null)}
            />
            <div
              style={{
                top: openPopover.openUpwards ? undefined : openPopover.top,
                bottom: openPopover.openUpwards ? window.innerHeight - openPopover.top : undefined,
                right: openPopover.right
              }}
              className="fixed z-[75] w-56 bg-white rounded-2xl shadow-xl border border-gray-200/90 py-1.5 animate-in fade-in zoom-in-95 duration-150"
            >
              <div className="px-3 py-1.5 border-b border-gray-100">
                <p className="text-[11px] font-black text-gray-900 truncate">{targetBusiness.name}</p>
                <p className="text-[10px] font-medium text-gray-400 truncate">
                  {targetBusiness.isHidden ? 'Tienda oculta' : 'Tienda en funcionamiento'}
                </p>
              </div>

              <div className="py-1">
                <Link
                  href={`/admin/stores/${targetBusiness.id}`}
                  onClick={() => setOpenPopover(null)}
                  className="w-full px-3 py-2 text-xs font-bold text-gray-700 hover:bg-gray-50 hover:text-gray-900 flex items-center gap-2.5 transition-colors"
                >
                  <i className="bi bi-gear-fill text-gray-400 text-sm"></i>
                  <span>Gestionar tienda</span>
                </Link>

                <a
                  href={`/${targetBusiness.username || targetBusiness.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setOpenPopover(null)}
                  className="w-full px-3 py-2 text-xs font-bold text-gray-700 hover:bg-gray-50 hover:text-gray-900 flex items-center gap-2.5 transition-colors"
                >
                  <i className="bi bi-box-arrow-up-right text-gray-400 text-sm"></i>
                  <span>Ver tienda pública</span>
                </a>
              </div>

              <div className="border-t border-gray-100 py-1">
                <button
                  type="button"
                  disabled={isUpdating}
                  onClick={() => handleToggleFeatured(targetBusiness)}
                  className={`w-full px-3 py-2 text-xs font-bold flex items-center gap-2.5 transition-colors text-left ${
                    targetBusiness.isFeatured
                      ? 'text-[#D57713] hover:bg-amber-50/70'
                      : 'text-gray-700 hover:bg-gray-50 hover:text-gray-900'
                  }`}
                >
                  <i className={`bi ${targetBusiness.isFeatured ? 'bi-star-fill text-[#D57713]' : 'bi-star text-gray-400'} text-sm`}></i>
                  <span>{targetBusiness.isFeatured ? 'Quitar de destacadas' : 'Marcar como destacada'}</span>
                </button>

                <button
                  type="button"
                  disabled={isUpdating}
                  onClick={() => handleToggleStoreVisibility(targetBusiness)}
                  className={`w-full px-3 py-2 text-xs font-bold flex items-center gap-2.5 transition-colors text-left ${
                    targetBusiness.isHidden
                      ? 'text-emerald-700 hover:bg-emerald-50/70'
                      : 'text-amber-700 hover:bg-amber-50/70'
                  }`}
                >
                  <i className={`bi ${targetBusiness.isHidden ? 'bi-eye-fill text-emerald-600' : 'bi-eye-slash-fill text-amber-600'} text-sm`}></i>
                  <span>{targetBusiness.isHidden ? 'Mostrar tienda' : 'Ocultar tienda'}</span>
                </button>

                <button
                  type="button"
                  disabled={isUpdating}
                  onClick={() => handleToggleStoreStatus(targetBusiness)}
                  className="w-full px-3 py-2 text-xs font-bold text-gray-700 hover:bg-gray-50 hover:text-gray-900 flex items-center gap-2.5 transition-colors text-left"
                >
                  <i className={`bi ${targetBusiness.isOpen ? 'bi-door-closed-fill text-slate-500' : 'bi-door-open-fill text-emerald-600'} text-sm`}></i>
                  <span>{targetBusiness.isOpen ? 'Cerrar manualmente' : 'Abrir manualmente'}</span>
                </button>

                {hasManualOverride && (
                  <button
                    type="button"
                    disabled={isUpdating}
                    onClick={() => handleResetToAutomaticSchedule(targetBusiness)}
                    className="w-full px-3 py-2 text-xs font-bold text-blue-600 hover:bg-blue-50/60 flex items-center gap-2.5 transition-colors text-left"
                  >
                    <i className="bi bi-clock-history text-blue-500 text-sm"></i>
                    <span>Usar horario automático</span>
                  </button>
                )}
              </div>
            </div>
          </>
        )
      })()}

      {/* Modal / Bottom Sheet para Nuevo Negocio */}
      {showNewStoreModal && (
        <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200"
            onClick={() => !creatingStore && setShowNewStoreModal(false)}
          ></div>

          <div className="relative bg-white w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl p-5 sm:p-6 shadow-2xl max-h-[90vh] overflow-y-auto z-10 animate-in slide-in-from-bottom duration-300">
            <div className="w-12 h-1.5 bg-gray-300 rounded-full mx-auto mb-4 sm:hidden"></div>

            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-base font-black text-[#1F1A17] tracking-tight">Crear Nuevo Negocio</h3>
                <p className="text-xs text-[#6E655D] font-medium">Registra una tienda en pocos segundos</p>
              </div>
              <button
                type="button"
                onClick={() => setShowNewStoreModal(false)}
                disabled={creatingStore}
                className="w-7 h-7 rounded-full bg-[#F2ECE0] flex items-center justify-center text-[#6E655D] hover:text-[#1F1A17]"
              >
                <i className="bi bi-x-lg text-xs"></i>
              </button>
            </div>

            {formError && (
              <div className="p-2.5 bg-red-50 border border-red-200 text-red-700 text-xs font-bold rounded-xl mb-3 flex items-center gap-2">
                <i className="bi bi-exclamation-circle-fill"></i>
                <span>{formError}</span>
              </div>
            )}

            <form onSubmit={handleCreateBusiness} className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold text-[#6E655D] uppercase tracking-wider mb-1">
                  Nombre del Negocio *
                </label>
                <input
                  type="text"
                  required
                  value={newStoreData.name}
                  onChange={(e) => handleNameChange(e.target.value)}
                  placeholder="Ej: Burger House Express"
                  className="w-full bg-white border border-[#E8E1D3] rounded-xl px-3 py-2 text-xs sm:text-sm font-medium text-[#1F1A17] focus:outline-none focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/15"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[#6E655D] uppercase tracking-wider mb-1">
                  Usuario / Enlace URL (@slug) *
                </label>
                <div className="flex items-center bg-white border border-[#E8E1D3] rounded-xl px-3 py-2 focus-within:border-[#C11640] focus-within:ring-2 focus-within:ring-[#C11640]/15">
                  <span className="text-xs font-bold text-[#6E655D] select-none mr-1">fuddi.shop/</span>
                  <input
                    type="text"
                    required
                    value={newStoreData.username}
                    onChange={(e) => setNewStoreData(prev => ({ ...prev, username: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') }))}
                    placeholder="burger-house"
                    className="w-full bg-transparent text-xs sm:text-sm font-bold text-[#465945] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-[#6E655D] uppercase tracking-wider mb-1">
                    Teléfono Celular *
                  </label>
                  <input
                    type="tel"
                    required
                    value={newStoreData.phone}
                    onChange={(e) => setNewStoreData(prev => ({ ...prev, phone: e.target.value }))}
                    placeholder="0987654321"
                    className="w-full bg-white border border-[#E8E1D3] rounded-xl px-3 py-2 text-xs sm:text-sm font-medium text-[#1F1A17] focus:outline-none focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/15"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[#6E655D] uppercase tracking-wider mb-1">
                    Email de Contacto
                  </label>
                  <input
                    type="email"
                    value={newStoreData.email}
                    onChange={(e) => setNewStoreData(prev => ({ ...prev, email: e.target.value }))}
                    placeholder="opcional@negocio.com"
                    className="w-full bg-white border border-[#E8E1D3] rounded-xl px-3 py-2 text-xs sm:text-sm font-medium text-[#1F1A17] focus:outline-none focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/15"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-[#6E655D] uppercase tracking-wider mb-1">
                    Grupo de Cobertura / Ciudad
                  </label>
                  <select
                    value={newStoreData.groupId}
                    onChange={(e) => setNewStoreData(prev => ({ ...prev, groupId: e.target.value }))}
                    className="w-full bg-white border border-[#E8E1D3] rounded-xl px-3 py-2 text-xs sm:text-sm font-medium text-[#1F1A17] focus:outline-none focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/15"
                  >
                    <option value="">Seleccionar ciudad/grupo</option>
                    {coverageGroups.map(g => (
                      <option key={g.id} value={g.id}>{g.name}</option>
                    ))}
                    <option value="external">Otras Ubicaciones</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[#6E655D] uppercase tracking-wider mb-1">
                    Tipo de Entrega
                  </label>
                  <select
                    value={newStoreData.deliveryServiceType}
                    onChange={(e) => setNewStoreData(prev => ({ ...prev, deliveryServiceType: e.target.value as any }))}
                    className="w-full bg-white border border-[#E8E1D3] rounded-xl px-3 py-2 text-xs sm:text-sm font-medium text-[#1F1A17] focus:outline-none focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/15"
                  >
                    <option value="fuddi">Delivery Fuddi (Red de Repartidores)</option>
                    <option value="self">Autogestión (Tienda entrega por su cuenta)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[#6E655D] uppercase tracking-wider mb-1">
                  Descripción Breve
                </label>
                <textarea
                  rows={2}
                  value={newStoreData.description}
                  onChange={(e) => setNewStoreData(prev => ({ ...prev, description: e.target.value }))}
                  placeholder="Especialistas en hamburguesas artesanales..."
                  className="w-full bg-white border border-[#E8E1D3] rounded-xl px-3 py-2 text-xs sm:text-sm font-medium text-[#1F1A17] focus:outline-none focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/15"
                ></textarea>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowNewStoreModal(false)}
                  disabled={creatingStore}
                  className="h-9 px-4 rounded-full bg-[#F2ECE0] hover:bg-[#E8E1D3] text-[#1F1A17] text-xs font-bold transition-all active:scale-95"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={creatingStore}
                  className="h-9 px-5 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-bold shadow-xs transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center gap-1.5"
                >
                  {creatingStore ? (
                    <>
                      <div className="animate-spin rounded-full h-3.5 w-3.5 border-2 border-white border-t-transparent"></div>
                      <span>Creando...</span>
                    </>
                  ) : (
                    <span>Guardar Tienda</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}

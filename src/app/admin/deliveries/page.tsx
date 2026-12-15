'use client'

import { useState, useEffect, useRef } from 'react'
import { uploadImage, createDelivery, getAllDeliveries, updateDelivery, deleteDelivery } from '@/lib/database'
import { Delivery, DeliveryAvailabilityMode } from '@/types'
import { isDeliveryAvailable, isDeliveryOnRequest, getDeliveryAvailabilityMode, getDeliveryStatusDescription } from '@/lib/store-utils'
import AdminDeliveriesLiveMap from '@/components/AdminDeliveriesLiveMap'

// Función para normalizar números de teléfono
const normalizePhone = (phone: string): string => {
  // Remover todos los caracteres no numéricos excepto el +
  let normalized = phone.replace(/[^\d+]/g, '');

  // Si empieza con +593, convertir a formato local
  if (normalized.startsWith('+593')) {
    normalized = '0' + normalized.substring(4); // +593 97 -> 097
  } else if (normalized.startsWith('593')) {
    normalized = '0' + normalized.substring(3); // 593 97 -> 097
  }

  return normalized;
};

export default function DeliveriesAdmin() {
  const [deliveries, setDeliveries] = useState<Delivery[]>([])
  const [activeTab, setActiveTab] = useState<'list' | 'map'>('list')
  const [loading, setLoading] = useState(true)
  const [showAddModal, setShowAddModal] = useState(false)
  const [showEditModal, setShowEditModal] = useState(false)
  const [editingDelivery, setEditingDelivery] = useState<Delivery | null>(null)
  const [formData, setFormData] = useState({
    nombres: '',
    celular: '',
    email: '',
    estado: 'activo' as 'activo' | 'inactivo',
    availabilityMode: 'auto' as DeliveryAvailabilityMode,
    scheduleEnabled: false,
    emailNotificationsEnabled: false,
    schedules: [] as Array<{
      id: string
      days: string[]
      startTime: string
      endTime: string
    }>
  })
  const [currentSchedule, setCurrentSchedule] = useState({
    days: [] as string[],
    startTime: '09:00',
    endTime: '18:00'
  })
  const [selectedImage, setSelectedImage] = useState<File | null>(null)
  const [previewImage, setPreviewImage] = useState<string | null>(null)
  const [uploadingImage, setUploadingImage] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    loadDeliveries()
  }, [])

  const loadDeliveries = async () => {
    try {
      setLoading(true)
      const fetchedDeliveries = await getAllDeliveries()
      setDeliveries(fetchedDeliveries)
    } catch (error) {
      console.error('Error loading deliveries:', error)
    } finally {
      setLoading(false)
    }
  }

  const handleCopyTelegramLink = async (deliveryId: string) => {
    const telegramLink = `https://t.me/fuddi_delivery_bot?start=${deliveryId}`
    try {
      await navigator.clipboard.writeText(telegramLink)
      setCopiedId(deliveryId)
      setTimeout(() => setCopiedId(null), 2000) // Reset after 2 seconds
    } catch (error) {
      console.error('Error copying link:', error)
      // Fallback for older browsers
      const textArea = document.createElement('textarea')
      textArea.value = telegramLink
      document.body.appendChild(textArea)
      textArea.select()
      document.execCommand('copy')
      document.body.removeChild(textArea)
      setCopiedId(deliveryId)
      setTimeout(() => setCopiedId(null), 2000)
    }
  }

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      // Validar tipo de archivo
      if (!file.type.startsWith('image/')) {
        setErrors({ ...errors, image: 'Solo se permiten archivos de imagen' })
        return
      }

      // Validar tamaño (máximo 5MB)
      if (file.size > 5 * 1024 * 1024) {
        setErrors({ ...errors, image: 'La imagen debe ser menor a 5MB' })
        return
      }

      setSelectedImage(file)
      setErrors({ ...errors, image: '' })

      // Crear preview
      const reader = new FileReader()
      reader.onload = (e) => {
        setPreviewImage(e.target?.result as string)
      }
      reader.readAsDataURL(file)
    }
  }

  const validateForm = () => {
    const newErrors: Record<string, string> = {}

    if (!formData.nombres.trim()) {
      newErrors.nombres = 'El nombre es obligatorio'
    }

    if (!formData.celular.trim()) {
      newErrors.celular = 'El celular es obligatorio'
    } else {
      const normalizedPhone = normalizePhone(formData.celular.trim());
      if (!/^09\d{8}$/.test(normalizedPhone)) {
        newErrors.celular = 'El celular debe tener 10 dígitos y empezar con 09'
      }
    }

    if (!formData.email.trim()) {
      newErrors.email = 'El email es obligatorio'
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email)) {
      newErrors.email = 'Email inválido'
    }

    setErrors(newErrors)
    return Object.keys(newErrors).length === 0
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!validateForm()) return

    try {
      setSubmitting(true)

      // Subir imagen si está seleccionada
      let fotoUrl = ''
      if (selectedImage) {
        setUploadingImage(true)
        try {
          fotoUrl = await uploadImage(selectedImage, 'deliveries')
        } catch (error) {
          console.error('Error uploading image:', error)
          setErrors({ ...errors, image: 'Error al subir la imagen' })
          return
        } finally {
          setUploadingImage(false)
        }
      }

      const deliveryData: any = {
        nombres: formData.nombres.trim(),
        celular: normalizePhone(formData.celular.trim()),
        email: formData.email.trim(),
        estado: formData.estado,
        availabilityMode: formData.availabilityMode,
        emailNotificationsEnabled: formData.emailNotificationsEnabled,
        fechaRegistro: new Date().toISOString()
      }

      if (formData.availabilityMode === 'schedule') {
        deliveryData.scheduleAvailability = {
          enabled: true,
          schedules: formData.schedules
        }
      } else {
        deliveryData.scheduleAvailability = {
          enabled: false,
          schedules: []
        }
      }

      // Solo agregar fotoUrl si existe
      if (fotoUrl) {
        deliveryData.fotoUrl = fotoUrl;
      }

      // Guardar en Firebase
      const deliveryId = await createDelivery(deliveryData)
      // Recargar la lista
      await loadDeliveries()

      // Limpiar formulario
      setFormData({
        nombres: '',
        celular: '',
        email: '',
        estado: 'activo',
        availabilityMode: 'auto',
        scheduleEnabled: false,
        emailNotificationsEnabled: false,
        schedules: []
      })
      setCurrentSchedule({ days: [], startTime: '09:00', endTime: '18:00' })
      setSelectedImage(null)
      setPreviewImage(null)
      setShowAddModal(false)
      setErrors({})

    } catch (error) {
      console.error('Error creating delivery:', error)
      setErrors({ ...errors, submit: 'Error al crear el delivery' })
    } finally {
      setSubmitting(false)
    }
  }


  const handleToggleManualStatus = async (delivery: Delivery) => {
    if (!delivery.id) return
    setTogglingId(delivery.id)
    try {
      const current = delivery.manualStatus
      // Ciclo: null (Auto) → inactive (Forzar No disponible) → active (Forzar Disponible) → null
      let next: 'active' | 'inactive' | null
      if (current === null || current === undefined) {
        next = 'inactive'
      } else if (current === 'inactive') {
        next = 'active'
      } else {
        next = null
      }
      await updateDelivery(delivery.id, { manualStatus: next } as any)
      setDeliveries(prev => prev.map(d =>
        d.id === delivery.id ? { ...d, manualStatus: next } : d
      ))
    } catch (error) {
      console.error('Error toggling delivery manual status:', error)
    } finally {
      setTogglingId(null)
    }
  }

  const handleToggleEmailNotifications = async (delivery: Delivery) => {
    if (!delivery.id) return
    setTogglingId(delivery.id)
    try {
      const next = !delivery.emailNotificationsEnabled
      await updateDelivery(delivery.id, { emailNotificationsEnabled: next })
      setDeliveries(prev => prev.map(d =>
        d.id === delivery.id ? { ...d, emailNotificationsEnabled: next } : d
      ))
    } catch (error) {
      console.error('Error toggling delivery email notifications:', error)
    } finally {
      setTogglingId(null)
    }
  }

  const handleEditDelivery = (delivery: Delivery) => {
    setEditingDelivery(delivery)
    const effectiveMode = getDeliveryAvailabilityMode(delivery)
    setFormData({
      nombres: delivery.nombres,
      celular: delivery.celular,
      email: delivery.email,
      estado: delivery.estado,
      availabilityMode: effectiveMode,
      scheduleEnabled: effectiveMode === 'schedule',
      emailNotificationsEnabled: delivery.emailNotificationsEnabled || false,
      schedules: delivery.scheduleAvailability?.schedules || []
    })
    setCurrentSchedule({ days: [], startTime: '09:00', endTime: '18:00' })
    setPreviewImage(delivery.fotoUrl || null)
    setShowEditModal(true)
  }

  const handleUpdateDelivery = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!validateForm() || !editingDelivery) return

    try {
      setSubmitting(true)

      // Subir imagen si está seleccionada
      let fotoUrl = editingDelivery.fotoUrl || ''
      if (selectedImage) {
        setUploadingImage(true)
        try {
          fotoUrl = await uploadImage(selectedImage, 'deliveries')
        } catch (error) {
          console.error('Error uploading image:', error)
          setErrors({ ...errors, image: 'Error al subir la imagen' })
          return
        } finally {
          setUploadingImage(false)
        }
      }

      const updateData: Partial<Delivery> = {
        nombres: formData.nombres.trim(),
        celular: normalizePhone(formData.celular),
        email: formData.email.trim(),
        estado: formData.estado,
        availabilityMode: formData.availabilityMode,
        emailNotificationsEnabled: formData.emailNotificationsEnabled,
        scheduleAvailability: formData.availabilityMode === 'schedule' ? {
          enabled: true,
          schedules: formData.schedules
        } : {
          enabled: false,
          schedules: []
        }
      }

      // Solo incluir fotoUrl si ha cambiado
      if (selectedImage || fotoUrl !== editingDelivery.fotoUrl) {
        updateData.fotoUrl = fotoUrl || undefined
      }

      await updateDelivery(editingDelivery.id!, updateData)

      // Recargar la lista
      await loadDeliveries()

      // Limpiar formulario
      setFormData({
        nombres: '',
        celular: '',
        email: '',
        estado: 'activo',
        availabilityMode: 'auto',
        scheduleEnabled: false,
        emailNotificationsEnabled: false,
        schedules: []
      })
      setCurrentSchedule({ days: [], startTime: '09:00', endTime: '18:00' })
      setSelectedImage(null)
      setPreviewImage(null)
      setShowEditModal(false)
      setEditingDelivery(null)
      setErrors({})

    } catch (error) {
      console.error('Error updating delivery:', error)
      setErrors({ ...errors, submit: 'Error al actualizar el delivery' })
    } finally {
      setSubmitting(false)
    }
  }

  const handleDeleteDelivery = async (delivery: Delivery) => {
    if (window.confirm(`¿Estás seguro de que quieres eliminar a ${delivery.nombres}?`)) {
      try {
        await deleteDelivery(delivery.id!)
        await loadDeliveries()
      } catch (error) {
        console.error('Error deleting delivery:', error)
        alert('Error al eliminar el delivery')
      }
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-red-600"></div>
          <p className="mt-4 text-gray-600">Cargando deliveries...</p>
        </div>
      </div>
    )
  }

  const renderScheduleEditor = () => (
    <div className="pt-4 border-t border-gray-200 mt-4">
      <div className="mb-3">
        <h4 className="text-sm font-medium text-gray-900 border-none">Modalidad de Disponibilidad</h4>
        <p className="text-xs text-gray-500">Define cómo se gestiona la disponibilidad de este repartidor</p>
      </div>

      <div className="grid grid-cols-1 gap-2 mb-4">
        {[
          {
            value: 'auto' as DeliveryAvailabilityMode,
            title: 'Siempre disponible',
            desc: 'Sin restricción de horario mientras esté activo',
            icon: 'bi-check-circle-fill text-green-600'
          },
          {
            value: 'schedule' as DeliveryAvailabilityMode,
            title: 'Por horario fijo',
            desc: 'Disponible automáticamente según días y horas',
            icon: 'bi-clock-fill text-blue-600'
          },
          {
            value: 'on_request' as DeliveryAvailabilityMode,
            title: 'Por solicitud (Confirmar antes)',
            desc: 'No tiene horario fijo; se consulta disponibilidad antes de confirmar',
            icon: 'bi-telephone-outbound-fill text-purple-600'
          }
        ].map((option) => {
          const isSelected = formData.availabilityMode === option.value
          return (
            <button
              key={option.value}
              type="button"
              onClick={() =>
                setFormData({
                  ...formData,
                  availabilityMode: option.value,
                  scheduleEnabled: option.value === 'schedule'
                })
              }
              className={`w-full text-left p-3 rounded-lg border transition-all flex items-start gap-3 ${
                isSelected
                  ? 'border-red-500 bg-red-50/50 ring-1 ring-red-500/30'
                  : 'border-gray-200 bg-white hover:bg-gray-50'
              }`}
            >
              <i className={`bi ${option.icon} mt-0.5 text-base`}></i>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium text-gray-900">{option.title}</div>
                <div className="text-xs text-gray-500">{option.desc}</div>
              </div>
              <div
                className={`w-4 h-4 mt-0.5 rounded-full border flex items-center justify-center ${
                  isSelected ? 'border-red-600 bg-red-600' : 'border-gray-300'
                }`}
              >
                {isSelected && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
              </div>
            </button>
          )
        })}
      </div>

      {formData.availabilityMode === 'on_request' && (
        <div className="p-3 rounded-lg border border-purple-200 bg-purple-50 text-xs text-purple-800 flex items-start gap-2">
          <i className="bi bi-info-circle-fill text-purple-600 mt-0.5"></i>
          <div>
            Las zonas asignadas solo a este repartidor se evaluarán como <strong>Por solicitud</strong>. Cuando un cliente pregunte por envío a esas zonas, el asistente indicará que primero se debe consultar disponibilidad y preguntará para qué día y hora lo necesita.
          </div>
        </div>
      )}

      {formData.availabilityMode === 'schedule' && (
        <div className="p-4 border border-gray-200 rounded-lg bg-gray-50 space-y-4">
          {formData.schedules.length > 0 && (
            <div className="space-y-2">
              {formData.schedules.map((schedule, idx) => (
                <div key={idx} className="flex justify-between items-center bg-white p-3 rounded border shadow-sm">
                  <div>
                    <div className="flex flex-wrap gap-1 mb-1">
                      {schedule.days.map(d => {
                        const dayName = ({ Monday: 'Lun', Tuesday: 'Mar', Wednesday: 'Mié', Thursday: 'Jue', Friday: 'Vie', Saturday: 'Sáb', Sunday: 'Dom' } as Record<string, string>)[d] || d;
                        return (
                          <span key={d} className="text-[10px] bg-red-100 text-red-800 px-1.5 py-0.5 rounded font-bold uppercase">
                            {dayName}
                          </span>
                        );
                      })}
                    </div>
                    <div className="text-sm text-gray-700 font-medium">
                      <i className="bi bi-clock me-1 text-gray-400"></i>
                      {schedule.startTime} - {schedule.endTime}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setFormData(prev => ({
                        ...prev,
                        schedules: prev.schedules.filter((_, i) => i !== idx)
                      }));
                    }}
                    className="text-gray-400 hover:text-red-600 transition-colors p-2"
                  >
                    <i className="bi bi-trash"></i>
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="bg-white p-3 rounded border border-gray-200">
            <h5 className="text-xs font-semibold text-gray-700 mb-2 uppercase tracking-wide">Añadir horario</h5>
            <div className="flex flex-wrap gap-1.5 mb-3">
              {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(day => {
                const isSelected = currentSchedule.days.includes(day);
                const dayName = ({ Monday: 'Lun', Tuesday: 'Mar', Wednesday: 'Mié', Thursday: 'Jue', Friday: 'Vie', Saturday: 'Sáb', Sunday: 'Dom' } as Record<string, string>)[day];
                return (
                  <button
                    type="button"
                    key={day}
                    onClick={() => setCurrentSchedule(prev => ({
                      ...prev,
                      days: isSelected ? prev.days.filter(d => d !== day) : [...prev.days, day]
                    }))}
                    className={`px-2 py-1 text-[10px] sm:text-xs font-medium rounded-full border transition-colors ${isSelected ? 'bg-red-600 text-white border-red-600' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50'}`}
                  >
                    {dayName}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-3 mb-3">
              <div className="flex-1">
                <label className="block text-[10px] uppercase font-semibold text-gray-500 mb-1">Inicio</label>
                <input
                  type="time"
                  value={currentSchedule.startTime}
                  onChange={(e) => setCurrentSchedule(prev => ({ ...prev, startTime: e.target.value }))}
                  className="w-full text-sm border border-gray-300 rounded-lg px-2.5 py-1.5 focus:border-red-500 focus:ring-1 focus:ring-red-500 outline-none"
                />
              </div>
              <div className="flex-1">
                <label className="block text-[10px] uppercase font-semibold text-gray-500 mb-1">Fin</label>
                <input
                  type="time"
                  value={currentSchedule.endTime}
                  onChange={(e) => setCurrentSchedule(prev => ({ ...prev, endTime: e.target.value }))}
                  className="w-full text-sm border border-gray-300 rounded-lg px-2.5 py-1.5 focus:border-red-500 focus:ring-1 focus:ring-red-500 outline-none"
                />
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                if (currentSchedule.days.length === 0) return alert('Selecciona al menos un día');
                if (!currentSchedule.startTime || !currentSchedule.endTime) return alert('Completa las horas');
                setFormData(prev => ({
                  ...prev,
                  schedules: [...prev.schedules, { id: Date.now().toString(), ...currentSchedule }]
                }));
                setCurrentSchedule({ days: [], startTime: '09:00', endTime: '18:00' });
              }}
              className="w-full text-sm bg-gray-900 text-white font-medium py-2 rounded-lg hover:bg-black transition-colors"
            >
              <i className="bi bi-plus-circle me-1.5"></i> Agregar Horario
            </button>
          </div>
        </div>
      )}
    </div>
  )

  const sortedDeliveries = [...deliveries].sort((a, b) => {
    const getScore = (d: Delivery) => {
      if (d.estado === 'inactivo') return 0;
      if (isDeliveryAvailable(d)) return 3; // Disponible
      if (isDeliveryOnRequest(d)) return 2; // Por solicitud
      return 1; // No disponible
    };
    const scoreA = getScore(a);
    const scoreB = getScore(b);
    if (scoreA !== scoreB) return scoreB - scoreA;
    return a.nombres.localeCompare(b.nombres);
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap justify-between items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">
            <i className="bi bi-scooter me-2"></i>
            Gestión de Deliveries
          </h1>
          <p className="text-gray-600 mt-1">Administra y monitorea en vivo a los repartidores de la plataforma</p>
        </div>
        <div className="flex items-center gap-3">
          <div className="inline-flex rounded-full bg-gray-100 p-1 border border-gray-200">
            <button
              type="button"
              onClick={() => setActiveTab('list')}
              className={`px-4 py-1.5 rounded-full text-xs font-bold transition-colors ${
                activeTab === 'list'
                  ? 'bg-white text-gray-900 shadow-sm'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <i className="bi bi-list-ul me-1.5"></i>
              Lista
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('map')}
              className={`px-4 py-1.5 rounded-full text-xs font-bold transition-colors inline-flex items-center gap-1.5 ${
                activeTab === 'map'
                  ? 'bg-[#465945] text-white shadow-sm'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${activeTab === 'map' ? 'bg-emerald-300 animate-pulse' : 'bg-emerald-500'}`} />
              Mapa en Vivo
            </button>
          </div>
          <button
            onClick={() => setShowAddModal(true)}
            className="bg-[#C11640] text-white px-4 py-2 rounded-full text-sm font-bold hover:bg-[#A31135] transition-colors"
          >
            <i className="bi bi-plus-circle me-2"></i>
            Agregar Delivery
          </button>
        </div>
      </div>

      {activeTab === 'map' ? (
        <AdminDeliveriesLiveMap />
      ) : (
      /* Lista de Deliveries */
      <div className="bg-white rounded-lg shadow-sm border overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200">
          <h2 className="text-lg font-medium text-gray-900">
            Deliveries Registrados ({deliveries.length})
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Delivery
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Contacto
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Estado
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Fecha Registro
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Telegram
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Acciones
                </th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {sortedDeliveries.map((delivery) => (
                <tr key={delivery.id} className="hover:bg-gray-50">
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="flex items-center">
                      <div className="h-10 w-10 flex-shrink-0">
                        {delivery.fotoUrl ? (
                          <img
                            className="h-10 w-10 rounded-full object-cover"
                            src={delivery.fotoUrl}
                            alt={delivery.nombres}
                          />
                        ) : (
                          <div className="h-10 w-10 rounded-full bg-gray-300 flex items-center justify-center">
                            <i className="bi bi-person text-gray-600"></i>
                          </div>
                        )}
                      </div>
                      <div className="ml-4">
                        <div className="text-sm font-medium text-gray-900">
                          {delivery.nombres}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm text-gray-900">{delivery.celular}</div>
                    <div className="text-sm text-gray-500 flex items-center gap-1.5">
                      {delivery.email}
                      {delivery.emailNotificationsEnabled ? (
                        <span className="inline-flex items-center" title="Notificaciones por correo activadas">
                          <i className="bi bi-envelope-check-fill text-green-600 text-sm"></i>
                        </span>
                      ) : (
                        <span className="inline-flex items-center opacity-40" title="Notificaciones por correo desactivadas">
                          <i className="bi bi-envelope text-gray-400 text-sm"></i>
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    {/* Smart status badge */}
                    <div className="flex flex-col gap-1">
                      <span className={`inline-flex items-center gap-1.5 px-2 py-1 text-xs font-semibold rounded-full ${delivery.estado === 'inactivo'
                        ? 'bg-gray-100 text-gray-500'
                        : isDeliveryAvailable(delivery)
                          ? 'bg-green-100 text-green-800'
                          : isDeliveryOnRequest(delivery)
                            ? 'bg-purple-100 text-purple-800'
                            : 'bg-red-100 text-red-700'
                        }`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${delivery.estado === 'inactivo'
                          ? 'bg-gray-400'
                          : isDeliveryAvailable(delivery)
                            ? 'bg-green-500 animate-pulse'
                            : isDeliveryOnRequest(delivery)
                              ? 'bg-purple-500'
                              : 'bg-red-500'
                          }`} />
                        {delivery.estado === 'inactivo'
                          ? 'Inactivo'
                          : isDeliveryAvailable(delivery)
                            ? 'Disponible'
                            : isDeliveryOnRequest(delivery)
                              ? 'Por solicitud'
                              : 'No disponible'}
                      </span>
                      <span className="text-[10px] text-gray-400">{getDeliveryStatusDescription(delivery)}</span>
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                    {new Date(delivery.fechaRegistro).toLocaleDateString('es-ES')}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    {delivery.telegramChatId ? (
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800">
                        <i className="bi bi-telegram me-1"></i>
                        Vinculado
                      </span>
                    ) : (
                      <button
                        onClick={() => handleCopyTelegramLink(delivery.id)}
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium transition-colors ${
                          copiedId === delivery.id
                            ? 'bg-green-100 text-green-800'
                            : 'bg-gray-100 text-gray-800 hover:bg-blue-100 hover:text-blue-900'
                        }`}
                        title={copiedId === delivery.id ? '¡Enlace copiado!' : 'Haz clic para copiar el enlace de Telegram'}
                      >
                        <i className={`bi ${copiedId === delivery.id ? 'bi-check' : 'bi-telegram'} me-1`}></i>
                        {copiedId === delivery.id ? 'Copiado' : 'Vincular'}
                      </button>
                    )}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm font-medium">
                    <div className="flex items-center space-x-2">
                      <button
                        onClick={() => handleEditDelivery(delivery)}
                        className="text-blue-600 hover:text-blue-900"
                        title="Editar delivery"
                      >
                        <i className="bi bi-pencil"></i>
                      </button>

                      {/* Tri-state manual availability toggle */}
                      {delivery.estado === 'activo' && (
                        <button
                          onClick={() => handleToggleManualStatus(delivery)}
                          disabled={togglingId === delivery.id}
                          title={
                            delivery.manualStatus === null || delivery.manualStatus === undefined
                              ? 'Modo automático (según horario) — click para forzar No disponible'
                              : delivery.manualStatus === 'inactive'
                                ? 'Forzado: No disponible — click para forzar Disponible'
                                : 'Forzado: Disponible — click para volver a automático'
                          }
                          className={`p-1 rounded transition-colors disabled:opacity-50 ${delivery.manualStatus === 'active'
                            ? 'text-green-600 hover:text-green-800'
                            : delivery.manualStatus === 'inactive'
                              ? 'text-red-500 hover:text-red-700'
                              : 'text-gray-400 hover:text-gray-600'
                            }`}
                        >
                          <i className={`bi ${delivery.manualStatus === 'active'
                            ? 'bi-unlock-fill'
                            : delivery.manualStatus === 'inactive'
                              ? 'bi-lock-fill'
                              : 'bi-clock-fill'
                            }`} />
                        </button>
                      )}

                      {/* Toggle email notifications */}
                      <button
                        onClick={() => handleToggleEmailNotifications(delivery)}
                        disabled={togglingId === delivery.id}
                        title={
                          delivery.emailNotificationsEnabled
                            ? 'Notificaciones por correo activadas — click para desactivar'
                            : 'Notificaciones por correo desactivadas — click para activar'
                        }
                        className={`p-1 rounded transition-colors disabled:opacity-50 ${delivery.emailNotificationsEnabled
                          ? 'text-green-600 hover:text-green-800'
                          : 'text-gray-400 hover:text-gray-600'
                          }`}
                      >
                        <i className={`bi ${delivery.emailNotificationsEnabled
                          ? 'bi-envelope-check-fill'
                          : 'bi-envelope-slash'
                          }`} />
                      </button>

                      <button
                        onClick={() => handleDeleteDelivery(delivery)}
                        className="text-red-600 hover:text-red-900"
                        title="Eliminar delivery"
                      >
                        <i className="bi bi-trash"></i>
                      </button>
                    </div>
                  </td>
                </tr>
              ))}

              {deliveries.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-6 py-12 text-center">
                    <div className="text-gray-500">
                      <i className="bi bi-scooter text-4xl mb-4"></i>
                      <p className="text-lg">No hay deliveries registrados</p>
                      <p className="text-sm">Comienza agregando el primer delivery</p>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {/* Modal para Agregar Delivery */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg max-w-md w-full max-h-[90vh] overflow-y-auto">
            <div className="p-6">
              <div className="flex justify-between items-center mb-6">
                <h3 className="text-lg font-semibold text-gray-900">
                  <i className="bi bi-plus-circle me-2"></i>
                  Agregar Nuevo Delivery
                </h3>
                <button
                  onClick={() => {
                    setShowAddModal(false)
                    setFormData({ nombres: '', celular: '', email: '', estado: 'activo', availabilityMode: 'auto', scheduleEnabled: false, emailNotificationsEnabled: false, schedules: [] })
                    setSelectedImage(null)
                    setPreviewImage(null)
                    setErrors({})
                  }}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <i className="bi bi-x-lg"></i>
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                {/* Foto de Perfil */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Foto de Perfil (Opcional)
                  </label>
                  <div className="flex items-center space-x-4">
                    <div className="h-16 w-16 flex-shrink-0">
                      {previewImage ? (
                        <img
                          src={previewImage}
                          alt="Preview"
                          className="h-16 w-16 rounded-full object-cover border-2 border-gray-300"
                        />
                      ) : (
                        <div className="h-16 w-16 rounded-full bg-gray-200 flex items-center justify-center">
                          <i className="bi bi-person text-2xl text-gray-400"></i>
                        </div>
                      )}
                    </div>
                    <div>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="px-3 py-1 border border-gray-300 rounded text-sm hover:bg-gray-50"
                      >
                        <i className="bi bi-camera me-1"></i>
                        Seleccionar
                      </button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*"
                        onChange={handleImageSelect}
                        className="hidden"
                      />
                    </div>
                  </div>
                  {errors.image && (
                    <p className="text-red-500 text-xs mt-1">{errors.image}</p>
                  )}
                </div>

                {/* Nombres */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Nombres Completos *
                  </label>
                  <input
                    type="text"
                    value={formData.nombres}
                    onChange={(e) => setFormData({ ...formData, nombres: e.target.value })}
                    className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-red-500 focus:border-red-500 ${errors.nombres ? 'border-red-500' : 'border-gray-300'
                      }`}
                    placeholder="Juan Pérez Rodríguez"
                  />
                  {errors.nombres && (
                    <p className="text-red-500 text-xs mt-1">{errors.nombres}</p>
                  )}
                </div>

                {/* Celular */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Celular *
                  </label>
                  <input
                    type="tel"
                    value={formData.celular}
                    onChange={(e) => {
                      const normalizedValue = normalizePhone(e.target.value);
                      setFormData({ ...formData, celular: normalizedValue });
                    }}
                    className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-red-500 focus:border-red-500 ${errors.celular ? 'border-red-500' : 'border-gray-300'
                      }`}
                    placeholder="0987654321 o +593 97 869 7867"
                  />
                  {errors.celular && (
                    <p className="text-red-500 text-xs mt-1">{errors.celular}</p>
                  )}
                  <p className="text-xs text-gray-500 mt-1">
                    Acepta formatos: 0987654321 o +593 97 869 7867
                  </p>
                </div>

                {/* Email */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Email *
                  </label>
                  <input
                    type="email"
                    value={formData.email}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-red-500 focus:border-red-500 ${errors.email ? 'border-red-500' : 'border-gray-300'
                      }`}
                    placeholder="juan@example.com"
                  />
                  {errors.email && (
                    <p className="text-red-500 text-xs mt-1">{errors.email}</p>
                  )}
                </div>

                {/* Estado */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Estado *
                  </label>
                  <select
                    value={formData.estado}
                    onChange={(e) => setFormData({ ...formData, estado: e.target.value as 'activo' | 'inactivo' })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-red-500 focus:border-red-500"
                  >
                    <option value="activo">Activo</option>
                    <option value="inactivo">Inactivo</option>
                  </select>
                </div>

                {/* Notificaciones por Correo */}
                <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg border border-gray-200">
                  <div>
                    <span className="text-sm font-medium text-gray-900 block">Notificaciones por correo</span>
                    <span className="text-xs text-gray-500 block">Habilitar aviso de pedidos asignados</span>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      className="sr-only peer"
                      checked={formData.emailNotificationsEnabled}
                      onChange={(e) => setFormData({ ...formData, emailNotificationsEnabled: e.target.checked })}
                    />
                    <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-red-600"></div>
                  </label>
                </div>

                {renderScheduleEditor()}

                {errors.submit && (
                  <div className="text-red-500 text-sm text-center">
                    {errors.submit}
                  </div>
                )}

                {/* Botones */}
                <div className="flex space-x-3 pt-4">
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddModal(false)
                      setFormData({ nombres: '', celular: '', email: '', estado: 'activo', availabilityMode: 'auto', scheduleEnabled: false, emailNotificationsEnabled: false, schedules: [] })
                      setSelectedImage(null)
                      setPreviewImage(null)
                      setErrors({})
                    }}
                    className="flex-1 px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || uploadingImage}
                    className="flex-1 px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    {submitting || uploadingImage ? (
                      <>
                        <i className="bi bi-arrow-clockwise animate-spin me-2"></i>
                        {uploadingImage ? 'Subiendo...' : 'Guardando...'}
                      </>
                    ) : (
                      <>
                        <i className="bi bi-check-circle me-2"></i>
                        Crear Delivery
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Modal para Editar Delivery */}
      {showEditModal && editingDelivery && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg max-w-md w-full max-h-[90vh] overflow-y-auto">
            <div className="p-6">
              <div className="flex justify-between items-center mb-6">
                <h3 className="text-lg font-semibold text-gray-900">
                  <i className="bi bi-pencil me-2"></i>
                  Editar Delivery
                </h3>
                <button
                  onClick={() => {
                    setShowEditModal(false)
                    setEditingDelivery(null)
                    setFormData({ nombres: '', celular: '', email: '', estado: 'activo', availabilityMode: 'auto', scheduleEnabled: false, emailNotificationsEnabled: false, schedules: [] })
                    setSelectedImage(null)
                    setPreviewImage(null)
                    setErrors({})
                  }}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <i className="bi bi-x-lg"></i>
                </button>
              </div>

              <form onSubmit={handleUpdateDelivery} className="space-y-4">
                {/* Foto de Perfil */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Foto de Perfil (Opcional)
                  </label>
                  <div className="flex items-center space-x-4">
                    <div className="h-16 w-16 flex-shrink-0">
                      {previewImage ? (
                        <img
                          src={previewImage}
                          alt="Preview"
                          className="h-16 w-16 rounded-full object-cover border-2 border-gray-300"
                        />
                      ) : (
                        <div className="h-16 w-16 rounded-full bg-gray-200 flex items-center justify-center">
                          <i className="bi bi-person text-2xl text-gray-400"></i>
                        </div>
                      )}
                    </div>
                    <div>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="px-3 py-1 border border-gray-300 rounded text-sm hover:bg-gray-50"
                      >
                        <i className="bi bi-camera me-1"></i>
                        Cambiar
                      </button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*"
                        onChange={handleImageSelect}
                        className="hidden"
                      />
                    </div>
                  </div>
                  {errors.image && (
                    <p className="text-red-500 text-xs mt-1">{errors.image}</p>
                  )}
                </div>

                {/* Nombres */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Nombres Completos *
                  </label>
                  <input
                    type="text"
                    value={formData.nombres}
                    onChange={(e) => setFormData({ ...formData, nombres: e.target.value })}
                    className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-red-500 focus:border-red-500 ${errors.nombres ? 'border-red-500' : 'border-gray-300'
                      }`}
                    placeholder="Juan Pérez Rodríguez"
                  />
                  {errors.nombres && (
                    <p className="text-red-500 text-xs mt-1">{errors.nombres}</p>
                  )}
                </div>

                {/* Celular */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Celular *
                  </label>
                  <input
                    type="tel"
                    value={formData.celular}
                    onChange={(e) => setFormData({ ...formData, celular: normalizePhone(e.target.value) })}
                    className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-red-500 focus:border-red-500 ${errors.celular ? 'border-red-500' : 'border-gray-300'
                      }`}
                    placeholder="0987654321"
                  />
                  {errors.celular && (
                    <p className="text-red-500 text-xs mt-1">{errors.celular}</p>
                  )}
                </div>

                {/* Email */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Email *
                  </label>
                  <input
                    type="email"
                    value={formData.email}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-red-500 focus:border-red-500 ${errors.email ? 'border-red-500' : 'border-gray-300'
                      }`}
                    placeholder="juan@example.com"
                  />
                  {errors.email && (
                    <p className="text-red-500 text-xs mt-1">{errors.email}</p>
                  )}
                </div>

                {/* Estado */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    Estado *
                  </label>
                  <select
                    value={formData.estado}
                    onChange={(e) => setFormData({ ...formData, estado: e.target.value as 'activo' | 'inactivo' })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-red-500 focus:border-red-500"
                  >
                    <option value="activo">Activo</option>
                    <option value="inactivo">Inactivo</option>
                  </select>
                </div>

                {/* Notificaciones por Correo */}
                <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg border border-gray-200">
                  <div>
                    <span className="text-sm font-medium text-gray-900 block">Notificaciones por correo</span>
                    <span className="text-xs text-gray-500 block">Habilitar aviso de pedidos asignados</span>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      className="sr-only peer"
                      checked={formData.emailNotificationsEnabled}
                      onChange={(e) => setFormData({ ...formData, emailNotificationsEnabled: e.target.checked })}
                    />
                    <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-red-600"></div>
                  </label>
                </div>

                {renderScheduleEditor()}

                {errors.submit && (
                  <div className="text-red-500 text-sm text-center">
                    {errors.submit}
                  </div>
                )}

                {/* Botones */}
                <div className="flex space-x-3 pt-4">
                  <button
                    type="button"
                    onClick={() => {
                      setShowEditModal(false)
                      setEditingDelivery(null)
                      setFormData({ nombres: '', celular: '', email: '', estado: 'activo', availabilityMode: 'auto', scheduleEnabled: false, emailNotificationsEnabled: false, schedules: [] })
                      setSelectedImage(null)
                      setPreviewImage(null)
                      setErrors({})
                    }}
                    className="flex-1 px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || uploadingImage}
                    className="flex-1 px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    {submitting || uploadingImage ? (
                      <>
                        <i className="bi bi-arrow-clockwise animate-spin me-2"></i>
                        {uploadingImage ? 'Subiendo...' : 'Actualizando...'}
                      </>
                    ) : (
                      <>
                        <i className="bi bi-check-circle me-2"></i>
                        Actualizar Delivery
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

"use client"

import React, { useState, useEffect } from 'react'
import { Business, Delivery, CoverageGroup, CoverageZone, BusinessZoneFeeConfig, BankAccount } from '@/types'
import {
    uploadImage,
    searchDeliveryByPhone,
    createDelivery,
    getCoverageGroups,
    getCoverageZoneForLocation,
    getDeliveriesByBusiness,
    linkDeliveryToBusiness,
    unlinkDeliveryFromBusiness,
    getCoverageZones,
    getCoverageZonesByGroup
} from '@/lib/database'
import { optimizeImage } from '@/lib/image-utils'
import { GoogleMap, useCurrentLocation } from './GoogleMap'
import { PaymentMethodsConfig, FUDDI_BANK_ACCOUNTS } from './PaymentMethodsConfig'

export { FUDDI_BANK_ACCOUNTS }

type StoreSettingsSection = 'identity' | 'contact' | 'schedule' | 'delivery_pickup' | 'payment_methods'

interface BusinessProfileEditorProps {
    business: Business
    onSave: (updatedBusiness: Partial<Business>) => Promise<void>
    onCancel: () => void
    saving?: boolean
}

function ToggleSwitch({
    checked,
    onChange,
    label,
}: {
    checked: boolean
    onChange: () => void
    label: string
}) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={label}
            onClick={onChange}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-[#C11640]/30 ${
                checked ? 'bg-[#465945]' : 'bg-[#E8E1D3]'
            }`}
        >
            <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
                    checked ? 'translate-x-6' : 'translate-x-1'
                }`}
            />
        </button>
    )
}

const INPUT_CLASS =
    'w-full px-3.5 py-2.5 bg-[#F9F5E9]/70 border border-[#E8E1D3] rounded-xl focus:bg-white focus:ring-2 focus:ring-[#C11640]/20 focus:border-[#C11640] outline-none transition-all font-semibold text-sm text-[#1F1A17] placeholder:text-[#6E655D]/60'

const LABEL_CLASS =
    'block text-[11px] font-bold uppercase tracking-wider text-[#6E655D] mb-1.5'

export const BusinessProfileEditor: React.FC<BusinessProfileEditorProps> = ({
    business,
    onSave,
    onCancel,
    saving = false
}) => {
    const [formData, setFormData] = useState({
        name: business.name || '',
        username: business.username || '',
        description: business.description || '',
        phone: business.phone || '',
        email: business.email || '',
        category: business.category || '',
        businessType: (business.businessType || 'food_store') as 'food_store' | 'distributor',
        isActive: business.isActive ?? true,
        isHidden: business.isHidden ?? false,
        deliveryTime: business.defaultDeliveryTime ?? business.deliveryTime ?? 30,
        defaultDeliveryId: business.defaultDeliveryId || '',
        deliveryAssignmentMode: (business.deliveryAssignmentMode || 'manual') as 'auto' | 'manual',
        groupId: business.groupId || '',
        zoneId: business.zoneId || '',
        pickupSettings: business.pickupSettings
            ? { restrictToPrevious: false, ...business.pickupSettings }
            : { enabled: false, restrictToPrevious: false, references: '', latlong: '', storePhotoUrl: '' }
    })

    const [coverageGroups, setCoverageGroups] = useState<CoverageGroup[]>([])
    const [availableZones, setAvailableZones] = useState<CoverageZone[]>([])
    const [loadingZones, setLoadingZones] = useState(false)
    const [storeDeliveries, setStoreDeliveries] = useState<Delivery[]>([])
    const [deliveryZoneConfigs, setDeliveryZoneConfigs] = useState<Record<string, BusinessZoneFeeConfig>>(() => {
        return business.deliveryZoneSettings?.zones || {}
    })

    const [schedule, setSchedule] = useState(business.schedule || {
        monday: { open: '09:00', close: '18:00', isOpen: true },
        tuesday: { open: '09:00', close: '18:00', isOpen: true },
        wednesday: { open: '09:00', close: '18:00', isOpen: true },
        thursday: { open: '09:00', close: '18:00', isOpen: true },
        friday: { open: '09:00', close: '18:00', isOpen: true },
        saturday: { open: '09:00', close: '18:00', isOpen: true },
        sunday: { open: '09:00', close: '18:00', isOpen: false }
    })

    const [logoPreview, setLogoPreview] = useState<string | null>(business.image || null)
    const [coverPreview, setCoverPreview] = useState<string | null>(business.coverImage || null)
    const [newLogo, setNewLogo] = useState<File | null>(null)
    const [newCover, setNewCover] = useState<File | null>(null)
    const [uploadingLogo, setUploadingLogo] = useState(false)
    const [uploadingCover, setUploadingCover] = useState(false)
    const [dragActiveLogo, setDragActiveLogo] = useState(false)
    const [dragActiveCover, setDragActiveCover] = useState(false)
    const [dragActivePickup, setDragActivePickup] = useState(false)
    const [uploadingPickupPhoto, setUploadingPickupPhoto] = useState(false)

    // Acordeón estilo Configuración (por defecto colapsado como en NotificationSettings)
    const [openSection, setOpenSection] = useState<StoreSettingsSection | null>(null)
    const [deliverySubSection, setDeliverySubSection] = useState<'delivery' | 'pickup'>('delivery')

    // Estado para Métodos de Pago y Cuentas Bancarias
    const [acceptsCash, setAcceptsCash] = useState<boolean>(business.paymentMethods?.cash ?? true)
    const [acceptsTransfer, setAcceptsTransfer] = useState<boolean>(business.paymentMethods?.transfer ?? true)
    const [bankAccountMode, setBankAccountMode] = useState<'fuddi' | 'custom'>(business.bankAccountMode || 'fuddi')
    const [bankAccounts, setBankAccounts] = useState<BankAccount[]>(() => {
        if (Array.isArray(business.bankAccounts) && business.bankAccounts.length > 0) {
            return business.bankAccounts
        }
        if (business.bankAccount && business.bankAccount.accountNumber) {
            return [{
                id: 'acc_1',
                bankName: business.bankAccount.bankName || 'Banco Pichincha',
                accountType: business.bankAccount.accountType || 'Ahorros',
                accountNumber: business.bankAccount.accountNumber || '',
                accountHolder: business.bankAccount.accountHolder || '',
                idNumber: (business.bankAccount as any).idNumber || '',
                notes: ''
            }]
        }
        return []
    })

    const { location: currentGeoLocation, loading: locating, getCurrentLocation } = useCurrentLocation()

    const days = [
        { key: 'monday', label: 'Lunes' },
        { key: 'tuesday', label: 'Martes' },
        { key: 'wednesday', label: 'Miércoles' },
        { key: 'thursday', label: 'Jueves' },
        { key: 'friday', label: 'Viernes' },
        { key: 'saturday', label: 'Sábado' },
        { key: 'sunday', label: 'Domingo' }
    ]

    const toggleSection = (section: StoreSettingsSection) => {
        setOpenSection((prev) => (prev === section ? null : section))
    }

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
        const { name, value } = e.target
        setFormData(prev => ({ ...prev, [name]: value }))
    }

    const handleLogoChange = (file: File) => {
        setNewLogo(file)
        setLogoPreview(URL.createObjectURL(file))
    }

    const handleCoverChange = (file: File) => {
        setNewCover(file)
        setCoverPreview(URL.createObjectURL(file))
    }

    const handleDragLogo = (e: React.DragEvent) => {
        e.preventDefault()
        e.stopPropagation()
        if (e.type === "dragenter" || e.type === "dragover") setDragActiveLogo(true)
        else if (e.type === "dragleave") setDragActiveLogo(false)
    }

    const handleDropLogo = (e: React.DragEvent) => {
        e.preventDefault()
        e.stopPropagation()
        setDragActiveLogo(false)
        if (e.dataTransfer.files && e.dataTransfer.files[0]) {
            handleLogoChange(e.dataTransfer.files[0])
        }
    }

    const handleDragCover = (e: React.DragEvent) => {
        e.preventDefault()
        e.stopPropagation()
        if (e.type === "dragenter" || e.type === "dragover") setDragActiveCover(true)
        else if (e.type === "dragleave") setDragActiveCover(false)
    }

    const handleDropCover = (e: React.DragEvent) => {
        e.preventDefault()
        e.stopPropagation()
        setDragActiveCover(false)
        if (e.dataTransfer.files && e.dataTransfer.files[0]) {
            handleCoverChange(e.dataTransfer.files[0])
        }
    }

    const handleScheduleChange = (day: string, field: 'open' | 'close' | 'isOpen', value: any) => {
        setSchedule(prev => ({
            ...prev,
            [day]: {
                ...prev[day],
                [field]: value
            }
        }))
    }

    const handlePickupChange = (field: string, value: any) => {
        setFormData(prev => ({
            ...prev,
            pickupSettings: {
                ...prev.pickupSettings,
                [field]: value
            }
        }))
    }

    const handlePickupLocationChange = (lat: number, lng: number) => {
        setFormData(prev => ({
            ...prev,
            pickupSettings: {
                ...prev.pickupSettings,
                latlong: `${lat}, ${lng}`
            }
        }))
    }

    const handlePickupPhotoChange = async (file: File) => {
        setUploadingPickupPhoto(true)
        try {
            const optimized = await optimizeImage(file, 800, 0.8)
            const path = `businesses/${business.id}/pickup_${Date.now()}.webp`
            const url = await uploadImage(optimized as any, path)
            setFormData(prev => ({
                ...prev,
                pickupSettings: {
                    ...prev.pickupSettings,
                    storePhotoUrl: url
                }
            }))
        } catch (error) {
            console.error('Error uploading pickup photo:', error)
            alert('Error al subir la foto del local')
        }
        setUploadingPickupPhoto(false)
    }

    useEffect(() => {
        const loadGroupsAndZones = async () => {
            try {
                const groups = await getCoverageGroups()
                setCoverageGroups(groups)
            } catch (error) {
                console.error('Error loading coverage groups:', error)
            }

            setLoadingZones(true)
            try {
                let z: CoverageZone[] = []
                if (business.groupId) {
                    z = await getCoverageZonesByGroup(business.groupId)
                }
                if (z.length === 0) {
                    const all = await getCoverageZones()
                    z = all.filter(item => !item.businessId && item.isActive)
                } else {
                    z = z.filter(item => item.isActive)
                }
                setAvailableZones(z)

                setDeliveryZoneConfigs(prev => {
                    const next = { ...prev }
                    z.forEach(zone => {
                        const adminFee = typeof zone.deliveryFee === 'number' ? zone.deliveryFee : 0
                        if (!next[zone.id]) {
                            next[zone.id] = {
                                zoneId: zone.id,
                                enabled: true,
                                customFee: adminFee
                            }
                        } else if (typeof next[zone.id].customFee !== 'number' || isNaN(next[zone.id].customFee!)) {
                            next[zone.id] = {
                                ...next[zone.id],
                                customFee: adminFee
                            }
                        }
                    })
                    return next
                })
            } catch (error) {
                console.error('Error loading zones in editor:', error)
            } finally {
                setLoadingZones(false)
            }
        }
        loadGroupsAndZones()

        if (currentGeoLocation) {
            handlePickupLocationChange(currentGeoLocation.lat, currentGeoLocation.lng)
        }
    }, [currentGeoLocation, business.groupId])

    const handleSubmit = async () => {
        let logoUrl = business.image
        let coverUrl = business.coverImage

        if (newLogo) {
            setUploadingLogo(true)
            try {
                const optimizedLogo = await optimizeImage(newLogo, 500, 0.8)
                const logoPath = `businesses/${Date.now()}_logo.webp`
                logoUrl = await uploadImage(optimizedLogo as any, logoPath)
            } catch (error) {
                console.error('Error uploading logo:', error)
            }
            setUploadingLogo(false)
        }

        if (newCover) {
            setUploadingCover(true)
            try {
                const optimizedCover = await optimizeImage(newCover, 1200, 0.7)
                const coverPath = `businesses/covers/${Date.now()}_cover.webp`
                coverUrl = await uploadImage(optimizedCover as any, coverPath)
            } catch (error) {
                console.error('Error uploading cover:', error)
            }
            setUploadingCover(false)
        }

        let finalGroupId = formData.groupId
        let finalZoneId = formData.zoneId

        const coords = formData.pickupSettings.latlong.split(',').map(c => parseFloat(c.trim()))
        if (!isNaN(coords[0]) && !isNaN(coords[1])) {
            try {
                const zone = await getCoverageZoneForLocation({ lat: coords[0], lng: coords[1] })
                if (zone) {
                    finalGroupId = zone.groupId || ''
                    finalZoneId = zone.id
                } else {
                    finalGroupId = 'external'
                    finalZoneId = 'none'
                }
            } catch (error) {
                console.error('Error detecting zone:', error)
            }
        }

        const deliveryTime = Number(formData.deliveryTime)

        await onSave({
            name: formData.name,
            username: formData.username,
            description: formData.description,
            phone: formData.phone,
            email: formData.email,
            category: formData.category,
            businessType: formData.businessType,
            isActive: formData.isActive,
            isHidden: formData.isHidden,
            image: logoUrl,
            coverImage: coverUrl,
            schedule,
            deliveryTime,
            defaultDeliveryTime: deliveryTime,
            defaultDeliveryId: formData.defaultDeliveryId,
            deliveryAssignmentMode: formData.deliveryAssignmentMode,
            groupId: finalGroupId,
            zoneId: finalZoneId,
            pickupSettings: formData.pickupSettings,
            paymentMethods: {
                cash: acceptsCash,
                transfer: acceptsTransfer
            },
            bankAccountMode,
            bankAccounts,
            bankAccount: (() => {
                const first = bankAccounts[0]
                if (!first) return undefined
                return {
                    bankName: first.bankName,
                    accountType: first.accountType,
                    accountNumber: first.accountNumber,
                    accountHolder: first.accountHolder,
                    idNumber: first.idNumber
                }
            })(),
            deliveryZoneSettings: {
                useCustomFees: business.deliveryZoneSettings?.useCustomFees ?? (business.deliveryServiceType === 'self'),
                zones: deliveryZoneConfigs
            }
        })
    }

    // Resúmenes dinámicos para los badges de cada fila
    const openDaysCount = days.filter((d) => (schedule[d.key]?.isOpen ?? false)).length
    const paymentSummary = (() => {
        if (acceptsCash && acceptsTransfer) return 'Efectivo y transferencia'
        if (acceptsCash) return 'Solo efectivo'
        if (acceptsTransfer) return 'Solo transferencia'
        return 'Sin métodos activos'
    })()

    const deliverySummary = (() => {
        const parts: string[] = []
        parts.push(formData.deliveryAssignmentMode === 'auto' ? 'Asignación automática' : 'Asignación manual')
        if (formData.pickupSettings.enabled) {
            parts.push(formData.pickupSettings.restrictToPrevious ? 'Retiro frecuentes' : 'Retiro activo')
        }
        return parts.join(' · ')
    })()

    const isIdentityOpen = openSection === 'identity'
    const isContactOpen = openSection === 'contact'
    const isScheduleOpen = openSection === 'schedule'
    const isDeliveryOpen = openSection === 'delivery_pickup'
    const isPaymentOpen = openSection === 'payment_methods'

    return (
        <div className="max-w-3xl mx-auto space-y-5 sm:space-y-6">
            {/* Encabezado limpio fuera de la tarjeta (mismo patrón que ConfiguracionView) */}
            <div>
                <p className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-[#6E655D]">
                    Ajustes
                </p>
                <h2 className="text-2xl font-black text-[#1F1A17] tracking-tight leading-tight mt-0.5">
                    Ajustes de tienda
                </h2>
                <p className="text-sm font-medium text-[#6E655D] mt-1 leading-relaxed">
                    Administra la identidad, contacto, horarios, entregas y métodos de pago de tu tienda.
                </p>
            </div>

            {/* Superficie única limpia (sin tarjetas anidadas) */}
            <div className="bg-white rounded-2xl border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] p-4 sm:p-7">
                <div className="space-y-3 sm:space-y-4">
                    {/* Encabezado interior */}
                    <div className="pb-3.5 sm:pb-4 border-b border-[#E8E1D3]">
                        <h3 className="text-base font-extrabold text-[#1F1A17] tracking-tight">
                            Perfil y operación
                        </h3>
                        <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                            Selecciona una sección para editar la información de tu tienda y presiona Guardar cambios al finalizar.
                        </p>
                    </div>

                    <div className="divide-y divide-[#E8E1D3]">
                        {/* 1. IDENTIDAD E IMÁGENES */}
                        <div className="py-1">
                            <button
                                type="button"
                                onClick={() => toggleSection('identity')}
                                aria-expanded={isIdentityOpen}
                                className="w-full py-3.5 px-2 -mx-2 rounded-xl flex items-center justify-between gap-3 text-left group hover:bg-[#F9F5E9]/70 transition-colors cursor-pointer"
                            >
                                <div className="flex items-center gap-3 min-w-0 flex-1">
                                    <span className="w-10 h-10 rounded-xl bg-[#C11640]/10 text-[#C11640] inline-flex items-center justify-center text-base shrink-0">
                                        <i className="bi bi-shop" />
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                                            <h4 className="text-sm font-bold text-[#1F1A17]">Identidad e imágenes</h4>
                                            {!formData.isHidden ? (
                                                <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#465945]">
                                                    Visible
                                                </span>
                                            ) : (
                                                <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#D57713]/12 text-[#A85D0E]">
                                                    Oculta
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed truncate">
                                            {formData.name || 'Nombre comercial'}
                                            {formData.username ? ` · fuddi.shop/${formData.username}` : ' · Nombre, categoría, logo y portada'}
                                        </p>
                                    </div>
                                </div>

                                <span className="w-8 h-8 rounded-full bg-[#F9F5E9] group-hover:bg-[#F2ECE0] text-[#6E655D] inline-flex items-center justify-center shrink-0 transition-colors">
                                    <i
                                        className={`bi bi-chevron-down text-xs transition-transform duration-200 ${
                                            isIdentityOpen ? 'rotate-180 text-[#1F1A17]' : ''
                                        }`}
                                    />
                                </span>
                            </button>

                            {isIdentityOpen && (
                                <div className="pt-4 pb-5 border-t border-[#E8E1D3]/60 space-y-5">
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                        <div>
                                            <label className={LABEL_CLASS}>Nombre comercial</label>
                                            <input
                                                type="text"
                                                name="name"
                                                value={formData.name}
                                                onChange={handleChange}
                                                className={INPUT_CLASS}
                                                placeholder="Pizzería Don Mario"
                                            />
                                        </div>

                                        <div>
                                            <label className={LABEL_CLASS}>Enlace de tu tienda (URL)</label>
                                            <div className="relative">
                                                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#6E655D] font-bold text-sm">@</span>
                                                <input
                                                    type="text"
                                                    name="username"
                                                    value={formData.username}
                                                    onChange={handleChange}
                                                    className={`${INPUT_CLASS} pl-8`}
                                                    placeholder="username"
                                                />
                                            </div>
                                            <p className="text-[11px] font-medium text-[#6E655D] mt-1">
                                                fuddi.shop/{formData.username || '...'}
                                            </p>
                                        </div>
                                    </div>

                                    {/* Tipo de negocio */}
                                    <div>
                                        <label className={LABEL_CLASS}>Tipo de negocio</label>
                                        <div className="grid grid-cols-2 gap-3">
                                            <button
                                                type="button"
                                                onClick={() => setFormData(prev => ({ ...prev, businessType: 'food_store', category: '' }))}
                                                className={`px-4 py-3 rounded-xl border transition-all flex items-center justify-center gap-2 text-xs font-bold cursor-pointer ${
                                                    formData.businessType === 'food_store'
                                                        ? 'border-[#465945] bg-[#465945]/10 text-[#465945]'
                                                        : 'border-[#E8E1D3] bg-white text-[#6E655D] hover:bg-[#F9F5E9]'
                                                }`}
                                            >
                                                <i className="bi bi-shop text-base" />
                                                <span>Comida preparada</span>
                                            </button>

                                            <button
                                                type="button"
                                                onClick={() => setFormData(prev => ({ ...prev, businessType: 'distributor', category: '' }))}
                                                className={`px-4 py-3 rounded-xl border transition-all flex items-center justify-center gap-2 text-xs font-bold cursor-pointer ${
                                                    formData.businessType === 'distributor'
                                                        ? 'border-[#465945] bg-[#465945]/10 text-[#465945]'
                                                        : 'border-[#E8E1D3] bg-white text-[#6E655D] hover:bg-[#F9F5E9]'
                                                }`}
                                            >
                                                <i className="bi bi-box-seam text-base" />
                                                <span>Proveedor</span>
                                            </button>
                                        </div>
                                    </div>

                                    {/* Categoría */}
                                    <div>
                                        <label className={LABEL_CLASS}>
                                            {formData.businessType === 'food_store' ? 'Especialidad gastronómica' : 'Rubro de suministros'}
                                        </label>
                                        <div className="relative">
                                            <select
                                                name="category"
                                                value={formData.category}
                                                onChange={handleChange}
                                                className={`${INPUT_CLASS} appearance-none pr-10`}
                                            >
                                                <option value="">Selecciona una opción</option>
                                                {formData.businessType === 'food_store' ? (
                                                    <>
                                                        <option value="Comida Rápida">🍔 Comida Rápida</option>
                                                        <option value="Pizza">🍕 Pizza</option>
                                                        <option value="Postres">🧁 Postres y Dulces</option>
                                                        <option value="Bebidas">🍹 Bebidas y Jugos</option>
                                                        <option value="Saludable">🥗 Saludable</option>
                                                        <option value="Cafetería">☕ Cafetería</option>
                                                        <option value="Mariscos">🍤 Mariscos</option>
                                                        <option value="Parrilla">🥩 Parrilla y Asados</option>
                                                    </>
                                                ) : (
                                                    <>
                                                        <option value="Alimentos">🍎 Alimentos y Materia Prima</option>
                                                        <option value="Plásticos">🥤 Materiales Plásticos / Empaques</option>
                                                        <option value="Limpieza">🧹 Productos de Limpieza</option>
                                                        <option value="Equipamiento">🧑‍🍳 Equipamiento de Cocina</option>
                                                    </>
                                                )}
                                                <option value="Otro">✨ Otro</option>
                                            </select>
                                            <span className="absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none text-[#6E655D]">
                                                <i className="bi bi-chevron-down text-xs" />
                                            </span>
                                        </div>
                                    </div>

                                    {/* Descripción */}
                                    <div>
                                        <label className={LABEL_CLASS}>Eslogan o resumen</label>
                                        <textarea
                                            name="description"
                                            value={formData.description}
                                            onChange={handleChange}
                                            rows={2}
                                            className={`${INPUT_CLASS} resize-none`}
                                            placeholder="Cuéntanos qué hace especial a tu negocio..."
                                        />
                                    </div>

                                    {/* Imágenes */}
                                    <div>
                                        <label className={LABEL_CLASS}>Imágenes de tu tienda</label>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                            {/* Logo */}
                                            <div>
                                                <p className="text-xs font-semibold text-[#6E655D] mb-1.5">Logo</p>
                                                <div
                                                    onDragEnter={handleDragLogo}
                                                    onDragOver={handleDragLogo}
                                                    onDragLeave={handleDragLogo}
                                                    onDrop={handleDropLogo}
                                                    className={`relative flex flex-col items-center justify-center p-3 rounded-2xl border-2 border-dashed transition-all aspect-[4/3] sm:aspect-square ${
                                                        dragActiveLogo
                                                            ? 'border-[#C11640] bg-[#C11640]/5'
                                                            : 'border-[#E8E1D3] bg-[#F9F5E9]/50 hover:border-[#6E655D]/40'
                                                    }`}
                                                >
                                                    <input
                                                        type="file"
                                                        accept="image/*"
                                                        onChange={(e) => e.target.files?.[0] && handleLogoChange(e.target.files[0])}
                                                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
                                                    />
                                                    {logoPreview ? (
                                                        <div className="relative w-full h-full rounded-xl overflow-hidden">
                                                            <img src={logoPreview} className="w-full h-full object-cover" alt="Logo Preview" />
                                                            <div className="absolute inset-0 bg-[#1F1A17]/30 flex items-center justify-center opacity-0 hover:opacity-100 transition-opacity">
                                                                <span className="px-3 py-1.5 rounded-full bg-white/95 text-[#1F1A17] text-xs font-bold flex items-center gap-1.5">
                                                                    <i className="bi bi-pencil-square" />
                                                                    Cambiar
                                                                </span>
                                                            </div>
                                                            {uploadingLogo && (
                                                                <div className="absolute inset-0 bg-[#1F1A17]/50 flex items-center justify-center">
                                                                    <div className="w-7 h-7 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                                                </div>
                                                            )}
                                                        </div>
                                                    ) : (
                                                        <div className="text-center">
                                                            <div className="w-10 h-10 mx-auto rounded-xl bg-white border border-[#E8E1D3] flex items-center justify-center text-[#6E655D] mb-2">
                                                                <i className="bi bi-image text-base" />
                                                            </div>
                                                            <p className="text-xs font-bold text-[#1F1A17]">Subir logo</p>
                                                            <p className="text-[11px] font-medium text-[#6E655D] mt-0.5">Formato cuadrado recomendado</p>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>

                                            {/* Portada */}
                                            <div>
                                                <p className="text-xs font-semibold text-[#6E655D] mb-1.5">Portada</p>
                                                <div
                                                    onDragEnter={handleDragCover}
                                                    onDragOver={handleDragCover}
                                                    onDragLeave={handleDragCover}
                                                    onDrop={handleDropCover}
                                                    className={`relative flex flex-col items-center justify-center p-3 rounded-2xl border-2 border-dashed transition-all aspect-[4/3] sm:aspect-square ${
                                                        dragActiveCover
                                                            ? 'border-[#C11640] bg-[#C11640]/5'
                                                            : 'border-[#E8E1D3] bg-[#F9F5E9]/50 hover:border-[#6E655D]/40'
                                                    }`}
                                                >
                                                    <input
                                                        type="file"
                                                        accept="image/*"
                                                        onChange={(e) => e.target.files?.[0] && handleCoverChange(e.target.files[0])}
                                                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
                                                    />
                                                    {coverPreview ? (
                                                        <div className="relative w-full h-full rounded-xl overflow-hidden">
                                                            <img src={coverPreview} className="w-full h-full object-cover" alt="Cover Preview" />
                                                            <div className="absolute inset-0 bg-[#1F1A17]/30 flex items-center justify-center opacity-0 hover:opacity-100 transition-opacity">
                                                                <span className="px-3 py-1.5 rounded-full bg-white/95 text-[#1F1A17] text-xs font-bold flex items-center gap-1.5">
                                                                    <i className="bi bi-pencil-square" />
                                                                    Cambiar
                                                                </span>
                                                            </div>
                                                            {uploadingCover && (
                                                                <div className="absolute inset-0 bg-[#1F1A17]/50 flex items-center justify-center">
                                                                    <div className="w-7 h-7 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                                                </div>
                                                            )}
                                                        </div>
                                                    ) : (
                                                        <div className="text-center">
                                                            <div className="w-10 h-10 mx-auto rounded-xl bg-white border border-[#E8E1D3] flex items-center justify-center text-[#6E655D] mb-2">
                                                                <i className="bi bi-aspect-ratio text-base" />
                                                            </div>
                                                            <p className="text-xs font-bold text-[#1F1A17]">Subir portada</p>
                                                            <p className="text-[11px] font-medium text-[#6E655D] mt-0.5">Formato horizontal recomendado</p>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Visibilidad de la tienda */}
                                    <div className="pt-3 border-t border-[#E8E1D3]/70 flex items-center justify-between gap-4">
                                        <div className="min-w-0">
                                            <h4 className="text-sm font-bold text-[#1F1A17]">
                                                Mostrar tienda al público
                                            </h4>
                                            <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                                {!formData.isHidden
                                                    ? 'Tu tienda aparece visible en Fuddi para que los clientes puedan hacer pedidos.'
                                                    : 'Tu tienda está oculta temporalmente del catálogo público.'}
                                            </p>
                                        </div>
                                        <ToggleSwitch
                                            checked={!formData.isHidden}
                                            onChange={() => setFormData(prev => ({ ...prev, isHidden: !prev.isHidden }))}
                                            label="Mostrar tienda al público"
                                        />
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* 2. CONTACTO */}
                        <div className="py-1">
                            <button
                                type="button"
                                onClick={() => toggleSection('contact')}
                                aria-expanded={isContactOpen}
                                className="w-full py-3.5 px-2 -mx-2 rounded-xl flex items-center justify-between gap-3 text-left group hover:bg-[#F9F5E9]/70 transition-colors cursor-pointer"
                            >
                                <div className="flex items-center gap-3 min-w-0 flex-1">
                                    <span className="w-10 h-10 rounded-xl bg-[#465945]/12 text-[#465945] inline-flex items-center justify-center text-base shrink-0">
                                        <i className="bi bi-telephone-fill" />
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                                            <h4 className="text-sm font-bold text-[#1F1A17]">Contacto</h4>
                                            {formData.phone ? (
                                                <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#465945]">
                                                    {formData.phone}
                                                </span>
                                            ) : (
                                                <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#F2ECE0] text-[#6E655D]">
                                                    Sin teléfono
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                            Define el número de WhatsApp para pedidos y el correo electrónico de tu tienda.
                                        </p>
                                    </div>
                                </div>

                                <span className="w-8 h-8 rounded-full bg-[#F9F5E9] group-hover:bg-[#F2ECE0] text-[#6E655D] inline-flex items-center justify-center shrink-0 transition-colors">
                                    <i
                                        className={`bi bi-chevron-down text-xs transition-transform duration-200 ${
                                            isContactOpen ? 'rotate-180 text-[#1F1A17]' : ''
                                        }`}
                                    />
                                </span>
                            </button>

                            {isContactOpen && (
                                <div className="pt-4 pb-5 border-t border-[#E8E1D3]/60">
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                        <div>
                                            <label className={LABEL_CLASS}>WhatsApp de pedidos</label>
                                            <input
                                                type="tel"
                                                name="phone"
                                                value={formData.phone}
                                                onChange={handleChange}
                                                className={INPUT_CLASS}
                                                placeholder="09XXXXXXXX"
                                            />
                                        </div>

                                        <div>
                                            <label className={LABEL_CLASS}>Correo electrónico</label>
                                            <input
                                                type="email"
                                                name="email"
                                                value={formData.email}
                                                onChange={handleChange}
                                                className={INPUT_CLASS}
                                                placeholder="correo@ejemplo.com"
                                            />
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* 3. HORARIO DE ATENCIÓN */}
                        <div className="py-1">
                            <button
                                type="button"
                                onClick={() => toggleSection('schedule')}
                                aria-expanded={isScheduleOpen}
                                className="w-full py-3.5 px-2 -mx-2 rounded-xl flex items-center justify-between gap-3 text-left group hover:bg-[#F9F5E9]/70 transition-colors cursor-pointer"
                            >
                                <div className="flex items-center gap-3 min-w-0 flex-1">
                                    <span className="w-10 h-10 rounded-xl bg-[#D57713]/12 text-[#A85D0E] inline-flex items-center justify-center text-base shrink-0">
                                        <i className="bi bi-clock-fill" />
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                                            <h4 className="text-sm font-bold text-[#1F1A17]">Horario de atención</h4>
                                            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#465945]">
                                                {openDaysCount} {openDaysCount === 1 ? 'día' : 'días'} · {formData.deliveryTime} min
                                            </span>
                                        </div>
                                        <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                            Configura el tiempo estimado de preparación y los horarios de apertura y cierre.
                                        </p>
                                    </div>
                                </div>

                                <span className="w-8 h-8 rounded-full bg-[#F9F5E9] group-hover:bg-[#F2ECE0] text-[#6E655D] inline-flex items-center justify-center shrink-0 transition-colors">
                                    <i
                                        className={`bi bi-chevron-down text-xs transition-transform duration-200 ${
                                            isScheduleOpen ? 'rotate-180 text-[#1F1A17]' : ''
                                        }`}
                                    />
                                </span>
                            </button>

                            {isScheduleOpen && (
                                <div className="pt-4 pb-5 border-t border-[#E8E1D3]/60 space-y-5">
                                    {/* Tiempo de preparación */}
                                    <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#E8E1D3]/70">
                                        <div className="min-w-0">
                                            <h4 className="text-sm font-bold text-[#1F1A17]">Tiempo de preparación</h4>
                                            <p className="text-xs font-medium text-[#6E655D] mt-0.5">
                                                Estimado promedio en minutos para preparar un pedido.
                                            </p>
                                        </div>
                                        <div className="relative w-28 shrink-0">
                                            <input
                                                type="number"
                                                name="deliveryTime"
                                                value={formData.deliveryTime}
                                                onChange={handleChange}
                                                min="1"
                                                className="w-full pl-3 pr-10 py-2 bg-[#F9F5E9]/70 border border-[#E8E1D3] rounded-xl focus:bg-white focus:ring-2 focus:ring-[#C11640]/20 focus:border-[#C11640] outline-none font-extrabold text-sm text-[#1F1A17] text-center tabular-nums"
                                                placeholder="30"
                                            />
                                            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[#6E655D] font-bold text-[10px] uppercase pointer-events-none">
                                                min
                                            </span>
                                        </div>
                                    </div>

                                    {/* Días de la semana */}
                                    <div className="divide-y divide-[#E8E1D3]/70">
                                        {days.map((day) => {
                                            const daySchedule = schedule[day.key] || { open: '09:00', close: '18:00', isOpen: true }
                                            return (
                                                <div key={day.key} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                                                    <div className="flex items-center gap-3">
                                                        <ToggleSwitch
                                                            checked={Boolean(daySchedule.isOpen)}
                                                            onChange={() => handleScheduleChange(day.key, 'isOpen', !daySchedule.isOpen)}
                                                            label={`Abrir el ${day.label}`}
                                                        />
                                                        <span className={`text-sm font-bold ${daySchedule.isOpen ? 'text-[#1F1A17]' : 'text-[#6E655D]/70'}`}>
                                                            {day.label}
                                                        </span>
                                                    </div>

                                                    {daySchedule.isOpen ? (
                                                        <div className="flex items-center gap-2 ml-14 sm:ml-0">
                                                            <input
                                                                type="time"
                                                                value={daySchedule.open}
                                                                onChange={(e) => handleScheduleChange(day.key, 'open', e.target.value)}
                                                                className="px-2.5 py-1.5 bg-[#F9F5E9]/70 border border-[#E8E1D3] rounded-xl text-xs sm:text-sm font-bold text-[#1F1A17] focus:bg-white focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/20 outline-none tabular-nums"
                                                            />
                                                            <span className="text-xs font-semibold text-[#6E655D]">a</span>
                                                            <input
                                                                type="time"
                                                                value={daySchedule.close}
                                                                onChange={(e) => handleScheduleChange(day.key, 'close', e.target.value)}
                                                                className="px-2.5 py-1.5 bg-[#F9F5E9]/70 border border-[#E8E1D3] rounded-xl text-xs sm:text-sm font-bold text-[#1F1A17] focus:bg-white focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/20 outline-none tabular-nums"
                                                            />
                                                        </div>
                                                    ) : (
                                                        <span className="text-xs font-semibold text-[#6E655D]/70 ml-14 sm:ml-0">
                                                            Cerrado
                                                        </span>
                                                    )}
                                                </div>
                                            )
                                        })}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* 4. ENTREGA Y RETIRO */}
                        <div className="py-1">
                            <button
                                type="button"
                                onClick={() => toggleSection('delivery_pickup')}
                                aria-expanded={isDeliveryOpen}
                                className="w-full py-3.5 px-2 -mx-2 rounded-xl flex items-center justify-between gap-3 text-left group hover:bg-[#F9F5E9]/70 transition-colors cursor-pointer"
                            >
                                <div className="flex items-center gap-3 min-w-0 flex-1">
                                    <span className="w-10 h-10 rounded-xl bg-[#465945]/12 text-[#465945] inline-flex items-center justify-center text-base shrink-0">
                                        <i className="bi bi-scooter" />
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                                            <h4 className="text-sm font-bold text-[#1F1A17]">Entrega y retiro</h4>
                                            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#465945]">
                                                {deliverySummary}
                                            </span>
                                        </div>
                                        <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                            Configura tus repartidores, tarifas por sector y opciones de retiro en tienda.
                                        </p>
                                    </div>
                                </div>

                                <span className="w-8 h-8 rounded-full bg-[#F9F5E9] group-hover:bg-[#F2ECE0] text-[#6E655D] inline-flex items-center justify-center shrink-0 transition-colors">
                                    <i
                                        className={`bi bi-chevron-down text-xs transition-transform duration-200 ${
                                            isDeliveryOpen ? 'rotate-180 text-[#1F1A17]' : ''
                                        }`}
                                    />
                                </span>
                            </button>

                            {isDeliveryOpen && (
                                <div className="pt-4 pb-5 border-t border-[#E8E1D3]/60 space-y-5">
                                    {/* Selector interno Delivery / Retiro */}
                                    <div className="inline-flex bg-[#F9F5E9] p-1 rounded-full border border-[#E8E1D3] gap-1">
                                        <button
                                            type="button"
                                            onClick={() => setDeliverySubSection('delivery')}
                                            className={`px-4 py-1.5 rounded-full text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer ${
                                                deliverySubSection === 'delivery'
                                                    ? 'bg-[#465945] text-white'
                                                    : 'text-[#6E655D] hover:text-[#1F1A17]'
                                            }`}
                                        >
                                            <i className="bi bi-scooter text-sm" />
                                            <span>Delivery</span>
                                        </button>

                                        <button
                                            type="button"
                                            onClick={() => setDeliverySubSection('pickup')}
                                            className={`px-4 py-1.5 rounded-full text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer ${
                                                deliverySubSection === 'pickup'
                                                    ? 'bg-[#465945] text-white'
                                                    : 'text-[#6E655D] hover:text-[#1F1A17]'
                                            }`}
                                        >
                                            <i className="bi bi-shop-window text-sm" />
                                            <span>Retiro en tienda</span>
                                        </button>
                                    </div>

                                    {/* SUB-SECCIÓN: RETIRO EN TIENDA */}
                                    {deliverySubSection === 'pickup' && (
                                        <div className="space-y-4">
                                            <div>
                                                <label className={LABEL_CLASS}>Disponibilidad de retiro</label>
                                                <div className="grid grid-cols-3 gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            handlePickupChange('enabled', false)
                                                            handlePickupChange('restrictToPrevious', false)
                                                        }}
                                                        className={`py-2.5 px-3 rounded-xl border text-xs font-bold text-center transition-all cursor-pointer ${
                                                            !formData.pickupSettings.enabled
                                                                ? 'border-[#465945] bg-[#465945] text-white'
                                                                : 'border-[#E8E1D3] bg-white text-[#6E655D] hover:bg-[#F9F5E9]'
                                                        }`}
                                                    >
                                                        Desactivado
                                                    </button>

                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            handlePickupChange('enabled', true)
                                                            handlePickupChange('restrictToPrevious', false)
                                                        }}
                                                        className={`py-2.5 px-3 rounded-xl border text-xs font-bold text-center transition-all cursor-pointer ${
                                                            formData.pickupSettings.enabled && !formData.pickupSettings.restrictToPrevious
                                                                ? 'border-[#465945] bg-[#465945] text-white'
                                                                : 'border-[#E8E1D3] bg-white text-[#6E655D] hover:bg-[#F9F5E9]'
                                                        }`}
                                                    >
                                                        Habilitado
                                                    </button>

                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            handlePickupChange('enabled', true)
                                                            handlePickupChange('restrictToPrevious', true)
                                                        }}
                                                        className={`py-2.5 px-3 rounded-xl border text-xs font-bold text-center transition-all cursor-pointer ${
                                                            formData.pickupSettings.enabled && formData.pickupSettings.restrictToPrevious
                                                                ? 'border-[#465945] bg-[#465945] text-white'
                                                                : 'border-[#E8E1D3] bg-white text-[#6E655D] hover:bg-[#F9F5E9]'
                                                        }`}
                                                    >
                                                        Solo frecuentes
                                                    </button>
                                                </div>
                                            </div>

                                            {formData.pickupSettings.enabled && (
                                                <div className="space-y-4 pt-1">
                                                    <div>
                                                        <label className={LABEL_CLASS}>Instrucciones o referencias de retiro</label>
                                                        <input
                                                            type="text"
                                                            value={formData.pickupSettings.references}
                                                            onChange={(e) => handlePickupChange('references', e.target.value)}
                                                            className={INPUT_CLASS}
                                                            placeholder="Ej: Retirar por ventanilla lateral frente al parque"
                                                        />
                                                    </div>

                                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                                        {/* Mapa */}
                                                        <div>
                                                            <div className="flex items-center justify-between mb-1.5">
                                                                <label className="text-[11px] font-bold uppercase tracking-wider text-[#6E655D]">
                                                                    Ubicación en el mapa
                                                                </label>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => getCurrentLocation()}
                                                                    disabled={locating}
                                                                    className="text-[11px] font-bold text-[#C11640] hover:text-[#A31135] flex items-center gap-1 cursor-pointer"
                                                                >
                                                                    <i className={`bi ${locating ? 'animate-spin bi-arrow-repeat' : 'bi-geo-alt-fill'}`} />
                                                                    {locating ? 'Localizando...' : 'Mi ubicación'}
                                                                </button>
                                                            </div>
                                                            <div className="rounded-2xl overflow-hidden border border-[#E8E1D3] h-[190px] relative">
                                                                {(() => {
                                                                    const coords = formData.pickupSettings.latlong.split(',').map(c => parseFloat(c.trim()))
                                                                    const lat = !isNaN(coords[0]) ? coords[0] : -0.1807
                                                                    const lng = !isNaN(coords[1]) ? coords[1] : -78.4678
                                                                    return (
                                                                        <GoogleMap
                                                                            latitude={lat}
                                                                            longitude={lng}
                                                                            height="100%"
                                                                            draggable={true}
                                                                            onLocationChange={handlePickupLocationChange}
                                                                        />
                                                                    )
                                                                })()}
                                                            </div>
                                                        </div>

                                                        {/* Foto de fachada */}
                                                        <div>
                                                            <div className="flex items-center justify-between mb-1.5">
                                                                <label className="text-[11px] font-bold uppercase tracking-wider text-[#6E655D]">
                                                                    Foto de referencia del local
                                                                </label>
                                                                {formData.pickupSettings.storePhotoUrl && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handlePickupChange('storePhotoUrl', '')}
                                                                        className="text-[11px] font-bold text-[#C11640] hover:text-[#A31135] cursor-pointer"
                                                                    >
                                                                        Eliminar
                                                                    </button>
                                                                )}
                                                            </div>

                                                            <div
                                                                onDragOver={(e) => { e.preventDefault(); setDragActivePickup(true) }}
                                                                onDragLeave={() => setDragActivePickup(false)}
                                                                onDrop={(e) => {
                                                                    e.preventDefault()
                                                                    setDragActivePickup(false)
                                                                    if (e.dataTransfer.files?.[0]) handlePickupPhotoChange(e.dataTransfer.files[0])
                                                                }}
                                                                onClick={() => document.getElementById('pickup-photo-input')?.click()}
                                                                className={`h-[190px] rounded-2xl border-2 border-dashed transition-all flex flex-col items-center justify-center gap-2 cursor-pointer overflow-hidden relative group ${
                                                                    dragActivePickup
                                                                        ? 'border-[#C11640] bg-[#C11640]/5'
                                                                        : 'border-[#E8E1D3] bg-[#F9F5E9]/50 hover:border-[#6E655D]/40'
                                                                }`}
                                                            >
                                                                {formData.pickupSettings.storePhotoUrl ? (
                                                                    <div className="relative w-full h-full">
                                                                        <img
                                                                            src={formData.pickupSettings.storePhotoUrl}
                                                                            alt="Fachada del Local"
                                                                            className="w-full h-full object-cover"
                                                                        />
                                                                        <div className="absolute inset-0 bg-[#1F1A17]/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white text-xs font-bold gap-1.5">
                                                                            <i className="bi bi-camera text-base" />
                                                                            <span>Cambiar foto</span>
                                                                        </div>
                                                                    </div>
                                                                ) : uploadingPickupPhoto ? (
                                                                    <div className="flex flex-col items-center gap-2">
                                                                        <div className="w-6 h-6 border-2 border-[#465945] border-t-transparent rounded-full animate-spin" />
                                                                        <span className="text-xs font-semibold text-[#6E655D]">Subiendo...</span>
                                                                    </div>
                                                                ) : (
                                                                    <div className="flex flex-col items-center gap-1.5 text-center p-3">
                                                                        <div className="w-10 h-10 rounded-xl bg-white border border-[#E8E1D3] flex items-center justify-center text-[#6E655D] text-base">
                                                                            <i className="bi bi-camera" />
                                                                        </div>
                                                                        <span className="text-xs font-bold text-[#1F1A17]">Subir foto de la fachada</span>
                                                                        <span className="text-[11px] font-medium text-[#6E655D]">Ayuda a tus clientes a ubicar tu local</span>
                                                                    </div>
                                                                )}
                                                                <input
                                                                    id="pickup-photo-input"
                                                                    type="file"
                                                                    className="hidden"
                                                                    accept="image/*"
                                                                    onChange={(e) => e.target.files?.[0] && handlePickupPhotoChange(e.target.files[0])}
                                                                />
                                                            </div>
                                                        </div>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    {/* SUB-SECCIÓN: DELIVERY */}
                                    {deliverySubSection === 'delivery' && (
                                        <div className="space-y-5">
                                            {/* Modo de servicio */}
                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                <div className="p-3.5 rounded-xl border border-[#465945] bg-[#465945]/8 flex items-center justify-between gap-2.5">
                                                    <div className="flex items-center gap-2.5 min-w-0">
                                                        <span className="w-8 h-8 rounded-lg bg-[#465945] text-white flex items-center justify-center text-sm shrink-0">
                                                            <i className="bi bi-person-gear" />
                                                        </span>
                                                        <div className="min-w-0">
                                                            <p className="font-bold text-xs text-[#1F1A17] leading-tight">Autogestión</p>
                                                            <p className="text-[11px] font-medium text-[#6E655D] truncate">Tus repartidores y tarifas</p>
                                                        </div>
                                                    </div>
                                                    <span className="w-5 h-5 rounded-full bg-[#465945] text-white flex items-center justify-center text-[10px] shrink-0">
                                                        <i className="bi bi-check-lg" />
                                                    </span>
                                                </div>

                                                <div className="p-3.5 rounded-xl border border-[#E8E1D3] bg-[#F9F5E9]/50 flex items-center justify-between gap-2.5">
                                                    <div className="flex items-center gap-2.5 min-w-0">
                                                        <span className="w-8 h-8 rounded-lg bg-[#F2ECE0] text-[#6E655D] flex items-center justify-center text-sm shrink-0">
                                                            <i className="bi bi-rocket-takeoff" />
                                                        </span>
                                                        <div className="min-w-0">
                                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                                <p className="font-bold text-xs text-[#1F1A17] leading-tight">Delivery Fuddi</p>
                                                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#D57713]/12 text-[#A85D0E] inline-flex items-center gap-0.5">
                                                                    <i className="bi bi-lock-fill text-[9px]" />
                                                                    Suscripción
                                                                </span>
                                                            </div>
                                                            <p className="text-[11px] font-medium text-[#6E655D] truncate">Repartidores de la red</p>
                                                        </div>
                                                    </div>

                                                    <a
                                                        href={`https://wa.me/593990815097?text=${encodeURIComponent('Hola, me gustaría suscribir mi tienda a la red de repartidores de Fuddi')}`}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        title="Solicitar suscripción por WhatsApp"
                                                        className="px-3 py-1.5 rounded-full bg-[#465945] hover:bg-[#374736] text-white font-bold text-[11px] inline-flex items-center gap-1.5 transition-colors shrink-0"
                                                    >
                                                        <i className="bi bi-whatsapp text-xs" />
                                                        <span>Solicitar</span>
                                                    </a>
                                                </div>
                                            </div>

                                            {/* Asignación de Delivery al Confirmar */}
                                            <div className="pt-4 border-t border-[#E8E1D3]/70 space-y-3">
                                                <div>
                                                    <h4 className="text-sm font-bold text-[#1F1A17]">
                                                        Asignación de repartidor al confirmar
                                                    </h4>
                                                    <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                                        Elige si el repartidor predeterminado se asigna automáticamente o de forma manual.
                                                    </p>
                                                </div>

                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                    <button
                                                        type="button"
                                                        onClick={() => setFormData(prev => ({ ...prev, deliveryAssignmentMode: 'auto' }))}
                                                        className={`p-3.5 rounded-xl border text-left transition-all flex flex-col justify-between gap-2 cursor-pointer ${
                                                            formData.deliveryAssignmentMode !== 'manual'
                                                                ? 'border-[#465945] bg-[#465945]/8'
                                                                : 'border-[#E8E1D3] bg-white hover:bg-[#F9F5E9]/60'
                                                        }`}
                                                    >
                                                        <div className="flex items-start justify-between gap-2 w-full">
                                                            <div className="flex items-center gap-2.5">
                                                                <span className={`w-8 h-8 rounded-lg flex items-center justify-center text-sm shrink-0 ${
                                                                    formData.deliveryAssignmentMode !== 'manual'
                                                                        ? 'bg-[#465945] text-white'
                                                                        : 'bg-[#F2ECE0] text-[#6E655D]'
                                                                }`}>
                                                                    <i className="bi bi-lightning-charge-fill" />
                                                                </span>
                                                                <div>
                                                                    <p className="font-bold text-xs text-[#1F1A17]">Automática</p>
                                                                    <p className="text-[11px] font-medium text-[#6E655D]">Al confirmar orden</p>
                                                                </div>
                                                            </div>
                                                            <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] shrink-0 mt-0.5 ${
                                                                formData.deliveryAssignmentMode !== 'manual'
                                                                    ? 'bg-[#465945] text-white'
                                                                    : 'border border-[#E8E1D3] text-transparent'
                                                            }`}>
                                                                <i className="bi bi-check" />
                                                            </span>
                                                        </div>
                                                        <p className="text-xs font-medium text-[#6E655D] leading-relaxed">
                                                            Al confirmar un pedido se asigna de inmediato el repartidor predeterminado.
                                                        </p>
                                                    </button>

                                                    <button
                                                        type="button"
                                                        onClick={() => setFormData(prev => ({ ...prev, deliveryAssignmentMode: 'manual' }))}
                                                        className={`p-3.5 rounded-xl border text-left transition-all flex flex-col justify-between gap-2 cursor-pointer ${
                                                            formData.deliveryAssignmentMode === 'manual'
                                                                ? 'border-[#465945] bg-[#465945]/8'
                                                                : 'border-[#E8E1D3] bg-white hover:bg-[#F9F5E9]/60'
                                                        }`}
                                                    >
                                                        <div className="flex items-start justify-between gap-2 w-full">
                                                            <div className="flex items-center gap-2.5">
                                                                <span className={`w-8 h-8 rounded-lg flex items-center justify-center text-sm shrink-0 ${
                                                                    formData.deliveryAssignmentMode === 'manual'
                                                                        ? 'bg-[#465945] text-white'
                                                                        : 'bg-[#F2ECE0] text-[#6E655D]'
                                                                }`}>
                                                                    <i className="bi bi-hand-index-thumb" />
                                                                </span>
                                                                <div>
                                                                    <p className="font-bold text-xs text-[#1F1A17]">Manual</p>
                                                                    <p className="text-[11px] font-medium text-[#6E655D]">Tú decides cada orden</p>
                                                                </div>
                                                            </div>
                                                            <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] shrink-0 mt-0.5 ${
                                                                formData.deliveryAssignmentMode === 'manual'
                                                                    ? 'bg-[#465945] text-white'
                                                                    : 'border border-[#E8E1D3] text-transparent'
                                                            }`}>
                                                                <i className="bi bi-check" />
                                                            </span>
                                                        </div>
                                                        <p className="text-xs font-medium text-[#6E655D] leading-relaxed">
                                                            Queda pendiente al confirmar para que elijas y asignes el repartidor desde el panel.
                                                        </p>
                                                    </button>
                                                </div>
                                            </div>

                                            {/* Repartidores de la Tienda */}
                                            <div className="pt-4 border-t border-[#E8E1D3]/70">
                                                <DeliveryConfigSection
                                                    businessId={business.id}
                                                    defaultDeliveryId={formData.defaultDeliveryId}
                                                    onDeliverySelect={(id) => setFormData(prev => ({ ...prev, defaultDeliveryId: id }))}
                                                    onDeliveriesLoaded={setStoreDeliveries}
                                                />
                                            </div>

                                            {/* Tarifas por Sector */}
                                            <div className="pt-4 border-t border-[#E8E1D3]/70 space-y-3">
                                                <div className="flex items-center justify-between">
                                                    <h4 className="text-sm font-bold text-[#1F1A17]">Tarifas por sector</h4>
                                                    <span className="text-xs font-semibold text-[#6E655D]">
                                                        {availableZones.length} sectores
                                                    </span>
                                                </div>

                                                {loadingZones ? (
                                                    <div className="py-6 flex items-center justify-center text-[#6E655D] gap-2">
                                                        <div className="w-4 h-4 border-2 border-[#465945] border-t-transparent rounded-full animate-spin" />
                                                        <span className="text-xs font-semibold">Cargando sectores...</span>
                                                    </div>
                                                ) : availableZones.length === 0 ? (
                                                    <div className="p-4 bg-[#F9F5E9]/60 rounded-xl border border-dashed border-[#E8E1D3] text-center text-[#6E655D] text-xs font-medium">
                                                        No hay zonas registradas para tu ciudad.
                                                    </div>
                                                ) : (
                                                    <div className="rounded-xl border border-[#E8E1D3] overflow-hidden">
                                                        <div className="flex items-center justify-between px-3.5 py-2.5 bg-[#F9F5E9] border-b border-[#E8E1D3] text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                                                            <div className="flex-1 min-w-0">Sector</div>
                                                            <div className="w-28 sm:w-32 text-left px-1 shrink-0">Repartidor</div>
                                                            <div className="w-14 text-center shrink-0">Estado</div>
                                                            <div className="w-20 text-right shrink-0 pr-0.5">Tarifa ($)</div>
                                                        </div>

                                                        <div className="divide-y divide-[#E8E1D3]/70 max-h-[320px] overflow-y-auto">
                                                            {availableZones.map((zone) => {
                                                                const defaultAdminFee = typeof zone.deliveryFee === 'number' ? zone.deliveryFee : 0
                                                                const config = deliveryZoneConfigs[zone.id] || {
                                                                    zoneId: zone.id,
                                                                    enabled: true,
                                                                    customFee: defaultAdminFee
                                                                }
                                                                const isEnabled = config.enabled !== false
                                                                const currentFee = (typeof config.customFee === 'number' && !isNaN(config.customFee)) ? config.customFee : defaultAdminFee
                                                                const isCustomized = currentFee !== defaultAdminFee
                                                                const zoneDeliveryId = config.defaultDeliveryId || ''

                                                                return (
                                                                    <div
                                                                        key={zone.id}
                                                                        className={`flex items-center justify-between px-3.5 py-2.5 gap-2 transition-colors ${
                                                                            !isEnabled ? 'bg-[#F9F5E9]/50 opacity-60' : 'hover:bg-[#F9F5E9]/40'
                                                                        }`}
                                                                    >
                                                                        <div className="flex-1 min-w-0 pr-1">
                                                                            <div className="flex items-center gap-1.5">
                                                                                <span className="font-bold text-xs text-[#1F1A17] truncate" title={zone.name}>
                                                                                    {zone.name}
                                                                                </span>
                                                                                {isCustomized && isEnabled && (
                                                                                    <span className="w-1.5 h-1.5 rounded-full bg-[#D57713] shrink-0" title="Tarifa personalizada" />
                                                                                )}
                                                                            </div>
                                                                        </div>

                                                                        <div className="w-28 sm:w-32 px-1 shrink-0">
                                                                            {isEnabled ? (
                                                                                <select
                                                                                    value={zoneDeliveryId}
                                                                                    onChange={(e) => {
                                                                                        const selectedId = e.target.value
                                                                                        setDeliveryZoneConfigs(prev => ({
                                                                                            ...prev,
                                                                                            [zone.id]: {
                                                                                                zoneId: zone.id,
                                                                                                enabled: isEnabled,
                                                                                                customFee: currentFee,
                                                                                                defaultDeliveryId: selectedId ? selectedId : undefined
                                                                                            }
                                                                                        }))
                                                                                    }}
                                                                                    className={`w-full py-1 px-2 text-[11px] font-semibold rounded-lg border outline-none transition-colors cursor-pointer truncate ${
                                                                                        zoneDeliveryId
                                                                                            ? 'bg-[#465945]/10 border-[#465945]/30 text-[#1F1A17] font-bold'
                                                                                            : 'bg-[#F9F5E9]/70 hover:bg-white border-[#E8E1D3] text-[#6E655D]'
                                                                                    }`}
                                                                                >
                                                                                    <option value="">Predeterminado</option>
                                                                                    {storeDeliveries.map((driver) => (
                                                                                        <option key={driver.id} value={driver.id}>
                                                                                            {driver.nombres}
                                                                                        </option>
                                                                                    ))}
                                                                                </select>
                                                                            ) : (
                                                                                <span className="text-[11px] font-medium text-[#6E655D]/50 pl-2">—</span>
                                                                            )}
                                                                        </div>

                                                                        <div className="w-14 flex justify-center shrink-0">
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => {
                                                                                    setDeliveryZoneConfigs(prev => ({
                                                                                        ...prev,
                                                                                        [zone.id]: {
                                                                                            zoneId: zone.id,
                                                                                            enabled: !isEnabled,
                                                                                            customFee: currentFee,
                                                                                            defaultDeliveryId: zoneDeliveryId || undefined
                                                                                        }
                                                                                    }))
                                                                                }}
                                                                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-colors cursor-pointer ${
                                                                                    isEnabled
                                                                                        ? 'bg-[#465945]/12 text-[#465945] hover:bg-[#465945]/20'
                                                                                        : 'bg-[#F2ECE0] text-[#6E655D] hover:bg-[#E8E1D3]'
                                                                                }`}
                                                                            >
                                                                                {isEnabled ? 'Activo' : 'Pausa'}
                                                                            </button>
                                                                        </div>

                                                                        <div className="w-20 flex items-center justify-end gap-1 shrink-0">
                                                                            {isEnabled ? (
                                                                                <>
                                                                                    <div className="relative w-[62px]">
                                                                                        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[#6E655D] text-[10px] font-bold pointer-events-none">$</span>
                                                                                        <input
                                                                                            type="number"
                                                                                            min="0"
                                                                                            step="0.25"
                                                                                            value={currentFee}
                                                                                            onChange={(e) => {
                                                                                                const raw = e.target.value
                                                                                                const val = raw === '' ? defaultAdminFee : parseFloat(raw)
                                                                                                setDeliveryZoneConfigs(prev => ({
                                                                                                    ...prev,
                                                                                                    [zone.id]: {
                                                                                                        zoneId: zone.id,
                                                                                                        enabled: isEnabled,
                                                                                                        customFee: isNaN(val) ? defaultAdminFee : Math.max(0, val),
                                                                                                        defaultDeliveryId: zoneDeliveryId || undefined
                                                                                                    }
                                                                                                }))
                                                                                            }}
                                                                                            className="w-full pl-4 pr-1.5 py-1 bg-[#F9F5E9]/70 focus:bg-white border border-[#E8E1D3] focus:border-[#C11640] rounded-lg text-xs font-bold text-[#1F1A17] text-right outline-none tabular-nums"
                                                                                            placeholder={defaultAdminFee.toFixed(2)}
                                                                                        />
                                                                                    </div>

                                                                                    {isCustomized && (
                                                                                        <button
                                                                                            type="button"
                                                                                            onClick={() => {
                                                                                                setDeliveryZoneConfigs(prev => ({
                                                                                                    ...prev,
                                                                                                    [zone.id]: {
                                                                                                        zoneId: zone.id,
                                                                                                        enabled: isEnabled,
                                                                                                        customFee: defaultAdminFee,
                                                                                                        defaultDeliveryId: zoneDeliveryId || undefined
                                                                                                    }
                                                                                                }))
                                                                                            }}
                                                                                            title={`Restablecer al valor por defecto ($${defaultAdminFee.toFixed(2)})`}
                                                                                            className="p-0.5 text-[#6E655D] hover:text-[#1F1A17] rounded transition-colors text-xs shrink-0 cursor-pointer"
                                                                                        >
                                                                                            <i className="bi bi-arrow-counterclockwise" />
                                                                                        </button>
                                                                                    )}
                                                                                </>
                                                                            ) : (
                                                                                <span className="text-xs font-medium text-[#6E655D]/50 pr-3">—</span>
                                                                            )}
                                                                        </div>
                                                                    </div>
                                                                )
                                                            })}
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* 5. MÉTODOS DE PAGO */}
                        <div className="py-1">
                            <button
                                type="button"
                                onClick={() => toggleSection('payment_methods')}
                                aria-expanded={isPaymentOpen}
                                className="w-full py-3.5 px-2 -mx-2 rounded-xl flex items-center justify-between gap-3 text-left group hover:bg-[#F9F5E9]/70 transition-colors cursor-pointer"
                            >
                                <div className="flex items-center gap-3 min-w-0 flex-1">
                                    <span className="w-10 h-10 rounded-xl bg-[#C11640]/10 text-[#C11640] inline-flex items-center justify-center text-base shrink-0">
                                        <i className="bi bi-wallet2" />
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                                            <h4 className="text-sm font-bold text-[#1F1A17]">Métodos de pago</h4>
                                            <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                                                acceptsCash || acceptsTransfer
                                                    ? 'bg-[#465945]/10 text-[#465945]'
                                                    : 'bg-[#F2ECE0] text-[#6E655D]'
                                            }`}>
                                                {paymentSummary}
                                            </span>
                                        </div>
                                        <p className="text-xs font-medium text-[#6E655D] mt-0.5 leading-relaxed">
                                            Elige si aceptas efectivo o transferencia y administra tus cuentas bancarias.
                                        </p>
                                    </div>
                                </div>

                                <span className="w-8 h-8 rounded-full bg-[#F9F5E9] group-hover:bg-[#F2ECE0] text-[#6E655D] inline-flex items-center justify-center shrink-0 transition-colors">
                                    <i
                                        className={`bi bi-chevron-down text-xs transition-transform duration-200 ${
                                            isPaymentOpen ? 'rotate-180 text-[#1F1A17]' : ''
                                        }`}
                                    />
                                </span>
                            </button>

                            {isPaymentOpen && (
                                <div className="pt-4 pb-5 border-t border-[#E8E1D3]/60">
                                    <PaymentMethodsConfig
                                        acceptsCash={acceptsCash}
                                        onToggleCash={() => setAcceptsCash(prev => !prev)}
                                        acceptsTransfer={acceptsTransfer}
                                        onToggleTransfer={() => setAcceptsTransfer(prev => !prev)}
                                        bankAccountMode={bankAccountMode}
                                        onChangeBankAccountMode={setBankAccountMode}
                                        bankAccounts={bankAccounts}
                                        onChangeBankAccounts={setBankAccounts}
                                        storeAccountsLabel="Cuentas de mi Tienda"
                                    />
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Acciones inferiores (CTA principal Carmesí Fuddi pill + Cancelar) */}
                    <div className="pt-5 border-t border-[#E8E1D3] flex flex-col sm:flex-row-reverse items-center gap-3">
                        <button
                            type="button"
                            onClick={handleSubmit}
                            disabled={saving || uploadingLogo || uploadingCover}
                            className="w-full sm:w-auto sm:min-w-[210px] bg-[#C11640] hover:bg-[#A31135] text-white font-bold text-sm py-3 px-6 rounded-full shadow-[0_8px_20px_rgba(193,22,64,0.22)] transition-all active:scale-[0.98] inline-flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                        >
                            {saving || uploadingLogo || uploadingCover ? (
                                <>
                                    <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                    <span>Guardando...</span>
                                </>
                            ) : (
                                <>
                                    <i className="bi bi-check2-circle text-base" />
                                    <span>Guardar cambios</span>
                                </>
                            )}
                        </button>

                        <button
                            type="button"
                            onClick={onCancel}
                            className="w-full sm:w-auto px-5 py-3 rounded-full text-xs font-bold text-[#6E655D] hover:text-[#1F1A17] hover:bg-[#F9F5E9] transition-colors cursor-pointer"
                        >
                            Cancelar
                        </button>
                    </div>
                </div>
            </div>
        </div>
    )
}

/**
 * Sección de configuración de delivery y repartidores de la tienda (estilo cálido Fuddi)
 */
const DeliveryConfigSection: React.FC<{
    businessId: string
    defaultDeliveryId: string
    onDeliverySelect: (id: string) => void
    onDeliveriesLoaded?: (deliveries: Delivery[]) => void
}> = ({ businessId, defaultDeliveryId, onDeliverySelect, onDeliveriesLoaded }) => {
    const [myDeliveries, setMyDeliveries] = useState<Delivery[]>([])
    const [loadingMyDeliveries, setLoadingMyDeliveries] = useState(false)
    const [showForm, setShowForm] = useState(false)
    const [newDeliveryData, setNewDeliveryData] = useState({
        nombres: '',
        celular: '',
        email: ''
    })
    const [creating, setCreating] = useState(false)
    const [message, setMessage] = useState<{ text: string, type: 'success' | 'error' | 'info' } | null>(null)

    const showMessage = (text: string, type: 'success' | 'error' | 'info' = 'info') => {
        setMessage({ text, type })
        setTimeout(() => setMessage(null), 3000)
    }

    const loadMyDeliveries = async () => {
        if (!businessId) return
        setLoadingMyDeliveries(true)
        try {
            const list = await getDeliveriesByBusiness(businessId)
            setMyDeliveries(list)
            if (onDeliveriesLoaded) onDeliveriesLoaded(list)
        } catch (error) {
            console.error('Error loading store deliveries:', error)
        } finally {
            setLoadingMyDeliveries(false)
        }
    }

    useEffect(() => {
        loadMyDeliveries()
    }, [businessId])

    const handleUnlink = async (driver: Delivery) => {
        try {
            await unlinkDeliveryFromBusiness(driver.id, businessId)
            if (defaultDeliveryId === driver.id) {
                onDeliverySelect('')
            }
            showMessage(`Repartidor ${driver.nombres} eliminado`, 'info')
            await loadMyDeliveries()
        } catch (error) {
            console.error('Error unlinking delivery:', error)
            showMessage('Error al desvincular repartidor', 'error')
        }
    }

    const handleSaveDriver = async () => {
        const nameClean = newDeliveryData.nombres.trim()
        const phoneClean = newDeliveryData.celular.trim()
        const emailClean = newDeliveryData.email.trim()

        if (!nameClean || !phoneClean || phoneClean.length < 7) {
            showMessage('Completa el nombre y un celular válido', 'error')
            return
        }

        setCreating(true)
        try {
            const existing = await searchDeliveryByPhone(phoneClean)
            let driverId = ''

            if (existing) {
                await linkDeliveryToBusiness(existing.id, businessId)
                driverId = existing.id
            } else {
                driverId = await createDelivery({
                    nombres: nameClean,
                    celular: phoneClean,
                    email: emailClean || `${phoneClean}@fuddi.delivery`,
                    estado: 'activo',
                    fechaRegistro: new Date().toISOString(),
                    businessId: businessId,
                    businessIds: [businessId]
                })
            }

            if (!defaultDeliveryId) {
                onDeliverySelect(driverId)
            }

            setNewDeliveryData({ nombres: '', celular: '', email: '' })
            setShowForm(false)
            showMessage('Repartidor registrado', 'success')
            await loadMyDeliveries()
        } catch (error) {
            console.error('Error al guardar repartidor:', error)
            showMessage('Error al registrar repartidor', 'error')
        } finally {
            setCreating(false)
        }
    }

    return (
        <div className="space-y-3.5">
            <div className="flex items-center justify-between gap-3">
                <div>
                    <h4 className="text-sm font-bold text-[#1F1A17]">Repartidores de la tienda</h4>
                    <p className="text-xs font-medium text-[#6E655D] mt-0.5">
                        Elige tu repartidor predeterminado o agrega nuevos repartidores.
                    </p>
                </div>

                {!showForm && (
                    <button
                        type="button"
                        onClick={() => setShowForm(true)}
                        className="px-3.5 py-1.5 bg-[#465945] hover:bg-[#374736] text-white text-xs font-bold rounded-full transition-colors inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                        <i className="bi bi-plus-lg" />
                        <span>Agregar</span>
                    </button>
                )}
            </div>

            {message && (
                <div className={`px-3.5 py-2.5 rounded-xl text-xs font-semibold ${
                    message.type === 'success'
                        ? 'bg-[#465945]/10 text-[#465945]'
                        : message.type === 'error'
                            ? 'bg-[#C11640]/10 text-[#C11640]'
                            : 'bg-[#F2ECE0] text-[#1F1A17]'
                }`}>
                    {message.text}
                </div>
            )}

            {showForm && (
                <div className="p-4 bg-[#F9F5E9]/70 border border-[#E8E1D3] rounded-2xl space-y-3">
                    <div className="flex items-center justify-between">
                        <h5 className="font-bold text-xs text-[#1F1A17]">Nuevo repartidor</h5>
                        <button
                            type="button"
                            onClick={() => setShowForm(false)}
                            className="text-[#6E655D] hover:text-[#1F1A17] text-xs cursor-pointer"
                        >
                            <i className="bi bi-x-lg" />
                        </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <input
                            type="text"
                            value={newDeliveryData.nombres}
                            onChange={(e) => setNewDeliveryData(prev => ({ ...prev, nombres: e.target.value }))}
                            className="w-full px-3.5 py-2 bg-white border border-[#E8E1D3] rounded-xl focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/20 font-semibold text-xs text-[#1F1A17] outline-none"
                            placeholder="Nombre completo *"
                        />

                        <input
                            type="tel"
                            value={newDeliveryData.celular}
                            onChange={(e) => setNewDeliveryData(prev => ({ ...prev, celular: e.target.value }))}
                            className="w-full px-3.5 py-2 bg-white border border-[#E8E1D3] rounded-xl focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/20 font-semibold text-xs text-[#1F1A17] outline-none"
                            placeholder="WhatsApp (ej: 0991234567) *"
                        />
                    </div>

                    <div className="flex justify-end gap-2 pt-1">
                        <button
                            type="button"
                            onClick={() => setShowForm(false)}
                            className="px-3.5 py-1.5 text-xs font-bold text-[#6E655D] hover:text-[#1F1A17] cursor-pointer"
                        >
                            Cancelar
                        </button>
                        <button
                            type="button"
                            onClick={handleSaveDriver}
                            disabled={creating}
                            className="px-4 py-1.5 bg-[#C11640] hover:bg-[#A31135] text-white rounded-full font-bold text-xs transition-colors disabled:opacity-50 cursor-pointer"
                        >
                            {creating ? 'Guardando...' : 'Guardar'}
                        </button>
                    </div>
                </div>
            )}

            {loadingMyDeliveries ? (
                <div className="py-4 text-center text-xs font-medium text-[#6E655D]">
                    Cargando repartidores...
                </div>
            ) : myDeliveries.length === 0 ? (
                <div className="p-4 bg-[#F9F5E9]/60 border border-dashed border-[#E8E1D3] rounded-xl text-center text-[#6E655D] text-xs font-medium">
                    No tienes repartidores propios asignados todavía.
                </div>
            ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {myDeliveries.map((driver) => {
                        const isDefault = defaultDeliveryId === driver.id
                        return (
                            <div
                                key={driver.id}
                                className={`p-3 rounded-xl border transition-colors flex items-center justify-between gap-3 ${
                                    isDefault
                                        ? 'border-[#465945] bg-[#465945]/8'
                                        : 'border-[#E8E1D3] bg-white hover:bg-[#F9F5E9]/50'
                                }`}
                            >
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        <p className="font-bold text-xs text-[#1F1A17] truncate">{driver.nombres}</p>
                                        {isDefault && (
                                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#465945] text-white shrink-0">
                                                Predeterminado
                                            </span>
                                        )}
                                    </div>
                                    <p className="text-[11px] font-medium text-[#6E655D] mt-0.5">
                                        {driver.celular}
                                    </p>
                                </div>

                                <div className="flex items-center gap-1 shrink-0">
                                    {!isDefault && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                onDeliverySelect(driver.id)
                                                showMessage('Asignado como predeterminado', 'success')
                                            }}
                                            className="px-2.5 py-1 text-[11px] font-bold text-[#465945] bg-[#465945]/10 hover:bg-[#465945]/20 rounded-full transition-colors cursor-pointer"
                                            title="Establecer como predeterminado"
                                        >
                                            Asignar
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => handleUnlink(driver)}
                                        className="p-1.5 text-xs text-[#6E655D] hover:text-[#C11640] hover:bg-[#C11640]/10 rounded-lg transition-colors cursor-pointer"
                                        title="Eliminar repartidor"
                                    >
                                        <i className="bi bi-trash" />
                                    </button>
                                </div>
                            </div>
                        )
                    })}
                </div>
            )}
        </div>
    )
}

export default BusinessProfileEditor

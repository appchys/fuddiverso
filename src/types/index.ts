import { Timestamp } from 'firebase/firestore'

export type CommissionType = 'fuddi_assumed_by_store' | 'fuddi_assumed_by_customer' | 'no_commission' | 'fixed_commission' | 'subscription'


export interface BankAccount {
  id: string
  bankName: string
  accountType: string
  accountNumber: string
  accountHolder: string
  idNumber?: string // Cédula o RUC
  email?: string // Correo electrónico asociado a la cuenta
  notes?: string // Indicaciones adicionales para la transferencia
  isDefault?: boolean
}

export interface SpecialDaySchedule {
  isOpen: boolean
  open?: string // HH:mm opcional (solo si isOpen === true)
  close?: string // HH:mm opcional (solo si isOpen === true)
  reason?: string // Motivo opcional (ej. "Feriado de Año Nuevo", "Sin atención hoy")
}

export interface Business {
  id: string
  name: string
  username: string // Campo para URL amigable (ej: "munchys")
  description: string
  phone: string // Formato ecuatoriano: 09XXXXXXXX (10 dígitos)
  email: string
  ownerId?: string // UID del usuario propietario en Firebase Auth
  administrators?: BusinessAdministrator[] // Lista de administradores
  adminEmails?: string[] // Array de emails de administradores para queries optimizadas
  image?: string // Imagen de perfil/logo de la tienda
  coverImage?: string // Imagen de portada de la tienda
  locationImage?: string // Foto del local/establecimiento
  categories?: string[] // Categorías personalizadas del negocio
  mapLocation: {
    lat: number
    lng: number
  }
  googlePlaceId?: string // ID de Google Places vinculado para cruce exacto en el escáner
  bankAccount?: {
    bankName: string
    accountType: string
    accountNumber: string
    accountHolder: string
    idNumber?: string
    email?: string
  }
  bankAccounts?: BankAccount[]
  paymentMethods?: {
    cash: boolean // Efectivo (por defecto true)
    transfer: boolean // Transferencia (por defecto true)
  }
  bankAccountMode?: 'fuddi' | 'custom' // Modo de cuentas para transferencia: 'fuddi' (por defecto) o 'custom' (propias de la tienda)
  schedule: {
    [key: string]: {
      open: string
      close: string
      isOpen: boolean
    }
  }
  manualStoreStatus?: 'open' | 'closed' | null // Control manual: open/closed override, null = usar horario
  specialDays?: Record<string, SpecialDaySchedule> // Excepciones por fecha YYYY-MM-DD (prioridad sobre schedule semanal)
  manualCloseReason?: string | null // Motivo opcional cuando la tienda se cierra manualmente
  manualStatusExpiry?: Date // Cuándo expira el control manual y vuelve a automático
  requireDailyCheckIn?: boolean // Control si la tienda requiere confirmación diaria (Check-in) para abrir
  dailyCheckInState?: {
    date: string // YYYY-MM-DD
    status: 'open' | 'closed' | 'pending'
    respondedAt?: any
    lastNotificationSentDate?: string
  } | null
  isHidden?: boolean // Ocultar la tienda del público
  isFeatured?: boolean // Marca interna (admin) para priorizar la tienda en el inicio
  category?: string // Categoría del negocio (restaurante, cafetería, etc.)
  businessType?: 'food_store' | 'distributor' // Tipo de negocio
  isOpen?: boolean // Estado actual de apertura
  isActive: boolean
  deliveryTime?: number // Tiempo de preparación estimado en minutos
  defaultDeliveryTime?: number // Tiempo base de preparación configurado en el perfil de la tienda
  defaultDeliveryId?: string // ID del delivery predeterminado asignado a la tienda
  deliveryServiceType?: 'self' | 'fuddi' // Tipo de servicio de delivery: autogestión (self) o Fuddi busca repartidor (fuddi)
  deliveryAssignmentMode?: 'auto' | 'manual' // Modo de asignación de delivery al confirmar pedido: automático o manual
  createdAt: Date
  updatedAt: Date
  lastLoginAt?: any
  lastRegistrationAt?: any
  loginSource?: string
  ratingAverage?: number // Calificación promedio
  ratingCount?: number // Cantidad de calificaciones
  groupId?: string // ID del grupo de cobertura (ciudad/región)
  zoneId?: string // ID de la zona de cobertura específica
  rewardSettings?: {
    enabled: boolean
    name: string
    description: string
    image?: string
    ingredients?: Ingredient[]
  }
  pickupSettings?: {
    enabled: boolean
    restrictToPrevious?: boolean
    references: string
    latlong: string
    storePhotoUrl: string
  }
  notificationSettings?: {
    emailOrderClient: boolean // Notificaciones de pedidios hechos por cliente
    emailOrderManual: boolean // Notificaciones de pedidos manuales
    emailCheckoutProgress: boolean // Notificaciones cuando un cliente inicia checkout
    telegramEnabled?: boolean // Interruptor maestro para notificaciones por Telegram (default true)
    telegramOrderClient?: boolean // Notificaciones de pedidos de clientes por Telegram (default true)
    telegramOrderManual?: boolean // Notificaciones de pedidos manuales por Telegram
    telegramDailyCheckIn?: boolean // Recordatorio diario de apertura por Telegram (default true)
    telegramDailyClosure?: boolean // Resumen diario de cierre de caja por Telegram (default true)
    autoPrintOnConfirm?: boolean // Imprimir automáticamente al confirmar
    autoPrintMode?: 'off' | 'on_confirm' | 'on_arrival' // Modo de auto-impresión: desactivada, al confirmar o al entrar la orden
    groupItemsByProduct?: boolean // Agrupar ítems por producto en el ticket
  }
  telegramChatIds?: string[] // IDs de chat de Telegram para notificaciones a la tienda
  telegramChatId?: string // ID antiguo (para migración)
  telegramAccounts?: Record<string, {
    chatId: string
    firstName?: string
    lastName?: string
    username?: string
    title?: string
    type?: string
    linkedAt?: string
  }> // Metadatos de cuentas de Telegram vinculadas (indexado por chatId)
  freeDeliveryCampaign?: FreeDeliveryCampaign // Campaña de delivery gratis asumida por el restaurante
  favoriteIngredients?: string[] // IDs de ingredientes favoritos
  defaultCommissionType?: CommissionType // Trato por defecto para nuevos productos
  commissionRate?: number // Porcentaje de comisión por tienda
  sharedProductIds?: string[] // IDs de productos de otras tiendas compartidos (legado / puntual)
  sharedPartnerBusinessIds?: string[] // IDs de tiendas aliadas con las que comparte todo el catálogo mutuamente
  excludedSharedProductIds?: string[] // IDs de productos de tiendas aliadas ocultos manualmente en esta tienda
  hasPackagingFee?: boolean // Si la tienda cobra recargo por empaque / llevar
  packagingFee?: number // Monto del recargo por empaque por producto (ej: 0.50)
  deliveryZoneSettings?: BusinessDeliveryZoneSettings // Configuración personalizada de tarifas por zona
  // Soporte de Sucursales
  parentBusinessId?: string // ID de la tienda matriz si esta tienda es una sucursal
  isBranch?: boolean // Si esta tienda es una sucursal
  branchName?: string // Nombre descriptivo de la sucursal (ej: "Sucursal Kennedy", "Centro", etc.)
  branches?: string[] // IDs de sucursales vinculadas a esta tienda matriz
}

export interface BusinessZoneFeeConfig {
  zoneId: string
  enabled: boolean          // Si la tienda entrega en esta zona
  customFee?: number        // Tarifa personalizada en dólares (si no se define, hereda la tarifa global de la zona)
  defaultDeliveryId?: string // ID del repartidor predeterminado específico para esta zona (si no se define, se asume el predeterminado general)
  estimatedMinutes?: number // Tiempo estimado específico para esta zona (opcional)
}

export interface BusinessDeliveryZoneSettings {
  useCustomFees: boolean    // Si está activo, prioriza las tarifas de la tienda sobre las globales
  zones: Record<string, BusinessZoneFeeConfig> // Configuración indexada por zoneId
}

export interface FreeDeliveryCampaign {
  isActive: boolean
  startDate?: string          // fecha ISO "YYYY-MM-DD"
  endDate?: string            // fecha ISO "YYYY-MM-DD"
  applicableZoneIds: string[] // IDs de zonas donde aplica (vacío = todas las zonas)
  minimumOrderAmount?: number // monto mínimo de compra (0 o undefined = sin mínimo)
}

export interface BusinessAdministrator {
  uid: string // UID del usuario en Firebase Auth
  email: string
  name?: string
  role: 'owner' | 'admin' | 'manager' | 'atencion_cliente' // Niveles de permisos
  addedAt: Date
  addedBy: string // UID de quien lo agregó
  permissions: {
    manageProducts: boolean
    manageOrders: boolean
    deleteOrders?: boolean
    managePromotions?: boolean
    viewReports?: boolean
    manageInventory?: boolean
    viewFinances?: boolean
    editBusiness?: boolean
    manageAdmins?: boolean
  }
}

export interface ClientLocation {
  id: string
  id_cliente: string
  referencia: string
  sector: string
  tarifa: string
  latlong: string
  photo?: string
  isFavorite?: boolean
}

export interface CoverageZone {
  id: string
  name: string
  businessId?: string // Si es específico de un negocio, sino es zona global
  polygon: {
    lat: number
    lng: number
  }[]
  deliveryFee: number
  isActive: boolean
  // Soporte para múltiples deliveries con Round Robin
  assignedDeliveryId?: string // DEPRECATED: Mantener para compatibilidad
  assignedDeliveryIds?: string[] // Array de IDs de deliveries asignados a esta zona
  deliveryAssignmentStrategy?: 'single' | 'round-robin' // Estrategia de asignación
  lastAssignedIndex?: number // Índice del último delivery asignado (para Round Robin)
  groupId?: string // ID del grupo de cobertura (ciudad/región)
  feeMode?: 'flat' | 'distance'
  distanceSettings?: {
    baseFee: number
    baseDistance: number
    extraKmFee: number
  }
  createdAt: Date
  updatedAt: Date
}

export interface CoverageGroup {
  id: string
  name: string
  description?: string
  isActive: boolean
  createdAt: Date
  updatedAt: Date
}

export interface Ingredient {
  id?: string
  name: string
  quantity: number
  unitCost: number
  unit?: string
}

export interface ProductVariant {
  id: string
  name: string
  description?: string
  price: number
  basePrice?: number // Precio base original antes de comisión
  commission?: number // Comisión aplicada
  commissionType?: CommissionType // Tipo de gestión de comisión
  isAvailable: boolean
  autoHideByStock?: boolean // Si es true, la variante se oculta automáticamente si sus ingredientes de stock limitado alcanzan o bajan del stock mínimo
  isStockAvailable?: boolean // Estado persistido en Firebase: disponibilidad calculada según stock de ingredientes
  image?: string
  ingredients?: Ingredient[]
}

export interface ProductSchedule {
  id: string
  days: string[] // ['Monday', 'Tuesday', ...] o abreviados: ['Mon', 'Tue', ...]
  startTime: string // Formato HH:mm (00:00 - 23:59)
  endTime: string // Formato HH:mm (00:00 - 23:59)
}

export interface ProductScheduleAvailability {
  enabled: boolean // Si está activado el sistema de horarios
  schedules: ProductSchedule[] // Array de horarios cuando está disponible
}

export interface ProductOption {
  name: string
  price: number // Extra cost (e.g. +$0.50), default 0
  isAvailable?: boolean
}

export interface ProductOptionGroup {
  id: string
  name: string // e.g. "Elige tus salsas"
  minSelect: number // minimum options to select
  maxSelect: number // maximum options to select
  options: ProductOption[]
}

export interface Product {
  id: string
  businessId: string
  name: string
  description: string
  price: number // Precio base del producto
  basePrice?: number // Precio base original antes de comisión
  commission?: number // Comisión aplicada
  commissionType?: CommissionType // Tipo de gestión de comisión
  category: string
  image?: string
  imagePosition?: string
  imageScale?: number
  slug?: string // Slug amigable (ej: "munRJd")
  variants?: ProductVariant[] // Variantes opcionales del producto
  isAvailable: boolean
  order?: number // Orden de visualización
  businessName?: string
  businessImage?: string
  ingredients?: Ingredient[]
  autoHideByStock?: boolean // Si es true, el producto se oculta automáticamente si sus ingredientes de stock limitado alcanzan o bajan del stock mínimo
  isStockAvailable?: boolean // Estado persistido en Firebase: disponibilidad calculada según stock de ingredientes
  scheduleAvailability?: ProductScheduleAvailability // Disponibilidad por horarios/días
  isCombo?: boolean // Si el producto es un combo que requiere seleccionar múltiples variantes
  minComboItems?: number // Cantidad mínima de variantes a seleccionar para el combo
  countComboUnits?: boolean // Si es true, desglosa y multiplica la cantidad de ingredientes/unidades al armar el combo
  optionGroups?: ProductOptionGroup[] // Modificadores/Opciones del producto
  createdAt: Date
  updatedAt: Date
  quickAddons?: string[]
  salesCount?: number // Contador de unidades vendidas acumuladas para ordenar productos más vendidos instantáneamente
  isShared?: boolean
  originalBusinessId?: string
  originalBusinessName?: string
  originalBusinessImage?: string | null
}

export interface SelectedOptionGroup {
  groupName: string
  selections: {
    name: string
    price: number
  }[]
}

export interface CartItem {
  product: Product
  quantity: number
  subtotal: number
  storeReceives?: number
  price?: number
  variant?: string
  name?: string
  commission?: number
  commissionType?: CommissionType
  basePrice?: number
  selectedOptions?: SelectedOptionGroup[]
  originalBusinessId?: string
  originalBusinessName?: string
  originalBusinessImage?: string | null
  id?: string
  productId?: string
  variantName?: string
  isCombo?: boolean
  comboSelection?: Record<string, number>
  ingredients?: Ingredient[]
}

export interface Customer {
  name: string
  phone: string // Formato ecuatoriano: 09XXXXXXXX (10 dígitos)
  id?: string
  telegramChatId?: string
}

export type OrderRecipientType = 'receiver' | 'gift'

export interface OrderRecipient {
  type: OrderRecipientType // 'receiver' = "Recibe:", 'gift' = "Regalo para:"
  name: string
  phone?: string
}

export interface DeliveryInfo {
  type: 'delivery' | 'pickup'
  references?: string
  sector?: string // Zona de cobertura usada para determinar la tarifa
  tarifa?: string | number // Tarifa de delivery calculada y grabada en la orden
  latlong?: string // Coordenadas en formato "lat, lng" desde tabla ubicaciones
  mapLocation?: {
    lat: number
    lng: number
  }
  photo?: string
  selectedLocation?: ClientLocation | null // Datos completos de la ubicación seleccionada guardados en la orden
  assignedDelivery?: string // ID del delivery asignado
  assignedDeliveryData?: AssignedDeliveryData | null // Datos embebidos del delivery asignado para carga inmediata
  deliveryCost?: number // Costo de envío desde tabla ubicaciones
  acceptanceStatus?: 'pending' | 'accepted' | 'rejected' // Estado de aceptación por parte del delivery
  rejectedBy?: string[] // Lista de IDs de repartidores que han rechazado este pedido
  rejectionReason?: string // Motivo del rechazo
  whatsappNotifiedAt?: any // Timestamp/Date de la última vez que se envió el mensaje al delivery
  whatsappNotifiedDeliveryId?: string | null // ID del delivery al que se le envió el mensaje
}

export interface AssignedDeliveryData {
  id: string
  nombres: string
  celular?: string
  fotoUrl?: string
  email?: string
}

export interface OrderTiming {
  type: 'immediate' | 'scheduled'
  scheduledDate?: Date | Timestamp
  scheduledTime?: string
}

export interface BusinessSnapshot {
  id: string
  name: string
  phone?: string
  logo?: string
  username?: string
  latlong?: string
  references?: string
  storePhotoUrl?: string
  pickupSettings?: {
    enabled?: boolean
    references?: string
    latlong?: string
    storePhotoUrl?: string
    restrictToPrevious?: boolean
  }
}

export interface OrderRatingSnapshot {
  rating: number // 1-5 estrellas
  comment?: string
  createdAt?: any
}

export type ChatImageCategory =
  | 'receipt'
  | 'location_reference'
  | 'product_capture'
  | 'order_capture'
  | 'other'

export interface ChatImageClassification {
  category: ChatImageCategory
  label: string
  summary?: string
  analyzedAtMillis: number
  model?: string
}

export interface ChatAudioTranscription {
  text: string
  language?: string
  provider?: 'groq' | 'gemini'
  model?: string
  transcribedAtMillis: number
}

export interface PaymentAiValidation {
  status: 'pre_validated' | 'validating' | 'rejected'
  isReceipt: boolean
  amount?: number | null
  bankName?: string | null
  destinationAccount?: string | null
  destinationHolder?: string | null
  referenceNumber?: string | null
  dateStr?: string | null
  summary?: string
  reasons?: string[]
  isDuplicate?: boolean
  validatedByAi: boolean
  validatedAtMillis: number
  model?: string
  source?: 'whatsapp' | 'instagram' | 'checkout' | 'manual'
}

export interface PaymentInfo {
  method: 'cash' | 'transfer' | 'mixed'
  selectedBank?: string
  receiptImageUrl?: string
  paymentStatus?: 'pending' | 'validating' | 'pre_validated' | 'paid' | 'rejected'
  aiValidation?: PaymentAiValidation
  // Campos para pago mixto
  cashAmount?: number
  transferAmount?: number
  bankAccount?: {
    bankName: string
    accountType: string
    accountNumber: string
    accountHolder: string
    idNumber?: string
    email?: string
  }
}

export interface Order {
  id: string
  businessId: string
  businessSnapshot?: BusinessSnapshot | null // Snapshot de la tienda para evitar consultas a businesses
  rating?: OrderRatingSnapshot // Snapshot de la calificación del pedido
  customer: Customer
  recipient?: OrderRecipient | null // Segundo contacto: quien recibe o destinatario de regalo
  items: CartItem[]
  delivery: DeliveryInfo
  timing: OrderTiming
  payment: PaymentInfo
  total: number
  subtotal?: number
  creditUsed?: number
  status: 'pending' | 'confirmed' | 'preparing' | 'ready' | 'on_way' | 'delivered' | 'cancelled' | 'borrador'
  createdAt: Date
  updatedAt: Date
  deliveredAt?: Date | Timestamp // Fecha y hora cuando se marcó como entregado
  preparationTime?: number // Tiempo de preparación estimado en minutos para este pedido
  createdByAdmin?: boolean
  // Identifica órdenes materializadas automáticamente por el agente conversacional.
  // Se conserva createdByAdmin porque la orden se administra y cobra en la tienda.
  createdByAgent?: boolean
  orderSource?: 'manual' | 'checkout' | 'ai_agent'
  referralCode?: string // Código de referido si la orden vino de un link de recomendación
  notas?: string // Notas adicionales del pedido
  notaImageUrl?: string // Imagen adjunta a la nota del pedido
  // Timestamps para cada cambio de estado
  statusHistory?: {
    pendingAt?: Date | Timestamp
    confirmedAt?: Date | Timestamp
    preparingAt?: Date | Timestamp
    readyAt?: Date | Timestamp
    on_wayAt?: Date | Timestamp
    deliveredAt?: Date | Timestamp
    cancelledAt?: Date | Timestamp
  }
  waSentToDelivery?: boolean
  paymentCollector?: 'fuddi' | 'store' // Quién cobró el dinero
  paymentReceiver?: 'fuddi' | 'store' // A qué cuenta llegó la transferencia
  settlementStatus?: 'pending' | 'settled' // Estado de liquidación
  settlementId?: string // ID de la liquidación si ya fue procesada
  deliverySettlementStatus?: 'pending' | 'settled' // Estado de liquidación para delivery
  deliverySettlementId?: string // ID del corte de delivery
  telegramBusinessMessages?: { chatId: string, messageId: number }[] // Rastreo de mensajes enviados a la tienda
  telegramBusinessReminderMessages?: { chatId: string, messageId: number }[] // Rastreo de mensajes de recordatorio enviados a la tienda
  reminderMessageDeleted?: boolean
  reminderMessageDeletedAt?: Date | Timestamp
  confirmationSource?: 'email' | 'app' | 'telegram_bot' | 'telegram_miniapp' // Origen desde donde el restaurante confirmó la orden
  isPrinted?: boolean // Indica si la orden ya fue enviada a imprimir
  printedAt?: Date | Timestamp // Fecha y hora de impresión
  _isOptimistic?: boolean // Marcador temporal: la orden aún se está guardando en la base de datos
}

export interface Settlement {
  id: string
  businessId: string
  startDate: Date
  endDate: Date
  totalOrders: number
  totalSales: number // Suma de total de órdenes
  totalCommission: number // Suma de comisiones retenidas
  totalDelivery: number // Suma de costos de envío (si aplica)
  netAmount: number // (Ventas cobradas por Fuddi) - (Comisiones) + (Delivery)
  status: 'pending' | 'completed'
  createdAt: Date
  createdBy: string
}

export type DeliveryAvailabilityMode = 'auto' | 'schedule' | 'on_request'

export interface Delivery {
  id: string
  liveLocation?: {
    lat: number
    lng: number
    accuracy?: number
    speed?: number
    bearing?: number
    updatedAt?: Date | Timestamp
    updatedAtMillis?: number
  }
  nombres: string
  celular: string
  email: string
  fotoUrl?: string
  estado: 'activo' | 'inactivo'
  fechaRegistro: string
  uid?: string // UID de Firebase Auth para autenticación
  telegramChatId?: string // ID de chat de Telegram para notificaciones
  manualStatus?: 'active' | 'inactive' | null // Override manual: null = usar horario automático
  emailNotificationsEnabled?: boolean // Enable/disable email notifications for assigned orders
  businessId?: string // ID de la tienda a la que está vinculado originalmente el repartidor
  businessIds?: string[] // IDs de tiendas vinculadas a este repartidor
  availabilityMode?: DeliveryAvailabilityMode // 'auto' = siempre disponible, 'schedule' = horario fijo, 'on_request' = por solicitud (confirmar antes)
  scheduleAvailability?: {
    enabled: boolean
    schedules: {
      id: string
      days: string[] // ['Monday', 'Tuesday', ...] o abreviados: ['Mon', 'Tue', ...]
      startTime: string // Formato HH:mm (00:00 - 23:59)
      endTime: string // Formato HH:mm (00:00 - 23:59)
    }[]
  }
}

export interface QRCode {
  id: string
  name: string
  points: number
  prize?: string
  image?: string
  color?: string // Color de fondo personalizable en formato hexadecimal
  campaign?: string // Nombre de la campaña para agrupación temática
  isActive: boolean
  businessId: string
  createdAt: Date
  updatedAt?: Date
}

export interface UserQRProgress {
  userId: string
  scannedCodes: string[] // Array de IDs de códigos escaneados
  completed: boolean
  lastScanned?: Date | Timestamp
  rewardClaimed: boolean
  redeemedPrizeCodes?: string[] // Premios en carrito actual (temporal, se puede revertir)
  completedRedemptions?: string[] // Premios canjeados en órdenes completadas (permanente)
  businessId: string
  createdAt: Date
  updatedAt?: Date
}

// Sistema de Referidos
export interface ReferralLink {
  id: string
  code: string // Código único del referido (ej: "REF-ABC123")
  productId: string
  businessId: string
  createdBy?: string // Teléfono del usuario que creó el link (opcional, puede ser anónimo)
  createdAt: Date
  clicks: number // Contador de clicks en el link
  conversions: number // Contador de ventas completadas
  lastUsedAt?: Date
  lastConversionAt?: Date | any
}

export interface ReferralRecord {
  orderId: string
  referralCode: string
  creditAmount: number // Normalmente 1
  status: 'pending' | 'completed' | 'cancelled'
  createdAt: Date
  completedAt?: Date
}

export interface UserCredits {
  id?: string
  userId: string // Teléfono del usuario
  businessId: string
  totalCredits: number // Total de créditos acumulados
  availableCredits: number // Créditos disponibles para usar
  usedCredits: number // Créditos ya utilizados
  referrals: ReferralRecord[] // Historial de referidos
  createdAt: Date
  updatedAt: Date
}

export interface RestaurantRequest {
  id?: string
  restaurantName: string
  whatsapp?: string
  location?: { lat: number; lng: number } | null
  groupId?: string | null
  createdAt: any
}


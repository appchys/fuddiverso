import {
  collection,
  collectionGroup,
  doc,
  addDoc,
  getDoc,
  getDocs,
  getDocsFromCache,
  getDocsFromServer,
  updateDoc,
  deleteDoc,
  setDoc,
  query,
  where,
  limit,
  orderBy,
  serverTimestamp,
  increment as firestoreIncrement,
  Timestamp,
  getCountFromServer,
  onSnapshot,
  writeBatch,
  deleteField,
  arrayUnion,
  arrayRemove,
  startAfter,
} from 'firebase/firestore'
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage'
import { db, storage, googleProvider, auth } from './firebase'
import { isDefaultManualLatLong } from './location-utils'
export { storage, serverTimestamp, Timestamp }

import { commitWrite, getDocSmart, getDocsSmart } from './offlineWrite'
import { getOfflineQueue } from './offline-queue'
import { normalizeEcuadorianPhone } from './validation'
import {
  buildCanonicalOrderTimingDates,
  normalizeOrderTime24h,
  parseAnyOrderDate,
} from './order-timing'
import {
  signInWithRedirect,
  getRedirectResult,
  UserCredential,
  GoogleAuthProvider,
  signInWithPopup,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  EmailAuthProvider,
  linkWithCredential,
  updatePassword
} from 'firebase/auth'
import {
  Business,
  Product,
  ProductVariant,
  Ingredient,
  Order,
  CoverageZone,
  CoverageGroup,
  Delivery,
  QRCode,
  UserQRProgress,
  Settlement,
  CommissionType
} from '../types'
import { isDeliveryAvailable } from './store-utils'
import { logDebug } from './debug-log'
import { resolveItemIngredients, extractBaseVariantName, evaluateProductStock } from './stock-utils'
import { optimizeImage } from './image-utils'
import { calculateCommissionPricing, normalizeCommissionRate } from './price-utils'

const NEW_BUSINESS_DEFAULT_COMMISSION_RATE = 10
const NEW_BUSINESS_DEFAULT_COMMISSION_TYPE = 'fuddi_assumed_by_customer' as const

// Interfaz para egresos (expenses)
export interface ExpenseEntry {
  id?: string
  businessId: string
  date: string // 'YYYY-MM-DD'
  concept: string
  amount: number
  paymentMethod?: string
  paymentStatus?: 'paid' | 'pending'
  registeredBy?: string
  registeredById?: string
  createdAt?: any
  updatedAt?: any
}

/**
 * Crear un nuevo egreso
 */
export async function createExpense(expense: Omit<ExpenseEntry, 'id' | 'createdAt' | 'updatedAt'>): Promise<string> {
  try {
    const now = new Date();
    const expenseData = {
      ...expense,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      date: expense.date || now.toISOString().split('T')[0] // Asegurar que siempre haya un campo date
    };
    const docRef = await addDoc(collection(db, 'expenses'), expenseData);
    return docRef.id;
  } catch (error) {
    console.error('Error creating expense:', error);
    throw error;
  }
}

export async function unredeemQRCodePrize(userId: string, businessId: string, qrCodeId: string): Promise<{
  success: boolean
  message: string
}> {
  try {
    const progress = await getUserQRProgress(userId, businessId)

    if (!progress) {
      return { success: false, message: 'No tienes progreso registrado' }
    }

    const redeemed = progress.redeemedPrizeCodes || []
    if (!redeemed.includes(qrCodeId)) {
      return { success: true, message: 'Premio ya estaba disponible' }
    }

    const q = query(
      collection(db, 'userQRProgress'),
      where('userId', '==', userId),
      where('businessId', '==', businessId),
      limit(1)
    )
    const snapshot = await getDocs(q)

    if (snapshot.empty) {
      return { success: false, message: 'No tienes progreso registrado' }
    }

    const docRef = snapshot.docs[0].ref
    const updated = redeemed.filter(id => id !== qrCodeId)
    await updateDoc(docRef, {
      redeemedPrizeCodes: updated,
      updatedAt: serverTimestamp()
    })

    return { success: true, message: 'Premio disponible nuevamente' }
  } catch (error) {
    console.error('Error unredeeming QR prize:', error)
    return { success: false, message: 'Error al revertir el canje' }
  }
}

/**
 * Obtener egresos de un negocio en un rango de fechas
 */
export async function getExpensesByBusiness(
  businessId: string,
  startDate?: Date,
  endDate?: Date
): Promise<ExpenseEntry[]> {
  try {
    const expensesRef = collection(db, 'expenses')
    let q

    if (startDate && endDate) {
      // Convertir fechas a string YYYY-MM-DD para comparar con el campo date
      const startStr = startDate.toISOString().split('T')[0]
      const endStr = endDate.toISOString().split('T')[0]

      // Si es el mismo día, buscamos exactamente esa fecha
      if (startStr === endStr) {
        q = query(
          expensesRef,
          where('businessId', '==', businessId),
          where('date', '==', startStr),
          orderBy('createdAt', 'desc')
        )
      } else {
        q = query(
          expensesRef,
          where('businessId', '==', businessId),
          where('date', '>=', startStr),
          where('date', '<=', endStr),
          orderBy('date', 'desc'),
          orderBy('createdAt', 'desc')
        )
      }
    } else {
      // Si no hay fechas, traer todos los egresos del negocio
      q = query(
        expensesRef,
        where('businessId', '==', businessId),
        orderBy('date', 'desc'),
        orderBy('createdAt', 'desc')
      )
    }

    const snapshot = await getDocs(q)
    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    })) as ExpenseEntry[]
  } catch (error) {
    console.error('Error getting expenses:', error)
    return []
  }
}

/**
 * Eliminar un egreso por id
 */
export async function deleteExpense(expenseId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'expenses', expenseId))
  } catch (error) {
    console.error('Error deleting expense:', error)
    throw error
  }
}

/**
 * Actualizar un egreso por id
 */
export async function updateExpense(
  expenseId: string,
  data: Partial<Omit<ExpenseEntry, 'id' | 'createdAt'>>
): Promise<void> {
  try {
    const expenseRef = doc(db, 'expenses', expenseId)
    await updateDoc(expenseRef, {
      ...data,
      updatedAt: serverTimestamp()
    })
  } catch (error) {
    console.error('Error updating expense:', error)
    throw error
  }
}

// Helper function para convertir timestamps de Firebase a Date de manera segura
function toSafeDate(timestamp: any): Date {
  if (!timestamp) return new Date()
  if (timestamp instanceof Date) return timestamp
  if (timestamp?.toDate && typeof timestamp.toDate === 'function') {
    return timestamp.toDate()
  }
  return new Date(timestamp)
}

// Convierte cualquier formato de fecha/Timestamp (Date, Timestamp, objeto { seconds, nanoseconds }, string) a Timestamp nativo de Firestore (en hora de Ecuador UTC-5 si es fecha sin zona)
function normalizeToFirestoreTimestamp(rawVal: any, fallbackTime?: string): Timestamp | null {
  if (!rawVal) return null
  if (rawVal instanceof Timestamp) return rawVal
  const parsed = parseAnyOrderDate(rawVal, fallbackTime)
  return parsed ? Timestamp.fromDate(parsed) : null
}

// Normaliza un objeto timing completo al contrato canónico (scheduledDate: Timestamp nativo, scheduledTime: "HH:mm" 24h Ecuador)
function normalizeOrderTimingForFirestore(rawTiming: any): any {
  if (!rawTiming || typeof rawTiming !== 'object') return rawTiming
  const canonical = buildCanonicalOrderTimingDates({
    type: rawTiming.type,
    scheduledDate: rawTiming.scheduledDate,
    scheduledTime: rawTiming.scheduledTime,
    estimatedMinutes: rawTiming.estimatedMinutes,
  })
  return {
    ...rawTiming,
    type: canonical.type,
    scheduledDate: Timestamp.fromDate(canonical.scheduledDate),
    scheduledTime: canonical.scheduledTime,
  }
}

// Helper function para limpiar valores undefined de un objeto
function cleanObject(obj: any): any {
  if (obj === null || obj === undefined) {
    return null
  }

  // Preserve Date, Timestamp and Firestore FieldValue sentinels (serverTimestamp, increment, deleteField, etc.)
  // NOTA: No usar obj.constructor.name === 'Timestamp' porque en builds minificados el nombre de clase cambia.
  if (
    obj instanceof Date ||
    obj instanceof Timestamp ||
    (typeof obj === 'object' && typeof obj.toDate === 'function' && typeof obj.seconds === 'number') ||
    (typeof obj === 'object' && typeof obj._methodName === 'string')
  ) {
    return obj
  }

  if (Array.isArray(obj)) {
    return obj.map(cleanObject).filter(item => item !== null && item !== undefined)
  }

  if (typeof obj === 'object') {
    const cleaned: any = {}
    let hasAnyValues = false
    
    for (const [key, value] of Object.entries(obj)) {
      if (value !== undefined) {
        const cleanedValue = cleanObject(value)
        if (cleanedValue !== undefined) {
          cleaned[key] = cleanedValue
          hasAnyValues = true
        }
      }
    }
    // Si el objeto resultante está vacío, devolver null
    // PERO mantener el objeto si tiene valores null (para deleteField)
    return hasAnyValues ? cleaned : (Object.keys(obj).length === 0 ? {} : null)
  }

  return obj
}

// Helper para formatear fecha a DD/MM/YYYY
function formatDateDDMMYYYY(d?: Date | string) {
  const date = d ? new Date(d) : new Date()
  const dd = String(date.getDate()).padStart(2, '0')
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const yyyy = date.getFullYear()
  return `${dd}/${mm}/${yyyy}`
}

// Funciones para Negocios
export async function createBusiness(businessData: Omit<Business, 'id' | 'createdAt'>) {
  try {
    // Validar datos requeridos
    if (!businessData.name || !businessData.email || !businessData.phone) {
      throw new Error('Faltan datos requeridos: nombre, email y teléfono son obligatorios.');
    }

    // Asegurar defaults internos para nuevas tiendas
    const businessWithDefaults = {
      ...businessData,
      defaultCommissionType: businessData.defaultCommissionType || NEW_BUSINESS_DEFAULT_COMMISSION_TYPE,
      commissionRate: typeof businessData.commissionRate === 'number'
        ? businessData.commissionRate
        : NEW_BUSINESS_DEFAULT_COMMISSION_RATE
    }

    // Filtrar valores undefined antes de enviar a Firestore
    const cleanBusinessData = cleanObject(businessWithDefaults)

    const docRef = await addDoc(collection(db, 'businesses'), {
      ...cleanBusinessData,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    return docRef.id;
  } catch (error: any) {
    console.error('❌ Error creating business:', error);

    // Proporcionar mensajes de error más específicos
    if (error.code === 'permission-denied') {
      throw new Error('No tienes permisos para crear un negocio. Verifica las reglas de Firestore.');
    } else if (error.code === 'unavailable') {
      throw new Error('El servicio de Firebase no está disponible. Inténtalo más tarde.');
    } else if (error.code === 'invalid-argument') {
      throw new Error('Los datos del negocio no son válidos.');
    } else if (error.code === 'unauthenticated') {
      throw new Error('No estás autenticado. Inicia sesión primero.');
    }

    throw new Error(`Error al crear el negocio: ${error.message || error}`);
  }
}

/**
 * Guardar una solicitud de restaurante en una zona sin cobertura
 */
export async function saveRestaurantRequest(data: {
  restaurantName: string;
  whatsapp?: string;
  location?: { lat: number; lng: number } | null;
  groupId?: string | null;
}) {
  try {
    const docRef = await addDoc(collection(db, 'restaurant_requests'), {
      ...data,
      createdAt: serverTimestamp(),
    });
    return docRef.id;
  } catch (error) {
    console.error('Error saving restaurant request:', error);
    throw error;
  }
}

// Función auxiliar para crear un negocio desde datos del formulario
export async function createBusinessFromForm(formData: {
  name: string;
  username: string;
  email: string;
  phone: string;
  description: string;
  category?: string;
  businessType?: 'food_store' | 'distributor';
  image?: string;
  coverImage?: string;
  ownerId?: string;
  latlong?: string;
  deliveryTime?: number;
  pickupReferences?: string;
  pickupStorePhotoUrl?: string;
}) {
  // Parse latlong string to existing mapLocation format if available
  let lat = 0;
  let lng = 0;
  if (formData.latlong) {
    try {
      const [latStr, lngStr] = formData.latlong.split(',').map(s => s.trim());
      lat = parseFloat(latStr) || 0;
      lng = parseFloat(lngStr) || 0;
    } catch (e) {
      console.warn('Error parsing latlong for mapLocation:', e);
    }
  }

  const businessData: Omit<Business, 'id' | 'createdAt'> = {
    name: formData.name,
    username: formData.username,
    email: formData.email,
    phone: formData.phone,
    description: formData.description,
    image: formData.image,
    coverImage: formData.coverImage,
    ownerId: formData.ownerId,
    administrators: [], // Inicializar vacío para administradores adicionales
    adminEmails: [], // Inicializar vacío para queries optimizadas
    categories: [],
    category: formData.category,
    businessType: formData.businessType || 'food_store',
    mapLocation: {
      lat,
      lng
    },
    pickupSettings: {
      enabled: false,
      latlong: formData.latlong || '',
      references: formData.pickupReferences || '',
      storePhotoUrl: formData.pickupStorePhotoUrl || ''
    },
    schedule: {
      monday: { open: '09:00', close: '18:00', isOpen: true },
      tuesday: { open: '09:00', close: '18:00', isOpen: true },
      wednesday: { open: '09:00', close: '18:00', isOpen: true },
      thursday: { open: '09:00', close: '18:00', isOpen: true },
      friday: { open: '09:00', close: '18:00', isOpen: true },
      saturday: { open: '09:00', close: '18:00', isOpen: true },
      sunday: { open: '09:00', close: '18:00', isOpen: false }
    },
    notificationSettings: {
      emailOrderClient: true,
      emailOrderManual: false,
      emailCheckoutProgress: false
    },
    defaultCommissionType: NEW_BUSINESS_DEFAULT_COMMISSION_TYPE,
    commissionRate: NEW_BUSINESS_DEFAULT_COMMISSION_RATE,
    isActive: true,
    deliveryTime: formData.deliveryTime,
    updatedAt: new Date()
  };

  return await createBusiness(businessData);
}

// Caché en memoria para negocios (evita consultas repetidas en cálculos de cobertura)
const businessCache = new Map<string, { business: Business; timestamp: number }>()
export const invalidateBusinessCache = (businessId?: string) => {
  if (businessId) {
    const existing = businessCache.get(businessId)?.business || businessByIdCache.get(businessId)?.business
    businessCache.delete(businessId)
    businessByIdCache.delete(businessId)
    if (existing?.username) {
      businessByUsernameCache.delete(existing.username.toLowerCase())
      if (typeof window !== 'undefined') {
        try {
          sessionStorage.removeItem(`fuddi_biz_${existing.username.toLowerCase()}`)
        } catch { /* ignore */ }
      }
    }
  } else {
    businessCache.clear()
    businessByIdCache.clear()
    businessByUsernameCache.clear()
  }
  cachedBusinesses = null
  cachedBusinessesTime = 0
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.removeItem('home_businesses_v2')
    } catch { /* ignore */ }
  }
}

export async function getBusiness(businessId: string, bypassCache = false): Promise<Business | null> {
  try {
    if (!bypassCache) {
      const cached = businessCache.get(businessId)
      if (cached && (Date.now() - cached.timestamp < 60000)) {
        return cached.business
      }
    }

    const docRef = doc(db, 'businesses', businessId)
    const docSnap = await getDoc(docRef)

    if (docSnap.exists()) {
      const data = docSnap.data()
      const business = {
        id: docSnap.id,
        ...data,
        createdAt: toSafeDate(data.createdAt),
        updatedAt: toSafeDate(data.updatedAt),
        manualStatusExpiry: data.manualStatusExpiry ? toSafeDate(data.manualStatusExpiry) : undefined
      } as Business
      businessCache.set(businessId, { business, timestamp: Date.now() })
      return business
    }
    return null
  } catch (error) {
    console.error('Error getting business:', error)
    throw error
  }
}

/**
 * Suscripción en tiempo real al documento de un negocio.
 * Con persistentLocalCache, Firestore emite primero el snapshot de la caché local
 * (IndexedDB) casi al instante y luego el del servidor, por lo que la UI no
 * tiene que esperar un round-trip de red como ocurre con getDoc().
 * Retorna la función de desuscripción.
 */
export function subscribeToBusiness(
  businessId: string,
  onData: (business: Business | null) => void,
  onError?: (error: Error) => void
): () => void {
  const docRef = doc(db, 'businesses', businessId)
  return onSnapshot(
    docRef,
    (docSnap) => {
      if (!docSnap.exists()) {
        // Un snapshot vacío desde caché no significa que no exista en el servidor
        if (docSnap.metadata.fromCache) return
        onData(null)
        return
      }
      const data = docSnap.data()
      const business = {
        id: docSnap.id,
        ...data,
        createdAt: toSafeDate(data.createdAt),
        updatedAt: toSafeDate(data.updatedAt),
        manualStatusExpiry: data.manualStatusExpiry ? toSafeDate(data.manualStatusExpiry) : undefined
      } as Business
      businessCache.set(businessId, { business, timestamp: Date.now() })
      onData(business)
    },
    (error) => {
      console.error('Error subscribing to business:', error)
      onError?.(error)
    }
  )
}

/** Devuelve el negocio si está en la caché en memoria (sin red). */
export function getCachedBusinessById(businessId: string): Business | null {
  if (!businessId) return null
  return businessCache.get(businessId)?.business || businessByIdCache.get(businessId)?.business || null
}

export async function getBusinessByOwner(ownerId: string): Promise<Business | null> {
  try {
    const q = query(
      collection(db, 'businesses'),
      where('ownerId', '==', ownerId),
      limit(1)
    )
    const querySnapshot = await getDocs(q)
    if (!querySnapshot.empty) {
      const doc = querySnapshot.docs[0]
      const businessData = {
        id: doc.id,
        ...doc.data(),
        createdAt: toSafeDate(doc.data().createdAt)
      } as Business
      return businessData
    }
    return null
  } catch (error) {
    console.error('❌ Error getting business by owner:', error)
    throw error
  }
}

let cachedBusinesses: Business[] | null = null
let cachedBusinessesTime = 0
let inFlightBusinessesPromise: Promise<Business[]> | null = null

// In-Memory Cache Maps para velocidad instantánea
const businessByUsernameCache = new Map<string, { business: Business; timestamp: number }>()
const businessByIdCache = new Map<string, { business: Business; timestamp: number }>()
const productsByBusinessCache = new Map<string, { products: Product[]; timestamp: number }>()

const CACHE_TTL = 30 * 60 * 1000 // 30 minutos de persistencia en sesión (revalida en tiempo real con Firestore)
const SERVER_CACHE_TTL = 15 * 1000 // 15 segundos en servidor (SSR) para acelerar picos de tráfico manteniendo datos frescos
const getEffectiveCacheTTL = () => (typeof window === 'undefined' ? SERVER_CACHE_TTL : CACHE_TTL)

export function cacheBusiness(business: Business) {
  if (!business) return
  const item = { business, timestamp: Date.now() }
  if (business.username) businessByUsernameCache.set(business.username.toLowerCase(), item)
  if (business.id) businessByIdCache.set(business.id, item)
  if (typeof window !== 'undefined' && business.username) {
    try {
      sessionStorage.setItem(`fuddi_biz_${business.username.toLowerCase()}`, JSON.stringify(item))
    } catch { /* ignore */ }
  }
}

export function getCachedBusinessByUsername(username: string): Business | null {
  if (!username) return null
  const lower = username.toLowerCase()
  const cached = businessByUsernameCache.get(lower)
  if (cached && (Date.now() - cached.timestamp < getEffectiveCacheTTL())) {
    return cached.business
  }
  if (typeof window !== 'undefined') {
    try {
      const stored = sessionStorage.getItem(`fuddi_biz_${lower}`)
      if (stored) {
        const parsed = JSON.parse(stored)
        if (parsed?.business && parsed?.timestamp && (Date.now() - parsed.timestamp < getEffectiveCacheTTL())) {
          businessByUsernameCache.set(lower, parsed)
          return parsed.business
        }
      }
      const homeBiz = sessionStorage.getItem('home_businesses_v2')
      if (homeBiz) {
        const list = JSON.parse(homeBiz)
        if (Array.isArray(list)) {
          const found = list.find((b: any) => b.username?.toLowerCase() === lower)
          if (found) {
            cacheBusiness(found)
            return found
          }
        }
      }
    } catch { /* ignore */ }
  }
  if (cachedBusinesses) {
    const found = cachedBusinesses.find(b => b.username?.toLowerCase() === lower)
    if (found) {
      cacheBusiness(found)
      return found
    }
  }
  return null
}

export function cacheProductsByBusiness(businessId: string, products: Product[]) {
  if (!businessId) return
  productsByBusinessCache.set(businessId, { products, timestamp: Date.now() })
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.setItem(`fuddi_prods_${businessId}`, JSON.stringify({
        products,
        timestamp: Date.now()
      }))
    } catch { /* ignore */ }
  }
}

export function getCachedProductsByBusiness(businessId: string): Product[] | null {
  if (!businessId) return null
  const cached = productsByBusinessCache.get(businessId)
  if (cached && (Date.now() - cached.timestamp < getEffectiveCacheTTL())) {
    return cached.products
  }
  if (typeof window !== 'undefined') {
    try {
      const stored = sessionStorage.getItem(`fuddi_prods_${businessId}`)
      if (stored) {
        const parsed = JSON.parse(stored)
        if (parsed && Array.isArray(parsed.products) && parsed.timestamp && (Date.now() - parsed.timestamp < getEffectiveCacheTTL())) {
          productsByBusinessCache.set(businessId, parsed)
          return parsed.products
        }
      }
    } catch { /* ignore */ }
  }
  return null
}

function triggerStoreRevalidation(params: { businessId?: string; username?: string }) {
  if (typeof window === 'undefined') return
  if (!params.businessId && !params.username) return
  void fetch('/api/revalidate/store', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
    keepalive: true,
  }).catch(() => {})
}

export function invalidateProductsCache(businessId?: string) {
  if (businessId) {
    productsByBusinessCache.delete(businessId)
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.removeItem(`fuddi_prods_${businessId}`)
      } catch { /* ignore */ }
    }
    triggerStoreRevalidation({ businessId })
  } else {
    productsByBusinessCache.clear()
    if (typeof window !== 'undefined') {
      try {
        Object.keys(sessionStorage)
          .filter(key => key.startsWith('fuddi_prods_'))
          .forEach(key => sessionStorage.removeItem(key))
      } catch { /* ignore */ }
    }
  }
}

export async function getAllBusinesses(): Promise<Business[]> {
  const now = Date.now()
  if (cachedBusinesses && (now - cachedBusinessesTime < 60000)) {
    return cachedBusinesses
  }
  if (inFlightBusinessesPromise) {
    return inFlightBusinessesPromise
  }
  inFlightBusinessesPromise = (async () => {
    try {
      let querySnapshot = await getDocs(collection(db, 'businesses'))
      if (querySnapshot.empty && querySnapshot.metadata.fromCache) {
        querySnapshot = await getDocsFromServer(collection(db, 'businesses'))
      }
      // Excluir el documento técnico del buzón de WhatsApp del Administrador (/admin/messages)
      const businesses = querySnapshot.docs.filter(doc => doc.id !== 'fuddi_admin').map(doc => {
        const bData = {
          id: doc.id,
          ...doc.data(),
          createdAt: toSafeDate(doc.data().createdAt)
        } as Business
        cacheBusiness(bData)
        return bData
      })
      cachedBusinesses = businesses
      cachedBusinessesTime = Date.now()
      return businesses
    } catch (error) {
      console.error('Error getting businesses:', error)
      throw error
    } finally {
      inFlightBusinessesPromise = null
    }
  })()
  return inFlightBusinessesPromise
}

export async function getBusinessesByIds(businessIds: string[]): Promise<Business[]> {
  if (!businessIds || businessIds.length === 0) return []
  const uniqueIds = Array.from(new Set(businessIds))
  const results: Business[] = []
  const missingIds: string[] = []

  for (const id of uniqueIds) {
    const cached = businessByIdCache.get(id) || (cachedBusinesses ? { business: cachedBusinesses.find(b => b.id === id)!, timestamp: Date.now() } : null)
    if (cached?.business) {
      results.push(cached.business)
    } else {
      missingIds.push(id)
    }
  }

  if (missingIds.length === 0) return results

  const chunks: string[][] = []
  for (let i = 0; i < missingIds.length; i += 30) {
    chunks.push(missingIds.slice(i, i + 30))
  }

  for (const chunk of chunks) {
    try {
      const q = query(
        collection(db, 'businesses'),
        where('__name__', 'in', chunk)
      )
      const querySnapshot = await getDocs(q)
      querySnapshot.forEach(docSnap => {
        const businessData = docSnap.data()
        const business: Business = {
          id: docSnap.id,
          ...businessData,
          createdAt: toSafeDate(businessData.createdAt),
          updatedAt: toSafeDate(businessData.updatedAt)
        } as Business
        cacheBusiness(business)
        results.push(business)
      })
    } catch (e) {
      console.error('Error fetching businesses by IDs:', e)
    }
  }

  return results
}

export async function updateBusiness(businessId: string, data: Partial<Business>) {
  try {
    console.log('📥 updateBusiness called:', { businessId, data })

    // Filtrar valores undefined antes de enviar a Firestore
    const cleanData = cleanObject(data)
    console.log('🧹 Cleaned data:', cleanData)

    // Si cleanData es null, no hay nada que actualizar
    if (cleanData === null) {
      console.log('⚠️ No data to update (cleanData is null)')
      return
    }

    const docRef = doc(db, 'businesses', businessId)

    // Convertir valores null a deleteField() para eliminar el campo
    const updateData: any = {}
    for (const [key, value] of Object.entries(cleanData)) {
      if (value === null) {
        updateData[key] = deleteField()
        console.log(`🗑️ Converting ${key} to deleteField()`)
      } else if (value instanceof Date) {
        // Check if it's an invalid date
        if (isNaN(value.getTime())) {
          console.warn(`⚠️ Skipping ${key} - Invalid Date detected:`, value)
          // Skip invalid dates entirely
          continue
        }
        // Convertir Date a Firestore Timestamp for all date fields
        updateData[key] = Timestamp.fromDate(value)
        console.log(`📅 Converting ${key} to Firestore Timestamp:`, value)
      } else {
        updateData[key] = value
        console.log(`✏️ Setting ${key} =`, value)
      }
    }

    if (!('updatedAt' in updateData)) {
      updateData.updatedAt = serverTimestamp()
    }
    console.log('📤 Final update data for Firebase:', updateData)
    await commitWrite(updateDoc(docRef, updateData), { label: `updateBusiness:${businessId}` })
    invalidateBusinessCache(businessId)
    triggerStoreRevalidation({ businessId, username: typeof data.username === 'string' ? data.username : undefined })
    console.log('✅ Firebase updateDoc completed successfully')
  } catch (error) {
    console.error('❌ Error updating business:', error)
    throw error
  }
}

// ==================== FAVORITE INGREDIENTS FUNCTIONS ====================

export async function addFavoriteIngredient(businessId: string, ingredientId: string): Promise<void> {
  try {
    const businessRef = doc(db, 'businesses', businessId)
    await updateDoc(businessRef, {
      favoriteIngredients: arrayUnion(ingredientId),
      updatedAt: serverTimestamp()
    })
    console.log('✅ Added favorite ingredient:', { businessId, ingredientId })
  } catch (error) {
    console.error('❌ Error adding favorite ingredient:', error)
    throw error
  }
}

export async function removeFavoriteIngredient(businessId: string, ingredientId: string): Promise<void> {
  try {
    const businessRef = doc(db, 'businesses', businessId)
    await updateDoc(businessRef, {
      favoriteIngredients: arrayRemove(ingredientId),
      updatedAt: serverTimestamp()
    })
    console.log('✅ Removed favorite ingredient:', { businessId, ingredientId })
  } catch (error) {
    console.error('❌ Error removing favorite ingredient:', error)
    throw error
  }
}

export async function getFavoriteIngredients(businessId: string): Promise<string[]> {
  try {
    const businessDoc = await getDoc(doc(db, 'businesses', businessId))
    const businessData = businessDoc.data()
    return businessData?.favoriteIngredients || []
  } catch (error) {
    console.error('❌ Error getting favorite ingredients:', error)
    return []
  }
}

// Elimina un negocio y todos sus datos relacionados
export async function deleteBusiness(businessId: string): Promise<void> {
  try {
    // 1. Eliminar productos del negocio
    const productsQuery = query(
      collection(db, 'products'),
      where('businessId', '==', businessId)
    )
    const productsSnapshot = await getDocs(productsQuery)
    for (const productDoc of productsSnapshot.docs) {
      await deleteDoc(productDoc.ref)
    }

    // 2. Eliminar órdenes del negocio (opcional, podrías querer mantenerlas)
    const ordersQuery = query(
      collection(db, 'orders'),
      where('businessId', '==', businessId)
    )
    const ordersSnapshot = await getDocs(ordersQuery)
    for (const orderDoc of ordersSnapshot.docs) {
      await deleteDoc(orderDoc.ref)
    }

    // 3. Eliminar el negocio
    const businessRef = doc(db, 'businesses', businessId)
    await deleteDoc(businessRef)

    console.log('Business deleted successfully:', businessId)
  } catch (error) {
    console.error('Error deleting business:', error)
    throw error
  }
}

// Funciones para administradores de negocios
export async function addBusinessAdministrator(
  businessId: string,
  adminEmail: string,
  role: 'admin' | 'manager' | 'atencion_cliente',
  permissions: any,
  addedByUid: string
) {
  try {
    // Crear el nuevo administrador sin serverTimestamp
    const newAdmin = {
      uid: '', // Se necesitaría obtener el UID del email
      email: adminEmail,
      role,
      addedAt: new Date(), // Usar Date en lugar de serverTimestamp
      addedBy: addedByUid,
      permissions
    }

    const businessRef = doc(db, 'businesses', businessId)
    const businessDoc = await getDoc(businessRef)

    if (!businessDoc.exists()) {
      throw new Error('Negocio no encontrado')
    }

    const businessData = businessDoc.data() as Business
    const currentAdmins = businessData.administrators || []

    // Verificar si el admin ya existe
    const existingAdmin = currentAdmins.find(admin => admin.email === adminEmail)
    if (existingAdmin) {
      throw new Error('Este usuario ya es administrador del negocio')
    }

    // Agregar el nuevo administrador
    const updatedAdmins = [...currentAdmins, newAdmin]

    // Extraer emails para el campo adminEmails
    const adminEmails = updatedAdmins.map(admin => admin.email)

    await updateDoc(businessRef, {
      administrators: updatedAdmins,
      adminEmails: adminEmails, // Sincronizar campo para queries optimizadas
      updatedAt: serverTimestamp() // Solo usar serverTimestamp en campos top-level
    })

    return true
  } catch (error) {
    console.error('Error adding administrator:', error)
    throw error
  }
}

export async function updateBusinessAdministrator(
  businessId: string,
  adminEmail: string,
  role: 'admin' | 'manager' | 'atencion_cliente',
  permissions: any
) {
  try {
    const businessRef = doc(db, 'businesses', businessId)
    const businessDoc = await getDoc(businessRef)

    if (!businessDoc.exists()) {
      throw new Error('Negocio no encontrado')
    }

    const businessData = businessDoc.data() as Business
    const currentAdmins = businessData.administrators || []

    const updatedAdmins = currentAdmins.map(admin => {
      if (admin.email.toLowerCase() === adminEmail.toLowerCase()) {
        return {
          ...admin,
          role,
          permissions
        }
      }
      return admin
    })

    const adminEmails = updatedAdmins.map(admin => admin.email)

    await updateDoc(businessRef, {
      administrators: updatedAdmins,
      adminEmails,
      updatedAt: serverTimestamp()
    })

    return true
  } catch (error) {
    console.error('Error updating administrator:', error)
    throw error
  }
}

export async function removeBusinessAdministrator(businessId: string, adminEmail: string) {
  try {
    const businessRef = doc(db, 'businesses', businessId)
    const businessDoc = await getDoc(businessRef)

    if (!businessDoc.exists()) {
      throw new Error('Negocio no encontrado')
    }

    const businessData = businessDoc.data() as Business
    const currentAdmins = businessData.administrators || []

    // Filtrar el administrador a remover
    const updatedAdmins = currentAdmins.filter(admin => admin.email !== adminEmail)

    // Extraer emails para el campo adminEmails
    const adminEmails = updatedAdmins.map(admin => admin.email)

    await updateDoc(businessRef, {
      administrators: updatedAdmins,
      adminEmails: adminEmails // Sincronizar campo para queries optimizadas
    })

    return true
  } catch (error) {
    console.error('Error removing administrator:', error)
    throw error
  }
}

export async function updateAdministratorPermissions(
  businessId: string,
  adminEmail: string,
  newPermissions: any
) {
  try {
    const businessRef = doc(db, 'businesses', businessId)
    const businessDoc = await getDoc(businessRef)

    if (!businessDoc.exists()) {
      throw new Error('Negocio no encontrado')
    }

    const businessData = businessDoc.data() as Business
    const currentAdmins = businessData.administrators || []

    // Actualizar permisos del administrador
    const updatedAdmins = currentAdmins.map(admin =>
      admin.email === adminEmail
        ? { ...admin, permissions: newPermissions }
        : admin
    )

    await updateDoc(businessRef, { administrators: updatedAdmins })

    return true
  } catch (error) {
    console.error('Error updating permissions:', error)
    throw error
  }
}

export async function transferBusinessOwnership(
  businessId: string,
  newOwnerEmail: string,
  newOwnerUid: string,
  currentOwnerUid: string,
  currentOwnerEmail: string
) {
  try {
    const businessRef = doc(db, 'businesses', businessId)
    const businessDoc = await getDoc(businessRef)

    if (!businessDoc.exists()) {
      throw new Error('Negocio no encontrado')
    }

    const businessData = businessDoc.data() as Business
    if (businessData.ownerId !== currentOwnerUid) {
      throw new Error('Solo el propietario puede transferir el negocio')
    }

    const currentAdmins = businessData.administrators || []

    // 1. Preparar al dueño actual como nuevo administrador
    const oldOwnerAsAdmin = {
      uid: currentOwnerUid,
      email: currentOwnerEmail,
      role: 'admin' as const,
      addedAt: new Date(),
      addedBy: currentOwnerUid,
      permissions: {
        manageProducts: true,
        manageOrders: true,
        manageAdmins: true,
        viewReports: true,
        editBusiness: true
      }
    }

    // 2. Remover al nuevo dueño de la lista de admins si estaba ahí
    const filteredAdmins = currentAdmins.filter(admin => admin.email !== newOwnerEmail)

    // 3. Agregar al dueño anterior a la lista de admins
    const updatedAdmins = [...filteredAdmins, oldOwnerAsAdmin]

    await updateDoc(businessRef, {
      ownerId: newOwnerUid,
      email: newOwnerEmail,
      administrators: updatedAdmins,
      adminEmails: updatedAdmins.map(a => a.email),
      updatedAt: serverTimestamp()
    })

    return true
  } catch (error) {
    console.error('Error transferring ownership:', error)
    throw error
  }
}

/**
 * Genera un slug amigable para un producto basado en el username del negocio
 * y los primeros 3 caracteres del ID del producto.
 */
export function generateProductSlug(businessUsername: string, productId: string): string {
  const storePrefix = (businessUsername || '').slice(0, 3).toLowerCase()
  const idPrefix = (productId || '').slice(0, 3)
  return `${storePrefix}${idPrefix}`
}

// Funciones para Productos
export async function createProduct(productData: Omit<Product, 'id' | 'createdAt'>, businessUsername?: string) {
  try {
    // Filtrar valores undefined antes de enviar a Firestore
    const cleanProductData = cleanObject(productData)

    // Crear una referencia de documento para obtener el ID antes de guardar
    const productsRef = collection(db, 'products')
    const newDocRef = doc(productsRef)
    const productId = newDocRef.id

    // Generar slug si se proporciona el username del negocio
    let slug = null
    if (businessUsername) {
      slug = generateProductSlug(businessUsername, productId)
    }

    await setDoc(newDocRef, {
      ...cleanProductData,
      slug,
      createdAt: serverTimestamp()
    })

    if (productData.businessId) {
      invalidateProductsCache(productData.businessId)
      if (productData.autoHideByStock || (productData.variants && productData.variants.some(v => v.autoHideByStock))) {
        void syncProductsStockAvailability(productData.businessId).catch(console.error)
      }
    } else {
      invalidateProductsCache()
    }

    return productId
  } catch (error) {
    console.error('Error creating product:', error)
    throw error
  }
}

const productsInFlight = new Map<string, Promise<Product[]>>()

const mapAndSortProductDocs = (docs: any[]): Product[] => {
  const products = docs.map(doc => {
    const data = doc.data()
    return {
      id: doc.id,
      ...data,
      createdAt: toSafeDate(data.createdAt),
      updatedAt: toSafeDate(data.updatedAt)
    }
  }) as Product[]

  // Asegurar ordenamiento descendente en memoria
  products.sort((a, b) => {
    const dateA = a.createdAt instanceof Date ? a.createdAt.getTime() : (a.createdAt ? new Date(a.createdAt as any).getTime() : 0)
    const dateB = b.createdAt instanceof Date ? b.createdAt.getTime() : (b.createdAt ? new Date(b.createdAt as any).getTime() : 0)
    return dateB - dateA
  })
  return products
}

/**
 * Lee los productos del negocio SOLO desde la caché persistente de Firestore (IndexedDB).
 * No hace peticiones de red; útil para pintar la UI al instante mientras llega la versión del servidor.
 */
export async function getProductsByBusinessFromLocalCache(businessId: string): Promise<Product[] | null> {
  if (typeof window === 'undefined' || !businessId) return null
  try {
    const q = query(collection(db, 'products'), where('businessId', '==', businessId))
    const snapshot = await getDocsFromCache(q)
    if (snapshot.empty) return null
    return mapAndSortProductDocs(snapshot.docs)
  } catch {
    return null
  }
}

export async function getProductsByBusiness(businessId: string, forceRefresh: boolean = false): Promise<Product[]> {
  if (!forceRefresh) {
    const cached = getCachedProductsByBusiness(businessId)
    if (cached) {
      return cached
    }
  }

  // Deduplicar peticiones simultáneas (dashboard, monitor de stock...).
  // Las lecturas forzadas no se unen a una petición previa para no devolver datos anteriores a una escritura.
  const inFlight = productsInFlight.get(businessId)
  if (inFlight && !forceRefresh) return inFlight

  let request: Promise<Product[]> | undefined = undefined
  const run = async (): Promise<Product[]> => {
    try {
      // Consultar directamente por businessId (usa el índice simple automático sin fallar por índice compuesto
      // ni excluir documentos antiguos sin campo createdAt) y ordenar en memoria inmediatamente abajo.
      const q = query(
        collection(db, 'products'),
        where('businessId', '==', businessId)
      )
      const querySnapshot = await getDocs(q)
      const products = mapAndSortProductDocs(querySnapshot.docs)
      cacheProductsByBusiness(businessId, products)
      return products
    } catch (error) {
      console.error('Error getting products:', error)
      throw error
    } finally {
      if (productsInFlight.get(businessId) === request) {
        productsInFlight.delete(businessId)
      }
    }
  }

  const pending = run()
  request = pending
  productsInFlight.set(businessId, pending)
  return pending
}

export async function getProductsByIds(productIds: string[]): Promise<Product[]> {
  if (!productIds || productIds.length === 0) return []
  try {
    const products: Product[] = []
    const chunks: string[][] = []
    for (let i = 0; i < productIds.length; i += 30) {
      chunks.push(productIds.slice(i, i + 30))
    }
    
    for (const chunk of chunks) {
      const q = query(
        collection(db, 'products'),
        where('__name__', 'in', chunk)
      )
      const querySnapshot = await getDocs(q)
      querySnapshot.forEach(doc => {
        const data = doc.data()
        products.push({
          id: doc.id,
          ...data,
          createdAt: toSafeDate(data.createdAt),
          updatedAt: toSafeDate(data.updatedAt)
        } as Product)
      })
    }
    return products
  } catch (error) {
    console.error('Error getting products by ids:', error)
    return []
  }
}

/**
 * Obtener productos disponibles de forma aleatoria/reciente a través de todos los negocios
 * Optimizado para evitar bucles N+1 en la home
 */
/**
 * Obtener productos por lotes de IDs de negocios para optimizar carga en la home (evita N+1)
 */
export async function getProductsByBusinessesBatch(businessIds: string[]): Promise<Product[]> {
  try {
    if (businessIds.length === 0) return []

    // Separar en lotes de 30 para Firestore 'in' query
    const chunks: string[][] = []
    for (let i = 0; i < businessIds.length; i += 30) {
      chunks.push(businessIds.slice(i, i + 30))
    }

    const allProducts: Product[] = []
    await Promise.all(chunks.map(async (chunk) => {
      const q = query(
        collection(db, 'products'),
        where('isAvailable', '==', true),
        where('businessId', 'in', chunk)
      )
      const querySnapshot = await getDocs(q)
      querySnapshot.forEach(doc => {
        const data = doc.data()
        allProducts.push({
          id: doc.id,
          ...data,
          createdAt: toSafeDate(data.createdAt),
          updatedAt: toSafeDate(data.updatedAt)
        } as Product)
      })
    }))

    // Poblar caché de productos por negocio
    const groupedByBusiness: Record<string, Product[]> = {}
    allProducts.forEach(p => {
      if (p.businessId) {
        if (!groupedByBusiness[p.businessId]) groupedByBusiness[p.businessId] = []
        groupedByBusiness[p.businessId].push(p)
      }
    })
    Object.entries(groupedByBusiness).forEach(([bId, prods]) => {
      cacheProductsByBusiness(bId, prods)
    })

    return allProducts
  } catch (error) {
    console.error('Error in getProductsByBusinessesBatch:', error)
    return []
  }
}

export async function getGlobalProducts(category: string = 'all', limitCount: number = 20, groupId?: string): Promise<Product[]> {
  try {
    let products: Product[] = []
    const productsRef = collection(db, 'products')

    if (groupId === 'ALL') {
      let q
      if (category === 'all') {
        q = query(
          productsRef,
          where('isAvailable', '==', true),
          limit(limitCount)
        )
      } else {
        q = query(
          productsRef,
          where('isAvailable', '==', true),
          where('category', '==', category),
          limit(limitCount)
        )
      }
      const snapshot = await getDocs(q)
      products = snapshot.docs.map(doc => {
        const pData = doc.data()
        return {
          id: doc.id,
          ...pData,
          createdAt: toSafeDate(pData.createdAt)
        } as Product
      })
    } else {
      // Obtener negocios del grupo o negocios sin grupo
      const allBiz = await getAllBusinesses()
      const bizMap = new Map<string, Business>()
      allBiz.forEach(b => {
        if (!b.isHidden) {
          if (groupId) {
            if (b.groupId === groupId) bizMap.set(b.id, b)
          } else {
            if (!b.groupId) bizMap.set(b.id, b)
          }
        }
      })

      const businessIds = Array.from(bizMap.keys())
      if (businessIds.length === 0) {
        return []
      }

      // Dividir en lotes de 30 para Firestore 'in'
      const chunks: string[][] = []
      for (let i = 0; i < businessIds.length; i += 30) {
        chunks.push(businessIds.slice(i, i + 30))
      }

      const allFetched: Product[] = []
      await Promise.all(chunks.map(async (chunk) => {
        let q
        if (category === 'all') {
          q = query(
            productsRef,
            where('isAvailable', '==', true),
            where('businessId', 'in', chunk),
            limit(limitCount)
          )
        } else {
          q = query(
            productsRef,
            where('isAvailable', '==', true),
            where('category', '==', category),
            where('businessId', 'in', chunk),
            limit(limitCount)
          )
        }
        const snapshot = await getDocs(q)
        snapshot.docs.forEach(doc => {
          const pData = doc.data()
          const biz = bizMap.get(pData.businessId)
          if (!biz || biz.isHidden) return
          allFetched.push({
            id: doc.id,
            ...pData,
            businessName: pData.businessName || biz.name,
            businessImage: pData.businessImage || biz.image,
            createdAt: toSafeDate(pData.createdAt)
          } as Product)
        })
      }))

      // Deduplicar por ID y limitar
      const seen = new Set<string>()
      for (const p of allFetched) {
        if (!seen.has(p.id)) {
          seen.add(p.id)
          products.push(p)
          if (products.length >= limitCount) break
        }
      }
    }

    return products
  } catch (error) {
    console.error('Error getting global products:', error)
    return []
  }
}

/**
 * Obtener TODOS los productos de todas las tiendas
 * Para administración y vista de inventario global
 */
export async function getAllProducts(): Promise<Product[]> {
  try {
    const q = query(
      collection(db, 'products'),
      orderBy('createdAt', 'desc')
    )
    const querySnapshot = await getDocs(q)
    return querySnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      createdAt: toSafeDate(doc.data().createdAt),
      updatedAt: toSafeDate(doc.data().updatedAt)
    })) as Product[]
  } catch (error) {
    console.error('Error getting all products:', error)
    return []
  }
}

export async function updateProduct(productId: string, data: Partial<Product>) {
  try {
    // Filtrar valores undefined antes de enviar a Firestore
    const cleanData = cleanObject(data) as Record<string, unknown>

    // Campos con valor null o que fueron eliminados por cleanObject = eliminar del documento
    for (const [key, value] of Object.entries(data)) {
      if (value === null || value === undefined) {
        cleanData[key] = deleteField()
      }
    }

    const docRef = doc(db, 'products', productId)
    await updateDoc(docRef, cleanData)

    if (data.businessId) {
      invalidateProductsCache(data.businessId)
      if (data.autoHideByStock !== undefined || data.ingredients !== undefined || data.variants !== undefined) {
        void syncProductsStockAvailability(data.businessId).catch(console.error)
      }
    } else {
      // Buscar en el caché el businessId al que pertenecía este producto
      productsByBusinessCache.forEach((item, bId) => {
        if (item.products && item.products.some((p: Product) => p.id === productId)) {
          invalidateProductsCache(bId)
        }
      })
    }
  } catch (error) {
    console.error('Error updating product:', error)
    throw error
  }
}

export async function deleteProduct(productId: string) {
  try {
    const existing = await getProduct(productId)
    const businessId = existing?.businessId

    if (existing?.image) {
      try {
        const url = new URL(existing.image)
        const pathPart = url.pathname.split('/o/')[1]
        if (pathPart) {
          const fullPath = decodeURIComponent(pathPart.split('?')[0])
          const storageRef = ref(storage, fullPath)
          await deleteObject(storageRef)
        }
      } catch (e) {
        console.warn('Failed to delete product image from storage for', productId, e)
      }
    }

    const docRef = doc(db, 'products', productId)
    await deleteDoc(docRef)

    if (businessId) {
      invalidateProductsCache(businessId)
    } else {
      invalidateProductsCache()
    }
  } catch (error) {
    console.error('Error deleting product:', error)
    throw error
  }
}

/**
 * Extrae de forma segura el precio base original de un producto o variante antes de comisiones.
 */
function extractOriginalStorePrice(item: { price?: number; basePrice?: number; commission?: number; commissionType?: CommissionType }): number {
  if (typeof item.basePrice === 'number' && !Number.isNaN(item.basePrice) && item.basePrice > 0) {
    return item.basePrice
  }
  const rawPrice = typeof item.price === 'number' && !Number.isNaN(item.price) ? item.price : 0
  if (
    (item.commissionType === 'fuddi_assumed_by_customer' || item.commissionType === 'fixed_commission') &&
    typeof item.commission === 'number' &&
    item.commission > 0 &&
    item.commission < rawPrice
  ) {
    return rawPrice - item.commission
  }
  return rawPrice
}

/**
 * Aplica el tipo de comisión y porcentaje a todos los productos (y variantes) de una tienda en Firebase.
 */
export async function applyCommissionTypeToBusinessProducts(
  businessId: string,
  commissionType: CommissionType,
  commissionRate?: number,
  updateBusinessDoc: boolean = true
): Promise<{ updatedCount: number; products: Product[] }> {
  try {
    const normalizedRate = commissionType === 'subscription' ? 0 : normalizeCommissionRate(commissionRate)

    if (updateBusinessDoc) {
      await updateBusiness(businessId, {
        defaultCommissionType: commissionType,
        commissionRate: normalizedRate,
        updatedAt: new Date()
      })
    }

    const products = await getProductsByBusiness(businessId, true)
    if (products.length === 0) {
      return { updatedCount: 0, products: [] }
    }

    const batchSize = 400
    const updatedProducts: Product[] = []
    let currentBatch = writeBatch(db)
    let opCount = 0

    for (const product of products) {
      const pStorePrice = extractOriginalStorePrice(product)
      const pPricing = calculateCommissionPricing(
        pStorePrice,
        commissionType,
        normalizedRate,
        product.commission
      )

      let updatedVariants: ProductVariant[] | undefined = undefined
      if (product.variants && Array.isArray(product.variants) && product.variants.length > 0) {
        updatedVariants = product.variants.map(v => {
          const vStorePrice = extractOriginalStorePrice(v)
          const vPricing = calculateCommissionPricing(
            vStorePrice,
            commissionType,
            normalizedRate,
            v.commission
          )
          return cleanObject({
            ...v,
            price: vPricing.publicPrice,
            basePrice: vPricing.storePrice,
            commission: vPricing.commission,
            commissionType: vPricing.commissionType
          })
        })
      }

      const docRef = doc(db, 'products', product.id)
      const updatePayload: Record<string, any> = {
        price: pPricing.publicPrice,
        basePrice: pPricing.storePrice,
        commission: pPricing.commission,
        commissionType: pPricing.commissionType,
        updatedAt: serverTimestamp()
      }
      if (updatedVariants !== undefined) {
        updatePayload.variants = updatedVariants
      }

      currentBatch.update(docRef, cleanObject(updatePayload))
      opCount++

      updatedProducts.push({
        ...product,
        price: pPricing.publicPrice,
        basePrice: pPricing.storePrice,
        commission: pPricing.commission,
        commissionType: pPricing.commissionType,
        variants: updatedVariants || product.variants,
        updatedAt: new Date()
      })

      if (opCount >= batchSize) {
        await currentBatch.commit()
        currentBatch = writeBatch(db)
        opCount = 0
      }
    }

    if (opCount > 0) {
      await currentBatch.commit()
    }

    invalidateProductsCache(businessId)

    return {
      updatedCount: products.length,
      products: updatedProducts
    }
  } catch (error) {
    console.error('Error applying commission type to all products:', error)
    throw error
  }
}

// Obtener un producto por su ID
export async function getProduct(productId: string): Promise<Product | null> {
  try {
    const docRef = doc(db, 'products', productId)
    const docSnap = await getDoc(docRef)

    if (!docSnap.exists()) {
      return null
    }

    return {
      id: docSnap.id,
      ...docSnap.data()
    } as Product
  } catch (error) {
    console.error('Error getting product:', error)
    return null
  }
}

// Obtener un producto por su slug
export async function getProductBySlug(slug: string): Promise<Product | null> {
  try {
    const q = query(
      collection(db, 'products'),
      where('slug', '==', slug),
      limit(1)
    )
    const querySnapshot = await getDocs(q)
    if (!querySnapshot.empty) {
      const doc = querySnapshot.docs[0]
      return {
        id: doc.id,
        ...doc.data()
      } as Product
    }
    return null
  } catch (error) {
    console.error('Error getting product by slug:', error)
    return null
  }
}

// Obtener el negocio que contiene un producto
export async function getBusinessByProduct(productId: string): Promise<Business | null> {
  try {
    const product = await getProduct(productId)
    if (!product || !product.businessId) {
      return null
    }

    return await getBusiness(product.businessId)
  } catch (error) {
    console.error('Error getting business by product:', error)
    return null
  }
}

export function generateShortOrderCode(length = 6): string {
  const chars = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
  let result = ''
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length))
  }
  return result
}

const inFlightOrderCreations = new Map<string, Promise<string>>()
const completedOrderIds = new Set<string>()

// Funciones para Pedidos
export async function createOrder(
  orderData: Omit<Order, 'id' | 'createdAt'>,
  options?: { preferredOrderId?: string }
): Promise<string> {
  const preferredOrderId = options?.preferredOrderId?.trim() || undefined

  if (preferredOrderId) {
    if (completedOrderIds.has(preferredOrderId)) {
      return preferredOrderId
    }
    const existingPromise = inFlightOrderCreations.get(preferredOrderId)
    if (existingPromise) {
      return existingPromise
    }
  }

  const runCreateOrder = async (): Promise<string> => {
    try {
    // Filtrar valores undefined antes de enviar a Firestore
    const cleanOrderData = cleanObject(orderData)

    // Asegurarnos que siempre tenga la estructura correcta
    const resolvedPrimaryBusinessId = cleanOrderData.businessId || cleanOrderData.items?.[0]?.originalBusinessId || ''
    const resolvedBusinessIds = Array.from(
      new Set(
        [
          resolvedPrimaryBusinessId,
          ...(Array.isArray(cleanOrderData.businessIds) ? cleanOrderData.businessIds : []),
          ...(Array.isArray(cleanOrderData.items)
            ? cleanOrderData.items.map((it: any) => it?.originalBusinessId).filter(Boolean)
            : [])
        ].filter(Boolean)
      )
    )

    const standardizedOrder = {
      ...cleanOrderData,
      businessId: resolvedPrimaryBusinessId,
      ...(resolvedBusinessIds.length > 0 ? { businessIds: resolvedBusinessIds } : {}),
      status: cleanOrderData.status || 'pending',
      createdByAdmin: cleanOrderData.createdByAdmin ?? false,
      delivery: {
        type: cleanOrderData.delivery?.type || 'pickup',
        references: cleanOrderData.delivery?.references || cleanOrderData.delivery?.referencia || cleanOrderData.delivery?.selectedLocation?.referencia || '',
        sector: cleanOrderData.delivery?.sector || cleanOrderData.delivery?.selectedLocation?.sector || '',
        tarifa: cleanOrderData.delivery?.tarifa || cleanOrderData.delivery?.selectedLocation?.tarifa || (cleanOrderData.delivery?.deliveryCost !== undefined ? String(cleanOrderData.delivery.deliveryCost) : '0'),
        latlong: cleanOrderData.delivery?.latlong || cleanOrderData.delivery?.selectedLocation?.latlong || '',
        deliveryCost: cleanOrderData.delivery?.deliveryCost !== undefined
          ? cleanOrderData.delivery.deliveryCost
          : (parseFloat(cleanOrderData.delivery?.tarifa || cleanOrderData.delivery?.selectedLocation?.tarifa || '0') || 0),
        // Preservar photo
        ...((cleanOrderData.delivery?.photo || cleanOrderData.delivery?.selectedLocation?.photo) && {
          photo: cleanOrderData.delivery?.photo || cleanOrderData.delivery?.selectedLocation?.photo
        }),
        // Preservar mapLocation si existe
        ...((cleanOrderData.delivery?.mapLocation || cleanOrderData.delivery?.selectedLocation?.mapLocation) && {
          mapLocation: cleanOrderData.delivery?.mapLocation || cleanOrderData.delivery?.selectedLocation?.mapLocation
        }),
        // Preservar objeto completo de la ubicación seleccionada para cero reconsultas
        ...(cleanOrderData.delivery?.selectedLocation && { selectedLocation: cleanOrderData.delivery.selectedLocation }),
        // Preservar repartidor asignado cuando viene desde la UI
        assignedDelivery: cleanOrderData.delivery?.assignedDelivery ?? null,
        assignedDeliveryData: cleanOrderData.delivery?.assignedDeliveryData ?? null
      },
      statusHistory: {
        ...(cleanOrderData.statusHistory || {}),
        pendingAt: cleanOrderData.statusHistory?.pendingAt || serverTimestamp(),
        ...(cleanOrderData.createdByAdmin ? { confirmedAt: serverTimestamp() } : {})
      },
      businessSnapshot: cleanOrderData.businessSnapshot || null,
      rating: cleanOrderData.rating || null,
      customer: {
        name: cleanOrderData.customer?.name || 'Cliente',
        phone: cleanOrderData.customer?.phone || '',
        ...(cleanOrderData.customer?.id && { id: cleanOrderData.customer.id }),
        ...(cleanOrderData.customer?.telegramChatId && { telegramChatId: cleanOrderData.customer.telegramChatId })
      },
      payment: {
        ...(cleanOrderData.payment || {}),
        method: cleanOrderData.payment?.method || 'cash',
        ...(cleanOrderData.payment?.bankAccount && { bankAccount: cleanOrderData.payment.bankAccount })
      },
      paymentCollector: cleanOrderData.paymentCollector || (
        (cleanOrderData.createdByAdmin || cleanOrderData.delivery?.type === 'pickup') ? 'store' : 'fuddi'
      ),
      // Preservar explícitamente el campo notas
      ...(cleanOrderData.notas !== undefined && { notas: cleanOrderData.notas }),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }

    // Asegurar que timing cumpla el contrato canónico (scheduledDate: Timestamp nativo, scheduledTime: "HH:mm" 24h)
    if (standardizedOrder.timing) {
      standardizedOrder.timing = normalizeOrderTimingForFirestore(standardizedOrder.timing)
    }

    // Si es una orden manual, asegurarse que no tenga comisión y tenga la estructura de statusHistory
    if (standardizedOrder.createdByAdmin) {
      if (Array.isArray(standardizedOrder.items)) {
        standardizedOrder.items = standardizedOrder.items.map((item: any) => {
          const storePrice = (typeof item.basePrice === 'number' && !Number.isNaN(item.basePrice))
            ? item.basePrice
            : (typeof item.price === 'number' && !Number.isNaN(item.price) ? item.price : 0);
          return {
            ...item,
            price: storePrice,
            basePrice: storePrice,
            commission: 0,
            commissionType: 'no_commission',
            storeReceives: storePrice
          }
        });
      }

      standardizedOrder.statusHistory = {
        pendingAt: standardizedOrder.statusHistory.pendingAt,
        confirmedAt: null,
        preparingAt: null,
        readyAt: null,
        deliveredAt: null,
        cancelledAt: null,
        ...standardizedOrder.statusHistory // Preservar timestamps existentes
      }
    }

    // Snapshot Pattern: Asegurar que cada item tenga su productId, comboSelection e ingredientes resueltos
    if (Array.isArray(standardizedOrder.items)) {
      const itemsNeedingResolution = standardizedOrder.items.filter((it: any) => 
        !Array.isArray(it.ingredients) || it.ingredients.length === 0
      )
      
      const productsMap = new Map<string, Product>()
      let businessObj: any = null

      if (itemsNeedingResolution.length > 0) {
        const hasPremioAuto = itemsNeedingResolution.some((it: any) =>
          it.id === 'premio-especial-auto' || it.productId === 'premio-especial-auto' || it.esPremio
        )

        if (hasPremioAuto && standardizedOrder.businessId) {
          try {
            businessObj = await getBusiness(standardizedOrder.businessId)
          } catch (e) {
            console.error('[createOrder] Error fetching business for reward settings snapshot:', e)
          }
        }

        const productIds = Array.from(new Set(
          itemsNeedingResolution.map((it: any) => {
            const rawId = it.productId || it.product?.id || it.id || ''
            return (typeof rawId === 'string' && rawId.includes('-combo-'))
              ? rawId.split('-combo-')[0]
              : rawId
          }).filter((id: any) => id && id !== 'premio-especial-auto')
        )) as string[]

        if (productIds.length > 0) {
          try {
            const fetched = await getProductsByIds(productIds)
            fetched.forEach(p => productsMap.set(p.id, p))
          } catch (e) {
            console.error('[createOrder] Error fetching products for ingredients snapshot:', e)
          }
        }
      }

      standardizedOrder.items = standardizedOrder.items.map((item: any) => {
        const rawId = item.productId || item.product?.id || item.id || ''
        const prodId = (typeof rawId === 'string' && rawId.includes('-combo-'))
          ? rawId.split('-combo-')[0]
          : rawId
        const product = productsMap.get(prodId) || item.product

        const resolvedIngs = (Array.isArray(item.ingredients) && item.ingredients.length > 0)
          ? item.ingredients
          : resolveItemIngredients(item, product, businessObj?.rewardSettings)

        return {
          ...item,
          productId: prodId || '',
          ingredients: resolvedIngs || [],
          ...(item.esPremio !== undefined ? { esPremio: item.esPremio } : (item.id === 'premio-especial-auto' ? { esPremio: true } : {})),
          ...(item.comboSelection ? { comboSelection: item.comboSelection } : {}),
          ...(item.isCombo ? { isCombo: true } : {})
        }
      })
    }

    // Log para debugging
    if (process.env.NODE_ENV === 'development') {
      console.log('[Database] Saving order to Firestore:', {
        hasDelivery: !!standardizedOrder.delivery,
        deliveryType: standardizedOrder.delivery?.type,
        deliveryPhoto: standardizedOrder.delivery?.photo,
        fullDeliveryObject: standardizedOrder.delivery
      })
    }

    const shortId = preferredOrderId || generateShortOrderCode(6)
    const docRef = doc(db, 'orders', shortId)
    await commitWrite(setDoc(docRef, standardizedOrder), { label: `createOrder:${shortId}` })
    completedOrderIds.add(shortId)

    // Disparar notificación Push FCM de alta prioridad a la app Android de la tienda
    if (typeof window !== 'undefined') {
      try {
        const targetBizIds = Array.from(new Set([
          standardizedOrder.businessId,
          ...(Array.isArray(standardizedOrder.businessIds) ? standardizedOrder.businessIds : [])
        ].filter(Boolean)))
        for (const targetBizId of targetBizIds) {
          fetch('/api/notifications', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              businessId: targetBizId,
              orderId: shortId,
              type: 'new_order',
              orderData: {
                customer: standardizedOrder.customer,
                total: standardizedOrder.total,
                items: standardizedOrder.items
              }
            })
          }).catch(() => {})
        }
      } catch (_pushErr) {}

      // Disparar pre-validación automática por IA (Iris) si la orden trae comprobante adjunto sin validar
      if (
        standardizedOrder.payment?.receiptImageUrl &&
        !standardizedOrder.payment?.aiValidation &&
        standardizedOrder.payment?.paymentStatus !== 'paid'
      ) {
        try {
          fetch('/api/order/validate-receipt', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ orderId: shortId }),
            keepalive: true
          }).catch(() => {})
        } catch (_valErr) {}
      }
    }

    // Registrar log persistente en debug_logs
    logDebug('order_creation', `Orden creada en Firestore: ${shortId}`, {
      orderId: shortId,
      businessId: standardizedOrder.businessId,
      createdByAdmin: standardizedOrder.createdByAdmin,
      timing: standardizedOrder.timing,
      customerName: standardizedOrder.customer?.name,
      customerPhone: standardizedOrder.customer?.phone,
      deliveryType: standardizedOrder.delivery?.type,
      total: standardizedOrder.total
    }, {
      businessId: standardizedOrder.businessId,
      orderId: shortId,
      customerName: standardizedOrder.customer?.name,
      customerPhone: standardizedOrder.customer?.phone,
      level: 'info'
    }).catch(() => {})

    // Registrar o verificar automáticamente que el cliente exista en la colección 'clients'
    try {
      const customerPhone = standardizedOrder.customer?.phone
      const customerName = standardizedOrder.customer?.name || customerPhone
      const customerEmail = standardizedOrder.customer?.email
      if (customerPhone) {
        getOfflineQueue().enqueueTask('ensureClient', {
          phone: customerPhone,
          name: customerName,
          email: customerEmail
        }, `client_${customerPhone}`)
      }
    } catch (clientErr) {
      console.warn('⚠️ Excepción silenciada al asegurar registro de cliente:', clientErr)
    }

    // 3. REGISTRO AUTOMÁTICO DE CONSUMO (descontar stock de forma diferida/persistente)
    try {
      const orderDateStr = standardizedOrder.timing?.scheduledDate
        ? toSafeDate(standardizedOrder.timing.scheduledDate).toISOString().split('T')[0]
        : new Date().toISOString().split('T')[0]

      getOfflineQueue().enqueueTask('registerConsumption', {
        businessId: standardizedOrder.businessId,
        items: standardizedOrder.items,
        orderDate: orderDateStr,
        orderId: docRef.id
      }, `consumption_${docRef.id}`)
    } catch (consumeError) {
      console.error('Error al encolar consumo de stock:', consumeError)
    }

    // 4. REGISTRO AUTOMÁTICO DE VENTAS (salesCount acumulado por producto para ordenamiento instantáneo)
    try {
      if (Array.isArray(standardizedOrder.items)) {
        const salesDeltas = new Map<string, number>()
        standardizedOrder.items.forEach((item: any) => {
          const rawId = item.productId || item.product?.id || item.id || ''
          const prodId = (typeof rawId === 'string' && rawId.includes('-combo-'))
            ? rawId.split('-combo-')[0]
            : rawId
          if (prodId && prodId !== 'premio-especial-auto') {
            const qty = item.quantity || 1
            salesDeltas.set(prodId, (salesDeltas.get(prodId) || 0) + qty)
          }
        })

        for (const [prodId, qty] of salesDeltas.entries()) {
          const prodRef = doc(db, 'products', prodId)
          updateDoc(prodRef, {
            salesCount: firestoreIncrement(qty)
          }).catch(err => {
            console.warn(`[createOrder] Error actualizando salesCount para ${prodId}:`, err)
          })
        }
      }
    } catch (salesError) {
      console.warn('⚠️ Excepción silenciada al actualizar salesCount:', salesError)
    }

    // 5. MARCAR CONVERSACIÓN DE WHATSAPP BUSINESS COMO CONFIRMADA Y VINCULAR ORDEN
    try {
      const targetBizIds = Array.from(new Set([
        standardizedOrder.businessId,
        ...(Array.isArray(standardizedOrder.businessIds) ? standardizedOrder.businessIds : [])
      ].filter(Boolean)))
      if (targetBizIds.length > 0 && standardizedOrder.status !== 'cancelled' && standardizedOrder.status !== 'borrador') {
        void confirmWhatsAppConversationsForOrder({
          businessIds: targetBizIds,
          orderId: docRef.id,
          customerPhone: standardizedOrder.customer?.phone,
          customerId: (standardizedOrder.customer as any)?.id || (standardizedOrder as any).clientId,
          customerName: standardizedOrder.customer?.name,
          orderSource: standardizedOrder.createdByAgent
            ? 'ai_agent'
            : standardizedOrder.createdByAdmin
              ? 'manual'
              : 'checkout',
          orderTotal: typeof standardizedOrder.total === 'number' ? standardizedOrder.total : null,
          items: Array.isArray(standardizedOrder.items) ? standardizedOrder.items : []
        })
      }
    } catch (waErr) {
      console.warn('⚠️ Excepción silenciada al confirmar conversación de WhatsApp:', waErr)
    }

      return docRef.id
    } catch (error) {
      console.error('Error creating order:', error)
      throw error
    }
  }

  const promise = runCreateOrder()
  if (preferredOrderId) {
    inFlightOrderCreations.set(preferredOrderId, promise)
    promise.finally(() => {
      inFlightOrderCreations.delete(preferredOrderId)
    })
  }
  return promise
}

export function normalizeWhatsAppConversationPhone(raw?: string | null): string {
  if (!raw) return ''
  let digits = String(raw).replace(/\D/g, '')
  if (digits.startsWith('00593')) {
    digits = digits.slice(5)
  } else if (digits.startsWith('593') && digits.length >= 11) {
    digits = digits.slice(3)
  }
  if (digits.length === 11 && digits.startsWith('009')) {
    digits = digits.slice(1)
  } else if (digits.length > 0 && !digits.startsWith('0')) {
    digits = `0${digits}`
  }
  return digits
}

export async function confirmWhatsAppConversationsForOrder(params: {
  businessIds: string[]
  orderId: string
  customerPhone?: string | null
  customerId?: string | null
  customerName?: string | null
  orderSource?: 'manual' | 'checkout' | 'ai_agent'
  orderTotal?: number | null
  items?: any[]
  explicitDocId?: string | null
}) {
  try {
    const normPhone = normalizeWhatsAppConversationPhone(params.customerPhone)
    const cleanClientId = (params.customerId || '').trim()
    const cleanName = (params.customerName || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    if (!params.orderId || (normPhone.length < 9 && !cleanClientId && !params.explicitDocId && cleanName.length < 3)) {
      return
    }

    const itemsSummary = Array.isArray(params.items)
      ? params.items
          .map((it: any) => {
            const qty = it?.quantity || 1
            const name = it?.productName || it?.name || it?.product?.name || 'Producto'
            const variant = it?.variant || it?.variantName
            return `${qty}x ${name}${variant && variant !== name ? ` (${variant})` : ''}`
          })
          .join(', ')
      : ''

    const nowMillis = Date.now()
    const payload: Record<string, any> = {
      status: 'confirmed',
      confirmedOrderId: params.orderId,
      confirmedOrderSource: params.orderSource || 'manual',
      confirmedOrderTotal: typeof params.orderTotal === 'number' ? params.orderTotal : null,
      confirmedOrderSummary: itemsSummary,
      confirmedAtMillis: nowMillis,
      resolvedAtMillis: nowMillis,
      reopenedAtMillis: null,
      unreadCount: 0,
      preorderState: null
    }

    for (const bizId of params.businessIds) {
      if (!bizId) continue
      const colRef = collection(db, 'businesses', bizId, 'whatsappPending')
      const snap = await getDocs(colRef)
      const updates: Promise<any>[] = []

      snap.docs.forEach((docSnap) => {
        const data = docSnap.data() || {}
        const docPhone = normalizeWhatsAppConversationPhone(data.phone || data.rawPhone)
        const docClientId =
          typeof data.fuddiClientId === 'string'
            ? data.fuddiClientId.trim()
            : data.fuddiClientId && typeof data.fuddiClientId === 'object' && typeof data.fuddiClientId.id === 'string'
              ? data.fuddiClientId.id.trim()
              : ''
        const docName = String(data.effectiveName || data.fuddiClientName || data.displayName || '')
          .trim()
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')

        const isExplicitMatch = Boolean(params.explicitDocId && docSnap.id === params.explicitDocId)
        const isPhoneMatch = normPhone.length >= 9 && (docPhone === normPhone || docSnap.id === `phone_${normPhone}` || data.id === `phone:${normPhone}`)
        const isClientMatch = Boolean(cleanClientId && docClientId && cleanClientId === docClientId)
        const isNameFallbackMatch = normPhone.length < 9 && !docPhone && cleanName.length >= 4 && cleanName.includes(' ') && docName === cleanName

        if (isExplicitMatch || isPhoneMatch || isClientMatch || isNameFallbackMatch) {
          updates.push(updateDoc(doc(db, 'businesses', bizId, 'whatsappPending', docSnap.id), payload))
        }
      })

      if (updates.length > 0) {
        await Promise.allSettled(updates)
      }
    }
  } catch (err) {
    console.warn('[confirmWhatsAppConversationsForOrder] Error:', err)
  }
}

export async function getOrdersByBusiness(businessId: string): Promise<Order[]> {
  try {
    const q = query(
      collection(db, 'orders'),
      where('businessId', '==', businessId),
      where('status', '!=', 'cancelled')
      // Temporalmente comentado hasta crear el índice
      // orderBy('createdAt', 'desc')
    )
    const querySnapshot = await getDocs(q)
    const orders = querySnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      createdAt: parseCreatedAt(doc.data().createdAt)
    })) as Order[]


    // Ordenar en JavaScript como alternativa temporal
    return orders.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
  } catch (error) {
    console.error('Error getting orders:', error)
    throw error
  }
}

// Obtiene todos los pedidos del negocio sin filtros de estado o fecha
export async function getOrdersByBusinessComplete(businessId: string): Promise<Order[]> {
  try {
    const q = query(
      collection(db, 'orders'),
      where('businessId', '==', businessId)
    )
    const querySnapshot = await getDocs(q)
    const orders = querySnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      createdAt: parseCreatedAt(doc.data().createdAt)
    })) as Order[]

    return orders.sort((a, b) => {
      const dateA = getOrderReferenceDate(a)
      const dateB = getOrderReferenceDate(b)
      return dateB.getTime() - dateA.getTime()
    })
  } catch (error) {
    console.error('Error getting complete orders:', error)
    throw error
  }
}

/**
 * Obtiene pedidos de forma paginada para un negocio.
 * Se ordena por fecha de creación descendente por defecto.
 */
export async function getOrdersByBusinessPaginated(
  businessId: string,
  limitCount: number = 20,
  lastOrderDoc?: any
): Promise<{ orders: Order[], lastDoc: any }> {
  try {
    let q = businessId === 'all'
      ? query(
          collection(db, 'orders'),
          orderBy('createdAt', 'desc'),
          limit(limitCount)
        )
      : query(
          collection(db, 'orders'),
          where('businessId', '==', businessId),
          orderBy('createdAt', 'desc'),
          limit(limitCount)
        )

    if (lastOrderDoc) {
      q = query(q, startAfter(lastOrderDoc))
    }

    const querySnapshot = await getDocs(q)
    const lastDoc = querySnapshot.docs[querySnapshot.docs.length - 1]
    
    const orders = querySnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      createdAt: parseCreatedAt(doc.data().createdAt)
    })) as Order[]

    return { orders, lastDoc }
  } catch (error) {
    console.error('Error getting paginated orders:', error)
    throw error
  }
}

/**
 * Obtiene todos los pedidos de un negocio correspondientes a una fecha específica (YYYY-MM-DD).
 * Consulta directamente en Firestore por rango de `createdAt` y de `timing.scheduledDate`
 * (tanto Timestamp como string legacy) para responder de inmediato incluso con fechas antiguas.
 */
export async function getOrdersByBusinessAndDate(
  businessId: string,
  dateStr: string
): Promise<Order[]> {
  try {
    const parts = dateStr.split('-').map(Number)
    if (parts.length !== 3 || parts.some(isNaN)) {
      return []
    }
    const [year, month, day] = parts
    const startOfDay = new Date(year, month - 1, day, 0, 0, 0, 0)
    const endOfDay = new Date(year, month - 1, day + 1, 0, 0, 0, 0)
    const startTs = Timestamp.fromDate(startOfDay)
    const endTs = Timestamp.fromDate(endOfDay)

    const ordersRef = collection(db, 'orders')
    const businessFilter = businessId !== 'all' ? [where('businessId', '==', businessId)] : []

    const qCreated = query(
      ordersRef,
      ...businessFilter,
      where('createdAt', '>=', startTs),
      where('createdAt', '<', endTs),
      orderBy('createdAt', 'desc')
    )

    const qScheduledTs = query(
      ordersRef,
      ...businessFilter,
      where('timing.type', '==', 'scheduled'),
      where('timing.scheduledDate', '>=', startTs),
      where('timing.scheduledDate', '<', endTs)
    )

    const qScheduledStr = query(
      ordersRef,
      ...businessFilter,
      where('timing.type', '==', 'scheduled'),
      where('timing.scheduledDate', '>=', dateStr),
      where('timing.scheduledDate', '<=', `${dateStr}\uf8ff`)
    )

    const results = await Promise.allSettled([
      getDocs(qCreated),
      getDocs(qScheduledTs),
      getDocs(qScheduledStr)
    ])

    const ordersMap = new Map<string, Order>()

    results.forEach((res, idx) => {
      if (res.status === 'fulfilled') {
        res.value.docs.forEach(docSnap => {
          if (!ordersMap.has(docSnap.id)) {
            const raw = docSnap.data()
            ordersMap.set(docSnap.id, {
              id: docSnap.id,
              ...raw,
              createdAt: parseCreatedAt(raw.createdAt)
            } as Order)
          }
        })
      } else {
        // qScheduledTs o qScheduledStr pueden fallar si no existe índice en algún entorno; no bloquear qCreated
        console.warn(`[getOrdersByBusinessAndDate] Sub-query ${idx} failed:`, res.reason)
      }
    })

    const parseLocalRefDate = (order: Order): Date => {
      if (order.timing?.type === 'scheduled' && order.timing.scheduledDate) {
        const sd: any = order.timing.scheduledDate
        if (typeof sd === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(sd)) {
          const [sy, sm, sday] = sd.split('-').map(Number)
          const d = new Date(sy, sm - 1, sday, 0, 0, 0, 0)
          if (order.timing.scheduledTime) {
            const [h, m] = order.timing.scheduledTime.split(':').map(Number)
            if (!isNaN(h) && !isNaN(m)) d.setHours(h, m, 0, 0)
          }
          return d
        }
        const parsed = getOrderReferenceDate(order)
        if (order.timing.scheduledTime) {
          const [h, m] = order.timing.scheduledTime.split(':').map(Number)
          if (!isNaN(h) && !isNaN(m)) {
            const d = new Date(parsed)
            d.setHours(h, m, 0, 0)
            return d
          }
        }
        return parsed
      }
      return parseCreatedAt(order.createdAt)
    }

    const filtered = Array.from(ordersMap.values()).filter(order => {
      const refDate = parseLocalRefDate(order)
      return refDate >= startOfDay && refDate < endOfDay
    })

    return filtered.sort((a, b) => parseLocalRefDate(b).getTime() - parseLocalRefDate(a).getTime())
  } catch (error) {
    console.error('Error getting orders by business and date:', error)
    throw error
  }
}


// Obtiene solo los pedidos recientes (de hoy en adelante) para un negocio específico.
// Esto se usa para el dashboard en la pestaña de "Hoy" para evitar cargar
// todo el historial desde Firebase en el primer render.
// Para pedidos programados, usa la fecha programada (timing.scheduledDate) si está disponible.
export async function getRecentOrdersByBusiness(businessId: string): Promise<Order[]> {
  try {
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())

    // Obtenemos todos los pedidos del negocio
    const allOrders = await getOrdersByBusiness(businessId)

    // Filtramos los pedidos recientes usando la fecha de referencia correcta
    const recentOrders = allOrders.filter(order => {
      const orderDate = getOrderReferenceDate(order)
      return orderDate >= today
    })

    // Ordenamos por la fecha de referencia
    return recentOrders.sort((a, b) => {
      const dateA = getOrderReferenceDate(a)
      const dateB = getOrderReferenceDate(b)
      return dateB.getTime() - dateA.getTime()
    })
  } catch (error) {
    console.error('Error getting recent orders:', error)
    throw error
  }
}

// Obtiene los pedidos históricos (anteriores a hoy) para un negocio específico.
// Se usará de forma lazy cuando el usuario entre a la pestaña de Historial.
// Para pedidos programados, usa la fecha programada (timing.scheduledDate) si está disponible.
export async function getHistoricalOrdersByBusiness(businessId: string): Promise<Order[]> {
  try {
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())

    // Obtenemos todos los pedidos del negocio
    const allOrders = await getOrdersByBusiness(businessId)

    // Filtramos los pedidos históricos usando la fecha de referencia correcta
    const historicalOrders = allOrders.filter(order => {
      const orderDate = getOrderReferenceDate(order)
      return orderDate < today
    })

    // Ordenamos por la fecha de referencia
    return historicalOrders.sort((a, b) => {
      const dateA = getOrderReferenceDate(a)
      const dateB = getOrderReferenceDate(b)
      return dateB.getTime() - dateA.getTime()
    })
  } catch (error) {
    console.error('Error getting historical orders:', error)
    throw error
  }
}

// Función auxiliar para obtener la fecha de referencia de un pedido
function getOrderReferenceDate(order: Order): Date {
  // Si es un pedido programado y tiene scheduledDate, usamos esa fecha
  if (order.timing?.type === 'scheduled' && order.timing.scheduledDate) {
    // Si es un Timestamp de Firestore (con seconds)
    if (typeof order.timing.scheduledDate === 'object' && 'seconds' in order.timing.scheduledDate) {
      return new Date(order.timing.scheduledDate.seconds * 1000);
    }
    // Si es un string de fecha
    if (typeof order.timing.scheduledDate === 'string') {
      return new Date(order.timing.scheduledDate);
    }
  }
  // Si no es programado o no tiene scheduledDate, usar createdAt
  return order.createdAt instanceof Date ? order.createdAt : parseCreatedAt(order.createdAt);
}

// Helper function para convertir createdAt a Date
function parseCreatedAt(createdAt: any): Date {
  if (!createdAt) {
    return new Date()
  }

  // Si es un Timestamp de Firestore
  if (createdAt && typeof createdAt.toDate === 'function') {
    return createdAt.toDate()
  }

  // Si es una cadena de fecha
  if (typeof createdAt === 'string') {
    return new Date(createdAt)
  }

  // Si ya es un objeto Date
  if (createdAt instanceof Date) {
    return createdAt
  }

  // Si es un objeto con seconds (Timestamp serializado)
  if (createdAt && createdAt.seconds) {
    return new Date(createdAt.seconds * 1000)
  }

  // Fallback
  return new Date()
}

export async function getAllOrders(): Promise<Order[]> {
  try {
    const q = query(
      collection(db, 'orders'),
      orderBy('createdAt', 'desc')
    )
    const querySnapshot = await getDocs(q)
    const orders = querySnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      createdAt: parseCreatedAt(doc.data().createdAt)
    })) as Order[]

    return orders
  } catch (error) {
    console.error('Error getting all orders:', error)
    // Si falla el orderBy, intentar sin él
    try {
      const querySnapshot = await getDocs(collection(db, 'orders'))
      const orders = querySnapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        createdAt: parseCreatedAt(doc.data().createdAt)
      })) as Order[]

      // Ordenar en JavaScript
      return orders.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    } catch (fallbackError) {
      console.error('Error in fallback query:', fallbackError)
      throw fallbackError
    }
  }
}

const PRE_DELIVERED_ORDER_STATUSES = new Set<Order['status']>([
  'borrador',
  'pending',
  'confirmed',
  'preparing',
  'ready',
  'on_way',
])

export async function updateOrderStatus(orderId: string, status: Order['status'], reason?: string, confirmationSource?: 'email' | 'app' | 'telegram_bot' | 'telegram_miniapp') {
  try {
    const docRef = doc(db, 'orders', orderId)

    // Protección: no retroceder un pedido que ya figura como Entregado a un estado anterior
    if (PRE_DELIVERED_ORDER_STATUSES.has(status)) {
      try {
        const currentSnap = await getDocSmart(docRef)
        if (currentSnap.exists() && currentSnap.data()?.status === 'delivered') {
          console.warn(`[updateOrderStatus] Bloqueado retroceso de delivered -> ${status} para orden ${orderId}`)
          return
        }
      } catch {
        // Si falla la lectura previa (p. ej. offline), la regla de Firestore valida en servidor al sincronizar
      }
    }
    // Mapear el campo de historial correspondiente al estado
    const historyFieldMap: Record<Order['status'], string> = {
      borrador: 'statusHistory.borradorAt',
      pending: 'statusHistory.pendingAt',
      confirmed: 'statusHistory.confirmedAt',
      preparing: 'statusHistory.preparingAt',
      ready: 'statusHistory.readyAt',
      on_way: 'statusHistory.on_wayAt',
      delivered: 'statusHistory.deliveredAt',
      cancelled: 'statusHistory.cancelledAt'
    }

    const updatePayload: any = {
      status,
      updatedAt: serverTimestamp(),
      [historyFieldMap[status]]: serverTimestamp()
    }

    if (confirmationSource) {
      updatePayload.confirmationSource = confirmationSource
    } else if (status === 'confirmed' || status === 'preparing') {
      // Si la orden se confirma y no se indicó origen explícito, asignar 'app' por defecto
      updatePayload.confirmationSource = 'app'
    }

    if (status === 'cancelled') {
      if (reason) {
        updatePayload.rejectionReason = reason
      }
      // Revertir salesCount de los productos de la orden cancelada
      getDocSmart(docRef).then(orderSnap => {
        if (orderSnap.exists()) {
          const orderData = orderSnap.data()
          if (orderData.status !== 'cancelled' && Array.isArray(orderData.items)) {
            const deltas = new Map<string, number>()
            orderData.items.forEach((item: any) => {
              const rawId = item.productId || item.product?.id || item.id || ''
              const prodId = (typeof rawId === 'string' && rawId.includes('-combo-'))
                ? rawId.split('-combo-')[0]
                : rawId
              if (prodId && prodId !== 'premio-especial-auto') {
                const qty = item.quantity || 1
                deltas.set(prodId, (deltas.get(prodId) || 0) + qty)
              }
            })
            for (const [prodId, qty] of deltas.entries()) {
              const prodRef = doc(db, 'products', prodId)
              updateDoc(prodRef, {
                salesCount: firestoreIncrement(-qty)
              }).catch(() => {})
            }
          }
        }
      }).catch(err => {
        console.warn('[updateOrderStatus] Error revirtiendo salesCount:', err)
      })
    }

    // Además, mantener un alias plano deliveredAt para consultas/UX cuando aplica
    if (status === 'delivered') {
      updatePayload.deliveredAt = serverTimestamp()

      // Acreditar referido si existe (usando getDocSmart o tareas diferidas)
      getDocSmart(docRef).then(orderDoc => {
        if (orderDoc.exists()) {
          const orderData = orderDoc.data()
          if (orderData.referralCode) {
            getOfflineQueue().enqueueTask('creditReferral', {
              orderId,
              referralCode: orderData.referralCode
            }, `referral_${orderId}`)
          }
        }
      }).catch(refError => {
        console.error('Error crediting referral on delivery:', refError)
      })
    }

    await commitWrite(updateDoc(docRef, updatePayload), { label: `updateOrderStatus:${orderId}:${status}` })

    // Notificar al cliente del cambio de estado (en segundo plano y persistente)
    getDocSmart(docRef).then(orderSnap => {
      if (orderSnap.exists()) {
        const orderData = orderSnap.data()
        const customerPhone = orderData.customer?.phone || orderData.customerPhone
        const businessId = orderData.businessId
        if (customerPhone) {
          getOfflineQueue().enqueueTask('trackingNotification', {
            orderId,
            status,
            customerPhone,
            businessId
          }, `tracking_${orderId}_${status}`)
        }
      }
    }).catch(notifError => {
      console.error('[updateOrderStatus] Error sending tracking notification:', notifError)
    })
  } catch (error) {
    console.error('Error updating order status:', error)
    throw error
  }
}

export async function getOrder(orderId: string): Promise<Order | null> {
  try {
    const docRef = doc(db, 'orders', orderId)
    const docSnap = await getDocSmart(docRef)

    if (docSnap.exists()) {
      return {
        id: docSnap.id,
        ...docSnap.data(),
        createdAt: parseCreatedAt(docSnap.data().createdAt)
      } as Order
    }
    return null
  } catch (error) {
    console.error('Error getting order:', error)
    throw error
  }
}

export async function updateOrder(orderId: string, orderData: Partial<Omit<Order, 'id' | 'createdAt'>>) {
  try {
    const docRef = doc(db, 'orders', orderId)
    const cleanData = cleanObject(orderData)

    // Asegurar que timing siempre se persista con el contrato canónico (scheduledDate: Timestamp nativo, scheduledTime: "HH:mm" 24h)
    if (cleanData?.timing) {
      cleanData.timing = normalizeOrderTimingForFirestore(cleanData.timing)
    }
    if (cleanData && cleanData['timing.scheduledDate']) {
      const normalizedTs = normalizeToFirestoreTimestamp(
        cleanData['timing.scheduledDate'],
        cleanData['timing.scheduledTime']
      )
      if (normalizedTs) {
        cleanData['timing.scheduledDate'] = normalizedTs
      }
    }
    if (cleanData && typeof cleanData['timing.scheduledTime'] === 'string') {
      const normalizedTime = normalizeOrderTime24h(cleanData['timing.scheduledTime'])
      if (normalizedTime) {
        cleanData['timing.scheduledTime'] = normalizedTime
      }
    }

    await commitWrite(updateDoc(docRef, {
      ...cleanData,
      updatedAt: serverTimestamp()
    }), { label: `updateOrder:${orderId}` })
  } catch (error) {
    console.error('Error updating order:', error)
    throw error
  }
}

export async function deleteOrder(orderId: string, skipStock: boolean = false) {
  try {
    if (!skipStock) {
      // Buscar y eliminar movimientos de stock asociados a esta orden (Recuperación)
      try {
        const movementsRef = collection(db, 'ingredientStockMovements')
        const q = query(movementsRef, where('orderId', '==', orderId))
        const snapshot = await getDocsSmart(q)

        if (!snapshot.empty) {
          const deletePromises = snapshot.docs.map(doc => deleteDoc(doc.ref))
          await Promise.all(deletePromises)
        }
      } catch (revertError) {
        console.error('Error al recuperar stock:', revertError)
      }
    }

    const docRef = doc(db, 'orders', orderId)
    await commitWrite(deleteDoc(docRef), { label: `deleteOrder:${orderId}` })
  } catch (error) {
    console.error('❌ Error al eliminar orden:', error);
    throw error;
  }
}

// Función para obtener información del repartidor
export async function getDelivery(deliveryId: string): Promise<Delivery | null> {
  try {
    const docRef = doc(db, 'deliveries', deliveryId)
    const docSnap = await getDocSmart(docRef)

    if (docSnap.exists()) {
      const deliveryData = docSnap.data()
      const delivery: Delivery = {
        id: docSnap.id,
        nombres: deliveryData.nombres || '',
        celular: deliveryData.celular || '',
        email: deliveryData.email || '',
        fotoUrl: deliveryData.fotoUrl || '',
        estado: deliveryData.estado || 'inactivo',
        fechaRegistro: deliveryData.fechaRegistro || '',
        uid: deliveryData.uid || ''
      }
      return delivery
    }
    return null
  } catch (error) {
    console.error('Error getting delivery person:', error)
    throw error
  }
}

/**
 * Asigna un repartidor a una orden guardando tanto su ID como sus datos embebidos
 * para evitar consultas adicionales a la colección de deliveries al visualizar la orden.
 */
export async function assignDeliveryToOrder(
  orderId: string,
  deliveryId: string | null,
  deliveryData?: Partial<Delivery> | null,
  acceptanceStatus: 'pending' | 'accepted' = 'pending'
) {
  try {
    let assignedData: any = null
    if (deliveryId) {
      if (deliveryData && deliveryData.nombres) {
        assignedData = {
          id: deliveryId,
          nombres: deliveryData.nombres,
          celular: deliveryData.celular || '',
          fotoUrl: deliveryData.fotoUrl || '',
          email: deliveryData.email || ''
        }
      } else {
        const fetched = await getDelivery(deliveryId)
        if (fetched) {
          assignedData = {
            id: fetched.id,
            nombres: fetched.nombres,
            celular: fetched.celular || '',
            fotoUrl: fetched.fotoUrl || '',
            email: fetched.email || ''
          }
        }
      }
    }

    const orderRef = doc(db, 'orders', orderId)
    await commitWrite(updateDoc(orderRef, {
      'delivery.assignedDelivery': deliveryId || null,
      'delivery.assignedDeliveryData': assignedData,
      'delivery.acceptanceStatus': acceptanceStatus,
      updatedAt: serverTimestamp()
    }), { label: `assignDelivery:${orderId}` })

    return assignedData
  } catch (error) {
    console.error('Error assigning delivery to order:', error)
    throw error
  }
}


// Funciones para subir imágenes con compresión automática defensiva
export async function uploadImage(file: File | Blob, path: string): Promise<string> {
  try {
    let fileToUpload: Blob = file
    // Si estamos en navegador y el archivo es un File de imagen mayor a 150KB, comprimirlo automáticamente
    if (typeof window !== 'undefined' && file instanceof File) {
      const type = (file.type || '').toLowerCase()
      const isImg = type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name || '')
      const isVectorOrAnim = type.includes('svg') || type.includes('gif')
      if (isImg && !isVectorOrAnim && file.size > 150 * 1024) {
        try {
          fileToUpload = await optimizeImage(file, 1200, 0.75)
        } catch (compErr) {
          console.warn('Compresión automática en uploadImage falló, usando archivo original:', compErr)
        }
      }
    }

    const storageRef = ref(storage, path)
    const snapshot = await uploadBytes(storageRef, fileToUpload)
    const downloadURL = await getDownloadURL(snapshot.ref)
    return downloadURL
  } catch (error) {
    console.error('Error uploading image:', error)
    throw error
  }
}

// Función para buscar negocios por categoría o nombre
export async function searchBusinesses(searchTerm: string, category?: string, groupId?: string): Promise<Business[]> {
  try {
    const all = await getAllBusinesses()
    let businesses = all.filter(b => !b.isHidden)

    // Filtrar por categoría
    if (category && category !== 'all') {
      businesses = businesses.filter(business =>
        business.categories && business.categories.includes(category)
      )
    }

    // Filtrar por término de búsqueda
    if (searchTerm) {
      businesses = businesses.filter(business =>
        business.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        business.description.toLowerCase().includes(searchTerm.toLowerCase())
      )
    }

    // Filtrar por grupo de cobertura
    if (groupId) {
      businesses = businesses.filter(business => business.groupId === groupId)
    }

    return businesses
  } catch (error) {
    console.error('Error searching businesses:', error)
    throw error
  }
}

// Funciones para Categorías de Negocios
export async function addCategoryToBusiness(businessId: string, categoryName: string) {
  try {
    const businessRef = doc(db, 'businesses', businessId)
    const businessSnap = await getDoc(businessRef)

    if (!businessSnap.exists()) {
      throw new Error('Negocio no encontrado')
    }

    const businessData = businessSnap.data() as Business
    const currentCategories = businessData.categories || []

    // Evitar categorías duplicadas
    if (currentCategories.includes(categoryName)) {
      throw new Error('Esta categoría ya existe')
    }

    const updatedCategories = [...currentCategories, categoryName]

    await updateDoc(businessRef, {
      categories: updatedCategories,
      updatedAt: serverTimestamp()
    })

    return updatedCategories
  } catch (error) {
    console.error('Error adding category:', error)
    throw error
  }
}

export async function removeCategoryFromBusiness(businessId: string, categoryName: string) {
  try {
    const businessRef = doc(db, 'businesses', businessId)
    const businessSnap = await getDoc(businessRef)

    if (!businessSnap.exists()) {
      throw new Error('Negocio no encontrado')
    }

    const businessData = businessSnap.data() as Business
    const currentCategories = businessData.categories || []

    const updatedCategories = currentCategories.filter(cat => cat !== categoryName)

    await updateDoc(businessRef, {
      categories: updatedCategories,
      updatedAt: serverTimestamp()
    })

    return updatedCategories
  } catch (error) {
    console.error('Error removing category:', error)
    throw error
  }
}

export async function getBusinessCategories(businessId: string): Promise<string[]> {
  try {
    const businessRef = doc(db, 'businesses', businessId)
    const businessSnap = await getDoc(businessRef)

    if (!businessSnap.exists()) {
      return []
    }

    const businessData = businessSnap.data() as Business
    return businessData.categories || []
  } catch (error) {
    console.error('Error getting business categories:', error)
    return []
  }
}

// Funciones de Autenticación con Google
export async function signInWithGoogle(): Promise<UserCredential> {
  try {
    // Usar popup para obtener el resultado directamente
    return await signInWithPopup(auth, googleProvider);
  } catch (error: any) {
    console.error('Error signing in with Google:', error);
    throw new Error(`Error al iniciar sesión con Google: ${error.message}`);
  }
}

// Función para manejar el resultado del redirect
export async function resolveBusinessLoginEmail(identifier: string): Promise<string> {
  const trimmedIdentifier = identifier.trim()

  if (!trimmedIdentifier) {
    throw new Error('Ingresa tu correo o celular.')
  }

  if (trimmedIdentifier.includes('@')) {
    return trimmedIdentifier.toLowerCase()
  }

  const normalizedPhone = normalizeEcuadorianPhone(trimmedIdentifier)

  if (!normalizedPhone || !/^09\d{8}$/.test(normalizedPhone)) {
    throw new Error('Ingresa un correo valido o un celular ecuatoriano valido.')
  }

  const q = query(
    collection(db, 'businesses'),
    where('phone', '==', normalizedPhone),
    limit(2)
  )
  const querySnapshot = await getDocs(q)

  if (querySnapshot.empty) {
    throw new Error('No encontramos una tienda vinculada a ese celular.')
  }

  if (querySnapshot.size > 1) {
    throw new Error('Ese celular esta asociado a varias tiendas. Ingresa con tu correo.')
  }

  const businessData = querySnapshot.docs[0].data() as Business
  if (!businessData.email) {
    throw new Error('Esta tienda no tiene un correo vinculado para iniciar sesion.')
  }

  return businessData.email.toLowerCase()
}

export async function signInBusinessWithEmailOrPhone(identifier: string, password: string): Promise<UserCredential> {
  try {
    const email = await resolveBusinessLoginEmail(identifier)
    return await signInWithEmailAndPassword(auth, email, password)
  } catch (error: any) {
    console.error('Error signing in business with password:', error)

    if (error.code === 'auth/invalid-credential' || error.code === 'auth/wrong-password' || error.code === 'auth/user-not-found') {
      throw new Error('Correo/celular o contrasena incorrectos.')
    }

    throw new Error(error.message || 'Error al iniciar sesion. Intenta de nuevo.')
  }
}

export async function linkCurrentBusinessPasswordLogin(businessId: string, password: string): Promise<'linked' | 'updated'> {
  const user = auth.currentUser

  if (!user?.email) {
    throw new Error('Tu cuenta necesita un correo para activar el ingreso con contrasena.')
  }

  if (password.length < 6) {
    throw new Error('La contrasena debe tener al menos 6 caracteres.')
  }

  const hasPasswordProvider = user.providerData.some(provider => provider.providerId === 'password')

  try {
    if (hasPasswordProvider) {
      await updatePassword(user, password)
    } else {
      const credential = EmailAuthProvider.credential(user.email, password)
      await linkWithCredential(user, credential)
    }

    await updateBusiness(businessId, {
      passwordLoginEnabled: true,
      passwordLoginEmail: user.email.toLowerCase(),
      passwordLoginUpdatedAt: serverTimestamp()
    } as any)

    return hasPasswordProvider ? 'updated' : 'linked'
  } catch (error: any) {
    console.error('Error linking business password login:', error)

    if (error.code === 'auth/requires-recent-login') {
      throw new Error('Por seguridad, vuelve a iniciar sesion con Google y luego intenta activar la contrasena.')
    }

    if (error.code === 'auth/email-already-in-use' || error.code === 'auth/credential-already-in-use') {
      throw new Error('Ese correo ya esta vinculado a otra cuenta con contrasena.')
    }

    if (error.code === 'auth/weak-password') {
      throw new Error('La contrasena debe tener al menos 6 caracteres.')
    }

    throw new Error(error.message || 'No se pudo activar el ingreso con contrasena.')
  }
}

export async function handleGoogleRedirectResult() {
  try {
    const result = await getRedirectResult(auth);

    if (result?.user) {
      // Verificar acceso completo del usuario (propietario o administrador)
      const businessAccess = await getUserBusinessAccess(
        result.user.email || '',
        result.user.uid
      );

      console.log('🏢 Business access result:', {
        owned: businessAccess.ownedBusinesses.length,
        admin: businessAccess.adminBusinesses.length,
        hasAccess: businessAccess.hasAccess
      });

      // Determinar businessId preferido (primero propias, luego como admin)
      let preferredBusinessId = null;
      if (businessAccess.ownedBusinesses.length > 0) {
        preferredBusinessId = businessAccess.ownedBusinesses[0].id;
      } else if (businessAccess.adminBusinesses.length > 0) {
        preferredBusinessId = businessAccess.adminBusinesses[0].id;
      }

      return {
        user: result.user,
        hasBusinessProfile: businessAccess.ownedBusinesses.length > 0,
        isAdministrator: businessAccess.adminBusinesses.length > 0,
        hasAccess: businessAccess.hasAccess,
        businessId: preferredBusinessId,
        ownedBusinesses: businessAccess.ownedBusinesses,
        adminBusinesses: businessAccess.adminBusinesses
      }
    } else {
      return null;
    }

  } catch (error: any) {
    // Si el error es porque no hay redirect result, no es realmente un error
    if (error.code === 'auth/no-auth-event') {
      return null;
    }

    console.error('❌ Error handling Google redirect result:', error);
    throw new Error(`Error al procesar resultado de Google: ${error.message}`)
  }
}

export async function createBusinessFromGoogleAuth(userData: {
  name: string
  username?: string
  phone: string
  address?: string
  description?: string
}) {
  try {
    const user = auth.currentUser
    if (!user) {
      throw new Error('Usuario no autenticado')
    }

    const businessData = {
      name: userData.name,
      username: userData.username || `user_${user.uid.slice(0, 8)}`, // Generate username if not provided
      phone: userData.phone,
      description: userData.description || '',
      email: user.email || '',
      ownerId: user.uid,
      categories: [] as string[],
      mapLocation: {
        lat: 0,
        lng: 0
      },
      references: '',
      administrators: [], // Inicializar vacío para administradores adicionales
      adminEmails: [], // Inicializar vacío para queries optimizadas
      schedule: {
        monday: { open: '09:00', close: '18:00', isOpen: true },
        tuesday: { open: '09:00', close: '18:00', isOpen: true },
        wednesday: { open: '09:00', close: '18:00', isOpen: true },
        thursday: { open: '09:00', close: '18:00', isOpen: true },
        friday: { open: '09:00', close: '18:00', isOpen: true },
        saturday: { open: '09:00', close: '18:00', isOpen: true },
        sunday: { open: '09:00', close: '18:00', isOpen: false }
      },
      notificationSettings: {
        emailOrderClient: true,
        emailOrderManual: false,
        emailCheckoutProgress: false
      },
      defaultCommissionType: NEW_BUSINESS_DEFAULT_COMMISSION_TYPE,
      commissionRate: NEW_BUSINESS_DEFAULT_COMMISSION_RATE,
      isActive: true,
      updatedAt: new Date()
    }

    const businessId = await createBusiness(businessData)
    return businessId
  } catch (error) {
    console.error('Error creating business from Google auth:', error)
    throw error
  }
}

export async function getAllClientsGlobal(): Promise<FirestoreClient[]> {
  try {
    const q = query(collection(db, 'clients'));
    const querySnapshot = await getDocs(q);
    const clients = querySnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      // Ensure dates are properly handled if needed, though raw Firestore timestamps are often fine until display
    })) as FirestoreClient[];
    return clients;
  } catch (error) {
    console.error('Error getting all clients:', error);
    throw error;
  }
}

// Entrada de auditoría para cambios y vinculaciones de teléfonos de un cliente
export interface ClientPhoneHistoryEntry {
  phone: string
  action: 'add_additional' | 'set_primary' | 'merge_client'
  previousPrimaryPhone?: string
  mergedFromClientId?: string
  mergedFromName?: string
  businessId?: string
  businessName?: string
  actorUid?: string
  actorEmail?: string
  note?: string
  changedAt: string // ISO string (no usar serverTimestamp() dentro de arrays en Firestore)
}

// Definir el tipo para el cliente desde Firestore
export interface FirestoreClient {
  id: string;
  nombres: string;
  celular: string;
  additionalPhones?: string[];
  phoneHistory?: ClientPhoneHistoryEntry[];
  email?: string;
  fecha_de_registro?: string;
  createdAt?: any;
  updatedAt?: any;
  pinHash?: string | null;
  photoURL?: string; // URL de la imagen de perfil del usuario
  lastLoginAt?: any;
  lastRegistrationAt?: any;
  loginSource?: string;
  telegramChatId?: string;
  lastTelegramLinkDate?: any;
  googleEmail?: string;
  googleUid?: string;
  googleContactSynced?: boolean;
  googleContactSyncedAt?: any;
  notas?: string;
  sessionVersion?: number;
  forceLogoutAt?: any;
}

export interface LinkPhoneToClientParams {
  targetClientId: string;
  newPhone: string;
  makePrimary?: boolean;
  businessId?: string;
  conversationDocId?: string;
  activeOrderId?: string;
  note?: string;
}

export interface LinkPhoneToClientResult {
  client: FirestoreClient;
  locations: ClientLocation[];
  linkedPhone: string;
  mergedDuplicateClientId: string | null;
}

function mapFirestoreClientDoc(id: string, data: Record<string, any>, fallbackPhone = ''): FirestoreClient {
  const additionalPhones = Array.isArray(data.additionalPhones)
    ? Array.from(
        new Set(
          data.additionalPhones
            .map((p: unknown) => String(p || '').trim())
            .filter(Boolean)
        )
      )
    : [];
  const phoneHistory = Array.isArray(data.phoneHistory)
    ? data.phoneHistory.filter((item: any) => item && typeof item === 'object')
    : [];
  return {
    id,
    nombres: data.nombres || '',
    celular: data.celular || fallbackPhone,
    additionalPhones,
    phoneHistory,
    email: data.email || '',
    photoURL: data.photoURL || '',
    fecha_de_registro: data.fecha_de_registro || '',
    pinHash: data.pinHash || null,
    notas: data.notas || '',
    telegramChatId: data.telegramChatId || undefined,
    sessionVersion: typeof data.sessionVersion === 'number' ? data.sessionVersion : 0,
    forceLogoutAt: data.forceLogoutAt
  } as FirestoreClient;
}

export interface ClientLocation {
  id: string;
  id_cliente: string;
  referencia: string;
  sector: string;
  tarifa: string;
  latlong: string;
  label?: string;
  photo?: string;
  isFavorite?: boolean;
  createdBy?: 'client' | 'admin';
}

// Nueva función para obtener un negocio por su username
export async function getBusinessByUsername(username: string): Promise<Business | null> {
  const cached = getCachedBusinessByUsername(username)
  if (cached) {
    return cached
  }

  try {
    const q = query(
      collection(db, 'businesses'),
      where('username', '==', username),
      limit(1)
    );

    const querySnapshot = await getDocs(q);
    if (!querySnapshot.empty) {
      const doc = querySnapshot.docs[0];
      const businessData = doc.data();
      const business: Business = {
        id: doc.id,
        ...businessData,
        createdAt: toSafeDate(businessData.createdAt),
        updatedAt: toSafeDate(businessData.updatedAt),
        manualStatusExpiry: businessData.manualStatusExpiry ? toSafeDate(businessData.manualStatusExpiry) : undefined
      } as Business;
      cacheBusiness(business);
      return business;
    }
    return null;
  } catch (error) {
    console.error('Error searching business by username:', error);
    throw error;
  }
}

/**
 * Obtener un cliente por su ID
 */
export async function getClientById(clientId: string): Promise<FirestoreClient | null> {
  try {
    const docSnap = await getDoc(doc(db, 'clients', clientId))
    if (docSnap.exists()) {
      const data = docSnap.data()
      return mapFirestoreClientDoc(docSnap.id, data)
    }
    return null
  } catch (error) {
    console.error('Error getting client by ID:', error)
    return null
  }
}

// Caché en memoria para ubicaciones de clientes (evita recargas innecesarias)
const clientLocationsCache = new Map<string, { locations: ClientLocation[]; timestamp: number }>()
export const invalidateClientLocationsCache = (clientId?: string) => {
  if (clientId) {
    clientLocationsCache.forEach((_, key) => {
      if (key.startsWith(clientId)) {
        clientLocationsCache.delete(key)
      }
    })
  } else {
    clientLocationsCache.clear()
  }
}

// Nueva función para obtener ubicaciones del cliente con soporte de caché
export async function getClientLocations(clientId: string, createdBy?: 'client' | 'admin', bypassCache = false): Promise<ClientLocation[]> {
  try {
    if (!clientId) return []

    const cacheKey = `${clientId}_${createdBy || 'all'}`
    if (!bypassCache) {
      const cached = clientLocationsCache.get(cacheKey)
      if (cached && (Date.now() - cached.timestamp < 180000)) { // 3 minutos
        return cached.locations
      }
    }

    let q = query(
      collection(db, 'ubicaciones'),
      where('id_cliente', '==', clientId)
    );

    if (createdBy) {
      q = query(q, where('createdBy', '==', createdBy));
    }

    const querySnapshot = await getDocsSmart(q);
    const locations: ClientLocation[] = [];

    querySnapshot.forEach((doc) => {
      const locationData = doc.data();
      locations.push({
        id: doc.id,
        id_cliente: locationData.id_cliente || '',
        referencia: locationData.referencia || '',
        sector: locationData.sector || '',
        tarifa: locationData.tarifa || '',
        latlong: locationData.latlong || '',
        label: locationData.label || undefined,
        photo: locationData.photo || '',
        isFavorite: locationData.isFavorite,
        createdBy: locationData.createdBy || undefined
      });
    });

    // No cachear resultados vacíos provenientes solo de la caché offline (podrían estar incompletos)
    if (!(querySnapshot.metadata.fromCache && locations.length === 0)) {
      clientLocationsCache.set(cacheKey, { locations, timestamp: Date.now() })
    }
    return locations;
  } catch (error) {
    // Si hay un error de permisos u otro, devolver un array vacío para
    // que el flujo de checkout no se rompa en el cliente.
    console.error('Error getting client locations (returning empty list):', error);
    return [];
  }
}

// Obtener todas las ubicaciones registradas (para búsquedas administrativas y análisis)
export async function getAllClientLocations(): Promise<ClientLocation[]> {
  try {
    const q = query(collection(db, 'ubicaciones'));
    const querySnapshot = await getDocs(q);
    const locations: ClientLocation[] = [];

    querySnapshot.forEach((doc) => {
      const data = doc.data();
      locations.push({
        id: doc.id,
        id_cliente: data.id_cliente || '',
        referencia: data.referencia || '',
        sector: data.sector || '',
        tarifa: data.tarifa || '',
        latlong: data.latlong || '',
        label: data.label || undefined,
        photo: data.photo || '',
        isFavorite: data.isFavorite,
        createdBy: data.createdBy || undefined
      });
    });

    return locations;
  } catch (error) {
    console.error('Error getting all client locations:', error);
    return [];
  }
}

// Caché en memoria para clientes por teléfono
const phoneClientCache = new Map<string, { client: FirestoreClient | null; timestamp: number }>()
export const invalidatePhoneClientCache = (phone?: string) => {
  if (phone) {
    const clean = phone.replace(/\D/g, '')
    for (const key of phoneClientCache.keys()) {
      if (key.includes(clean) || clean.includes(key)) {
        phoneClientCache.delete(key)
      }
    }
  } else {
    phoneClientCache.clear()
  }
}

// Helper compartido para normalizar teléfono generando variantes de formato (Ecuador)
function normalizePhoneForSearch(p: string): string[] {
  const clean = p.replace(/[\s\-\(\)]/g, '')
  const variants = new Set<string>()

  variants.add(clean)

  if (clean.startsWith('+593')) {
    variants.add('0' + clean.substring(4))
    variants.add(clean.substring(4))
  } else if (clean.startsWith('593')) {
    variants.add('0' + clean.substring(3))
    variants.add(clean.substring(3))
  } else if (clean.startsWith('0') && clean.length === 10) {
    variants.add('+593' + clean.substring(1))
    variants.add('593' + clean.substring(1))
    variants.add(clean.substring(1))
    // Variante con espacios: 099 123 4567
    variants.add(`${clean.slice(0, 3)} ${clean.slice(3, 6)} ${clean.slice(6)}`)
  } else if (clean.startsWith('9') && clean.length === 9) {
    variants.add('0' + clean)
    variants.add('+593' + clean)
    variants.add('593' + clean)
  }

  return Array.from(variants).filter(Boolean)
}

async function searchClientByPhoneViaApi(phone: string): Promise<FirestoreClient | null> {
  if (typeof window === 'undefined') {
    throw new Error('Respaldo HTTP no disponible en servidor')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const res = await fetch('/api/client-auth/lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone }),
      cache: 'no-store',
      signal: controller.signal,
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} en lookup de cliente`)
    }
    const data = await res.json().catch(() => null)
    if (!data || data.ok !== true) {
      throw new Error(data?.error || 'Respuesta inválida en lookup de cliente')
    }
    if (data.found && data.client && data.client.id) {
      const client = mapFirestoreClientDoc(String(data.client.id), data.client, phone)
      if (!client.fecha_de_registro) {
        client.fecha_de_registro = new Date().toISOString()
      }
      return client
    }
    return null
  } finally {
    clearTimeout(timer)
  }
}

// Búsqueda ultra optimizada de cliente por teléfono: 1 sola consulta 'in' + caché en memoria + respaldo HTTP server-side
export async function searchClientByPhone(phone: string, bypassCache = false): Promise<FirestoreClient | null> {
  const cleanPhone = phone.replace(/[\s\-\(\)]/g, '')
  if (!cleanPhone) return null

  // Verificar caché en memoria (5 min positivos, 30s negativos)
  if (!bypassCache) {
    const cached = phoneClientCache.get(cleanPhone)
    const ttlMs = cached?.client ? 300_000 : 30_000
    if (cached && Date.now() - cached.timestamp < ttlMs) {
      return cached.client
    }
  }

  const phoneVariants = normalizePhoneForSearch(cleanPhone)
  if (phoneVariants.length === 0) return null

  const variantsBatch = phoneVariants.slice(0, 10)
  const cacheFoundClient = (client: FirestoreClient) => {
    const now = Date.now()
    for (const variant of variantsBatch) {
      phoneClientCache.set(variant, { client, timestamp: now })
    }
    if (client.celular) {
      phoneClientCache.set(client.celular.replace(/[\s\-\(\)]/g, ''), { client, timestamp: now })
    }
    return client
  }

  try {
    // Usar operador 'in' de Firestore para resolver TODAS las variantes en 1 sola consulta
    const q = query(
      collection(db, 'clients'),
      where('celular', 'in', variantsBatch),
      limit(1)
    );

    // Timeout de 3.5s en navegador para caer rápido al respaldo HTTP si IndexedDB/WebChannel se cuelga
    const sdkTimeoutMs = typeof window !== 'undefined' ? 3500 : 8000
    const fetchDocsWithTimeout = async (targetQuery: ReturnType<typeof query>) => {
      let timer: any;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timeout de conexión al buscar cliente')), sdkTimeoutMs);
      });
      try {
        return await Promise.race([getDocs(targetQuery), timeoutPromise]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    let querySnapshot = await fetchDocsWithTimeout(q);

    // Si no coincide con el celular principal, buscar en teléfonos adicionales
    if (querySnapshot.empty) {
      const additionalQuery = query(
        collection(db, 'clients'),
        where('additionalPhones', 'array-contains-any', variantsBatch),
        limit(1)
      );
      querySnapshot = await fetchDocsWithTimeout(additionalQuery);
    }

    if (!querySnapshot.empty) {
      const matchedDoc = querySnapshot.docs[0];
      const clientData = matchedDoc.data() as Record<string, any>;
      const client = mapFirestoreClientDoc(matchedDoc.id, clientData, phone);
      if (!client.fecha_de_registro) {
        client.fecha_de_registro = new Date().toISOString();
      }
      return cacheFoundClient(client);
    }

    // Cachear respuesta negativa por 30s para evitar reconsultar números que no existen
    phoneClientCache.set(cleanPhone, { client: null, timestamp: Date.now() })
    return null;
  } catch (error) {
    console.warn('Error buscando cliente con SDK de Firestore, intentando respaldo HTTP:', error);
    if (typeof window !== 'undefined') {
      try {
        const fallbackClient = await searchClientByPhoneViaApi(cleanPhone);
        if (fallbackClient) {
          return cacheFoundClient(fallbackClient);
        }
        phoneClientCache.set(cleanPhone, { client: null, timestamp: Date.now() });
        return null;
      } catch (apiError) {
        console.error('Error searching client by phone (SDK y respaldo HTTP):', apiError);
        throw apiError;
      }
    }
    console.error('Error searching client by phone:', error);
    throw error;
  }
}

export async function verifyClientName(phone: string): Promise<string | null> {
  try {
    const q = query(
      collection(db, 'clients'),
      where('celular', '==', phone),
      limit(1)
    );

    const querySnapshot = await getDocs(q);

    if (!querySnapshot.empty) {
      const doc = querySnapshot.docs[0];
      return doc.data().nombres || null;
    }
    return null;
  } catch (error) {
    console.error('Error verifying client name by phone:', error);
    throw error;
  }
}

// Establecer o actualizar el pinHash de un cliente
export async function setClientPin(clientId: string, pinHash: string) {
  try {
    const clientRef = doc(db, 'clients', clientId)
    await updateDoc(clientRef, { pinHash, updatedAt: serverTimestamp() })
    return true
  } catch (error) {
    console.error('❌ Error setting client PIN:', error)
    throw error
  }
}

// Limpiar el PIN del cliente (dejarlo en null)
export async function clearClientPin(clientId: string) {
  try {
    const clientRef = doc(db, 'clients', clientId)
    await updateDoc(clientRef, { pinHash: null, updatedAt: serverTimestamp() })
    return true
  } catch (error) {
    console.error('❌ Error clearing client PIN:', error)
    throw error
  }
}

// Registrar evento de olvido de PIN en el cliente
export async function registerClientForgotPin(clientId: string) {
  try {
    const clientRef = doc(db, 'clients', clientId)
    await updateDoc(clientRef, {
      forgotPinCount: firestoreIncrement(1),
      lastForgotPinAt: serverTimestamp()
    })
    return true
  } catch (error) {
    console.error('❌ Error registering forgot PIN event:', error)
    throw error
  }
}

export async function createClient(clientData: { celular: string; nombres: string; email?: string; fecha_de_registro?: string; id?: string; pinHash?: string; notas?: string }) {
  try {
    // Formatear fecha_de_registro como DD/MM/YYYY para mantener compatibilidad con la base histórica
    // Usar el helper superior `formatDateDDMMYYYY` definido en el módulo

    const payload: any = {
      celular: clientData.celular,
      nombres: clientData.nombres,
      fecha_de_registro: clientData.fecha_de_registro || formatDateDDMMYYYY(),
      id: clientData.id || ''
    };

    if (clientData.email) {
      payload.email = clientData.email
    }

    if (clientData.pinHash) {
      payload.pinHash = clientData.pinHash
    }

    if (clientData.notas !== undefined) {
      payload.notas = clientData.notas
    }

    // Generar ID localmente y escribir en una sola operación no bloqueante (commitWrite)
    // en lugar de addDoc + updateDoc secuenciales que podían colgarse en redes móviles lentas.
    const clientRef = clientData.id ? doc(db, 'clients', clientData.id) : doc(collection(db, 'clients'));
    payload.id = clientRef.id;

    await commitWrite(setDoc(clientRef, payload), { label: `createClient:${clientRef.id}`, timeoutMs: 8000 });

    // Invalidar caché de teléfono
    invalidatePhoneClientCache(clientData.celular);

    // Sincronizar automáticamente el nuevo cliente con Google Contacts (cuenta central)
    try {
      if (typeof window !== 'undefined' || typeof fetch !== 'undefined') {
        fetch('/api/google-contacts/sync-client', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: clientRef.id,
            nombres: clientData.nombres,
            celular: clientData.celular,
            email: clientData.email,
            notas: clientData.notas
          })
        }).catch(err => {
          console.warn('⚠️ No se pudo sincronizar automáticamente el cliente con Google Contacts:', err);
        });
      }
    } catch (e) {
      console.warn('⚠️ Excepción silenciada en sincronización de Google Contacts:', e);
    }

    return {
      id: clientRef.id,
      celular: clientData.celular,
      nombres: clientData.nombres,
      fecha_de_registro: payload.fecha_de_registro,
      pinHash: clientData.pinHash,
      notas: payload.notas || '',
      sessionVersion: 0
    } as any;
  } catch (error) {
    console.error('❌ Error creating client:', error);
    throw error;
  }
}

export async function updateClient(clientId: string, clientData: { celular?: string; nombres?: string; email?: string; photoURL?: string; pinHash?: string; lastLoginAt?: any; lastRegistrationAt?: any; loginSource?: string; googleEmail?: string; googleUid?: string; notas?: string }) {
  try {
    const clientRef = doc(db, 'clients', clientId);
    const updateData: any = {};

    if (clientData.celular) updateData.celular = clientData.celular;
    if (clientData.nombres) updateData.nombres = clientData.nombres;
    if (clientData.email !== undefined) updateData.email = clientData.email;
    if (clientData.photoURL !== undefined) updateData.photoURL = clientData.photoURL;
    if (clientData.pinHash !== undefined) updateData.pinHash = clientData.pinHash;
    if (clientData.lastLoginAt !== undefined) updateData.lastLoginAt = clientData.lastLoginAt;
    if (clientData.lastRegistrationAt !== undefined) updateData.lastRegistrationAt = clientData.lastRegistrationAt;
    if (clientData.loginSource !== undefined) updateData.loginSource = clientData.loginSource;
    if (clientData.googleEmail !== undefined) updateData.googleEmail = clientData.googleEmail;
    if (clientData.googleUid !== undefined) updateData.googleUid = clientData.googleUid;
    if (clientData.notas !== undefined) updateData.notas = clientData.notas;

    await commitWrite(updateDoc(clientRef, updateData), { label: `updateClient:${clientId}`, timeoutMs: 8000 });
    if (clientData.celular) {
      invalidatePhoneClientCache(clientData.celular);
    } else {
      invalidatePhoneClientCache();
    }
    return true;
  } catch (error) {
    console.error('❌ Error updating client:', error);
    throw error;
  }
}

/**
 * Fuerza el cierre de sesión remoto de un cliente específico (por ID y/o teléfono)
 * incrementando `sessionVersion` en Firestore. El navegador del cliente detecta el cambio
 * en tiempo real (o al volver a abrir Fuddi) y limpia su sesión local automáticamente.
 */
export async function forceLogoutClient(target: {
  clientId?: string;
  phone?: string;
}): Promise<{ updatedIds: string[]; forceLogoutAt: Date }> {
  const matchedIds = new Set<string>();

  if (target.clientId && target.clientId.trim()) {
    try {
      const directSnap = await getDoc(doc(db, 'clients', target.clientId.trim()));
      if (directSnap.exists()) {
        matchedIds.add(directSnap.id);
      }
    } catch (err) {
      console.warn('No se pudo verificar cliente por ID para forceLogout:', err);
    }
  }

  if (target.phone && target.phone.trim()) {
    const cleanPhone = target.phone.replace(/[\s\-\(\)]/g, '');
    const variants = normalizePhoneForSearch(cleanPhone).slice(0, 10);
    if (variants.length > 0) {
      try {
        const [primarySnap, additionalSnap] = await Promise.all([
          getDocs(query(collection(db, 'clients'), where('celular', 'in', variants))),
          getDocs(query(collection(db, 'clients'), where('additionalPhones', 'array-contains-any', variants)))
        ]);
        primarySnap.docs.forEach((d) => matchedIds.add(d.id));
        additionalSnap.docs.forEach((d) => matchedIds.add(d.id));
      } catch (err) {
        console.warn('No se pudo buscar clientes por teléfono para forceLogout:', err);
      }
    }
  }

  const updatedIds = Array.from(matchedIds);
  if (updatedIds.length === 0) {
    throw new Error('No se encontró ningún registro de cliente en Firestore para cerrar su sesión.');
  }

  await Promise.all(
    updatedIds.map((docId) =>
      updateDoc(doc(db, 'clients', docId), {
        sessionVersion: firestoreIncrement(1),
        forceLogoutAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    )
  );

  if (target.phone) {
    invalidatePhoneClientCache(target.phone);
  } else {
    invalidatePhoneClientCache();
  }

  return { updatedIds, forceLogoutAt: new Date() };
}

/**
 * Vincula un número adicional a un cliente existente (conservando historial de cambios),
 * opcionalmente marcándolo como principal y fusionando automáticamente un duplicado si existía.
 */
export async function linkPhoneToExistingClient(
  params: LinkPhoneToClientParams
): Promise<LinkPhoneToClientResult> {
  const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }
  if (params.businessId === 'fuddi_admin' && !idToken) {
    headers['x-fuddi-admin'] = 'authenticated';
  }

  const res = await fetch('/api/clients/link-phone', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success || !data?.client) {
    throw new Error(data?.error || 'No se pudo vincular el número al cliente.');
  }

  invalidatePhoneClientCache();
  invalidateClientLocationsCache(data.client.id);

  return {
    client: data.client as FirestoreClient,
    locations: Array.isArray(data.locations) ? (data.locations as ClientLocation[]) : [],
    linkedPhone: String(data.linkedPhone || params.newPhone),
    mergedDuplicateClientId: data.mergedDuplicateClientId ? String(data.mergedDuplicateClientId) : null,
  };
}

/**
 * Fuerza el cierre de sesión remoto de múltiples clientes seleccionados.
 */
export async function forceLogoutClients(
  targets: Array<{ clientId?: string; phone?: string }>
): Promise<{ updatedClientCount: number; updatedDocIds: string[]; failedCount: number; forceLogoutAt: Date }> {
  const updatedDocIds = new Set<string>();
  let updatedClientCount = 0;
  let failedCount = 0;

  for (const target of targets) {
    try {
      const res = await forceLogoutClient(target);
      res.updatedIds.forEach((id) => updatedDocIds.add(id));
      if (res.updatedIds.length > 0) updatedClientCount += 1;
    } catch (err) {
      console.warn('Error en forceLogoutClients para target:', target, err);
      failedCount += 1;
    }
  }

  return {
    updatedClientCount,
    updatedDocIds: Array.from(updatedDocIds),
    failedCount,
    forceLogoutAt: new Date(),
  };
}

export async function getOrdersByClient(clientPhone: string): Promise<any[]> {
  try {
    const q = query(
      collection(db, 'orders'),
      where('customer.phone', '==', clientPhone),
      orderBy('createdAt', 'desc')
    );

    const querySnapshot = await getDocs(q);
    const orders = querySnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      createdAt: toSafeDate(doc.data().createdAt),
      updatedAt: toSafeDate(doc.data().updatedAt)
    }));

    return orders;
  } catch (error) {
    console.error('❌ Error getting orders by client:', error);
    throw error;
  }
}

export async function getLocationsByClient(clientPhone: string): Promise<ClientLocation[]> {
  try {
    // Primero encontrar el ID del cliente usando su número de celular
    const clientQuery = query(
      collection(db, 'clients'),
      where('celular', '==', clientPhone)
    );

    const clientSnapshot = await getDocs(clientQuery);

    if (clientSnapshot.empty) {
      return [];
    }

    const clientDoc = clientSnapshot.docs[0];
    const clientId = clientDoc.data().id;
    // Ahora buscar las ubicaciones usando el ID del cliente
    const locationQuery = query(
      collection(db, 'ubicaciones'),
      where('id_cliente', '==', clientId)
    );

    const querySnapshot = await getDocs(locationQuery);
    const locations = querySnapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    })) as ClientLocation[];

    return locations;
  } catch (error) {
    console.error('❌ Error getting locations by client:', error);
    throw error;
  }
}

export async function deleteLocation(locationId: string): Promise<void> {
  try {
    // No bloquear la UI esperando al servidor (la escritura queda en cola offline)
    await commitWrite(deleteDoc(doc(db, 'ubicaciones', locationId)), { label: `deleteLocation:${locationId}`, timeoutMs: 8000 });
    invalidateClientLocationsCache();
  } catch (error) {
    console.error('❌ Error deleting location:', error);
    throw error;
  }
}

export async function updateLocation(locationId: string, locationData: Partial<ClientLocation>): Promise<void> {
  try {
    const locationRef = doc(db, 'ubicaciones', locationId);
    const payload: Record<string, any> = { ...locationData };
    if ('label' in locationData) {
      const cleanedLabel = typeof locationData.label === 'string' ? locationData.label.trim() : '';
      payload.label = cleanedLabel ? cleanedLabel : deleteField();
    }
    await commitWrite(updateDoc(locationRef, payload), { label: `updateLocation:${locationId}`, timeoutMs: 8000 });
    invalidateClientLocationsCache();
  } catch (error) {
    console.error('❌ Error updating location:', error);
    throw error;
  }
}

// Función para crear nueva ubicación de cliente
export async function createClientLocation(locationData: {
  id_cliente: string,
  latlong: string,
  referencia: string,
  tarifa: string,
  sector: string,
  label?: string,
  photo?: string,
  createdBy: 'client' | 'admin'
}): Promise<string> {
  try {
    // Bloquear a nivel de base de datos que un cliente guarde el punto inicial por defecto del mapa
    if (locationData.createdBy === 'client' && isDefaultManualLatLong(locationData.latlong)) {
      throw new Error('No se puede guardar la ubicación inicial por defecto. Mueve el pin a tu dirección real.')
    }

    // Si id_cliente parece ser un número de teléfono, necesitamos convertirlo al ID real
    let clientId = locationData.id_cliente;

    // Si parece ser un número de celular, buscar el ID real del cliente
    if (locationData.id_cliente.length > 8 && /^\d+$/.test(locationData.id_cliente)) {
      const clientQuery = query(
        collection(db, 'clients'),
        where('celular', '==', locationData.id_cliente)
      );

      const clientSnapshot = await getDocsSmart(clientQuery);

      if (!clientSnapshot.empty) {
        const clientDoc = clientSnapshot.docs[0];
        clientId = clientDoc.data().id || clientDoc.id;
      } else {
        throw new Error('Cliente no encontrado');
      }
    }

    const cleanedLabel = typeof locationData.label === 'string' ? locationData.label.trim() : '';
    const cleanedData = cleanObject({
      id_cliente: clientId,
      latlong: locationData.latlong,
      referencia: locationData.referencia,
      tarifa: locationData.tarifa,
      sector: locationData.sector || '',
      createdBy: locationData.createdBy,
      ...(cleanedLabel && { label: cleanedLabel }),
      ...(locationData.photo && { photo: locationData.photo }),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });

    // Generar el ID localmente y no bloquear esperando la confirmación del servidor:
    // con persistentLocalCache, addDoc solo resuelve cuando el servidor confirma, lo que
    // en redes móviles lentas dejaba el botón "Guardando..." colgado indefinidamente.
    const docRef = doc(collection(db, 'ubicaciones'));
    await commitWrite(setDoc(docRef, cleanedData), { label: `createClientLocation:${docRef.id}`, timeoutMs: 8000 });
    invalidateClientLocationsCache(clientId);
    return docRef.id;
  } catch (error) {
    console.error('❌ Error creating client location:', error);
    throw error;
  }
}

// Función para obtener todas las tiendas de un usuario
export async function getBusinessesByOwner(ownerId: string): Promise<Business[]> {
  try {
    const q = query(
      collection(db, 'businesses'),
      where('ownerId', '==', ownerId),
      orderBy('createdAt', 'desc')
    );

    const querySnapshot = await getDocs(q);
    const businesses: Business[] = [];

    querySnapshot.forEach((doc) => {
      const businessData = doc.data();
      businesses.push({
        id: doc.id,
        ...businessData,
        createdAt: toSafeDate(businessData.createdAt),
        updatedAt: toSafeDate(businessData.updatedAt)
      } as Business);
    });
    return businesses;
  } catch (error) {
    console.error('❌ Error getting businesses by owner:', error);
    throw error;
  }
}

// --- Visitas (métricas) ---

/**
 * Incrementa el contador de visitas para un negocio en Firestore.
 * - Incrementa el contador GLOBAL en visits/{businessId}
 * - Incrementa el contador DIARIO en visits/{businessId}/daily/{YYYY-MM-DD}
 * - Si se provee `source`, incrementa también `sources.{source}` en el documento diario.
 */
export async function incrementVisitFirestore(
  businessId: string,
  count: number = 1,
  source?: string
) {
  if (!businessId) throw new Error('businessId is required')
  if (count <= 0) return false
  try {
    const visitRef = doc(db, 'visits', businessId)
    const now = new Date()
    // Formato YYYY-MM-DD local
    const dateStr = now.toLocaleDateString('en-CA')

    const batch = writeBatch(db)

    // 1. Actualizar global (solo count y updatedAt para cumplir reglas de Firestore anónimas)
    batch.set(visitRef, {
      count: firestoreIncrement(count),
      updatedAt: serverTimestamp()
    }, { merge: true })

    // 2. Actualizar diario (con desglose por origen si está disponible)
    const dailyRef = doc(db, 'visits', businessId, 'daily', dateStr)
    const sanitizedSource = source && /^[a-z0-9_]+$/i.test(source) ? source.toLowerCase() : null
    const dailyPayload: Record<string, any> = {
      count: firestoreIncrement(count),
      date: dateStr,
      updatedAt: serverTimestamp()
    }
    if (sanitizedSource) {
      dailyPayload.sources = {
        [sanitizedSource]: firestoreIncrement(count)
      }
    }
    batch.set(dailyRef, dailyPayload, { merge: true })

    await batch.commit()
    return true
  } catch (error) {
    console.error('Error incrementing visit in Firestore:', error)
    throw error
  }
}

export async function getVisitsForBusiness(businessId: string): Promise<number> {
  try {
    const visitRef = doc(db, 'visits', businessId)
    const snap = await getDoc(visitRef)
    if (!snap.exists()) return 0
    const data = snap.data()
    return parseInt(data.count || 0, 10) || 0
  } catch (error) {
    console.error('Error getting visits from Firestore:', error)
    return 0
  }
}

/**
 * Obtiene las visitas de HOY para un negocio
 */
export async function getTodayVisitsForBusiness(businessId: string): Promise<number> {
  try {
    const now = new Date()
    const dateStr = now.toLocaleDateString('en-CA')
    const dailyRef = doc(db, 'visits', businessId, 'daily', dateStr)
    const snap = await getDoc(dailyRef)
    if (!snap.exists()) return 0
    return parseInt(snap.data().count || 0, 10) || 0
  } catch (error) {
    console.error('Error getting today visits from Firestore:', error)
    return 0
  }
}

/**
 * Retorna la referencia al documento de visitas de hoy para escuchar cambios en tiempo real
 */
export function getTodayVisitsDocRef(businessId: string) {
  const now = new Date()
  const dateStr = now.toLocaleDateString('en-CA')
  return doc(db, 'visits', businessId, 'daily', dateStr)
}

export interface DailyVisit {
  date: string
  count: number
  sources?: Record<string, number>
  updatedAt?: Date | any
}

/**
 * Obtiene el historial de visitas diarias para un negocio
 */
export async function getDailyVisitsForBusiness(
  businessId: string,
  limitDays: number = 90
): Promise<DailyVisit[]> {
  if (!businessId) return []
  try {
    const dailyColRef = collection(db, 'visits', businessId, 'daily')
    const q = query(dailyColRef, orderBy('date', 'desc'), limit(limitDays))
    const snap = await getDocs(q)

    const list: DailyVisit[] = []

    const parseDoc = (d: any) => {
      const data = d.data()
      const dateStr = data.date || d.id
      const count = typeof data.count === 'number' ? data.count : parseInt(data.count || 0, 10) || 0
      const rawSources = data.sources && typeof data.sources === 'object' ? data.sources : undefined
      const sources: Record<string, number> | undefined = rawSources
        ? Object.fromEntries(
            Object.entries(rawSources)
              .map(([k, v]) => [k, typeof v === 'number' ? v : parseInt(String(v || 0), 10) || 0])
              .filter(([, v]) => (v as number) > 0)
          )
        : undefined
      list.push({
        date: dateStr,
        count,
        sources,
        updatedAt: data.updatedAt ? toSafeDate(data.updatedAt) : undefined
      })
    }

    if (!snap.empty) {
      snap.forEach(parseDoc)
    } else {
      // Fallback en caso de que date no tenga index o los docs no tengan el campo date pero su id sea YYYY-MM-DD
      const fallbackSnap = await getDocs(dailyColRef)
      fallbackSnap.forEach(parseDoc)
    }

    // Ordenar cronológicamente (ascendente)
    list.sort((a, b) => a.date.localeCompare(b.date))
    return list
  } catch (error) {
    console.error('Error getting daily visits from Firestore:', error)
    return []
  }
}
// --- end visitas ---

// Función para verificar si un usuario es administrador de alguna tienda
export async function getBusinessesByAdministrator(userEmail: string): Promise<Business[]> {
  try {
    const cleanEmail = (userEmail || '').trim().toLowerCase();
    if (!cleanEmail) return [];

    // 1. Query optimizada con email normalizado en minusculas
    const optimizedQuery = query(
      collection(db, 'businesses'),
      where('adminEmails', 'array-contains', cleanEmail)
    );

    const querySnapshot = await getDocs(optimizedQuery);

    if (!querySnapshot.empty) {
      const businesses: Business[] = [];
      querySnapshot.forEach((doc) => {
        const businessData = doc.data();
        businesses.push({
          id: doc.id,
          ...businessData,
          createdAt: toSafeDate(businessData.createdAt),
          updatedAt: toSafeDate(businessData.updatedAt)
        } as Business);
      });
      return businesses;
    }

    // 2. Si no encontro y el email original tenia mayusculas, probar con el original
    const rawEmail = (userEmail || '').trim();
    if (rawEmail !== cleanEmail) {
      const rawQuery = query(
        collection(db, 'businesses'),
        where('adminEmails', 'array-contains', rawEmail)
      );
      const rawSnapshot = await getDocs(rawQuery);
      if (!rawSnapshot.empty) {
        const businesses: Business[] = [];
        rawSnapshot.forEach((doc) => {
          const businessData = doc.data();
          businesses.push({
            id: doc.id,
            ...businessData,
            createdAt: toSafeDate(businessData.createdAt),
            updatedAt: toSafeDate(businessData.updatedAt)
          } as Business);
        });
        return businesses;
      }
    }

    return [];
  } catch (error: any) {
    if (error.code === 'failed-precondition' || error.message?.includes('index')) {
      return await getBusinessesByAdministratorLegacy(userEmail);
    }
    console.error('❌ Error getting businesses by administrator:', error);
    throw error;
  }
}

async function getBusinessesByAdministratorLegacy(userEmail: string): Promise<Business[]> {
  try {
    const allBusinessesQuery = query(collection(db, 'businesses'));
    const querySnapshot = await getDocs(allBusinessesQuery);

    const adminBusinesses: Business[] = [];

    querySnapshot.docs.forEach(doc => {
      const businessData = doc.data();
      const administrators = businessData.administrators || [];

      // Verificar si el usuario es administrador
      const isAdmin = administrators.some((admin: any) => admin.email === userEmail);

      if (isAdmin) {
        adminBusinesses.push({
          id: doc.id,
          ...businessData,
          createdAt: toSafeDate(businessData.createdAt),
          updatedAt: toSafeDate(businessData.updatedAt),
          administrators: administrators
        } as Business);
      }
    });
    return adminBusinesses;
  } catch (error) {
    console.error('❌ Error in legacy administrator lookup:', error);
    throw error;
  }
}

/**
 * Función de migración única: Poblar adminEmails desde administrators
 * Esta función sincroniza el campo adminEmails en todos los negocios existentes
 * para habilitar queries optimizadas.
 * 
 * Ejecutar una sola vez después del despliegue del nuevo campo.
 */
export async function migrateAdminEmailsField(): Promise<{
  total: number;
  updated: number;
  skipped: number;
  errors: string[];
}> {
  console.log('🔄 Starting adminEmails migration...');
  const results = {
    total: 0,
    updated: 0,
    skipped: 0,
    errors: [] as string[]
  };

  try {
    // Obtener todos los negocios
    const q = query(collection(db, 'businesses'));
    const querySnapshot = await getDocs(q);
    results.total = querySnapshot.size;

    console.log(`📊 Found ${results.total} businesses to migrate`);

    // Procesar cada negocio
    for (const docSnapshot of querySnapshot.docs) {
      try {
        const businessData = docSnapshot.data();
        const businessId = docSnapshot.id;
        const administrators = businessData.administrators || [];
        const currentAdminEmails = businessData.adminEmails || [];

        // Extraer emails de administrators
        const newAdminEmails = administrators.map((admin: any) => admin.email).filter(Boolean);

        // Solo actualizar si hay cambios
        const needsUpdate =
          !businessData.adminEmails || // No tiene el campo
          JSON.stringify(currentAdminEmails.sort()) !== JSON.stringify(newAdminEmails.sort()); // Contenido diferente

        if (needsUpdate) {
          await updateDoc(doc(db, 'businesses', businessId), {
            adminEmails: newAdminEmails
          });
          results.updated++;
          console.log(`✅ Updated business ${businessId} with ${newAdminEmails.length} admin emails`);
        } else {
          results.skipped++;
          console.log(`⏭️ Skipped business ${businessId} (already up to date)`);
        }
      } catch (error: any) {
        const errorMsg = `Failed to update business ${docSnapshot.id}: ${error.message}`;
        results.errors.push(errorMsg);
        console.error(`❌ ${errorMsg}`);
      }
    }

    console.log(`✅ Migration complete! Updated: ${results.updated}, Skipped: ${results.skipped}, Errors: ${results.errors.length}`);
    return results;
  } catch (error) {
    console.error('❌ Migration failed:', error);
    throw error;
  }
}


// Función para obtener todas las sucursales de un negocio (o hermanos si el negocio actual es sucursal)
export async function getBranchesForBusiness(businessId: string, existingBusiness?: Business | null): Promise<Business[]> {
  try {
    if (!businessId) return []
    const currentBiz = (existingBusiness && existingBusiness.id === businessId) ? existingBusiness : await getBusiness(businessId)
    if (!currentBiz) return []

    const rootId = currentBiz.parentBusinessId || businessId
    const rootBiz = currentBiz.parentBusinessId ? await getBusiness(rootId) : currentBiz

    const branchesQuery = query(
      collection(db, 'businesses'),
      where('parentBusinessId', '==', rootId)
    )
    const snapshot = await getDocs(branchesQuery)
    const branches: Business[] = []

    // Incluir la matriz si existe
    if (rootBiz) {
      branches.push(rootBiz)
    }

    snapshot.forEach(docSnap => {
      if (docSnap.id !== rootId) {
        const data = docSnap.data()
        branches.push({
          id: docSnap.id,
          ...data,
          createdAt: toSafeDate(data.createdAt),
          updatedAt: toSafeDate(data.updatedAt)
        } as Business)
      }
    })

    return branches
  } catch (error) {
    console.error('❌ Error getting branches for business:', error)
    return []
  }
}

// Función para crear una nueva sucursal vinculada a una tienda matriz
export async function createBusinessBranch(
  parentBusinessId: string,
  branchData: {
    name: string
    branchName?: string
    username: string
    phone?: string
    email?: string
    address?: string
    mapLocation?: { lat: number; lng: number }
    references?: string
    image?: string
    coverImage?: string
  }
): Promise<string> {
  try {
    const parentBiz = await getBusiness(parentBusinessId)
    if (!parentBiz) {
      throw new Error('Tienda matriz no encontrada')
    }

    // Verificar si el username ya está en uso
    const usernameQuery = query(
      collection(db, 'businesses'),
      where('username', '==', branchData.username.toLowerCase().trim())
    )
    const usernameSnap = await getDocs(usernameQuery)
    if (!usernameSnap.empty) {
      throw new Error('El nombre de usuario (URL) ya está en uso por otra tienda')
    }

    const newBranchPayload: any = {
      name: branchData.name.trim(),
      branchName: branchData.branchName?.trim() || branchData.name.trim(),
      username: branchData.username.toLowerCase().trim(),
      description: parentBiz.description || '',
      phone: branchData.phone?.trim() || parentBiz.phone || '',
      email: branchData.email?.trim() || parentBiz.email || '',
      ownerId: parentBiz.ownerId || '',
      administrators: parentBiz.administrators || [],
      adminEmails: parentBiz.adminEmails || [],
      parentBusinessId: parentBusinessId,
      isBranch: true,
      businessType: parentBiz.businessType || 'food_store',
      category: parentBiz.category || 'Restaurante',
      categories: parentBiz.categories || [],
      defaultCommissionType: parentBiz.defaultCommissionType || NEW_BUSINESS_DEFAULT_COMMISSION_TYPE,
      commissionRate: parentBiz.commissionRate ?? NEW_BUSINESS_DEFAULT_COMMISSION_RATE,
      hasPackagingFee: parentBiz.hasPackagingFee ?? false,
      packagingFee: parentBiz.packagingFee ?? 0,
      image: branchData.image || parentBiz.image || '',
      coverImage: branchData.coverImage || parentBiz.coverImage || '',
      locationImage: parentBiz.locationImage || '',
      mapLocation: branchData.mapLocation || parentBiz.mapLocation || { lat: -2.1894, lng: -79.8891 },
      schedule: parentBiz.schedule || {
        monday: { open: '08:00', close: '22:00', isOpen: true },
        tuesday: { open: '08:00', close: '22:00', isOpen: true },
        wednesday: { open: '08:00', close: '22:00', isOpen: true },
        thursday: { open: '08:00', close: '22:00', isOpen: true },
        friday: { open: '08:00', close: '23:00', isOpen: true },
        saturday: { open: '08:00', close: '23:00', isOpen: true },
        sunday: { open: '08:00', close: '22:00', isOpen: true }
      },
      pickupSettings: {
        enabled: true,
        references: branchData.address || branchData.references || parentBiz.pickupSettings?.references || '',
        latlong: branchData.mapLocation ? `${branchData.mapLocation.lat}, ${branchData.mapLocation.lng}` : (parentBiz.pickupSettings?.latlong || ''),
        storePhotoUrl: parentBiz.pickupSettings?.storePhotoUrl || ''
      },
      notificationSettings: parentBiz.notificationSettings || {
        emailOrderClient: true,
        emailOrderManual: true,
        emailCheckoutProgress: false,
        telegramOrderManual: false
      },
      telegramChatIds: parentBiz.telegramChatIds || [],
      isActive: true,
      isHidden: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }

    const docRef = await addDoc(collection(db, 'businesses'), newBranchPayload)

    // Actualizar la matriz para registrar el ID de la nueva sucursal
    await updateDoc(doc(db, 'businesses', parentBusinessId), {
      branches: arrayUnion(docRef.id),
      updatedAt: serverTimestamp()
    })

    return docRef.id
  } catch (error) {
    console.error('❌ Error creating business branch:', error)
    throw error
  }
}

// Función para desvincular una sucursal
export async function unlinkBusinessBranch(branchId: string, parentBusinessId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'businesses', branchId), {
      parentBusinessId: deleteField(),
      isBranch: false,
      updatedAt: serverTimestamp()
    })

    await updateDoc(doc(db, 'businesses', parentBusinessId), {
      branches: arrayRemove(branchId),
      updatedAt: serverTimestamp()
    })
  } catch (error) {
    console.error('❌ Error unlinking business branch:', error)
    throw error
  }
}

export interface UserBusinessAccessResult {
  ownedBusinesses: Business[];
  adminBusinesses: Business[];
  hasAccess: boolean;
}

const userAccessCache = new Map<string, { data: UserBusinessAccessResult; timestamp: number }>();
const userAccessInFlight = new Map<string, Promise<UserBusinessAccessResult>>();
const USER_ACCESS_TTL_MS = 3 * 60 * 1000; // 3 minutos en memoria

export function getCachedUserBusinessAccess(userId: string): UserBusinessAccessResult | null {
  if (typeof window === 'undefined' || !userId) return null;
  // 1. Memoria rapida
  for (const [key, value] of userAccessCache.entries()) {
    if (key.startsWith(userId)) {
      return value.data;
    }
  }
  // 2. LocalStorage
  try {
    const raw = localStorage.getItem(`fuddi_business_access_${userId}`);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {
    return null;
  }
  return null;
}

// Función para verificar si un usuario tiene acceso a alguna tienda (como propietario o administrador)
// e incluir automáticamente todas las sucursales vinculadas a los negocios a los que tiene acceso
export async function getUserBusinessAccess(
  userEmail: string,
  userId: string,
  options?: { bypassCache?: boolean }
): Promise<UserBusinessAccessResult> {
  const normalizedEmail = (userEmail || '').trim().toLowerCase();
  const cacheKey = `${userId}_${normalizedEmail}`;

  // 1. Si no se solicita bypassCache, verificar caché en memoria
  if (!options?.bypassCache) {
    const cached = userAccessCache.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp < USER_ACCESS_TTL_MS)) {
      return cached.data;
    }
  }

  // 2. Deduplicación de promesas en vuelo (evita consultas duplicadas simultaneas)
  const inFlight = userAccessInFlight.get(cacheKey);
  if (inFlight && !options?.bypassCache) {
    return inFlight;
  }

  const promise = (async () => {
    try {
      // Verificar tiendas como propietario y administrador en paralelo
      const [ownedBusinesses, adminBusinesses] = await Promise.all([
        getBusinessesByOwner(userId),
        getBusinessesByAdministrator(normalizedEmail)
      ]);

      // Buscar sucursales adicionales vinculadas a los negocios que ya posee o administra
      const allKnownBusinesses = [...ownedBusinesses, ...adminBusinesses];
      const knownIds = new Set(allKnownBusinesses.map(b => b.id));
      const parentIdsToQuery = new Set<string>();

      for (const b of allKnownBusinesses) {
        parentIdsToQuery.add(b.id);
        if (b.parentBusinessId) {
          parentIdsToQuery.add(b.parentBusinessId);
        }
      }

      const extraBranches: Business[] = [];
      const parentIdsList = Array.from(parentIdsToQuery).filter(Boolean);

      if (parentIdsList.length > 0) {
        // En Firestore agrupamos hasta 30 IDs por query con 'in' en lugar de N queries HTTP individuales
        const chunks: string[][] = [];
        for (let i = 0; i < parentIdsList.length; i += 30) {
          chunks.push(parentIdsList.slice(i, i + 30));
        }

        await Promise.all(
          chunks.map(async (chunk) => {
            try {
              const qBranches = query(
                collection(db, 'businesses'),
                where('parentBusinessId', 'in', chunk)
              );
              const bSnap = await getDocs(qBranches);
              bSnap.forEach(docSnap => {
                if (!knownIds.has(docSnap.id)) {
                  knownIds.add(docSnap.id);
                  const bData = docSnap.data();
                  extraBranches.push({
                    id: docSnap.id,
                    ...bData,
                    createdAt: toSafeDate(bData.createdAt),
                    updatedAt: toSafeDate(bData.updatedAt)
                  } as Business);
                }
              });
            } catch (err) {
              console.warn('Could not fetch child branches chunk', chunk, err);
            }
          })
        );
      }

      // Agregar las sucursales adicionales a adminBusinesses para que estén disponibles
      const finalAdminBusinesses = [...adminBusinesses, ...extraBranches];
      const hasAccess = ownedBusinesses.length > 0 || finalAdminBusinesses.length > 0;

      const result: UserBusinessAccessResult = {
        ownedBusinesses,
        adminBusinesses: finalAdminBusinesses,
        hasAccess
      };

      // Guardar en memoria
      userAccessCache.set(cacheKey, { data: result, timestamp: Date.now() });

      // Guardar en localStorage para disponibilidad instantanea
      if (typeof window !== 'undefined' && userId) {
        try {
          localStorage.setItem(`fuddi_business_access_${userId}`, JSON.stringify(result));
        } catch {
          // Ignorar quota
        }
      }

      return result;
    } catch (error) {
      console.error('❌ Error checking user business access:', error);
      throw error;
    } finally {
      userAccessInFlight.delete(cacheKey);
    }
  })();

  userAccessInFlight.set(cacheKey, promise);
  return promise;
}

let cachedGlobalZones: CoverageZone[] | null = null
let cachedGlobalZonesTime = 0
const cachedBusinessZones = new Map<string, { zones: CoverageZone[]; time: number }>()

export const invalidateCoverageZonesCache = (businessId?: string) => {
  if (businessId) {
    cachedBusinessZones.delete(businessId)
  } else {
    cachedBusinessZones.clear()
    cachedGlobalZones = null
    cachedGlobalZonesTime = 0
  }
}

// Funciones para Zonas de Cobertura
export async function getCoverageZones(businessId?: string): Promise<CoverageZone[]> {
  try {
    let q;
    if (businessId) {
      // Verificar caché por negocio (TTL 10 minutos)
      const cached = cachedBusinessZones.get(businessId)
      const now = Date.now()
      if (cached && (now - cached.time < 600000)) {
        return cached.zones
      }

      // Obtener zonas específicas del negocio
      q = query(
        collection(db, 'coverageZones'),
        where('businessId', '==', businessId),
        orderBy('name')
      );
      const querySnapshot = await getDocs(q);
      const zones: CoverageZone[] = [];

      querySnapshot.forEach((doc) => {
        const data = doc.data();

        zones.push({
          id: doc.id,
          name: data.name || '',
          businessId: data.businessId || null,
          polygon: data.polygon || [],
          deliveryFee: data.deliveryFee || 0,
          isActive: data.isActive !== false,
          groupId: data.groupId || null,
          // Compatibilidad con sistema anterior (single delivery)
          assignedDeliveryId: data.assignedDeliveryId || undefined,
          // Nuevo sistema Round Robin
          assignedDeliveryIds: data.assignedDeliveryIds || (data.assignedDeliveryId ? [data.assignedDeliveryId] : []),
          deliveryAssignmentStrategy: data.deliveryAssignmentStrategy || (data.assignedDeliveryIds?.length > 1 ? 'round-robin' : 'single'),
          lastAssignedIndex: data.lastAssignedIndex || 0,
          feeMode: data.feeMode || 'flat',
          distanceSettings: data.distanceSettings || undefined,
          createdAt: toSafeDate(data.createdAt),
          updatedAt: toSafeDate(data.updatedAt)
        });
      });

      cachedBusinessZones.set(businessId, { zones, time: now })
      return zones;
    } else {
      // Obtener zonas globales (para admin) - Caching (TTL 10 minutos)
      const now = Date.now()
      if (cachedGlobalZones && (now - cachedGlobalZonesTime < 600000)) {
        return cachedGlobalZones
      }
      q = query(
        collection(db, 'coverageZones'),
        orderBy('name')
      );
      const querySnapshot = await getDocs(q);
      const zones: CoverageZone[] = [];

      querySnapshot.forEach((doc) => {
        const data = doc.data();

        zones.push({
          id: doc.id,
          name: data.name || '',
          businessId: data.businessId || null,
          polygon: data.polygon || [],
          deliveryFee: data.deliveryFee || 0,
          isActive: data.isActive !== false,
          groupId: data.groupId || null,
          // Compatibilidad con sistema anterior (single delivery)
          assignedDeliveryId: data.assignedDeliveryId || undefined,
          // Nuevo sistema Round Robin
          assignedDeliveryIds: data.assignedDeliveryIds || (data.assignedDeliveryId ? [data.assignedDeliveryId] : []),
          deliveryAssignmentStrategy: data.deliveryAssignmentStrategy || (data.assignedDeliveryIds?.length > 1 ? 'round-robin' : 'single'),
          lastAssignedIndex: data.lastAssignedIndex || 0,
          feeMode: data.feeMode || 'flat',
          distanceSettings: data.distanceSettings || undefined,
          createdAt: toSafeDate(data.createdAt),
          updatedAt: toSafeDate(data.updatedAt)
        });
      });

      cachedGlobalZones = zones
      cachedGlobalZonesTime = now
      return zones;
    }
  } catch (error) {
    console.error('Error getting coverage zones:', error);
    throw error;
  }
}

// Obtener zonas de cobertura filtradas por groupId
export async function getCoverageZonesByGroup(groupId: string): Promise<CoverageZone[]> {
  try {
    const q = query(
      collection(db, 'coverageZones'),
      where('groupId', '==', groupId),
      orderBy('name')
    );
    const querySnapshot = await getDocs(q);
    const zones: CoverageZone[] = [];
    querySnapshot.forEach((doc) => {
      const data = doc.data();
      zones.push({
        id: doc.id,
        name: data.name || '',
        businessId: data.businessId || null,
        polygon: data.polygon || [],
        deliveryFee: data.deliveryFee || 0,
        isActive: data.isActive !== false,
        groupId: data.groupId || null,
        assignedDeliveryId: data.assignedDeliveryId || undefined,
        assignedDeliveryIds: data.assignedDeliveryIds || (data.assignedDeliveryId ? [data.assignedDeliveryId] : []),
        deliveryAssignmentStrategy: data.deliveryAssignmentStrategy || 'single',
        lastAssignedIndex: data.lastAssignedIndex || 0,
        feeMode: data.feeMode || 'flat',
        distanceSettings: data.distanceSettings || undefined,
        createdAt: toSafeDate(data.createdAt),
        updatedAt: toSafeDate(data.updatedAt)
      });
    });
    return zones;
  } catch (error) {
    console.error('Error getting coverage zones by group:', error);
    return [];
  }
}

let cachedCoverageGroups: CoverageGroup[] | null = null
let cachedCoverageGroupsTime = 0

// Funciones para Grupos de Cobertura
export async function getCoverageGroups(): Promise<CoverageGroup[]> {
  const now = Date.now()
  if (cachedCoverageGroups && (now - cachedCoverageGroupsTime < 60000)) {
    return cachedCoverageGroups
  }
  try {
    const q = query(
      collection(db, 'coverageGroups'),
      orderBy('name')
    );

    const querySnapshot = await getDocs(q);
    const groups: CoverageGroup[] = [];

    querySnapshot.forEach((doc) => {
      const data = doc.data();
      groups.push({
        id: doc.id,
        name: data.name || '',
        description: data.description || '',
        isActive: data.isActive !== false,
        createdAt: toSafeDate(data.createdAt),
        updatedAt: toSafeDate(data.updatedAt)
      });
    });

    cachedCoverageGroups = groups
    cachedCoverageGroupsTime = now
    return groups;
  } catch (error) {
    console.error('Error getting coverage groups:', error);
    throw error;
  }
}

export async function createCoverageGroup(groupData: Omit<CoverageGroup, 'id' | 'createdAt' | 'updatedAt'>): Promise<string> {
  try {
    const cleanedData = cleanObject({
      ...groupData,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });

    const docRef = await addDoc(collection(db, 'coverageGroups'), cleanedData);
    cachedCoverageGroups = null;
    cachedCoverageGroupsTime = 0;
    return docRef.id;
  } catch (error) {
    console.error('Error creating coverage group:', error);
    throw error;
  }
}

export async function updateCoverageGroup(groupId: string, updates: Partial<CoverageGroup>): Promise<void> {
  try {
    const cleanedUpdates = cleanObject({
      ...updates,
      updatedAt: serverTimestamp()
    });

    await updateDoc(doc(db, 'coverageGroups', groupId), cleanedUpdates);
    cachedCoverageGroups = null;
    cachedCoverageGroupsTime = 0;
  } catch (error) {
    console.error('Error updating coverage group:', error);
    throw error;
  }
}

export async function deleteCoverageGroup(groupId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'coverageGroups', groupId));
    cachedCoverageGroups = null;
    cachedCoverageGroupsTime = 0;
  } catch (error) {
    console.error('Error deleting coverage group:', error);
    throw error;
  }
}

// Nueva función para encontrar zona por ubicación
export async function getCoverageZoneForLocation(
  location: { lat: number; lng: number },
  businessId?: string
): Promise<CoverageZone | null> {
  try {
    const zones = await getCoverageZones(businessId);
    for (const zone of zones) {
      if (zone.isActive && isPointInPolygon(location, zone.polygon)) {
        return zone;
      }
    }
    if (businessId) {
      const globalZones = await getCoverageZones();
      for (const zone of globalZones) {
        if (!zone.businessId && zone.isActive && isPointInPolygon(location, zone.polygon)) {
          return zone;
        }
      }
    }
    return null;
  } catch (error) {
    console.error('Error getting coverage zone for location:', error);
    return null;
  }
}

export async function createCoverageZone(zoneData: Omit<CoverageZone, 'id' | 'createdAt' | 'updatedAt'>): Promise<string> {
  try {
    const cleanedData = cleanObject({
      ...zoneData,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });

    const docRef = await addDoc(collection(db, 'coverageZones'), cleanedData);
    invalidateCoverageZonesCache(zoneData.businessId || undefined);
    invalidateDeliveryDetailsCache();
    return docRef.id;
  } catch (error) {
    console.error('Error creating coverage zone:', error);
    throw error;
  }
}

export async function updateCoverageZone(zoneId: string, updates: Partial<CoverageZone>): Promise<void> {
  try {
    const cleanedUpdates = cleanObject({
      ...updates,
      updatedAt: serverTimestamp()
    });

    await updateDoc(doc(db, 'coverageZones', zoneId), cleanedUpdates);
    invalidateCoverageZonesCache(updates.businessId || undefined);
    invalidateDeliveryDetailsCache();
  } catch (error) {
    console.error('Error updating coverage zone:', error);
    throw error;
  }
}

export async function deleteCoverageZone(zoneId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'coverageZones', zoneId));
    invalidateCoverageZonesCache();
    invalidateDeliveryDetailsCache();
  } catch (error) {
    console.error('Error deleting coverage zone:', error);
    throw error;
  }
}

// Función para verificar si una ubicación está dentro de una zona de cobertura
export function isPointInPolygon(point: { lat: number; lng: number }, polygon: { lat: number; lng: number }[]): boolean {
  let inside = false;
  const x = point.lng;
  const y = point.lat;

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].lng;
    const yi = polygon[i].lat;
    const xj = polygon[j].lng;
    const yj = polygon[j].lat;

    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }

  return inside;
}

/**
 * Calcula la distancia en kilómetros entre dos puntos usando la fórmula de Haversine
 */
export function calculateHaversineDistance(
  pos1: { lat: number; lng: number },
  pos2: { lat: number; lng: number }
): number {
  const R = 6371; // Radio de la Tierra en km
  const dLat = (pos2.lat - pos1.lat) * (Math.PI / 180);
  const dLng = (pos2.lng - pos1.lng) * (Math.PI / 180);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(pos1.lat * (Math.PI / 180)) *
    Math.cos(pos2.lat * (Math.PI / 180)) *
    Math.sin(dLng / 2) *
    Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const straightDistance = R * c;
  return straightDistance * 1.35; // Aplicar coeficiente de curvatura para estimar distancia por carretera
}

// Caché de detalles de entrega por ubicación (tarifa y zona)
const deliveryDetailsCache = new Map<string, { data: any; timestamp: number }>()
// Peticiones en curso: evita que varios efectos del checkout disparen la misma consulta en paralelo
const deliveryDetailsInFlight = new Map<string, Promise<any>>()
export const invalidateDeliveryDetailsCache = () => {
  deliveryDetailsCache.clear()
  deliveryDetailsInFlight.clear()
}

type DeliveryDetailsResult = { fee: number; distance?: number; zoneId?: string; zoneName?: string; isOutOfCoverage?: boolean; isInactiveZone?: boolean }

// Función ultra rápida para obtener los detalles de entrega (tarifa y distancia) basada en la ubicación
export async function getDeliveryDetailsForLocation(
  location: { lat: number; lng: number },
  businessId?: string,
  preloadedBusiness?: Business | null,
  preloadedZones?: CoverageZone[] | null
): Promise<DeliveryDetailsResult> {
  const cacheKey = `${businessId || 'all'}_${location.lat.toFixed(5)}_${location.lng.toFixed(5)}`
  const cached = deliveryDetailsCache.get(cacheKey)
  if (cached && (Date.now() - cached.timestamp < 300000)) {
    return cached.data
  }
  const pending = deliveryDetailsInFlight.get(cacheKey)
  if (pending) return pending

  const promise = computeDeliveryDetailsForLocation(location, businessId, preloadedBusiness, preloadedZones)
    .finally(() => deliveryDetailsInFlight.delete(cacheKey))
  deliveryDetailsInFlight.set(cacheKey, promise)
  return promise
}

async function computeDeliveryDetailsForLocation(
  location: { lat: number; lng: number },
  businessId?: string,
  preloadedBusiness?: Business | null,
  preloadedZones?: CoverageZone[] | null
): Promise<DeliveryDetailsResult> {
  try {
    const cacheKey = `${businessId || 'all'}_${location.lat.toFixed(5)}_${location.lng.toFixed(5)}`
    const cached = deliveryDetailsCache.get(cacheKey)
    if (cached && (Date.now() - cached.timestamp < 300000)) { // 5 minutos de respuesta instantánea
      return cached.data
    }

    const business = preloadedBusiness !== undefined
      ? preloadedBusiness
      : (businessId ? await getBusiness(businessId) : null);

    const zones = preloadedZones || await getCoverageZones(businessId);

    // 1. Buscar coincidencia en zonas específicas del negocio primero
    let matchingZone: CoverageZone | null = null;
    for (const zone of zones) {
      if (zone.isActive && isPointInPolygon(location, zone.polygon)) {
        matchingZone = zone;
        break;
      }
    }

    // 2. Si no se encontró en zonas del negocio, buscar en zonas globales
    if (!matchingZone && businessId) {
      const globalZones = await getCoverageZones();
      for (const zone of globalZones) {
        if (!zone.businessId && zone.isActive && isPointInPolygon(location, zone.polygon)) {
          matchingZone = zone;
          break;
        }
      }
    }

    // Helper para guardar en caché y retornar
    const returnWithCache = (res: any) => {
      deliveryDetailsCache.set(cacheKey, { data: res, timestamp: Date.now() })
      return res
    }

    // Si no está en ninguna zona de cobertura (Zona no definida)
    if (!matchingZone) {
      return returnWithCache({ fee: 5, isOutOfCoverage: true, isInactiveZone: false, zoneName: 'Fuera de cobertura' });
    }

    // 3. Verificar si el negocio tiene configuración de tarifas/cobertura personalizada para esta zona
    const isCustomFeesActive = business?.deliveryZoneSettings?.useCustomFees ?? (business?.deliveryServiceType === 'self');
    if (business && isCustomFeesActive) {
      const zoneConfig = business.deliveryZoneSettings?.zones?.[matchingZone.id];
      if (zoneConfig) {
        // Si la tienda deshabilitó expresamente los envíos a esta zona, conservar la tarifa de la zona y marcar como inactiva
        if (zoneConfig.enabled === false) {
          const inactiveFee = (typeof zoneConfig.customFee === 'number' && !isNaN(zoneConfig.customFee))
            ? Math.max(0, zoneConfig.customFee)
            : (matchingZone.deliveryFee || 0);
          return returnWithCache({ fee: inactiveFee, isOutOfCoverage: true, isInactiveZone: true, zoneId: matchingZone.id, zoneName: matchingZone.name });
        }

        // Si la tienda fijó una tarifa personalizada para esta zona
        if (typeof zoneConfig.customFee === 'number' && !isNaN(zoneConfig.customFee)) {
          let distance: number | undefined = undefined;
          if (business.pickupSettings?.latlong) {
            const [bLat, bLng] = business.pickupSettings.latlong.split(',').map(Number);
            if (!isNaN(bLat) && !isNaN(bLng)) {
              distance = calculateHaversineDistance({ lat: bLat, lng: bLng }, location);
            }
          }
          return returnWithCache({
            fee: Math.max(0, zoneConfig.customFee),
            distance,
            zoneId: matchingZone.id,
            zoneName: matchingZone.name,
            isOutOfCoverage: false,
            isInactiveZone: false
          });
        }
      }
    }

    // 4. Si no tiene tarifa personalizada, usar cálculo estándar de la zona (distancia o tarifa plana)
    if (matchingZone.feeMode === 'distance' && matchingZone.distanceSettings && business?.pickupSettings?.latlong) {
      const [bLat, bLng] = business.pickupSettings.latlong.split(',').map(Number);
      if (!isNaN(bLat) && !isNaN(bLng)) {
        const distance = calculateHaversineDistance({ lat: bLat, lng: bLng }, location);
        const { baseFee, baseDistance, extraKmFee } = matchingZone.distanceSettings;

        let fee = baseFee;
        if (distance > baseDistance) {
          const extraDistance = Math.ceil(distance - baseDistance);
          fee = baseFee + (extraDistance * extraKmFee);
        }
        return returnWithCache({
          fee,
          distance,
          zoneId: matchingZone.id,
          zoneName: matchingZone.name,
          isOutOfCoverage: false,
          isInactiveZone: false
        });
      }
    }

    // Tarifa plana estándar de la zona
    return returnWithCache({
      fee: matchingZone.deliveryFee || 0,
      zoneId: matchingZone.id,
      zoneName: matchingZone.name,
      isOutOfCoverage: false,
      isInactiveZone: false
    });
  } catch (error) {
    console.error('Error getting delivery details for location:', error);
    return { fee: 5, isOutOfCoverage: true, isInactiveZone: false, zoneName: 'Fuera de cobertura' };
  }
}

// Función para obtener la tarifa de envío basada en la ubicación (mantiene compatibilidad)
export async function getDeliveryFeeForLocation(location: { lat: number; lng: number }, businessId?: string): Promise<number> {
  const details = await getDeliveryDetailsForLocation(location, businessId);
  return details.fee;
}

/**
 * Obtiene el delivery asignado para una ubicación usando Round Robin
 * @param location Coordenadas de la ubicación
 * @param businessId ID del negocio (opcional)
 * @returns ID del delivery asignado o null si no hay delivery para esa zona
 */
export async function getDeliveryForLocation(
  location: { lat: number; lng: number },
  businessId?: string
): Promise<string | null> {
  try {
    const zones = await getCoverageZones(businessId);

    // Buscar la zona que contiene esta ubicación
    let matchingZone: CoverageZone | null = null;

    for (const zone of zones) {
      if (zone.isActive && isPointInPolygon(location, zone.polygon)) {
        matchingZone = zone;
        break;
      }
    }

    // Si no se encuentra en zonas del negocio, buscar en zonas globales
    if (!matchingZone && businessId) {
      const globalZones = await getCoverageZones();
      for (const zone of globalZones) {
        if (!zone.businessId && zone.isActive && isPointInPolygon(location, zone.polygon)) {
          matchingZone = zone;
          break;
        }
      }
    }

    if (!matchingZone) {
      console.log('[getDeliveryForLocation] No matching zone found for location:', location);
      return null;
    }

    // Obtener deliveries asignados (nuevo sistema o legacy)
    const assignedDeliveryIds = matchingZone.assignedDeliveryIds ||
      (matchingZone.assignedDeliveryId ? [matchingZone.assignedDeliveryId] : []);

    if (assignedDeliveryIds.length === 0) {
      console.log('[getDeliveryForLocation] Zone has no assigned deliveries:', matchingZone.name);
      return null;
    }

    // --- INTEGRACIÓN: Disponibilidad de Delivery ---
    // Obtener todos los objetos delivery para verificar disponibilidad
    const allAssignedDeliveries = await Promise.all(
      assignedDeliveryIds.map(id => getDeliveryById(id))
    );

    // Filtrar IDs por disponibilidad real (horario + manual)
    const availableDeliveryIds = assignedDeliveryIds.filter((id, index) => {
      const d = allAssignedDeliveries[index];
      return d && isDeliveryAvailable(d);
    });

    if (availableDeliveryIds.length === 0) {
      console.log('[getDeliveryForLocation] No available deliveries for zone:', matchingZone.name);
      return null;
    }

    // Si solo hay uno disponible, retornarlo directamente
    if (availableDeliveryIds.length === 1) {
      return availableDeliveryIds[0];
    }

    // Round Robin: Buscar el siguiente disponible a partir del último índice asignado
    const previousIndex = matchingZone.lastAssignedIndex ?? -1;
    let selectedDeliveryId = null;
    let nextIndexToSave = previousIndex;

    // Recorremos los deliveries asignados en orden circular buscando el primero disponible
    for (let i = 1; i <= assignedDeliveryIds.length; i++) {
      const checkIndex = (previousIndex + i) % assignedDeliveryIds.length;
      const deliveryId = assignedDeliveryIds[checkIndex];

      if (availableDeliveryIds.includes(deliveryId)) {
        selectedDeliveryId = deliveryId;
        nextIndexToSave = checkIndex;
        break;
      }
    }

    if (!selectedDeliveryId) {
      return null; // Caso improbable si availableDeliveryIds no está vacío
    }

    // Actualizar el índice para la próxima asignación (persistir progreso del Round Robin)
    await updateCoverageZone(matchingZone.id, {
      lastAssignedIndex: nextIndexToSave
    });

    console.log('[getDeliveryForLocation] Round Robin assignment (Available subset):', {
      zone: matchingZone.name,
      totalAssigned: assignedDeliveryIds.length,
      availableCount: availableDeliveryIds.length,
      previousIndex,
      nextIndexToSave,
      selectedDeliveryId
    });

    return selectedDeliveryId;
  } catch (error) {
    console.error('Error getting delivery for location:', error);
    return null;
  }
}

/**
 * Obtiene todas las órdenes activas con ubicaciones válidas para mostrar en el mapa
 * @returns Array de órdenes con coordenadas válidas
 */
export async function getActiveOrdersWithLocations(): Promise<Order[]> {
  try {
    const ordersRef = collection(db, 'orders');

    // Obtener órdenes que no estén entregadas ni canceladas
    const q = query(
      ordersRef,
      where('status', 'in', ['pending', 'confirmed', 'preparing', 'ready', 'on_way']),
      orderBy('createdAt', 'desc')
    );

    const querySnapshot = await getDocs(q);
    const orders: Order[] = [];

    for (const docSnapshot of querySnapshot.docs) {
      const data = docSnapshot.data();

      // Solo incluir órdenes con delivery y coordenadas válidas
      if (data.delivery?.type === 'delivery' && data.delivery?.latlong) {
        // Verificar que no sea un Plus Code
        if (!data.delivery.latlong.startsWith('pluscode:')) {
          const order: any = {
            id: docSnapshot.id,
            ...data,
            createdAt: toSafeDate(data.createdAt),
            updatedAt: toSafeDate(data.updatedAt),
            deliveredAt: toSafeDate(data.deliveredAt),
            timing: {
              ...(data.timing || {}),
              scheduledDate: toSafeDate((data.timing || {}).scheduledDate)
            },
            statusHistory: {
              ...(data.statusHistory || {}),
              pendingAt: toSafeDate((data.statusHistory || {}).pendingAt),
              confirmedAt: toSafeDate((data.statusHistory || {}).confirmedAt),
              preparingAt: toSafeDate((data.statusHistory || {}).preparingAt),
              readyAt: toSafeDate((data.statusHistory || {}).readyAt),
              on_wayAt: toSafeDate((data.statusHistory || {}).on_wayAt),
              deliveredAt: toSafeDate((data.statusHistory || {}).deliveredAt),
              cancelledAt: toSafeDate((data.statusHistory || {}).cancelledAt)
            },
            waSentToDelivery: data.waSentToDelivery,
            paymentCollector: data.paymentCollector,
            settlementStatus: data.settlementStatus,
            settlementId: data.settlementId,
            deliverySettlementStatus: data.deliverySettlementStatus,
            deliverySettlementId: data.deliverySettlementId
          };

          orders.push(order);
        }
      }
    }

    console.log(`[getActiveOrdersWithLocations] Found ${orders.length} active orders with valid locations`);
    return orders;
  } catch (error) {
    console.error('Error getting active orders with locations:', error);
    return [];
  }
}


// =============================================================================
// DELIVERIES FUNCTIONS
// =============================================================================

// Interfaz Delivery movida a src/types/index.ts para evitar duplicación

/**
 * Crear un nuevo delivery
 */
export async function createDelivery(deliveryData: Omit<Delivery, 'id'>): Promise<string> {
  try {
    const deliveryDoc = {
      ...deliveryData,
      businessIds: deliveryData.businessIds || (deliveryData.businessId ? [deliveryData.businessId] : []),
      fechaRegistro: new Date().toISOString(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }

    const docRef = await addDoc(collection(db, 'deliveries'), deliveryDoc)
    return docRef.id
  } catch (error) {
    console.error('Error creating delivery:', error)
    throw error
  }
}

/**
 * Obtener todos los deliveries
 */
export async function getAllDeliveries(): Promise<Delivery[]> {
  try {
    const q = query(
      collection(db, 'deliveries')
    )

    const querySnapshot = await getDocs(q)
    const deliveries: Delivery[] = []

    querySnapshot.forEach((doc) => {
      const data = doc.data()
      deliveries.push({
        id: doc.id,
        nombres: data.nombres || '',
        celular: data.celular || '',
        email: data.email || '',
        fotoUrl: data.fotoUrl,
        estado: data.estado || 'activo',
        fechaRegistro: data.fechaRegistro || new Date().toISOString(),
        uid: data.uid,
        manualStatus: data.manualStatus ?? null,
        emailNotificationsEnabled: data.emailNotificationsEnabled ?? false,
        availabilityMode: data.availabilityMode,
        scheduleAvailability: data.scheduleAvailability,
        businessId: data.businessId,
        businessIds: data.businessIds
      })
    })

    return deliveries
  } catch (error) {
    console.error('Error getting deliveries:', error)
    return []
  }
}

/**
 * Obtener un delivery por ID
 */
export async function getDeliveryById(deliveryId: string): Promise<Delivery | null> {
  try {
    const docRef = doc(db, 'deliveries', deliveryId)
    const docSnap = await getDoc(docRef)

    if (docSnap.exists()) {
      const data = docSnap.data()
      return {
        id: docSnap.id,
        nombres: data.nombres || '',
        celular: data.celular || '',
        email: data.email || '',
        fotoUrl: data.fotoUrl,
        estado: data.estado || 'activo',
        fechaRegistro: data.fechaRegistro || new Date().toISOString(),
        uid: data.uid,
        manualStatus: data.manualStatus ?? null,
        emailNotificationsEnabled: data.emailNotificationsEnabled ?? false,
        availabilityMode: data.availabilityMode,
        scheduleAvailability: data.scheduleAvailability,
        businessId: data.businessId,
        businessIds: data.businessIds
      }
    }

    return null
  } catch (error) {
    console.error('Error getting delivery by ID:', error)
    return null
  }
}

/**
 * Actualizar un delivery
 */
export async function updateDelivery(deliveryId: string, updates: Partial<Delivery>): Promise<void> {
  try {
    const docRef = doc(db, 'deliveries', deliveryId)
    const updateData = {
      ...updates,
      updatedAt: serverTimestamp()
    }

    // Remover el ID del objeto de actualización si existe
    delete updateData.id

    await updateDoc(docRef, updateData)
    invalidateDeliveriesCache()
  } catch (error) {
    console.error('Error updating delivery:', error)
    throw error
  }
}

/**
 * Cambiar el estado de un delivery
 */
export async function toggleDeliveryStatus(deliveryId: string): Promise<void> {
  try {
    const delivery = await getDeliveryById(deliveryId)
    if (!delivery) {
      throw new Error('Delivery not found')
    }

    const newStatus = delivery.estado === 'activo' ? 'inactivo' : 'activo'
    await updateDelivery(deliveryId, { estado: newStatus })
  } catch (error) {
    console.error('Error toggling delivery status:', error)
    throw error
  }
}

/**
 * Eliminar un delivery
 */
export async function deleteDelivery(deliveryId: string): Promise<void> {
  try {
    const docRef = doc(db, 'deliveries', deliveryId)
    await deleteDoc(docRef)
    invalidateDeliveriesCache()
  } catch (error) {
    console.error('Error deleting delivery:', error)
    throw error
  }
}

let cachedDeliveriesByStatus = new Map<string, { data: Delivery[]; timestamp: number }>()
let inFlightDeliveriesByStatus = new Map<string, Promise<Delivery[]>>()

export function invalidateDeliveriesCache() {
  cachedDeliveriesByStatus.clear()
}

/**
 * Buscar deliveries por estado (con caché y deduplicación de consultas en vuelo)
 */
export async function getDeliveriesByStatus(estado: 'activo' | 'inactivo', bypassCache = false): Promise<Delivery[]> {
  if (!bypassCache) {
    const cached = cachedDeliveriesByStatus.get(estado)
    if (cached && Date.now() - cached.timestamp < 60000) {
      return cached.data
    }
    const inFlight = inFlightDeliveriesByStatus.get(estado)
    if (inFlight) return inFlight
  }

  const promise = (async () => {
    try {
      const q = query(
        collection(db, 'deliveries'),
        where('estado', '==', estado),
        orderBy('createdAt', 'desc')
      )

      const querySnapshot = await getDocs(q)
      const deliveries: Delivery[] = []

      querySnapshot.forEach((doc) => {
        const data = doc.data()
        deliveries.push({
          id: doc.id,
          nombres: data.nombres || '',
          celular: data.celular || '',
          email: data.email || '',
          fotoUrl: data.fotoUrl,
          estado: data.estado || 'activo',
          fechaRegistro: data.fechaRegistro || new Date().toISOString(),
          uid: data.uid,
          manualStatus: data.manualStatus ?? null,
          emailNotificationsEnabled: data.emailNotificationsEnabled ?? false,
          availabilityMode: data.availabilityMode,
          scheduleAvailability: data.scheduleAvailability,
          businessId: data.businessId,
          businessIds: data.businessIds
        })
      })

      cachedDeliveriesByStatus.set(estado, { data: deliveries, timestamp: Date.now() })
      return deliveries
    } catch (error) {
      console.error('Error getting deliveries by status:', error)
      return []
    } finally {
      inFlightDeliveriesByStatus.delete(estado)
    }
  })()

  inFlightDeliveriesByStatus.set(estado, promise)
  return promise
}

/**
 * Buscar un delivery por su número de teléfono
 */
export async function searchDeliveryByPhone(phone: string): Promise<Delivery | null> {
  try {
    const q = query(
      collection(db, 'deliveries'),
      where('celular', '==', phone),
      limit(1)
    )

    const querySnapshot = await getDocs(q)
    if (querySnapshot.empty) return null

    const docRef = querySnapshot.docs[0]
    const data = docRef.data()

    return {
      id: docRef.id,
      nombres: data.nombres || '',
      celular: data.celular || '',
      email: data.email || '',
      fotoUrl: data.fotoUrl,
      estado: data.estado || 'activo',
      fechaRegistro: data.fechaRegistro || new Date().toISOString(),
      uid: data.uid,
      manualStatus: data.manualStatus ?? null,
      emailNotificationsEnabled: data.emailNotificationsEnabled ?? false,
      availabilityMode: data.availabilityMode,
      scheduleAvailability: data.scheduleAvailability,
      businessId: data.businessId,
      businessIds: data.businessIds
    } as Delivery
  } catch (error) {
    console.error('Error searching delivery by phone:', error)
    return null
  }
}

/**
 * Obtener delivery por email
 */
export async function getDeliveryByEmail(email: string): Promise<Delivery | null> {
  try {
    const q = query(
      collection(db, 'deliveries'),
      where('email', '==', email),
      limit(1)
    )

    const querySnapshot = await getDocs(q)

    if (querySnapshot.empty) {
      return null
    }

    const doc = querySnapshot.docs[0]
    const data = doc.data()

    return {
      id: doc.id,
      nombres: data.nombres || '',
      celular: data.celular || '',
      email: data.email || '',
      fotoUrl: data.fotoUrl,
      estado: data.estado || 'activo',
      fechaRegistro: data.fechaRegistro || new Date().toISOString(),
      uid: data.uid,
      manualStatus: data.manualStatus ?? null,
      emailNotificationsEnabled: data.emailNotificationsEnabled ?? false,
      availabilityMode: data.availabilityMode,
      scheduleAvailability: data.scheduleAvailability,
      businessId: data.businessId,
      businessIds: data.businessIds
    }
  } catch (error) {
    console.error('Error getting delivery by email:', error)
    return null
  }
}

/**
 * Obtener todos los repartidores vinculados a un negocio específico
 */
export async function getDeliveriesByBusiness(businessId: string): Promise<Delivery[]> {
  try {
    if (!businessId) return []
    const q1 = query(
      collection(db, 'deliveries'),
      where('businessId', '==', businessId)
    )
    const q2 = query(
      collection(db, 'deliveries'),
      where('businessIds', 'array-contains', businessId)
    )

    const [snap1, snap2] = await Promise.all([getDocs(q1), getDocs(q2)])
    const map = new Map<string, Delivery>()

    const processDoc = (docSnap: any) => {
      const data = docSnap.data()
      map.set(docSnap.id, {
        id: docSnap.id,
        nombres: data.nombres || '',
        celular: data.celular || '',
        email: data.email || '',
        fotoUrl: data.fotoUrl,
        estado: data.estado || 'activo',
        fechaRegistro: data.fechaRegistro || new Date().toISOString(),
        uid: data.uid,
        manualStatus: data.manualStatus ?? null,
        emailNotificationsEnabled: data.emailNotificationsEnabled ?? false,
        availabilityMode: data.availabilityMode,
        scheduleAvailability: data.scheduleAvailability,
        businessId: data.businessId,
        businessIds: data.businessIds || (data.businessId ? [data.businessId] : [])
      })
    }

    snap1.forEach(processDoc)
    snap2.forEach(processDoc)

    return Array.from(map.values())
  } catch (error) {
    console.error('Error getting deliveries by business:', error)
    return []
  }
}

/**
 * Vincular un repartidor existente a un negocio
 */
export async function linkDeliveryToBusiness(deliveryId: string, businessId: string): Promise<void> {
  try {
    const docRef = doc(db, 'deliveries', deliveryId)
    await updateDoc(docRef, {
      businessId: businessId,
      businessIds: arrayUnion(businessId),
      updatedAt: serverTimestamp()
    })
  } catch (error) {
    console.error('Error linking delivery to business:', error)
    throw error
  }
}

/**
 * Desvincular un repartidor de un negocio
 */
export async function unlinkDeliveryFromBusiness(deliveryId: string, businessId: string): Promise<void> {
  try {
    const docRef = doc(db, 'deliveries', deliveryId)
    await updateDoc(docRef, {
      businessIds: arrayRemove(businessId),
      updatedAt: serverTimestamp()
    })
  } catch (error) {
    console.error('Error unlinking delivery from business:', error)
    throw error
  }
}

/**
 * Obtener pedidos asignados a un delivery específico
 */
export async function getOrdersByDelivery(deliveryId: string): Promise<Order[]> {
  try {
    // Primero intentar con orderBy (requiere índice compuesto)
    let q = query(
      collection(db, 'orders'),
      where('delivery.assignedDelivery', '==', deliveryId),
      where('status', '!=', 'cancelled'),
      orderBy('createdAt', 'desc')
    )

    let querySnapshot
    try {
      querySnapshot = await getDocs(q)
    } catch (indexError: any) {
      // Si falla por falta de índice, hacer consulta sin orderBy y ordenar en memoria
      console.warn('Índice compuesto no encontrado, ordenando en memoria:', indexError.message)
      q = query(
        collection(db, 'orders'),
        where('delivery.assignedDelivery', '==', deliveryId),
        where('status', '!=', 'cancelled')
      )
      querySnapshot = await getDocs(q)
    }
    const orders: Order[] = []

    querySnapshot.forEach((doc) => {
      const data = doc.data()

      // Función helper para convertir fechas de manera segura
      const toDate = (field: any): Date => {
        if (!field) return new Date()
        if (field.toDate && typeof field.toDate === 'function') {
          return field.toDate()
        }
        if (field instanceof Date) return field
        if (typeof field === 'string') return new Date(field)
        if (typeof field === 'number') return new Date(field)
        return new Date()
      }

      orders.push({
        id: doc.id,
        businessId: data.businessId,
        customer: data.customer,
        items: data.items || [],
        delivery: data.delivery,
        timing: data.timing,
        payment: data.payment,
        total: data.total,
        subtotal: data.subtotal,
        status: data.status,
        createdAt: toDate(data.createdAt),
        updatedAt: toDate(data.updatedAt),
        createdByAdmin: data.createdByAdmin
      })
    })

    // Ordenar en memoria si no se pudo hacer en la consulta
    orders.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())

    return orders
  } catch (error) {
    console.error('Error getting orders by delivery:', error)
    return []
  }
}

/**
 * Vincular un delivery con su UID de Firebase Auth
 */
export async function linkDeliveryWithAuth(deliveryId: string, uid: string): Promise<void> {
  try {
    const docRef = doc(db, 'deliveries', deliveryId)
    await updateDoc(docRef, {
      uid: uid,
      updatedAt: serverTimestamp()
    })
  } catch (error) {
    console.error('Error linking delivery with auth:', error)
    throw error
  }
}

// ==================== BIBLIOTECA DE INGREDIENTES ====================

export interface IngredientLibraryItem {
  id: string
  name: string
  unitCost: number
  lastUsed: Date
  usageCount: number
  isStockLimited?: boolean
  availableStock?: number
  currentStock?: number
  minStock?: number
}

/**
 * Obtener la biblioteca de ingredientes de un negocio
 */
export async function getIngredientLibrary(businessId: string): Promise<IngredientLibraryItem[]> {
  try {
    const libraryRef = collection(db, 'businesses', businessId, 'ingredientLibrary')
    const q = query(libraryRef, orderBy('name', 'asc'))
    const snapshot = await getDocs(q)

    const ingredients: IngredientLibraryItem[] = []
    snapshot.forEach((doc) => {
      const data = doc.data()
      const rawStock = data.currentStock !== undefined ? data.currentStock : data.availableStock
      ingredients.push({
        id: doc.id,
        name: data.name,
        unitCost: data.unitCost,
        lastUsed: toSafeDate(data.lastUsed),
        usageCount: data.usageCount || 0,
        isStockLimited: data.isStockLimited ?? false,
        availableStock: rawStock !== undefined ? Number(rawStock) : undefined,
        currentStock: rawStock !== undefined ? Number(rawStock) : undefined,
        minStock: data.minStock !== undefined ? Number(data.minStock) : 0
      })
    })

    return ingredients
  } catch (error) {
    console.error('Error getting ingredient library:', error)
    return []
  }
}

/**
 * Agregar o actualizar un ingrediente en la biblioteca
 */
export async function addOrUpdateIngredientInLibrary(
  businessId: string,
  name: string,
  unitCost: number
): Promise<void> {
  try {
    const libraryRef = collection(db, 'businesses', businessId, 'ingredientLibrary')

    // Buscar si ya existe un ingrediente con ese nombre (case-insensitive)
    const q = query(libraryRef, where('name', '==', name.trim()))
    const snapshot = await getDocs(q)

    if (snapshot.empty) {
      // Crear nuevo ingrediente
      await addDoc(libraryRef, {
        name: name.trim(),
        unitCost: unitCost,
        lastUsed: serverTimestamp(),
        usageCount: 1,
        createdAt: serverTimestamp()
      })
    } else {
      // Actualizar existente
      const docRef = doc(db, 'businesses', businessId, 'ingredientLibrary', snapshot.docs[0].id)
      await updateDoc(docRef, {
        unitCost: unitCost,
        lastUsed: serverTimestamp(),
        usageCount: firestoreIncrement(1)
      })
    }
    invalidateIngredientStockSummaryCache(businessId)
  } catch (error) {
    console.error('Error adding/updating ingredient in library:', error)
    throw error
  }
}

/**
 * Actualizar un ingrediente específico de la biblioteca
 */
export async function updateIngredientLibraryItem(
  businessId: string,
  ingredientId: string,
  data: Partial<IngredientLibraryItem>
): Promise<void> {
  try {
    const docRef = doc(db, 'businesses', businessId, 'ingredientLibrary', ingredientId)
    await updateDoc(docRef, {
      ...data,
      lastUsed: serverTimestamp()
    })
    invalidateIngredientStockSummaryCache(businessId)
  } catch (error) {
    console.error('Error updating ingredient library item:', error)
    throw error
  }
}

/**
 * Actualizar atómicamente el stock directo de un ingrediente en la biblioteca
 */
export async function updateIngredientStockInLibrary(
  businessId: string,
  name: string,
  stockDelta: number,
  unitCost?: number
): Promise<void> {
  try {
    const libraryRef = collection(db, 'businesses', businessId, 'ingredientLibrary')
    const q = query(libraryRef, where('name', '==', name.trim()))
    let snapshot = await getDocs(q)
    let docToUpdate = snapshot.empty ? null : snapshot.docs[0]

    // Si no encontró coincidencia exacta, buscar coincidencia insensible a mayúsculas/minúsculas
    if (!docToUpdate) {
      try {
        const allDocs = await getDocs(libraryRef)
        const normTarget = name.trim().toLowerCase()
        const matched = allDocs.docs.find(d => {
          const dName = (d.data().name || '').trim().toLowerCase()
          return dName === normTarget
        })
        if (matched) {
          docToUpdate = matched
        }
      } catch (err) {
        console.warn('Error buscando ingrediente con casing flexible:', err)
      }
    }

    if (docToUpdate) {
      const docRef = doc(db, 'businesses', businessId, 'ingredientLibrary', docToUpdate.id)
      const updateData: any = {
        currentStock: firestoreIncrement(stockDelta),
        availableStock: firestoreIncrement(stockDelta),
        lastUsed: serverTimestamp()
      }
      if (unitCost !== undefined && unitCost > 0) {
        updateData.unitCost = unitCost
      }
      await updateDoc(docRef, updateData)
    } else {
      await addDoc(libraryRef, {
        name: name.trim(),
        unitCost: unitCost || 0,
        currentStock: stockDelta,
        availableStock: stockDelta,
        isStockLimited: false,
        minStock: 0,
        lastUsed: serverTimestamp(),
        usageCount: 1,
        createdAt: serverTimestamp()
      })
    }
    invalidateIngredientStockSummaryCache(businessId)
  } catch (err) {
    console.warn('Error actualizando stock directo en biblioteca de ingredientes:', err)
  }
}

/**
 * Guardar la configuración de stock de un ingrediente (Ilimitado / Limitado con disponibilidad y mínimo)
 */
export async function saveIngredientStockConfig(
  businessId: string,
  ingredientName: string,
  libraryId: string | undefined,
  config: {
    isStockLimited: boolean
    minStock: number
    targetStock?: number
    currentStock?: number
  }
): Promise<void> {
  try {
    let targetLibraryId = libraryId

    if (!targetLibraryId) {
      const libraryRef = collection(db, 'businesses', businessId, 'ingredientLibrary')
      const q = query(libraryRef, where('name', '==', ingredientName.trim()))
      const snapshot = await getDocs(q)
      if (!snapshot.empty) {
        targetLibraryId = snapshot.docs[0].id
      } else {
        const newDoc = await addDoc(libraryRef, {
          name: ingredientName.trim(),
          unitCost: 0,
          isStockLimited: config.isStockLimited,
          minStock: config.minStock,
          currentStock: config.isStockLimited ? (config.targetStock ?? 0) : 0,
          availableStock: config.isStockLimited ? (config.targetStock ?? 0) : 0,
          lastUsed: serverTimestamp(),
          usageCount: 1,
          createdAt: serverTimestamp()
        })
        targetLibraryId = newDoc.id
      }
    }

    let updateDocPromise: Promise<any> | null = null
    if (targetLibraryId) {
      const docRef = doc(db, 'businesses', businessId, 'ingredientLibrary', targetLibraryId)
      const updateData: any = {
        isStockLimited: config.isStockLimited,
        minStock: config.minStock,
        lastUsed: serverTimestamp()
      }
      if (config.isStockLimited && config.targetStock !== undefined) {
        updateData.currentStock = config.targetStock
        updateData.availableStock = config.targetStock
      }
      updateDocPromise = updateDoc(docRef, updateData)
    }

    let movementPromise: Promise<any> | null = null
    // Si es limitado y se especificó un targetStock que difiere del currentStock, registramos un movimiento de ajuste secundario
    if (config.isStockLimited && config.targetStock !== undefined && config.currentStock !== undefined) {
      const diff = config.targetStock - config.currentStock
      if (Math.abs(diff) > 0.0001) {
        const normalize = (name: string) => name.trim().toLowerCase()
        const ingredientId = `ing_${normalize(ingredientName).replace(/\s+/g, '_')}`
        const today = new Date().toISOString().split('T')[0]

        // Se pasa skipLibraryStockUpdate y skipProductStockSync porque el stock se actualiza arriba
        // y la sincronización de productos se ejecuta una sola vez al final de saveIngredientStockConfig.
        movementPromise = recordStockMovement({
          ingredientId,
          ingredientName: ingredientName.trim(),
          type: 'adjustment',
          quantity: diff,
          date: today,
          notes: `Configuración de stock inicial (${config.targetStock})`,
          businessId,
          skipLibraryStockUpdate: true,
          skipProductStockSync: true
        })
      }
    }

    await Promise.all([updateDocPromise, movementPromise].filter(Boolean))
    invalidateIngredientStockSummaryCache(businessId)

    // Sincronizar en segundo plano la disponibilidad de stock de los productos del negocio
    void syncProductsStockAvailability(businessId).catch(err => {
      console.warn('Error en syncProductsStockAvailability tras saveIngredientStockConfig:', err)
    })
  } catch (error) {
    console.error('Error saving ingredient stock config:', error)
    throw error
  }
}

/**
 * Eliminar un ingrediente de la biblioteca
 */
export async function deleteIngredientFromLibrary(businessId: string, ingredientId: string): Promise<void> {
  try {
    const docRef = doc(db, 'businesses', businessId, 'ingredientLibrary', ingredientId)
    await deleteDoc(docRef)
    invalidateIngredientStockSummaryCache(businessId)
  } catch (error) {
    console.error('Error deleting ingredient from library:', error)
    throw error
  }
}

/**
 * Actualizar el costo de un ingrediente en la biblioteca
 */
export async function updateIngredientCostInLibrary(
  businessId: string,
  ingredientId: string,
  newCost: number
): Promise<void> {
  try {
    const docRef = doc(db, 'businesses', businessId, 'ingredientLibrary', ingredientId)
    await updateDoc(docRef, {
      unitCost: newCost,
      updatedAt: serverTimestamp()
    })
  } catch (error) {
    console.error('Error updating ingredient cost:', error)
    throw error
  }
}

// ==================== ANÁLISIS DE COSTOS Y REPORTES ====================

export interface IngredientConsumption {
  ingredientName: string
  totalQuantity: number
  unitCost: number
  totalCost: number
  usedInProducts: Array<{
    productName: string
    variantName?: string
    quantitySold: number
    ingredientQuantityUsed: number
  }>
}

export interface CostReport {
  startDate: Date
  endDate: Date
  totalRevenue: number
  totalIngredientCost: number
  totalShippingCost: number
  totalOrders: number
  profitMargin: number
  profitAmount: number
  ingredientConsumption: IngredientConsumption[]
  topSellingProducts: Array<{
    productName: string
    variantName?: string
    quantitySold: number
    revenue: number
    cost: number
    profit: number
  }>
}

/**
 * Calcular el consumo de ingredientes y costos basado en las órdenes
 */
export async function calculateCostReport(
  businessId: string,
  startDate: Date,
  endDate: Date
): Promise<CostReport> {
  try {
    // Obtener todas las órdenes del negocio (filtraremos por fecha de referencia abajo)
    const ordersRef = collection(db, 'orders')
    const q = query(
      ordersRef,
      where('businessId', '==', businessId),
      where('status', '!=', 'cancelled')
    )

    const ordersSnapshot = await getDocs(q)

    // Obtener todos los productos del negocio
    const productsSnapshot = await getDocs(
      query(collection(db, 'products'), where('businessId', '==', businessId))
    )

    const productsMap = new Map<string, any>()
    productsSnapshot.forEach(doc => {
      productsMap.set(doc.id, { id: doc.id, ...doc.data() })
    })

    // Estructuras para acumular datos
    const ingredientConsumptionMap = new Map<string, IngredientConsumption>()
    const productSalesMap = new Map<string, any>()
    let totalRevenue = 0
    let totalOrders = 0
    let totalShippingCost = 0

    // Helper para obtener la fecha de referencia de una orden
    const toDateSafe = (d: any) => {
      if (!d) return new Date(0)
      if (d instanceof Date) return d
      if (typeof d === 'object' && typeof d.toDate === 'function') return d.toDate()
      if (typeof d === 'object' && 'seconds' in d && typeof d.seconds === 'number') {
        return new Date(d.seconds * 1000)
      }
      return new Date(d)
    }

    // Procesar cada orden y filtrar por fecha de referencia (scheduledDate para órdenes programadas)
    ordersSnapshot.forEach(orderDoc => {
      const order = orderDoc.data() as any
      // determinar fecha de referencia
      let orderRefDate = toDateSafe(order.createdAt)
      try {
        if (order?.timing?.type === 'scheduled' && order?.timing?.scheduledDate) {
          orderRefDate = toDateSafe(order.timing.scheduledDate)
        }
      } catch (e) {
        // fallback ya fue asignado a createdAt
      }

      if (!(orderRefDate >= startDate && orderRefDate <= endDate)) {
        return // omitir ordenes fuera del rango de fechas
      }

      totalOrders++
      totalRevenue += order.total || 0

      // Calcular costo de envío para esta orden
      if (order.delivery?.type === 'delivery') {
        totalShippingCost += order.delivery?.deliveryCost || 0
      }

      // Procesar cada item de la orden
      order.items?.forEach((item: any) => {
        const product = productsMap.get(item.productId)
        if (!product) return

        const quantity = item.quantity || 1
        const variantName = item.variant || item.name
        const productKey = `${product.name}${variantName ? ` - ${variantName}` : ''}`

        // Acumular ventas por producto
        if (!productSalesMap.has(productKey)) {
          productSalesMap.set(productKey, {
            productName: product.name,
            variantName: variantName !== product.name ? variantName : undefined,
            quantitySold: 0,
            revenue: 0,
            cost: 0,
            profit: 0
          })
        }

        const productSale = productSalesMap.get(productKey)
        productSale.quantitySold += quantity
        productSale.revenue += (item.price || 0) * quantity

        // Determinar qué ingredientes usar (variante o producto base)
        let ingredientsToUse: any[] = []

        if ((item.variant || variantName) && product.variants) {
          // Buscar la variante específica (directa o extrayendo nombre base si incluye opciones)
          const baseName = extractBaseVariantName(item.variant || variantName)
          const variant = product.variants.find((v: any) =>
            v.name === item.variant || v.name === variantName || (baseName && v.name === baseName)
          )
          if (variant?.ingredients) {
            ingredientsToUse = variant.ingredients
          }
        }

        // Si no hay ingredientes de variante, usar los del producto base
        if (ingredientsToUse.length === 0 && product.ingredients) {
          ingredientsToUse = product.ingredients
        }

        // Procesar ingredientes
        ingredientsToUse.forEach((ingredient: any) => {
          const ingredientName = ingredient.name
          const quantityUsed = ingredient.quantity * quantity
          const unitCost = ingredient.unitCost || 0
          const totalCost = quantityUsed * unitCost

          // Acumular consumo de ingredientes
          if (!ingredientConsumptionMap.has(ingredientName)) {
            ingredientConsumptionMap.set(ingredientName, {
              ingredientName,
              totalQuantity: 0,
              unitCost,
              totalCost: 0,
              usedInProducts: []
            })
          }

          const consumption = ingredientConsumptionMap.get(ingredientName)!
          consumption.totalQuantity += quantityUsed
          consumption.totalCost += totalCost
          consumption.usedInProducts.push({
            productName: product.name,
            variantName: variantName !== product.name ? variantName : undefined,
            quantitySold: quantity,
            ingredientQuantityUsed: quantityUsed
          })

          // Acumular costo en el producto
          productSale.cost += totalCost
        })

        // Calcular profit del producto
        productSale.profit = productSale.revenue - productSale.cost
      })
    })

    // Convertir maps a arrays y ordenar
    const ingredientConsumption = Array.from(ingredientConsumptionMap.values())
      .sort((a, b) => b.totalCost - a.totalCost)

    const topSellingProducts = Array.from(productSalesMap.values())
      .sort((a, b) => b.quantitySold - a.quantitySold)

    const totalIngredientCost = ingredientConsumption.reduce(
      (sum, ing) => sum + ing.totalCost, 0
    )

    const profitAmount = totalRevenue - totalIngredientCost
    const profitMargin = totalRevenue > 0 ? (profitAmount / totalRevenue) * 100 : 0

    return {
      startDate,
      endDate,
      totalRevenue,
      totalIngredientCost,
      totalShippingCost,
      totalOrders,
      profitMargin,
      profitAmount,
      ingredientConsumption,
      topSellingProducts
    }
  } catch (error) {
    console.error('Error calculating cost report:', error)
    throw error
  }
}

// ==================== RATING FUNCTIONS ====================

// Types for ratings
export interface ProductRating {
  productId: string;
  productName?: string;
  productImage?: string;
  rating: number;
  comment?: string;
  image?: string;
}

export interface BusinessRating {
  id?: string;
  businessId: string;
  orderId?: string;
  rating: number;
  comment?: string;
  image?: string;
  clientName?: string;
  clientPhone?: string;
  clientEmail?: string;
  clientPhotoURL?: string;
  productRatings?: ProductRating[];
  storeRated?: boolean;
  likes?: string[]; // Array de IDs de clientes que dieron corazón
  replies?: {
    id: string;
    userName: string;
    userPhone: string; // ID del cliente que respondió
    userPhoto?: string;
    comment: string;
    createdAt: any;
    isBusinessReply?: boolean; // Indica si es respuesta del dueño de la tienda
    businessReplyName?: string; // Nombre del restaurante (para mostrar en replies de tienda)
    businessOwnerId?: string; // ownerId para validar permisos de eliminación
  }[];
  userAgent?: string;
  ipAddress?: string;
  createdAt: any;
  updatedAt: any;
}

export interface ClientNotification {
  id?: string;
  userId: string;
  type: 'referral_credit' | 'rating_like' | 'rating_comment' | 'order_tracking';
  title: string;
  message: string;
  read: boolean;
  businessId?: string;
  businessName?: string;
  ratingId?: string;
  orderId?: string;
  referralCode?: string;
  amount?: number;
  productName?: string | null;
  productImage?: string | null;
  productId?: string | null;
  referralLink?: string | null;
  businessUsername?: string | null;
  productSlug?: string | null;
  actorName?: string;
  createdAt: any;
}

async function getClientDisplayNameByPhone(phone?: string): Promise<string> {
  if (!phone) return 'Cliente';

  try {
    const normalizedPhone = normalizeEcuadorianPhone(phone);
    const clientQuery = query(
      collection(db, 'clients'),
      where('celular', '==', normalizedPhone),
      limit(1)
    );
    const clientSnapshot = await getDocs(clientQuery);

    if (!clientSnapshot.empty) {
      return clientSnapshot.docs[0].data().nombres || 'Cliente';
    }
  } catch (error) {
    console.warn('[getClientDisplayNameByPhone] Could not resolve client name:', error);
  }

  return 'Cliente';
}

async function getBusinessNameForNotification(businessId: string): Promise<string> {
  try {
    const businessDoc = await getDoc(doc(db, 'businesses', businessId));
    if (businessDoc.exists()) {
      return businessDoc.data().name || 'Fuddi';
    }
  } catch (error) {
    console.warn('[getBusinessNameForNotification] Could not resolve business name:', error);
  }

  return 'Fuddi';
}

export async function createClientNotification(
  notification: Omit<ClientNotification, 'id' | 'read' | 'createdAt'>
): Promise<void> {
  try {
    if (!notification.userId) return;

    await addDoc(collection(db, 'clientNotifications'), {
      ...notification,
      read: false,
      createdAt: serverTimestamp()
    });
  } catch (error) {
    console.error('[createClientNotification] Error saving client notification:', error);
  }
}

const ORDER_STATUS_LABELS: Record<string, { emoji: string; label: string; message: string }> = {
  pending: { emoji: '🕐', label: 'Pedido recibido', message: 'Tu pedido ha sido recibido y está pendiente de confirmación.' },
  confirmed: { emoji: '✅', label: 'Pedido confirmado', message: '¡Tu pedido ha sido confirmado! Pronto empezarán a prepararlo.' },
  preparing: { emoji: '🔥', label: 'Preparando tu pedido', message: 'Tu pedido se está preparando. ¡Ya casi!' },
  ready: { emoji: '📦', label: 'Pedido listo', message: 'Tu pedido está listo para ser recogido o entregado.' },
  on_way: { emoji: '🛵', label: 'En camino', message: '¡Tu pedido va en camino! Pronto estará contigo.' },
  delivered: { emoji: '🎉', label: 'Entregado', message: '¡Tu pedido ha sido entregado! Esperamos que lo disfrutes.' },
  cancelled: { emoji: '❌', label: 'Cancelado', message: 'Tu pedido fue cancelado.' },
}

export async function upsertOrderTrackingNotification(
  orderId: string,
  status: string,
  customerPhone?: string,
  businessId?: string
): Promise<void> {
  try {
    if (!orderId || !customerPhone) return;

    const statusInfo = ORDER_STATUS_LABELS[status]
    if (!statusInfo) return;

    // Buscar el userId del cliente por teléfono
    const normalizedPhone = normalizeEcuadorianPhone(customerPhone)
    const clientQuery = query(
      collection(db, 'clients'),
      where('celular', '==', normalizedPhone),
      limit(1)
    )
    const clientSnap = await getDocs(clientQuery)
    const userId = clientSnap.empty ? normalizedPhone : clientSnap.docs[0].id

    let businessName = ''
    if (businessId) {
      businessName = await getBusinessNameForNotification(businessId)
    }

    const title = `${statusInfo.emoji} ${statusInfo.label}`
    const message = businessName
      ? `${businessName}: ${statusInfo.message}`
      : statusInfo.message

    // ID determinístico por orden: garantiza una sola notificación que se actualiza en cada cambio de estado
    const deterministicId = `order_tracking_${orderId}`
    const notifRef = doc(db, 'clientNotifications', deterministicId)

    await setDoc(
      notifRef,
      {
        userId,
        type: 'order_tracking' as const,
        title,
        message,
        status,
        orderId,
        businessId: businessId || '',
        businessName,
        read: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      },
      { merge: true }
    )

    // Limpiar en segundo plano posibles duplicados antiguos creados con addDoc para esta misma orden
    try {
      const legacyQuery = query(
        collection(db, 'clientNotifications'),
        where('orderId', '==', orderId)
      )
      const legacySnap = await getDocs(legacyQuery)
      const deletes: Promise<void>[] = []
      legacySnap.docs.forEach((d) => {
        if (d.id !== deterministicId && d.data()?.type === 'order_tracking') {
          deletes.push(deleteDoc(doc(db, 'clientNotifications', d.id)))
        }
      })
      if (deletes.length > 0) {
        await Promise.all(deletes)
      }
    } catch {
      // No bloquear si falla la limpieza de duplicados antiguos
    }
  } catch (error) {
    console.error('[upsertOrderTrackingNotification] Error:', error)
  }
}

export async function getClientNotifications(userIds: string[], limitCount: number = 30): Promise<ClientNotification[]> {
  try {
    const ids = Array.from(new Set(userIds.filter(Boolean))).slice(0, 10);
    if (ids.length === 0) return [];

    const notificationsQuery = query(
      collection(db, 'clientNotifications'),
      where('userId', 'in', ids)
    );
    const snapshot = await getDocs(notificationsQuery);

    const getTimeMs = (n: any) => {
      const ts = n.updatedAt || n.createdAt;
      if (!ts) return 0;
      if (typeof ts?.toDate === 'function') return ts.toDate().getTime();
      if (typeof ts?.seconds === 'number') return ts.seconds * 1000;
      const d = new Date(ts);
      return isNaN(d.getTime()) ? 0 : d.getTime();
    };

    const sorted = snapshot.docs
      .map(doc => ({ id: doc.id, ...doc.data() } as ClientNotification))
      .sort((a, b) => getTimeMs(b) - getTimeMs(a));

    // Deduplicar notificaciones históricas de tracking por orderId (mantener la más reciente)
    const seenTrackingOrders = new Set<string>();
    const deduplicated = sorted.filter((n) => {
      if (n.type === 'order_tracking' && n.orderId) {
        if (seenTrackingOrders.has(n.orderId)) return false;
        seenTrackingOrders.add(n.orderId);
      }
      return true;
    });

    return deduplicated.slice(0, limitCount);
  } catch (error) {
    console.error('[getClientNotifications] Error getting client notifications:', error);
    return [];
  }
}

export async function markClientNotificationAsRead(notificationId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'clientNotifications', notificationId), {
      read: true,
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    console.error('[markClientNotificationAsRead] Error marking notification as read:', error);
  }
}

/**
 * Save or update a general rating for a business (not tied to a specific order)
 * USES PHONE AS ID TO PREVENT DUPLICATES
 */
export async function saveStoreRating(
  businessId: string,
  rating: number,
  comment: string = '',
  clientInfo: { name?: string; phone?: string; email?: string; photoURL?: string; image?: string } = {}
): Promise<string> {
  try {
    // Obtener datos del negocio para desnormalizar
    const business = await getBusiness(businessId);
    const denormalizedBiz = {
      businessName: business?.name || 'Tienda',
      businessUsername: business?.username || businessId,
      businessLogo: business?.image || '',
    };

    // If no phone, fallback to auto ID (shouldn't happen with current UI)
    if (!clientInfo.phone) {
      const ratingsRef = collection(db, 'businesses', businessId, 'ratings');
      const ratingData: any = {
        businessId,
        ...denormalizedBiz,
        rating,
        comment,
        image: clientInfo.image || '',
        clientName: clientInfo.name || 'Cliente',
        clientPhone: '',
        clientEmail: clientInfo.email || '',
        clientPhotoURL: clientInfo.photoURL || '',
        userAgent: typeof window !== 'undefined' ? navigator.userAgent : '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      const docRef = await addDoc(ratingsRef, ratingData);
      await updateBusinessRatingStats(businessId);
      return docRef.id;
    }

    // Use sanitized phone as ID for idempotency
    const ratingId = clientInfo.phone.replace(/\D/g, '');
    const ratingRef = doc(db, 'businesses', businessId, 'ratings', ratingId);
    
    const docSnap = await getDoc(ratingRef);
    
    const ratingData: any = {
      businessId,
      ...denormalizedBiz,
      rating,
      comment,
      image: clientInfo.image || '',
      clientName: clientInfo.name || 'Cliente',
      clientPhone: clientInfo.phone,
      clientEmail: clientInfo.email || '',
      clientPhotoURL: clientInfo.photoURL || '',
      userAgent: typeof window !== 'undefined' ? navigator.userAgent : '',
      updatedAt: serverTimestamp(),
    };

    if (!docSnap.exists()) {
      ratingData.createdAt = serverTimestamp();
      await setDoc(ratingRef, ratingData);
    } else {
      await updateDoc(ratingRef, ratingData);
    }

    await updateBusinessRatingStats(businessId);
    return ratingId;
  } catch (error) {
    console.error('Error saving store rating:', error);
    throw error;
  }
}

/**
 * Get the latest rating from a specific user for a business
 */
/**
 * Dar o quitar corazón a una calificación de tienda
 */
export async function toggleLikeStoreRating(
  businessId: string,
  ratingId: string,
  clientPhone: string
): Promise<void> {
  try {
    const ratingRef = doc(db, 'businesses', businessId, 'ratings', ratingId);
    const docSnap = await getDoc(ratingRef);
    
    if (!docSnap.exists()) return;
    
    const data = docSnap.data() as BusinessRating;
    const currentLikes = data.likes || [];
    
    let newLikes;
    const isNewLike = !currentLikes.includes(clientPhone);
    if (currentLikes.includes(clientPhone)) {
      newLikes = currentLikes.filter(id => id !== clientPhone);
    } else {
      newLikes = [...currentLikes, clientPhone];
    }
    
    await updateDoc(ratingRef, {
      likes: newLikes,
      updatedAt: serverTimestamp()
    });

    if (isNewLike && data.clientPhone && data.clientPhone !== clientPhone) {
      const isStoreLike = clientPhone.startsWith('business_') || clientPhone.startsWith('store_');
      const businessName = await getBusinessNameForNotification(businessId);
      const actorName = isStoreLike ? businessName : await getClientDisplayNameByPhone(clientPhone);

      await createClientNotification({
        userId: data.clientPhone,
        type: 'rating_like',
        title: isStoreLike ? `A ${businessName} le gustó tu reseña` : 'A alguien le gustó tu reseña',
        message: `${actorName} reaccionó a tu reseña de ${businessName}.`,
        businessId,
        businessName,
        ratingId,
        actorName
      });
    }
  } catch (error) {
    console.error('Error toggling like:', error);
    throw error;
  }
}

export async function addStoreRatingReply(
  businessId: string,
  ratingId: string,
  reply: {
    userName: string;
    userPhone: string;
    userPhoto?: string;
    comment: string;
    isBusinessReply?: boolean;
    businessReplyName?: string;
    businessOwnerId?: string;
  }
): Promise<void> {
  try {
    const ratingRef = doc(db, 'businesses', businessId, 'ratings', ratingId);
    const ratingSnap = await getDoc(ratingRef);
    const ratingData = ratingSnap.exists() ? ratingSnap.data() as BusinessRating : null;
    const newReply = {
      ...reply,
      id: Math.random().toString(36).substring(7),
      createdAt: new Date()
    };
    
    await updateDoc(ratingRef, {
      replies: arrayUnion(newReply),
      updatedAt: serverTimestamp()
    });

    const authorPhoneNorm = ratingData?.clientPhone ? normalizeEcuadorianPhone(ratingData.clientPhone) : '';
    const actorPhoneNorm = reply.userPhone ? normalizeEcuadorianPhone(reply.userPhone) : '';
    const isSelfReply = Boolean(
      !reply.isBusinessReply &&
      authorPhoneNorm &&
      actorPhoneNorm &&
      authorPhoneNorm === actorPhoneNorm
    );

    if (authorPhoneNorm && !isSelfReply) {
      const businessName = await getBusinessNameForNotification(businessId);
      const actorName = reply.isBusinessReply
        ? reply.businessReplyName || businessName
        : reply.userName || (await getClientDisplayNameByPhone(reply.userPhone));
      const trimmedComment = (reply.comment || '').trim();
      const snippet = trimmedComment.length > 90 ? `${trimmedComment.slice(0, 90)}...` : trimmedComment;

      await createClientNotification({
        userId: authorPhoneNorm,
        type: 'rating_comment',
        title: 'Nuevo comentario en tu opinión',
        message: snippet
          ? `${actorName} comentó tu opinión en ${businessName}: "${snippet}"`
          : `${actorName} comentó tu opinión en ${businessName}.`,
        businessId,
        businessName,
        ratingId,
        orderId: (ratingData as any)?.orderId || undefined,
        actorName
      });
    }
  } catch (error) {
    console.error('Error adding reply:', error);
    throw error;
  }
}

export async function deleteStoreRatingReply(
  businessId: string,
  ratingId: string,
  replyId: string,
  clientPhone: string,
  businessOwnerId?: string
): Promise<void> {
  try {
    const ratingRef = doc(db, 'businesses', businessId, 'ratings', ratingId);
    const docSnap = await getDoc(ratingRef);
    if (!docSnap.exists()) return;
    
    const data = docSnap.data() as BusinessRating;
    const currentReplies = data.replies || [];
    
    // Permitir borrar si es:
    // 1. Cliente que respondió (userPhone coincide)
    // 2. Dueño de tienda que respondió como negocio (businessOwnerId coincide)
    const newReplies = currentReplies.filter(r => {
      if (r.id === replyId) {
        // Si es respuesta de tienda, verificar businessOwnerId
        if (r.isBusinessReply && r.businessOwnerId) {
          return r.businessOwnerId !== businessOwnerId; // Eliminar si coincide
        }
        // Si es respuesta de cliente, verificar phone
        return r.userPhone !== clientPhone; // Eliminar si coincide
      }
      return true;
    });
    
    await updateDoc(ratingRef, {
      replies: newReplies,
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    console.error('Error deleting reply:', error);
    throw error;
  }
}

export async function getUserStoreRating(businessId: string, clientPhone: string): Promise<BusinessRating | null> {
  try {
    const ratingId = clientPhone.replace(/\D/g, '');
    const ratingRef = doc(db, 'businesses', businessId, 'ratings', ratingId);
    const docSnap = await getDoc(ratingRef);
    
    if (docSnap.exists()) {
      return { id: docSnap.id, ...docSnap.data() } as BusinessRating;
    }

    // Fallback for old auto-generated IDs
    const ratingsRef = collection(db, 'businesses', businessId, 'ratings');
    const q = query(
      ratingsRef,
      where('clientPhone', '==', clientPhone),
      orderBy('updatedAt', 'desc'),
      limit(1)
    );
    const snapshot = await getDocs(q);
    if (!snapshot.empty) {
      const doc = snapshot.docs[0];
      return { id: doc.id, ...doc.data() } as BusinessRating;
    }
    return null;
  } catch (error) {
    console.error('Error getting user store rating:', error);
    return null;
  }
}

/**
 * Save a rating for a business tied to an order
 */
export async function saveBusinessRating(
  businessId: string,
  orderId: string,
  rating: number,
  comment: string = '',
  clientInfo: { name?: string; phone?: string; email?: string } = {},
  productRatings?: ProductRating[]
): Promise<string> {
  try {
    // Obtener datos del negocio para desnormalizar
    const business = await getBusiness(businessId);

    const ratingsRef = collection(db, 'businesses', businessId, 'ratings');
    const ratingData: Omit<BusinessRating, 'id'> & { businessName?: string; businessUsername?: string; businessLogo?: string } = {
      businessId,
      businessName: business?.name || 'Tienda',
      businessUsername: business?.username || businessId,
      businessLogo: business?.image || '',
      orderId,
      rating,
      comment,
      clientName: clientInfo.name || 'Cliente',
      clientPhone: clientInfo.phone || '',
      clientEmail: clientInfo.email || '',
      userAgent: typeof window !== 'undefined' ? navigator.userAgent : '',
      ipAddress: '', // Will be set by Firestore rules
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    if (productRatings) {
      ratingData.productRatings = productRatings;
    }

    const docRef = await addDoc(ratingsRef, ratingData);

    // Guardar snapshot de la calificación directamente en la orden para evitar consultas secundarias
    if (orderId) {
      try {
        const orderRef = doc(db, 'orders', orderId);
        await updateDoc(orderRef, {
          rating: {
            rating,
            comment: comment || '',
            createdAt: serverTimestamp()
          }
        });
      } catch (orderUpdateErr) {
        console.error('Error updating order with rating snapshot:', orderUpdateErr);
      }
    }

    // Update business rating stats
    await updateBusinessRatingStats(businessId);

    return docRef.id;
  } catch (error) {
    console.error('Error saving rating:', error);
    throw error;
  }
}

/**
 * Get the rating of a specific order
 */
export async function getOrderRating(
  businessId: string,
  orderId: string
): Promise<BusinessRating | null> {
  try {
    const ratingsRef = collection(db, 'businesses', businessId, 'ratings');
    const q = query(ratingsRef, where('orderId', '==', orderId), limit(1));
    const snapshot = await getDocs(q);
    if (!snapshot.empty) {
      const ratingDoc = snapshot.docs[0];
      return { id: ratingDoc.id, ...ratingDoc.data() } as BusinessRating;
    }
    return null;
  } catch (error) {
    console.error('Error getting order rating:', error);
    return null;
  }
}

/**
 * Delete a rating for a business
 */
export async function deleteStoreRating(
  businessId: string,
  ratingId: string
): Promise<void> {
  try {
    const ratingRef = doc(db, 'businesses', businessId, 'ratings', ratingId);
    await deleteDoc(ratingRef);
    
    // Update business rating stats
    await updateBusinessRatingStats(businessId);
  } catch (error) {
    console.error('Error deleting store rating:', error);
    throw error;
  }
}

/**
 * Create a community review/post directly from Fuddies social feed
 */
export async function createCommunityPost(params: {
  businessId: string;
  rating?: number | null;
  comment?: string;
  image?: string;
  clientName: string;
  clientPhone: string;
  clientEmail?: string;
  clientPhotoURL?: string;
  product?: {
    id: string;
    name: string;
    image?: string;
    price?: number;
    slug?: string;
  };
}): Promise<GlobalProductReviewItem> {
  try {
    const ratingsRef = collection(db, 'businesses', params.businessId, 'ratings');
    
    const effectiveRating = typeof params.rating === 'number' && params.rating > 0 ? params.rating : 0;
    let productRatings: ProductRating[] | undefined = undefined;
    if (params.product) {
      productRatings = [
        {
          productId: params.product.id,
          productName: params.product.name,
          productImage: params.product.image || '',
          rating: effectiveRating,
          comment: params.comment || '',
          image: params.image || '',
        }
      ];
    }

    // Obtener datos del negocio ANTES de crear el doc para desnormalizar
    const business = await getBusiness(params.businessId);

    const ratingData: any = {
      businessId: params.businessId,
      businessName: business?.name || 'Tienda',
      businessUsername: business?.username || params.businessId,
      businessLogo: business?.image || '',
      rating: effectiveRating,
      comment: params.comment || '',
      image: params.image || '',
      clientName: params.clientName || 'Cliente',
      clientPhone: params.clientPhone || '',
      clientEmail: params.clientEmail || '',
      clientPhotoURL: params.clientPhotoURL || '',
      likes: [],
      replies: [],
      userAgent: typeof window !== 'undefined' ? navigator.userAgent : '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    if (productRatings) {
      ratingData.productRatings = productRatings;
    }

    const docRef = await addDoc(ratingsRef, ratingData);
    clearGlobalReviewsCache();

    // Update business rating stats only if a valid rating was given
    if (effectiveRating > 0) {
      updateBusinessRatingStats(params.businessId).catch((err) => {
        console.error('Error updating business rating stats:', err);
      });
    }

    const newReview: GlobalProductReviewItem = {
      id: params.product ? `${params.businessId}_${docRef.id}_${params.product.id}` : `${params.businessId}_${docRef.id}`,
      ratingDocId: docRef.id,
      businessId: params.businessId,
      businessName: business?.name || 'Tienda',
      businessUsername: business?.username || params.businessId,
      businessLogo: business?.image || '',
      businessIsVerified: (business as any)?.isVerified,
      productId: params.product?.id,
      productName: params.product?.name,
      productImage: params.product?.image || (params.product ? params.image : ''),
      productPrice: params.product?.price,
      productSlug: params.product?.slug || params.product?.id,
      clientName: params.clientName,
      clientPhone: params.clientPhone,
      clientPhotoURL: params.clientPhotoURL,
      rating: effectiveRating || undefined,
      comment: params.comment || '',
      image: params.image || '',
      createdAt: new Date(),
      replies: [],
      likes: [],
      product: params.product as any,
      business: business || undefined,
    };

    return newReview;
  } catch (error) {
    console.error('Error creating community post:', error);
    throw error;
  }
}

export async function updateStoreRatingById(
  businessId: string,
  ratingId: string,
  rating: number,
  comment: string = ''
): Promise<void> {
  try {
    const ratingRef = doc(db, 'businesses', businessId, 'ratings', ratingId);
    await updateDoc(ratingRef, {
      rating,
      comment,
      updatedAt: serverTimestamp()
    });

    await updateBusinessRatingStats(businessId);
  } catch (error) {
    console.error('Error updating store rating:', error);
    throw error;
  }
}

/**
 * Update a community post in Fuddiverso
 */
export async function updateCommunityPost(params: {
  businessId: string;
  ratingDocId: string;
  rating: number;
  comment?: string;
  image?: string;
}): Promise<void> {
  try {
    const ratingRef = doc(db, 'businesses', params.businessId, 'ratings', params.ratingDocId);
    const updateData: any = {
      rating: params.rating,
      comment: params.comment || '',
      updatedAt: serverTimestamp()
    };
    if (params.image !== undefined) {
      updateData.image = params.image;
    }
    await updateDoc(ratingRef, updateData);
    clearGlobalReviewsCache();
    await updateBusinessRatingStats(params.businessId).catch((err) => {
      console.error('Error updating business rating stats:', err);
    });
  } catch (error) {
    console.error('Error updating community post:', error);
    throw error;
  }
}

/**
 * Delete a community post from Fuddiverso
 */
export async function deleteCommunityPost(
  businessId: string,
  ratingDocId: string
): Promise<void> {
  try {
    const ratingRef = doc(db, 'businesses', businessId, 'ratings', ratingDocId);
    await deleteDoc(ratingRef);
    clearGlobalReviewsCache();
    await updateBusinessRatingStats(businessId).catch((err) => {
      console.error('Error updating business rating stats:', err);
    });
  } catch (error) {
    console.error('Error deleting community post:', error);
    throw error;
  }
}

/**
 * Update business rating statistics
 */
export async function updateBusinessRatingStats(businessId: string): Promise<void> {
  try {
    const ratingsRef = collection(db, 'businesses', businessId, 'ratings');
    const q = query(ratingsRef);
    const snapshot = await getDocs(q);

    let totalRating = 0;
    let ratingCount = 0;

    snapshot.forEach((doc) => {
      const data = doc.data() as any;
      // Ignorar calificaciones exclusivas de productos
      if (data.isProductOnlyRating) return;
      if (
        data.productRatings &&
        Array.isArray(data.productRatings) &&
        data.productRatings.length > 0 &&
        !data.storeRated &&
        !data.isStoreRating &&
        (!data.comment || data.comment.trim() === '')
      ) {
        return;
      }

      if (data.rating) {
        totalRating += data.rating;
        ratingCount++;
      }
    });

    const averageRating = ratingCount > 0 ? totalRating / ratingCount : 0;

    // Update business document with new rating stats
    const businessRef = doc(db, 'businesses', businessId);
    await updateDoc(businessRef, {
      ratingAverage: averageRating,
      ratingCount,
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    console.error('Error updating business rating stats:', error);
    throw error;
  }
}

export interface ProductRatingItem {
  id: string;
  ratingDocId?: string;
  orderId: string;
  clientName?: string;
  clientPhone?: string;
  clientPhotoURL?: string;
  rating: number;
  comment?: string;
  image?: string;
  createdAt: any;
  replies?: any[];
  likes?: string[];
}

export interface GlobalProductReviewItem {
  id: string;
  ratingDocId: string;
  businessId: string;
  businessName?: string;
  businessUsername?: string;
  businessLogo?: string;
  businessIsVerified?: boolean;
  orderId?: string;
  productId?: string;
  productName?: string;
  productImage?: string;
  productPrice?: number;
  productSlug?: string;
  clientName: string;
  clientPhone: string;
  clientPhotoURL?: string;
  rating?: number;
  comment?: string;
  image?: string;
  createdAt: any;
  replies?: any[];
  likes?: string[];
  product?: Product;
  business?: Business;
}

export interface PaginatedGlobalReviews {
  reviews: GlobalProductReviewItem[];
  lastVisible: any;
  hasMore: boolean;
}

let cachedFallbackReviews: GlobalProductReviewItem[] | null = null;
let cachedFallbackTimestamp = 0;
let sharedCommunityReviews: GlobalProductReviewItem[] = [];

export function setCachedCommunityReviews(items: GlobalProductReviewItem[]) {
  if (items && items.length > 0) {
    sharedCommunityReviews = items;
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.setItem('fuddiverso_cached_feed', JSON.stringify(items.slice(0, 15)));
      } catch {}
    }
  }
}

export function getCachedCommunityReviews(): GlobalProductReviewItem[] {
  if (sharedCommunityReviews.length > 0) return sharedCommunityReviews;
  if (typeof window !== 'undefined') {
    try {
      const stored = sessionStorage.getItem('fuddiverso_cached_feed');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) {
          sharedCommunityReviews = parsed;
          return parsed;
        }
      }
    } catch {}
  }
  return [];
}

export function clearGlobalReviewsCache() {
  cachedFallbackReviews = null;
  cachedFallbackTimestamp = 0;
}

function parseReviewDoc(id: string, data: any, businessId: string): GlobalProductReviewItem[] {
  const items: GlobalProductReviewItem[] = [];
  const bizName = data.businessName || 'Tienda';
  const bizUsername = data.businessUsername || businessId;
  const bizLogo = data.businessLogo || '';
  const clientName = data.clientName || 'Cliente';
  const clientPhone = data.clientPhone || '';
  const clientPhotoURL = data.clientPhotoURL || (data as any).clientPhotoUrl || (data as any).photoURL || (data as any).foto || (data as any).photo || '';
  const replies = data.replies || [];
  const likes = (data as any).likes || [];
  const createdAt = data.createdAt;

  if (data.productRatings && Array.isArray(data.productRatings) && data.productRatings.length > 0) {
    data.productRatings.forEach((pr: any, index: number) => {
      if (pr && (pr.rating > 0 || (pr.comment && pr.comment.trim()) || pr.image)) {
        items.push({
          id: `${businessId}_${id}_${pr.productId || index}`,
          ratingDocId: id,
          businessId,
          businessName: bizName,
          businessUsername: bizUsername,
          businessLogo: bizLogo,
          orderId: data.orderId || '',
          productId: pr.productId,
          productName: pr.productName || '',
          productImage: pr.productImage || pr.image || '',
          productSlug: pr.productId,
          clientName,
          clientPhone,
          clientPhotoURL,
          rating: pr.rating || data.rating || 5,
          comment: pr.comment || '',
          image: pr.image || (index === 0 ? data.image : '') || '',
          createdAt,
          replies,
          likes,
        });
      }
    });
  } else if (data.rating > 0 || (data.comment && data.comment.trim()) || data.image) {
    items.push({
      id: `${businessId}_${id}`,
      ratingDocId: id,
      businessId,
      businessName: bizName,
      businessUsername: bizUsername,
      businessLogo: bizLogo,
      orderId: data.orderId || '',
      clientName,
      clientPhone,
      clientPhotoURL,
      rating: data.rating || 5,
      comment: data.comment || '',
      image: data.image || '',
      createdAt,
      replies,
      likes,
    });
  }
  return items;
}

export async function getGlobalProductReviews(limitCount: number = 60): Promise<GlobalProductReviewItem[]> {
  try {
    let reviewDocs: { id: string; data: any; businessId: string }[] = [];

    try {
      const q = query(collectionGroup(db, 'ratings'), orderBy('createdAt', 'desc'), limit(limitCount * 2));
      const snapshot = await getDocs(q);
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        const businessId = data.businessId || docSnap.ref.parent.parent?.id || '';
        reviewDocs.push({ id: docSnap.id, data, businessId });
      });
    } catch (cgError) {
      // Fallback tienda por tienda si collectionGroup falla
      const businesses = await getAllBusinesses();
      const promises = businesses.slice(0, 20).map(async (b) => {
        try {
          const ratingsRef = collection(db, 'businesses', b.id, 'ratings');
          const snap = await getDocs(query(ratingsRef, orderBy('createdAt', 'desc'), limit(20)));
          return snap.docs.map((d) => ({ id: d.id, data: d.data(), businessId: b.id }));
        } catch (e) {
          return [];
        }
      });
      const results = await Promise.all(promises);
      results.forEach((arr) => {
        reviewDocs.push(...arr);
      });
    }

    const globalReviews: GlobalProductReviewItem[] = [];
    reviewDocs.forEach(({ id, data, businessId }) => {
      globalReviews.push(...parseReviewDoc(id, data, businessId));
    });

    globalReviews.sort((a, b) => {
      const timeA = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : (a.createdAt ? new Date(a.createdAt).getTime() : 0);
      const timeB = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : (b.createdAt ? new Date(b.createdAt).getTime() : 0);
      return timeB - timeA;
    });

    // Deduplicar para garantizar keys únicas
    const uniqueReviews: GlobalProductReviewItem[] = [];
    const seenIds = new Set<string>();
    for (const rev of globalReviews) {
      if (!seenIds.has(rev.id)) {
        seenIds.add(rev.id);
        uniqueReviews.push(rev);
      }
    }

    const finalReviews = uniqueReviews.slice(0, limitCount);
    setCachedCommunityReviews(finalReviews);
    return finalReviews;
  } catch (error) {
    console.error('Error fetching global product reviews:', error);
    return [];
  }
}

/**
 * Obtener publicaciones y calificaciones globales de forma paginada (cursor-based / infinite scroll)
 */
export async function getGlobalProductReviewsPaginated(
  pageSize: number = 10,
  lastCursor?: any
): Promise<PaginatedGlobalReviews> {
  try {
    // 1. Intentar primero con collectionGroup y cursor nativo de Firestore
    try {
      let q = query(
        collectionGroup(db, 'ratings'),
        orderBy('createdAt', 'desc'),
        limit(pageSize)
      );

      if (lastCursor && lastCursor.mode === 'cg' && lastCursor.docSnap) {
        q = query(
          collectionGroup(db, 'ratings'),
          orderBy('createdAt', 'desc'),
          startAfter(lastCursor.docSnap),
          limit(pageSize)
        );
      }

      const snapshot = await getDocs(q);
      const items: GlobalProductReviewItem[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        const businessId = data.businessId || docSnap.ref.parent.parent?.id || '';
        const parsed = parseReviewDoc(docSnap.id, data, businessId);
        const valid = parsed.filter(item => Boolean((item.comment && item.comment.trim().length > 0) || item.image));
        items.push(...valid);
      });

      const lastDocSnap = snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null;
      const hasMore = snapshot.docs.length === pageSize;

      if (!lastCursor && items.length > 0) {
        setCachedCommunityReviews(items);
      }

      return {
        reviews: items,
        lastVisible: lastDocSnap ? { mode: 'cg', docSnap: lastDocSnap } : null,
        hasMore,
      };
    } catch (cgError) {
      // 2. Fallback: Si collectionGroup no está disponible por reglas o índices, usar caché en memoria
      const now = Date.now();
      if (!cachedFallbackReviews || (now - cachedFallbackTimestamp > 60000)) {
        const businesses = await getAllBusinesses();
        const promises = businesses.slice(0, 30).map(async (b) => {
          try {
            const ratingsRef = collection(db, 'businesses', b.id, 'ratings');
            const snap = await getDocs(query(ratingsRef, orderBy('createdAt', 'desc'), limit(30)));
            return snap.docs.map((d) => ({ id: d.id, data: d.data(), businessId: b.id }));
          } catch (e) {
            return [];
          }
        });
        const results = await Promise.all(promises);
        const allFallbackItems: GlobalProductReviewItem[] = [];
        results.forEach((arr) => {
          arr.forEach((d) => {
            const parsed = parseReviewDoc(d.id, d.data, d.businessId);
            const valid = parsed.filter(item => Boolean((item.comment && item.comment.trim().length > 0) || item.image));
            allFallbackItems.push(...valid);
          });
        });

        allFallbackItems.sort((a, b) => {
          const timeA = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : (a.createdAt ? new Date(a.createdAt).getTime() : 0);
          const timeB = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : (b.createdAt ? new Date(b.createdAt).getTime() : 0);
          return timeB - timeA;
        });

        const seen = new Set<string>();
        const unique: GlobalProductReviewItem[] = [];
        for (const item of allFallbackItems) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            unique.push(item);
          }
        }

        cachedFallbackReviews = unique;
        cachedFallbackTimestamp = now;
      }

      const currentOffset = (lastCursor && lastCursor.mode === 'fallback' && typeof lastCursor.offset === 'number')
        ? lastCursor.offset
        : 0;

      const pageItems = cachedFallbackReviews.slice(currentOffset, currentOffset + pageSize);
      const nextOffset = currentOffset + pageItems.length;
      const hasMore = nextOffset < cachedFallbackReviews.length;

      return {
        reviews: pageItems,
        lastVisible: { mode: 'fallback', offset: nextOffset },
        hasMore,
      };
    }
  } catch (error) {
    console.error('Error fetching paginated global reviews:', error);
    return {
      reviews: [],
      lastVisible: null,
      hasMore: false,
    };
  }
}

export async function getProductRatings(
  businessId: string,
  productId: string,
  limitCount: number = 30
): Promise<{
  ratings: ProductRatingItem[];
  averageRating: number;
  ratingCount: number;
}> {
  try {
    const ratingsRef = collection(db, 'businesses', businessId, 'ratings');
    const snapshot = await getDocs(query(ratingsRef, orderBy('createdAt', 'desc'), limit(100)));

    const productRatingsList: ProductRatingItem[] = [];

    snapshot.forEach((docSnap) => {
      const data = docSnap.data() as BusinessRating;
      if (data.productRatings && Array.isArray(data.productRatings)) {
        const pRating = data.productRatings.find((pr: any) => pr.productId === productId);
        if (pRating && pRating.rating > 0) {
          productRatingsList.push({
            id: `${docSnap.id}_${productId}`,
            ratingDocId: docSnap.id,
            orderId: data.orderId || '',
            clientName: data.clientName || 'Cliente',
            clientPhone: data.clientPhone || '',
            clientPhotoURL: data.clientPhotoURL || (data as any).clientPhotoUrl || (data as any).photoURL || (data as any).foto || (data as any).photo || '',
            rating: pRating.rating,
            comment: pRating.comment || '',
            image: pRating.image || (data as any).image || '',
            createdAt: data.createdAt,
            replies: data.replies || [],
            likes: (data as any).likes || []
          });
        }
      }
    });

    const ratingCount = productRatingsList.length;
    const totalRating = productRatingsList.reduce((sum, item) => sum + item.rating, 0);
    const averageRating = ratingCount > 0 ? totalRating / ratingCount : 0;

    return {
      ratings: productRatingsList.slice(0, limitCount),
      averageRating: Math.round(averageRating * 10) / 10,
      ratingCount
    };
  } catch (error) {
    console.error('Error fetching product ratings:', error);
    return { ratings: [], averageRating: 0, ratingCount: 0 };
  }
}

/**
 * Toggle like for a rating
 */
export async function toggleRatingLike(
  businessId: string,
  ratingId: string,
  userIdentifier: string,
  actorName?: string
): Promise<{ isLiked: boolean; likesCount: number }> {
  try {
    const ratingRef = doc(db, 'businesses', businessId, 'ratings', ratingId);
    const docSnap = await getDoc(ratingRef);
    if (!docSnap.exists()) return { isLiked: false, likesCount: 0 };

    const data = docSnap.data();
    const likes: string[] = Array.isArray(data.likes) ? data.likes : [];
    const isLiked = likes.includes(userIdentifier);

    if (isLiked) {
      await updateDoc(ratingRef, {
        likes: arrayRemove(userIdentifier),
        updatedAt: serverTimestamp()
      });
      return { isLiked: false, likesCount: Math.max(0, likes.length - 1) };
    } else {
      await updateDoc(ratingRef, {
        likes: arrayUnion(userIdentifier),
        updatedAt: serverTimestamp()
      });

      // Notificar al autor de la opinión si quien reacciona es otra persona
      const rawAuthorPhone = String(data.clientPhone || '').trim();
      const authorPhoneNorm = rawAuthorPhone ? normalizeEcuadorianPhone(rawAuthorPhone) : '';
      const actorPhoneNorm = /^\+?[0-9\s-]{9,15}$/.test(userIdentifier)
        ? normalizeEcuadorianPhone(userIdentifier)
        : '';
      const targetUserId = authorPhoneNorm || String(data.clientId || '').trim();
      const isSelfLike = Boolean(
        (authorPhoneNorm && actorPhoneNorm && authorPhoneNorm === actorPhoneNorm) ||
        (data.clientId && data.clientId === userIdentifier) ||
        (rawAuthorPhone && rawAuthorPhone === userIdentifier)
      );

      if (targetUserId && !isSelfLike) {
        try {
          const businessName = await getBusinessNameForNotification(businessId);
          const resolvedActorName =
            (actorName && actorName.trim()) ||
            (actorPhoneNorm ? await getClientDisplayNameByPhone(actorPhoneNorm) : 'Alguien');

          await createClientNotification({
            userId: targetUserId,
            type: 'rating_like',
            title: 'Nueva reacción en tu opinión',
            message: `${resolvedActorName} reaccionó con Me gusta a tu opinión en ${businessName}.`,
            businessId,
            businessName,
            ratingId,
            orderId: data.orderId || undefined,
            actorName: resolvedActorName
          });
        } catch (notifError) {
          console.warn('[toggleRatingLike] No se pudo crear notificación de reacción:', notifError);
        }
      }

      return { isLiked: true, likesCount: likes.length + 1 };
    }
  } catch (error) {
    console.error('Error toggling rating like:', error);
    throw error;
  }
}

/**
 * Add a direct rating/comment for a specific product
 */
export async function addProductRatingComment(
  businessId: string,
  productId: string,
  rating: number,
  comment: string,
  clientInfo: { name?: string; phone?: string; photoURL?: string } = {},
  imageUrl: string = '',
  productInfo: { name?: string; image?: string } = {}
): Promise<string> {
  try {
    // Obtener datos del negocio para desnormalizar
    const business = await getBusiness(businessId);

    const ratingsRef = collection(db, 'businesses', businessId, 'ratings');
    const docRef = await addDoc(ratingsRef, {
      businessId,
      businessName: business?.name || 'Tienda',
      businessUsername: business?.username || businessId,
      businessLogo: business?.image || '',
      rating,
      comment: '',
      image: imageUrl || '',
      isProductOnlyRating: true,
      clientName: clientInfo.name || 'Cliente',
      clientPhone: clientInfo.phone || '',
      clientPhotoURL: clientInfo.photoURL || '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      productRatings: [
        {
          productId,
          productName: productInfo.name || '',
          productImage: productInfo.image || '',
          rating,
          comment: comment.trim(),
          image: imageUrl || ''
        }
      ]
    });

    return docRef.id;
  } catch (error) {
    console.error('Error adding product rating comment:', error);
    throw error;
  }
}

/**
 * Update a specific product rating/comment
 */
export async function updateProductRatingComment(
  businessId: string,
  ratingId: string,
  productId: string,
  newRating: number,
  newComment: string,
  newImage?: string
): Promise<void> {
  try {
    const ratingRef = doc(db, 'businesses', businessId, 'ratings', ratingId);
    const docSnap = await getDoc(ratingRef);
    if (!docSnap.exists()) return;

    const data = docSnap.data() as BusinessRating;
    let productRatings = data.productRatings || [];

    const pIndex = productRatings.findIndex(p => p.productId === productId);
    if (pIndex >= 0) {
      productRatings[pIndex] = {
        ...productRatings[pIndex],
        rating: newRating,
        comment: newComment.trim(),
        ...(newImage !== undefined ? { image: newImage } : {})
      };
    } else {
      productRatings.push({
        productId,
        rating: newRating,
        comment: newComment.trim(),
        image: newImage || ''
      });
    }

    const updatePayload: any = {
      productRatings,
      rating: newRating,
      updatedAt: serverTimestamp()
    };
    if (newImage !== undefined) {
      updatePayload.image = newImage;
    }

    await updateDoc(ratingRef, updatePayload);
  } catch (error) {
    console.error('Error updating product rating comment:', error);
    throw error;
  }
}

/**
 * Delete a product rating comment document
 */
export async function deleteProductRatingComment(
  businessId: string,
  ratingId: string,
  productId: string
): Promise<void> {
  try {
    const ratingRef = doc(db, 'businesses', businessId, 'ratings', ratingId);
    const docSnap = await getDoc(ratingRef);
    if (!docSnap.exists()) return;

    const data = docSnap.data() as BusinessRating;
    const productRatings = data.productRatings || [];

    if (productRatings.length <= 1) {
      await deleteDoc(ratingRef);
    } else {
      const filtered = productRatings.filter(p => p.productId !== productId);
      await updateDoc(ratingRef, {
        productRatings: filtered,
        updatedAt: serverTimestamp()
      });
    }
  } catch (error) {
    console.error('Error deleting product rating comment:', error);
    throw error;
  }
}

/**
 * Get ratings for a business
 */
export async function getBusinessRatings(
  businessId: string,
  limitCount: number = 100
): Promise<BusinessRating[]> {
  try {
    const ratingsRef = collection(db, 'businesses', businessId, 'ratings');
    const q = query(
      ratingsRef,
      orderBy('createdAt', 'desc'),
      limit(limitCount)
    );

    const snapshot = await getDocs(q);
    const results: BusinessRating[] = [];

    snapshot.forEach(doc => {
      const data = doc.data() as any;
      // Filtrar calificaciones que son exclusivamente para productos
      if (data.isProductOnlyRating) return;
      if (
        data.productRatings &&
        Array.isArray(data.productRatings) &&
        data.productRatings.length > 0 &&
        !data.storeRated &&
        !data.isStoreRating &&
        (!data.comment || data.comment.trim() === '')
      ) {
        return;
      }

      results.push({
        id: doc.id,
        ...data
      } as BusinessRating);
    });

    return results;
  } catch (error) {
    console.error('Error getting business ratings:', error);
    return [];
  }
}

export async function getClientStoreRatings(
  userIds: string[],
  limitCount: number = 30
): Promise<Array<BusinessRating & { businessName?: string; businessImage?: string; businessUsername?: string }>> {
  try {
    const lookupKeys = new Set<string>();
    const ratingDocIds = new Set<string>();

    userIds.filter(Boolean).forEach((rawId) => {
      const raw = String(rawId).trim();
      const normalized = normalizeEcuadorianPhone(raw);
      const digits = raw.replace(/\D/g, '');

      if (raw) lookupKeys.add(raw);
      if (normalized) lookupKeys.add(normalized);
      if (digits) {
        lookupKeys.add(digits);
        ratingDocIds.add(digits);
      }
      if (normalized) {
        const normalizedDigits = normalized.replace(/\D/g, '');
        lookupKeys.add(normalizedDigits);
        ratingDocIds.add(normalizedDigits);

        if (normalized.startsWith('0')) {
          const withoutZero = normalized.slice(1);
          lookupKeys.add(withoutZero);
          lookupKeys.add(`593${withoutZero}`);
          lookupKeys.add(`+593${withoutZero}`);
          ratingDocIds.add(`593${withoutZero}`);
        }
      }
    });

    if (lookupKeys.size === 0 && ratingDocIds.size === 0) return [];

    const businessesSnapshot = await getDocs(collection(db, 'businesses'));
    const ratingsByKey = new Map<string, BusinessRating & { businessName?: string; businessImage?: string; businessUsername?: string }>();

    for (const businessDoc of businessesSnapshot.docs) {
      const businessData = businessDoc.data();
      const businessId = businessDoc.id;
      const ratingRefs = Array.from(ratingDocIds).map((ratingId) =>
        getDoc(doc(db, 'businesses', businessId, 'ratings', ratingId))
      );

      const directRatingSnaps = await Promise.all(ratingRefs);
      directRatingSnaps.forEach((ratingSnap) => {
        if (!ratingSnap.exists()) return;
        const rating = { id: ratingSnap.id, ...ratingSnap.data() } as BusinessRating;
        ratingsByKey.set(`${businessId}:${ratingSnap.id}`, {
          ...rating,
          businessId: rating.businessId || businessId,
          businessName: businessData.name || 'Tienda',
          businessImage: businessData.image || '',
          businessUsername: businessData.username || ''
        });
      });

      const lookupArray = Array.from(lookupKeys);
      for (let index = 0; index < lookupArray.length; index += 10) {
        const chunk = lookupArray.slice(index, index + 10);
        if (chunk.length === 0) continue;

        const ratingsQuery = query(
          collection(db, 'businesses', businessId, 'ratings'),
          where('clientPhone', 'in', chunk)
        );
        const snapshot = await getDocs(ratingsQuery);

        snapshot.docs.forEach((ratingDoc) => {
          const rating = { id: ratingDoc.id, ...ratingDoc.data() } as BusinessRating;
          ratingsByKey.set(`${businessId}:${ratingDoc.id}`, {
            ...rating,
            businessId: rating.businessId || businessId,
            businessName: businessData.name || 'Tienda',
            businessImage: businessData.image || '',
            businessUsername: businessData.username || ''
          });
        });
      }
    }

    const ratings = Array.from(ratingsByKey.values());

    return ratings
      .sort((a, b) => {
        const dateA = a.createdAt?.toDate ? a.createdAt.toDate() : a.createdAt ? new Date(a.createdAt) : new Date(0);
        const dateB = b.createdAt?.toDate ? b.createdAt.toDate() : b.createdAt ? new Date(b.createdAt) : new Date(0);
        return dateB.getTime() - dateA.getTime();
      })
      .slice(0, limitCount);
  } catch (error) {
    console.error('Error getting client store ratings:', error);
    return [];
  }
}

/**
 * Check if an order has already been rated
 */
export async function hasOrderBeenRated(orderId: string): Promise<boolean> {
  try {
    // We need to search across all businesses' ratings
    // This is a limitation of Firestore - in a production app, you might want to 
    // maintain a separate collection for all ratings with an orderId index
    const businessesRef = collection(db, 'businesses');
    const businessesSnapshot = await getDocs(businessesRef);

    for (const businessDoc of businessesSnapshot.docs) {
      const ratingsRef = collection(db, 'businesses', businessDoc.id, 'ratings');
      const q = query(ratingsRef, where('orderId', '==', orderId), limit(1));
      const snapshot = await getCountFromServer(q);

      if (snapshot.data().count > 0) {
        return true;
      }
    }

    return false;
  } catch (error) {
    console.error('Error checking if order has been rated:', error);
    return false;
  }
}

// ==================== QR CODE FUNCTIONS ====================

// Eliminar un código QR
export async function deleteQRCode(qrCodeId: string): Promise<void> {
  try {
    const qrCodeRef = doc(db, 'qrCodes', qrCodeId);
    await deleteDoc(qrCodeRef);
  } catch (error) {
    console.error('Error al eliminar el código QR:', error);
    throw new Error('No se pudo eliminar el código QR');
  }
}

// Actualizar un código QR existente
export async function updateQRCode(qrCodeId: string, updates: Partial<QRCode>): Promise<void> {
  try {
    const qrCodeRef = doc(db, 'qrCodes', qrCodeId);
    await updateDoc(qrCodeRef, {
      ...updates,
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    console.error('Error al actualizar el código QR:', error);
    throw new Error('No se pudo actualizar el código QR');
  }
}

/**
 * Crear un nuevo código QR con un ID corto personalizado
 */
export async function createQRCode(qrCode: Omit<QRCode, 'id' | 'createdAt'>, customId?: string): Promise<string> {
  try {
    const qrCodeData = {
      ...qrCode,
      createdAt: serverTimestamp()
    }

    if (customId) {
      const docRef = doc(db, 'qrCodes', customId)
      await setDoc(docRef, qrCodeData)
      return customId
    } else {
      const docRef = await addDoc(collection(db, 'qrCodes'), qrCodeData)
      return docRef.id
    }
  } catch (error) {
    console.error('Error creating QR code:', error)
    throw error
  }
}

/**
 * Obtener todos los códigos QR de un negocio
 */
export async function getQRCodesByBusiness(businessId: string, includeInactive: boolean = false): Promise<QRCode[]> {
  try {
    const colRef = collection(db, 'qrCodes')
    const constraints = [where('businessId', '==', businessId)]

    if (!includeInactive) {
      constraints.push(where('isActive', '==', true))
    }

    const q = query(colRef, ...constraints)
    const snapshot = await getDocs(q)
    return snapshot.docs.map(doc => {
      const data = doc.data() as any
      return {
        id: doc.id,
        ...data,
        createdAt: data.createdAt?.toDate() || new Date(),
        updatedAt: data.updatedAt?.toDate()
      } as QRCode
    })
  } catch (error) {
    console.error('Error getting QR codes:', error)
    throw error
  }
}

/**
 * Obtener un código QR por ID
 */
export async function getQRCodeById(qrCodeId: string): Promise<QRCode | null> {
  try {
    const docRef = doc(db, 'qrCodes', qrCodeId)
    const docSnap = await getDoc(docRef)

    if (!docSnap.exists()) {
      return null
    }

    return {
      id: docSnap.id,
      ...docSnap.data(),
      createdAt: docSnap.data().createdAt?.toDate() || new Date(),
      updatedAt: docSnap.data().updatedAt?.toDate()
    } as QRCode
  } catch (error) {
    console.error('Error getting QR code:', error)
    throw error
  }
}

/**
 * Obtener o crear el progreso de un usuario
 */
export async function getUserQRProgress(userId: string, businessId: string): Promise<UserQRProgress | null> {
  try {
    const q = query(
      collection(db, 'userQRProgress'),
      where('userId', '==', userId),
      where('businessId', '==', businessId),
      limit(1)
    )
    const snapshot = await getDocs(q)
    if (snapshot.empty) {
      return null
    }

    const doc = snapshot.docs[0]
    const progressData = {
      userId: doc.data().userId,
      scannedCodes: doc.data().scannedCodes || [],
      completed: doc.data().completed || false,
      lastScanned: doc.data().lastScanned?.toDate(),
      rewardClaimed: doc.data().rewardClaimed || false,
      redeemedPrizeCodes: doc.data().redeemedPrizeCodes || [],
      completedRedemptions: doc.data().completedRedemptions || [],
      businessId: doc.data().businessId,
      createdAt: doc.data().createdAt?.toDate() || new Date(),
      updatedAt: doc.data().updatedAt?.toDate()
    } as UserQRProgress

    console.log('✅ [getUserQRProgress] Progreso encontrado:', {
      userId: progressData.userId,
      scannedCodesCount: progressData.scannedCodes.length,
      scannedCodes: progressData.scannedCodes,
      redeemedPrizeCodes: progressData.redeemedPrizeCodes
    })

    return progressData
  } catch (error) {
    console.error('❌ [getUserQRProgress] Error getting user QR progress:', error)
    throw error
  }
}

/**
 * Obtener TODO el progreso de un usuario (para todos los negocios)
 */
export async function getAllUserQRProgress(userId: string): Promise<UserQRProgress[]> {
  try {
    const q = query(
      collection(db, 'userQRProgress'),
      where('userId', '==', userId)
    )
    const snapshot = await getDocs(q)

    return snapshot.docs.map(doc => ({
      userId: doc.data().userId,
      scannedCodes: doc.data().scannedCodes || [],
      completed: doc.data().completed || false,
      lastScanned: doc.data().lastScanned?.toDate(),
      rewardClaimed: doc.data().rewardClaimed || false,
      redeemedPrizeCodes: doc.data().redeemedPrizeCodes || [],
      completedRedemptions: doc.data().completedRedemptions || [],
      businessId: doc.data().businessId,
      createdAt: doc.data().createdAt?.toDate() || new Date(),
      updatedAt: doc.data().updatedAt?.toDate()
    } as UserQRProgress))
  } catch (error) {
    console.error('Error getting all user QR progress:', error)
    return []
  }
}

/**
 * Marcar premios QR como completados permanentemente (cuando se finaliza una orden)
 * Esto mueve los IDs de redeemedPrizeCodes a completedRedemptions
 */
export async function completeQRRedemptions(userId: string, businessId: string, qrCodeIds: string[]): Promise<{
  success: boolean
  message: string
}> {
  try {
    if (!qrCodeIds || qrCodeIds.length === 0) {
      return { success: true, message: 'No hay premios para marcar' }
    }

    const q = query(
      collection(db, 'userQRProgress'),
      where('userId', '==', userId),
      where('businessId', '==', businessId),
      limit(1)
    )
    const snapshot = await getDocs(q)

    if (snapshot.empty) {
      return { success: false, message: 'No se encontró progreso del usuario' }
    }

    const docRef = snapshot.docs[0].ref
    const currentData = snapshot.docs[0].data()
    const currentCompleted = currentData.completedRedemptions || []
    const currentRedeemed = currentData.redeemedPrizeCodes || []

    // Agregar los nuevos IDs a completedRedemptions (evitando duplicados)
    const newCompleted = Array.from(new Set([...currentCompleted, ...qrCodeIds]))

    // Remover los IDs de redeemedPrizeCodes ya que ahora están completados
    const updatedRedeemed = currentRedeemed.filter((id: string) => !qrCodeIds.includes(id))

    await updateDoc(docRef, {
      completedRedemptions: newCompleted,
      redeemedPrizeCodes: updatedRedeemed,
      updatedAt: serverTimestamp()
    })
    return { success: true, message: 'Premios marcados como completados' }
  } catch (error) {
    console.error('❌ [completeQRRedemptions] Error:', error)
    return { success: false, message: 'Error al marcar premios como completados' }
  }
}

export async function redeemQRCodePrize(userId: string, businessId: string, qrCodeId: string): Promise<{
  success: boolean
  message: string
}> {
  try {
    const progress = await getUserQRProgress(userId, businessId)

    if (!progress) {
      return { success: false, message: 'No tienes progreso registrado' }
    }

    if (!progress.scannedCodes?.includes(qrCodeId)) {
      return { success: false, message: 'Aún no has escaneado este código' }
    }

    // Verificar si ya fue completado permanentemente (en una orden anterior)
    const isCompleted = (progress.completedRedemptions || []).includes(qrCodeId)
    if (isCompleted) {
      return { success: false, message: 'Este premio ya fue canjeado anteriormente' }
    }

    // Verificar si ya está en el carrito actual
    const alreadyRedeemed = (progress.redeemedPrizeCodes || []).includes(qrCodeId)
    if (alreadyRedeemed) {
      return { success: false, message: 'Este premio ya está en tu carrito' }
    }

    const q = query(
      collection(db, 'userQRProgress'),
      where('userId', '==', userId),
      where('businessId', '==', businessId),
      limit(1)
    )
    const snapshot = await getDocs(q)

    if (snapshot.empty) {
      return { success: false, message: 'No tienes progreso registrado' }
    }

    const docRef = snapshot.docs[0].ref
    const updated = [...(progress.redeemedPrizeCodes || []), qrCodeId]
    await updateDoc(docRef, {
      redeemedPrizeCodes: updated,
      updatedAt: serverTimestamp()
    })
    return { success: true, message: 'Premio agregado' }
  } catch (error) {
    console.error('❌ [redeemQRCodePrize] Error:', error)
    return { success: false, message: 'Error al canjear el premio' }
  }
}

/**
 * Crear notificación de escaneo de QR
 */
async function createQRScanNotification(
  businessId: string,
  userId: string,
  qrCodeId: string,
  qrCodeName: string,
  scannedCount: number,
  isCompleted: boolean
): Promise<void> {
  try {
    // Obtener el nombre del cliente normalizando el teléfono
    let clientName = 'Cliente'
    try {
      const normalizedPhone = normalizeEcuadorianPhone(userId)
      const clientsRef = collection(db, 'clients')
      const q = query(clientsRef, where('celular', '==', normalizedPhone), limit(1))
      const clientSnapshot = await getDocs(q)

      if (!clientSnapshot.empty) {
        const clientData = clientSnapshot.docs[0].data()
        clientName = clientData.nombres || 'Cliente'
      }
    } catch (error) {
      // Continuar con nombre genérico si hay error
    }

    const notificationData = {
      type: 'qr_scan' as const,
      userId,
      qrCodeId,
      qrCodeName,
      clientName,
      scannedCount,
      isCompleted,
      title: isCompleted
        ? `¡${clientName} completó la colección!`
        : `${clientName} escaneó un código`,
      message: isCompleted
        ? `Ha completado todos los 5 códigos de la colección`
        : `Escaneó "${qrCodeName}" (${scannedCount}/5 códigos)`,
      read: false,
      createdAt: serverTimestamp()
    }

    // Guardar directamente en Firestore usando el SDK cliente
    const notificationsRef = collection(db, 'businesses', businessId, 'notifications')
    const docRef = await addDoc(notificationsRef, notificationData)
  } catch (error) {
    console.error('[createQRScanNotification] Error saving QR scan notification:', error)
    // No fallar el escaneo si hay error en notificación
  }
}

/**
 * Escanear un código QR
 */
export async function scanQRCode(userId: string, qrCodeId: string): Promise<{
  success: boolean
  message: string
  progress?: UserQRProgress
}> {
  try {
    // Verificar que el código QR existe y está activo
    const qrCode = await getQRCodeById(qrCodeId)

    if (!qrCode) {
      return {
        success: false,
        message: 'Código QR no válido'
      }
    }

    if (!qrCode.isActive) {
      return {
        success: false,
        message: 'Este código QR ya no está activo'
      }
    }

    // Obtener o crear progreso del usuario
    let progress = await getUserQRProgress(userId, qrCode.businessId)

    if (!progress) {
      // Crear nuevo progreso
      const progressData = {
        userId,
        businessId: qrCode.businessId,
        scannedCodes: [qrCodeId],
        completed: false,
        lastScanned: serverTimestamp(),
        rewardClaimed: false,
        createdAt: serverTimestamp()
      }

      await addDoc(collection(db, 'userQRProgress'), progressData)

      progress = {
        userId,
        businessId: qrCode.businessId,
        scannedCodes: [qrCodeId],
        completed: false,
        lastScanned: new Date(),
        rewardClaimed: false,
        createdAt: new Date()
      }

      // Crear notificación de escaneo
      await createQRScanNotification(
        qrCode.businessId,
        userId,
        qrCodeId,
        qrCode.name,
        1,
        false
      )

      return {
        success: true,
        message: `¡Código escaneado! (1/5)`,
        progress
      }
    }

    // Verificar si ya escaneó este código
    if (progress.scannedCodes.includes(qrCodeId)) {
      return {
        success: false,
        message: 'Ya escaneaste este código anteriormente'
      }
    }

    // Agregar código a la lista de escaneados
    const updatedScannedCodes = [...progress.scannedCodes, qrCodeId]
    const isCompleted = updatedScannedCodes.length >= 5

    // Actualizar progreso
    const q = query(
      collection(db, 'userQRProgress'),
      where('userId', '==', userId),
      where('businessId', '==', qrCode.businessId),
      limit(1)
    )
    const snapshot = await getDocs(q)

    if (!snapshot.empty) {
      const docRef = snapshot.docs[0].ref
      await updateDoc(docRef, {
        scannedCodes: updatedScannedCodes,
        completed: isCompleted,
        lastScanned: serverTimestamp(),
        updatedAt: serverTimestamp()
      })
    }

    const updatedProgress: UserQRProgress = {
      ...progress,
      scannedCodes: updatedScannedCodes,
      completed: isCompleted,
      lastScanned: new Date(),
      updatedAt: new Date()
    }

    // Crear notificación de escaneo
    await createQRScanNotification(
      qrCode.businessId,
      userId,
      qrCodeId,
      qrCode.name,
      updatedScannedCodes.length,
      isCompleted
    )

    return {
      success: true,
      message: isCompleted
        ? '¡Felicidades! Completaste la colección'
        : `¡Código escaneado! (${updatedScannedCodes.length}/5)`,
      progress: updatedProgress
    }
  } catch (error) {
    console.error('Error scanning QR code:', error)
    return {
      success: false,
      message: 'Error al procesar el código QR'
    }
  }
}

/**
 * Reclamar recompensa
 */
export async function claimReward(userId: string, businessId: string): Promise<{
  success: boolean
  message: string
}> {
  try {
    const progress = await getUserQRProgress(userId, businessId)

    if (!progress) {
      return {
        success: false,
        message: 'No tienes progreso registrado'
      }
    }

    if (!progress.completed) {
      return {
        success: false,
        message: 'Aún no has completado la colección'
      }
    }

    if (progress.rewardClaimed) {
      return {
        success: false,
        message: 'Ya reclamaste tu recompensa'
      }
    }

    // Actualizar estado de recompensa
    const q = query(
      collection(db, 'userQRProgress'),
      where('userId', '==', userId),
      where('businessId', '==', businessId),
      limit(1)
    )
    const snapshot = await getDocs(q)

    if (!snapshot.empty) {
      const docRef = snapshot.docs[0].ref
      await updateDoc(docRef, {
        rewardClaimed: true,
        updatedAt: serverTimestamp()
      })
    }

    return {
      success: true,
      message: '¡Recompensa reclamada exitosamente!'
    }
  } catch (error) {
    console.error('Error claiming reward:', error)
    return {
      success: false,
      message: 'Error al reclamar la recompensa'
    }
  }
}

/**
 * Crear notificación de calificación/reseña
 */
export async function createRatingNotification(
  businessId: string,
  orderId: string,
  rating: number,
  review: string,
  clientName: string,
  clientPhone?: string
): Promise<void> {
  try {
    const notificationData = {
      type: 'rating' as const,
      orderId,
      rating,
      review,
      clientName,
      clientPhone: clientPhone || '',
      title: `Nueva calificación: ⭐ ${rating}/5`,
      message: `${clientName} ha dejado una calificación de ${rating}/5${review ? ` con comentario: "${review}"` : ''}`,
      read: false,
      createdAt: serverTimestamp()
    }

    // Guardar directamente en Firestore usando el SDK cliente
    const notificationsRef = collection(db, 'businesses', businessId, 'notifications')
    const docRef = await addDoc(notificationsRef, notificationData)
  } catch (error) {
    console.error('[createRatingNotification] Error saving rating notification:', error)
    // No fallar si la notificación no se guarda
  }
}

/**
 * Crear notificación para calificación de producto
 */
export async function createProductRatingNotification(
  businessId: string,
  orderId: string,
  productName: string,
  rating: number,
  comment: string,
  clientName: string,
  clientPhone?: string
): Promise<void> {
  try {
    const notificationData = {
      type: 'rating' as const,
      orderId,
      rating,
      review: comment,
      clientName,
      clientPhone: clientPhone || '',
      title: `Opinión de Producto: ⭐ ${rating}/5`,
      message: `${clientName} calificó "${productName}" con ${rating}/5${comment ? `: "${comment}"` : ''}`,
      read: false,
      createdAt: serverTimestamp()
    }

    const notificationsRef = collection(db, 'businesses', businessId, 'notifications')
    await addDoc(notificationsRef, notificationData)
  } catch (error) {
    console.error('[createProductRatingNotification] Error:', error)
  }
}

/**
 * Crear notificación para producto o variante agotada por stock
 */
export async function createStockAlertNotification(
  businessId: string,
  params: {
    title: string
    message: string
    productId: string
    productName: string
    variantId?: string
    variantName?: string
    outOfStockIngredients?: string[]
  }
): Promise<void> {
  try {
    const notificationsRef = collection(db, 'businesses', businessId, 'notifications')

    // Evitar notificaciones duplicadas no leídas para el mismo producto/variante
    const unreadQuery = query(
      notificationsRef,
      where('type', '==', 'stock_out'),
      where('read', '==', false),
      limit(25)
    )
    const existingSnap = await getDocs(unreadQuery)
    const alreadyExists = existingSnap.docs.some(docSnap => {
      const data = docSnap.data()
      return data.productId === params.productId && (data.variantName || null) === (params.variantName || null)
    })

    if (alreadyExists) {
      return
    }

    const notificationData = {
      type: 'stock_out' as const,
      title: params.title,
      message: params.message,
      productId: params.productId,
      productName: params.productName,
      variantId: params.variantId || null,
      variantName: params.variantName || null,
      outOfStockIngredients: params.outOfStockIngredients || [],
      read: false,
      createdAt: serverTimestamp()
    }

    await addDoc(notificationsRef, notificationData)
  } catch (error) {
    console.error('[createStockAlertNotification] Error:', error)
  }
}

/**
 * Obtener estadísticas de escaneos por código QR
 * Retorna la cantidad de escaneos para cada código
 */
export async function getQRScanStatistics(businessId: string): Promise<{
  [qrCodeId: string]: number
}> {
  try {
    const userProgressQuery = query(
      collection(db, 'userQRProgress'),
      where('businessId', '==', businessId)
    )

    const snapshot = await getDocs(userProgressQuery)
    const scanStats: { [qrCodeId: string]: number } = {}

    // Contar cuántas veces se escaneó cada código
    snapshot.forEach((doc) => {
      const progress = doc.data() as UserQRProgress
      if (progress.scannedCodes && Array.isArray(progress.scannedCodes)) {
        progress.scannedCodes.forEach((codeId) => {
          scanStats[codeId] = (scanStats[codeId] || 0) + 1
        })
      }
    })

    return scanStats
  } catch (error) {
    console.error('[getQRScanStatistics] Error getting scan statistics:', error)
    return {}
  }
}

/**
 * Obtener usuarios con más escaneos
 * Retorna una lista ordenada de usuarios que más códigos han escaneado
 * Incluye el nombre del cliente obtenido de la colección 'clients'
 */
export async function getTopQRScanners(
  businessId: string,
  topLimit: number = 10
): Promise<
  Array<{
    userId: string
    userName?: string
    scannedCount: number
    scannedCodes: string[]
    completed: boolean
    lastScanned?: Date | Timestamp
  }>
> {
  try {
    const userProgressQuery = query(
      collection(db, 'userQRProgress'),
      where('businessId', '==', businessId)
    )

    const snapshot = await getDocs(userProgressQuery)
    const topScanners = snapshot.docs
      .map((doc) => {
        const progress = doc.data() as UserQRProgress
        return {
          userId: progress.userId,
          scannedCount: progress.scannedCodes?.length || 0,
          scannedCodes: progress.scannedCodes || [],
          completed: progress.completed,
          lastScanned: progress.lastScanned
        }
      })
      .sort((a, b) => b.scannedCount - a.scannedCount)
      .slice(0, topLimit)

    // Obtener nombres de los clientes
    const scannersWithNames = await Promise.all(
      topScanners.map(async (scanner) => {
        try {
          // Normalizar el celular para buscar (puede venir en diferentes formatos)
          const normalizedPhone = normalizeEcuadorianPhone(scanner.userId)

          // Buscar el cliente por celular (userId es el celular)
          const clientQuery = query(
            collection(db, 'clients'),
            where('celular', '==', normalizedPhone),
            limit(1)
          )
          const clientSnapshot = await getDocs(clientQuery)

          let userName: string | undefined

          if (!clientSnapshot.empty) {
            const clientData = clientSnapshot.docs[0].data()
            userName = clientData.nombres || undefined
          }

          return {
            ...scanner,
            userName
          }
        } catch (error) {
          console.error(`Error getting client name for ${scanner.userId}:`, error)
          return scanner
        }
      })
    )

    return scannersWithNames
  } catch (error) {
    console.error('[getTopQRScanners] Error getting top scanners:', error)
    return []
  }
}

/**
 * Obtener información detallada de estadísticas
 * Incluye total de usuarios, promedio de escaneos, etc.
 */
export async function getQRStatisticsDetail(businessId: string): Promise<{
  totalUsers: number
  totalScans: number
  averageScansPerUser: number
  usersCompleted: number
  completionRate: number
}> {
  try {
    const userProgressQuery = query(
      collection(db, 'userQRProgress'),
      where('businessId', '==', businessId)
    )

    const snapshot = await getDocs(userProgressQuery)
    let totalScans = 0
    let usersCompleted = 0

    snapshot.forEach((doc) => {
      const progress = doc.data() as UserQRProgress
      totalScans += progress.scannedCodes?.length || 0
      if (progress.completed) {
        usersCompleted++
      }
    })

    const totalUsers = snapshot.size
    const averageScansPerUser = totalUsers > 0 ? totalScans / totalUsers : 0
    const completionRate = totalUsers > 0 ? (usersCompleted / totalUsers) * 100 : 0

    return {
      totalUsers,
      totalScans,
      averageScansPerUser,
      usersCompleted,
      completionRate
    }
  } catch (error) {
    console.error('[getQRStatisticsDetail] Error getting statistics detail:', error)
    return {
      totalUsers: 0,
      totalScans: 0,
      averageScansPerUser: 0,
      usersCompleted: 0,
      completionRate: 0
    }
  }
}

// ==================== GESTIÓN DE STOCK DE INGREDIENTES ====================

export interface IngredientStockMovement {
  id?: string
  ingredientId: string
  ingredientName: string
  type: 'entry' | 'sale' | 'adjustment'  // entry = entrada de stock, sale = venta/uso, adjustment = ajuste manual
  quantity: number
  date: string  // YYYY-MM-DD
  notes?: string
  createdAt?: any
  businessId: string
  orderId?: string // Vincula el movimiento con una venta específica
  unitCost?: number // Costo unitario al momento de la entrada
}

export interface IngredientStockSummary {
  ingredientId: string
  libraryId?: string
  ingredientName: string
  currentStock: number
  unit: string
  unitCost?: number
  isStockLimited?: boolean
  minStock?: number
  movements: IngredientStockMovement[]
}

/**
 * Registrar un movimiento de stock (entrada, venta o ajuste)
 */
export async function recordStockMovement(
  movement: Omit<IngredientStockMovement, 'id' | 'createdAt'> & {
    skipLibraryStockUpdate?: boolean
    skipProductStockSync?: boolean
  }
): Promise<string> {
  try {
    const { skipLibraryStockUpdate, skipProductStockSync, ...cleanMovement } = movement as any
    const movementData = cleanObject({
      ...cleanMovement,
      createdAt: serverTimestamp()
    })
    const docRef = await addDoc(
      collection(db, 'ingredientStockMovements'),
      movementData
    )

    // Si no se pide omitir, actualizar el stock fijo en ingredientLibrary de forma atómica
    // y ESPERAR a que termine antes de sincronizar isStockAvailable en los productos (evita race condition).
    if (!skipLibraryStockUpdate) {
      let delta = 0
      if (movement.type === 'entry' || movement.type === 'adjustment') {
        delta = movement.quantity
      } else if (movement.type === 'sale') {
        delta = -movement.quantity
      }

      if (delta !== 0) {
        try {
          await updateIngredientStockInLibrary(
            movement.businessId,
            movement.ingredientName,
            delta,
            movement.type === 'entry' ? movement.unitCost : undefined
          )
        } catch (err) {
          console.warn('Error no crítico al actualizar stock en biblioteca de ingredientes:', err)
        }
      }
    } else {
      // Registrar en la biblioteca de ingredientes en segundo plano para no bloquear
      addOrUpdateIngredientInLibrary(
        movement.businessId,
        movement.ingredientName,
        movement.type === 'entry' ? movement.unitCost || 0 : 0
      ).catch(err => {
        console.warn('Error no crítico al actualizar biblioteca de ingredientes:', err)
      })
    }

    invalidateIngredientStockSummaryCache(movement.businessId)

    // Sincronizar en segundo plano la disponibilidad de stock de los productos del negocio
    // solo cuando el llamador no vaya a ejecutar un sync agrupado al final (ej. registerOrderConsumption).
    if (!skipProductStockSync) {
      void syncProductsStockAvailability(movement.businessId).catch(err => {
        console.warn('Error en syncProductsStockAvailability tras movimiento:', err)
      })
    }

    return docRef.id
  } catch (error) {
    console.error('Error recording stock movement:', error)
    throw error
  }
}

/**
 * Obtener movimientos de stock de un ingrediente en un rango de fechas
 */
export async function getStockMovements(
  businessId: string,
  ingredientId?: string,
  startDate?: Date,
  endDate?: Date,
  maxResults?: number
): Promise<IngredientStockMovement[]> {
  try {
    const movementsRef = collection(db, 'ingredientStockMovements')

    const constraints: any[] = [where('businessId', '==', businessId)]

    if (ingredientId) {
      constraints.push(where('ingredientId', '==', ingredientId))
    }

    // Filtrar por rango de fechas si se proporciona
    if (startDate) {
      constraints.push(where('date', '>=', startDate.toISOString().split('T')[0]))
    }
    if (endDate) {
      constraints.push(where('date', '<=', endDate.toISOString().split('T')[0]))
    }

    constraints.push(orderBy('date', 'desc'))
    constraints.push(orderBy('createdAt', 'desc'))

    if (maxResults && maxResults > 0) {
      constraints.push(limit(maxResults))
    }

    const q = query(movementsRef, ...constraints)
    const snapshot = await getDocs(q)

    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    })) as IngredientStockMovement[]
  } catch (error) {
    console.error('Error getting stock movements:', error)
    throw error
  }
}

/**
 * Calcular stock disponible de un ingrediente en una fecha específica
 */
export async function calculateCurrentStock(
  businessId: string,
  ingredientId: string,
  asOfDate?: string
): Promise<number> {
  try {
    const movementsRef = collection(db, 'ingredientStockMovements')
    const dateFilter = asOfDate || new Date().toISOString().split('T')[0]

    let constraints: any[] = [
      where('businessId', '==', businessId),
      where('ingredientId', '==', ingredientId),
      where('date', '<=', dateFilter)
    ]

    const q = query(movementsRef, ...constraints)
    const snapshot = await getDocs(q)

    // Sort in memory instead of using composite orderBy
    const movements = snapshot.docs.map(doc => doc.data() as IngredientStockMovement)
    movements.sort((a, b) => {
      const dateCompare = a.date.localeCompare(b.date)
      if (dateCompare !== 0) return dateCompare
      return (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0)
    })

    let stock = 0
    movements.forEach(movement => {
      if (movement.type === 'entry' || movement.type === 'adjustment') {
        stock += movement.quantity
      } else if (movement.type === 'sale') {
        stock -= movement.quantity
      }
    })

    return stock
  } catch (error) {
    console.error('Error calculating current stock:', error)
    throw error
  }
}

/**
 * Obtener resumen de stock de todos los ingredientes
 * Optimizado: Lee directamente el valor fijo currentStock de cada ingrediente en la biblioteca.
 * Solo si faltan datos en ingredientes antiguos ejecuta el cálculo por movimientos como fallback.
 */
const STOCK_SUMMARY_CACHE_TTL_MS = 60_000
const stockSummaryCache = new Map<string, { data: IngredientStockSummary[]; ts: number }>()
const stockSummaryInFlight = new Map<string, Promise<IngredientStockSummary[]>>()

export function getCachedIngredientStockSummary(
  businessId: string
): IngredientStockSummary[] | null {
  return stockSummaryCache.get(businessId)?.data ?? null
}

export function invalidateIngredientStockSummaryCache(businessId: string): void {
  if (!businessId) return
  stockSummaryCache.delete(businessId)
}

/**
 * Resumen de stock por ingrediente. Las llamadas simultáneas para el mismo negocio
 * comparten una única petición (dashboard monta varios consumidores a la vez) y se
 * reutiliza una caché en memoria para que abrir Inventario sea instantáneo.
 */
export function getIngredientStockSummary(
  businessId: string,
  options?: { forceRefresh?: boolean }
): Promise<IngredientStockSummary[]> {
  if (!options?.forceRefresh) {
    const cached = stockSummaryCache.get(businessId)
    if (cached && Date.now() - cached.ts < STOCK_SUMMARY_CACHE_TTL_MS) {
      return Promise.resolve(cached.data)
    }
    const inFlight = stockSummaryInFlight.get(businessId)
    if (inFlight) return inFlight
  }

  const pending = fetchIngredientStockSummary(businessId)
    .then((data) => {
      stockSummaryCache.set(businessId, { data, ts: Date.now() })
      return data
    })
    .finally(() => {
      if (stockSummaryInFlight.get(businessId) === pending) {
        stockSummaryInFlight.delete(businessId)
      }
    })
  stockSummaryInFlight.set(businessId, pending)
  return pending
}

async function fetchIngredientStockSummary(
  businessId: string
): Promise<IngredientStockSummary[]> {
  try {
    // 1. Obtener la biblioteca primero para tener los ingredientes y su stock fijo
    const library = await getIngredientLibrary(businessId)

    const ingredientMap = new Map<string, IngredientStockSummary>()
    const libByNormName = new Map<string, IngredientLibraryItem>()
    const directStockNames = new Set<string>()
    const uninitializedLimitedNames = new Set<string>()
    const normalize = (name: string) => name.trim().toLowerCase()
    const generateId = (name: string) => `ing_${normalize(name).replace(/\s+/g, '_')}`

    let hasUninitializedStock = false

    // Inicializar el mapa con los ingredientes de la biblioteca
    library.forEach(item => {
      const normName = normalize(item.name)
      const directStock = item.currentStock !== undefined ? item.currentStock : item.availableStock
      libByNormName.set(normName, item)

      if (directStock !== undefined) {
        directStockNames.add(normName)
      } else if (item.isStockLimited) {
        hasUninitializedStock = true
        uninitializedLimitedNames.add(normName)
      }

      ingredientMap.set(normName, {
        ingredientId: generateId(item.name),
        libraryId: item.id,
        ingredientName: item.name.trim(),
        currentStock: directStock !== undefined ? Number(directStock) : 0,
        unit: 'unidad',
        unitCost: item.unitCost,
        isStockLimited: item.isStockLimited ?? false,
        minStock: item.minStock ?? 0,
        movements: []
      })
    })

    // Si todos los ingredientes con stock limitado ya tienen su stock guardado, retornamos de inmediato (ultra rápido)
    if (!hasUninitializedStock && ingredientMap.size > 0) {
      return Array.from(ingredientMap.values()).sort((a, b) =>
        a.ingredientName.localeCompare(b.ingredientName)
      )
    }

    // Fallback únicamente si hay ingredientes que no han sido inicializados con stock directo
    const movementsRef = collection(db, 'ingredientStockMovements')
    const q = query(movementsRef, where('businessId', '==', businessId))
    const snapshot = await getDocs(q)
    const currentDate = new Date().toISOString().split('T')[0]

    snapshot.docs.forEach(movementDoc => {
      const m = movementDoc.data() as IngredientStockMovement
      const normName = normalize(m.ingredientName)
      const ingId = m.ingredientId || generateId(m.ingredientName)

      if (!ingredientMap.has(normName)) {
        ingredientMap.set(normName, {
          ingredientId: ingId,
          ingredientName: m.ingredientName.trim(),
          currentStock: 0,
          unit: 'unidad',
          isStockLimited: false,
          minStock: 0,
          movements: []
        })
      }

      const summary = ingredientMap.get(normName)!

      // Solo sumamos movimientos para ingredientes que no tenían stock directo guardado
      if (!directStockNames.has(normName)) {
        if (m.date <= currentDate) {
          if (m.type === 'entry' || m.type === 'adjustment') {
            summary.currentStock += m.quantity
          } else if (m.type === 'sale') {
            summary.currentStock -= m.quantity
          }
        }
      }
    })

    // Persistir en segundo plano el stock calculado para los ingredientes limitados que aún no lo tenían,
    // evitando volver a escanear toda la colección de movimientos en futuras aperturas.
    uninitializedLimitedNames.forEach(normName => {
      const libItem = libByNormName.get(normName)
      const summary = ingredientMap.get(normName)
      if (libItem?.id && summary) {
        updateDoc(doc(db, 'businesses', businessId, 'ingredientLibrary', libItem.id), {
          currentStock: summary.currentStock,
          availableStock: summary.currentStock
        }).catch(() => {})
      }
    })

    // Devolver lista ordenada alfabéticamente
    return Array.from(ingredientMap.values()).sort((a, b) =>
      a.ingredientName.localeCompare(b.ingredientName)
    )
  } catch (error) {
    console.error('[getIngredientStockSummary] Error:', error)
    return []
  }
}

/**
 * Sincroniza y guarda en Firestore el estado de disponibilidad por stock (isStockAvailable)
 * para los productos y variantes del negocio que tienen control automático (autoHideByStock).
 * Esto permite que la tienda del cliente cargue los productos disponibles instantáneamente
 * sin tener que calcular el stock de ingredientes en cada visita.
 */
export async function syncProductsStockAvailability(
  businessId: string,
  customStockSummary?: IngredientStockSummary[],
  customProducts?: Product[]
): Promise<void> {
  if (!businessId) return

  try {
    const [products, stockSummaryData] = await Promise.all([
      customProducts ? Promise.resolve(customProducts) : getProductsByBusiness(businessId, true),
      customStockSummary ? Promise.resolve(customStockSummary) : getIngredientStockSummary(businessId)
    ])

    if (!products || products.length === 0) return

    const stockMap = new Map<string, IngredientStockSummary>()
    if (stockSummaryData && stockSummaryData.length > 0) {
      stockSummaryData.forEach(item => {
        if (item.ingredientName) {
          stockMap.set(item.ingredientName.toLowerCase().trim(), item)
        }
      })
    }

    const updates: Promise<void>[] = []

    for (const product of products) {
      const hasAutoHideProduct = Boolean(product.autoHideByStock)
      const hasVariantsWithAutoHide = Boolean(
        product.variants && product.variants.some(v => v.autoHideByStock || hasAutoHideProduct)
      )

      if (!hasAutoHideProduct && !hasVariantsWithAutoHide) {
        continue
      }

      const evaluation = evaluateProductStock(product, stockMap)
      const isStockAvailable = evaluation.isAvailableByStock

      let variantsChanged = false
      let updatedVariants: ProductVariant[] | undefined = undefined

      if (product.variants && product.variants.length > 0) {
        updatedVariants = product.variants.map(v => {
          const isAvailByStock = evaluation.availableVariants.some(
            av => av.id === v.id || av.name === v.name
          )
          if (v.isStockAvailable !== isAvailByStock) {
            variantsChanged = true
          }
          return {
            ...v,
            isStockAvailable: isAvailByStock
          }
        })
      }

      const productStockChanged = product.isStockAvailable !== isStockAvailable

      if (productStockChanged || variantsChanged) {
        const docRef = doc(db, 'products', product.id)
        const updatePayload: any = {
          isStockAvailable,
          updatedAt: serverTimestamp()
        }
        if (updatedVariants) {
          updatePayload.variants = updatedVariants
        }
        updates.push(updateDoc(docRef, updatePayload))
      }
    }

    if (updates.length > 0) {
      await Promise.all(updates)
      invalidateProductsCache(businessId)
    }
  } catch (error) {
    console.error('Error sincronizando disponibilidad de stock en Firebase:', error)
  }
}

/**
 * Calcular consumo de un ingrediente desde órdenes en un rango de fechas
 * (Similar a como se hace en calculateCostReport)
 */
export async function calculateIngredientConsumption(
  businessId: string,
  ingredientName: string,
  startDate: Date,
  endDate: Date
): Promise<number> {
  try {
    const ordersRef = collection(db, 'orders')
    const q = query(
      ordersRef,
      where('businessId', '==', businessId),
      where('status', '!=', 'cancelled')
    )

    const ordersSnapshot = await getDocs(q)
    const productsSnapshot = await getDocs(
      query(collection(db, 'products'), where('businessId', '==', businessId))
    )

    const productsMap = new Map<string, any>()
    productsSnapshot.forEach(doc => {
      productsMap.set(doc.id, { id: doc.id, ...doc.data() })
    })

    let totalConsumption = 0

    const toDateSafe = (d: any) => {
      if (!d) return new Date(0)
      if (d instanceof Date) return d
      if (typeof d === 'object' && typeof d.toDate === 'function') return d.toDate()
      if (typeof d === 'object' && 'seconds' in d && typeof d.seconds === 'number') {
        return new Date(d.seconds * 1000)
      }
      return new Date(d)
    }

    ordersSnapshot.forEach(orderDoc => {
      const order = orderDoc.data() as any

      let orderRefDate = toDateSafe(order.createdAt)
      try {
        if (order?.timing?.type === 'scheduled' && order?.timing?.scheduledDate) {
          orderRefDate = toDateSafe(order.timing.scheduledDate)
        }
      } catch (e) {
        // fallback
      }

      if (!(orderRefDate >= startDate && orderRefDate <= endDate)) {
        return
      }

      order.items?.forEach((item: any) => {
        const product = productsMap.get(item.productId)
        if (!product) return

        const quantity = item.quantity || 1
        const variantName = item.variant || item.name

        // Determinar qué ingredientes usar
        let ingredientsToUse: any[] = []

        if ((item.variant || variantName) && product.variants) {
          const baseName = extractBaseVariantName(item.variant || variantName)
          const variant = product.variants.find((v: any) =>
            v.name === item.variant || v.name === variantName || (baseName && v.name === baseName)
          )
          if (variant?.ingredients) {
            ingredientsToUse = variant.ingredients
          }
        }

        if (ingredientsToUse.length === 0 && product.ingredients) {
          ingredientsToUse = product.ingredients
        }

        // Contar consumo del ingrediente específico
        ingredientsToUse.forEach((ingredient: any) => {
          if (ingredient.name === ingredientName) {
            totalConsumption += ingredient.quantity * quantity
          }
        })
      })
    })

    return totalConsumption
  } catch (error) {
    console.error('Error calculating ingredient consumption:', error)
    return 0
  }
}

/**
 * Obtener historial de stock de un ingrediente con movimientos y stock calculado por día
 */
export async function getIngredientStockHistory(
  businessId: string,
  ingredientId: string,
  startDate: Date,
  endDate: Date
): Promise<Array<{
  date: string
  movements: IngredientStockMovement[]
  stockAtEndOfDay: number
}>> {
  try {
    const movements = await getStockMovements(businessId, ingredientId, startDate, endDate)

    const historyMap = new Map<string, {
      date: string
      movements: IngredientStockMovement[]
      stockAtEndOfDay: number
    }>()

    // Agrupar por fecha
    movements.forEach(movement => {
      if (!historyMap.has(movement.date)) {
        historyMap.set(movement.date, {
          date: movement.date,
          movements: [],
          stockAtEndOfDay: 0
        })
      }
      historyMap.get(movement.date)!.movements.push(movement)
    })

    // Calcular stock al final de cada día
    const sortedDates = Array.from(historyMap.keys()).sort()
    for (const date of sortedDates) {
      const stock = await calculateCurrentStock(businessId, ingredientId, date)
      historyMap.get(date)!.stockAtEndOfDay = stock
    }

    return Array.from(historyMap.values()).sort((a, b) =>
      new Date(a.date).getTime() - new Date(b.date).getTime()
    )
  } catch (error) {
    console.error('Error getting ingredient stock history:', error)
    return []
  }
}

/**
 * Registrar automáticamente el consumo de ingredientes cuando se crea una orden
 * Extrae ingredientes de los productos y registra movimientos de "sale"
 */
export async function registerOrderConsumption(
  businessId: string,
  items: Array<any>,
  orderDate?: string,
  orderId?: string
): Promise<void> {
  try {
    const dateForMovement = orderDate || new Date().toISOString().split('T')[0]
    if (!Array.isArray(items) || items.length === 0) return

    // Buscar productos únicamente para aquellos ítems que no tengan ingredients resueltos
    const productIdsToFetch = Array.from(new Set(
      items
        .filter(item => !Array.isArray(item.ingredients) || item.ingredients.length === 0)
        .map(item => {
          const rawId = item.productId || item.product?.id || item.id || ''
          return (typeof rawId === 'string' && rawId.includes('-combo-'))
            ? rawId.split('-combo-')[0]
            : rawId
        })
        .filter(Boolean)
    )) as string[]

    const productsMap = new Map<string, any>()
    if (productIdsToFetch.length > 0) {
      const productsList = await getProductsByIds(productIdsToFetch)
      productsList.forEach(p => {
        productsMap.set(p.id, p)
      })
    }

    let businessObj: any = null
    const hasPremioNeedingResolution = items.some(item =>
      (!Array.isArray(item.ingredients) || item.ingredients.length === 0) &&
      (item.id === 'premio-especial-auto' || item.productId === 'premio-especial-auto' || item.esPremio)
    )
    if (hasPremioNeedingResolution && businessId) {
      try {
        businessObj = await getBusiness(businessId)
      } catch (e) {
        console.error('Error fetching business for reward settings in registerOrderConsumption:', e)
      }
    }

    // 2. Procesar cada item vendido
    const affectedBusinessIds = new Set<string>()
    for (const item of items) {
      const rawId = item.productId || item.product?.id || item.id || ''
      const prodId = (typeof rawId === 'string' && rawId.includes('-combo-'))
        ? rawId.split('-combo-')[0]
        : rawId
      const product = productsMap.get(prodId) || item.product
      const targetBusinessId = item.originalBusinessId || product?.businessId || businessId

      // Resolver ingredientes (usando el snapshot del ítem o calculándolo como fallback)
      const ingredientsToUse = resolveItemIngredients(item, product, businessObj?.rewardSettings)
      const itemQty = Number(item.quantity) || 1

      // 3. Registrar salida de stock para cada ingrediente
      for (const ingredient of ingredientsToUse) {
        try {
          if (!ingredient || !ingredient.name) continue
          const normalizedName = ingredient.name.trim().toLowerCase()
          const ingredientId = `ing_${normalizedName.replace(/\s+/g, '_')}`
          const ingQty = Number(ingredient.quantity) || 1

          await recordStockMovement({
            ingredientId: ingredientId,
            ingredientName: ingredient.name.trim(),
            type: 'sale',
            quantity: ingQty * itemQty,
            date: dateForMovement,
            notes: `Venta automática - Orden: ${orderId || 'Manual'}`,
            businessId: targetBusinessId,
            orderId: orderId,
            skipProductStockSync: true
          })
          if (targetBusinessId) {
            affectedBusinessIds.add(targetBusinessId)
          }
        } catch (error) {
          console.error(`Error procesando ingrediente ${ingredient.name}:`, error)
        }
      }
    }

    // 4. Sincronizar una sola vez por negocio después de que todos los ingredientes fueron descontados
    for (const bizId of affectedBusinessIds) {
      void syncProductsStockAvailability(bizId).catch(err => {
        console.warn(`Error en syncProductsStockAvailability tras orden ${orderId}:`, err)
      })
    }
  } catch (error) {
    console.error('Error global en registro de consumo:', error)
  }
}

/**
 * Guardar/actualizar el estado actual del checkout de un cliente en tiempo real
 * Permite monitorear el progreso del cliente mientras está creando una orden
 */
export async function updateCheckoutProgress(
  clientId: string,
  businessId: string,
  progressData: {
    cartItems?: any[]
    customerData?: { name: string; phone: string }
    deliveryData?: { type: string; address: string; references: string; tarifa: string; latlong?: string; photo?: string }
    timingData?: { type: string; scheduledDate: string; scheduledTime: string }
    paymentData?: { method: string; selectedBank: string; paymentStatus: string; cashAmount?: number; transferAmount?: number }
    currentStep?: number
    lastActivityAt?: any
  }
) {
  try {
    const docId = `${clientId}_${businessId}`
    console.log('💾 Checkout Progress Debug - Guardando en documento:', docId)
    console.log('💾 Checkout Progress Debug - Datos:', progressData)

    const docRef = doc(db, 'checkoutProgress', docId)
    await setDoc(docRef, {
      clientId,
      businessId,
      ...progressData,
      status: 'active',
      lastActivityAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedAtMillis: Date.now()
    }, { merge: true })

    console.log('✅ Checkout Progress Debug - Datos guardados exitosamente')
  } catch (error) {
    console.error('❌ Error updating checkout progress:', error)
  }
}

/**
 * Obtener el estado actual del checkout de un cliente
 */
export async function getCheckoutProgress(clientId: string, businessId: string) {
  try {
    const docRef = doc(db, 'checkoutProgress', `${clientId}_${businessId}`)
    const docSnap = await getDoc(docRef)
    return docSnap.exists() ? docSnap.data() : null
  } catch (error) {
    console.error('Error getting checkout progress:', error)
    return null
  }
}

/**
 * Suscribirse a cambios en tiempo real del progreso del checkout
 */
export function onCheckoutProgressChange(
  clientId: string,
  businessId: string,
  callback: (data: any) => void
) {
  try {
    const docId = `${clientId}_${businessId}`
    console.log('👂 Real-time Debug - Suscribiendo a documento:', docId)

    const docRef = doc(db, 'checkoutProgress', docId)
    const unsubscribe = onSnapshot(docRef, (docSnap) => {
      console.log('📨 Real-time Debug - Snapshot recibido, existe:', docSnap.exists())
      if (docSnap.exists()) {
        const data = docSnap.data()
        console.log('📨 Real-time Debug - Datos del snapshot:', data)
        callback(data)
      } else {
        console.log('📨 Real-time Debug - Documento no existe aún')
      }
    })
    return unsubscribe
  } catch (error) {
    console.error('❌ Error subscribing to checkout progress:', error)
    return () => { }
  }
}

/**
 * Limpiar el estado del checkout cuando se completa la orden
 */
export async function clearCheckoutProgress(clientId: string, businessId: string) {
  try {
    const docRef = doc(db, 'checkoutProgress', `${clientId}_${businessId}`)
    await deleteDoc(docRef)
  } catch (error) {
    console.error('Error clearing checkout progress:', error)
  }
}

// ============================================================================
// SISTEMA DE REFERIDOS Y CRÉDITOS
// ============================================================================

/**
 * Obtiene el conjunto unificado de identificadores de un usuario (ID de cliente, celular local, +593, etc.)
 */
export async function expandUserCreditIdentifiers(
  userIdentifiers: (string | undefined | null)[]
): Promise<string[]> {
  const idSet = new Set<string>()
  const phoneSet = new Set<string>()

  userIdentifiers.filter(Boolean).forEach(raw => {
    const str = String(raw).trim()
    if (!str) return
    idSet.add(str)
    const norm = normalizeEcuadorianPhone(str)
    if (norm && /^09\d{8}$/.test(norm)) {
      idSet.add(norm)
      phoneSet.add(norm)
      idSet.add(`593${norm.slice(1)}`)
      idSet.add(`+593${norm.slice(1)}`)
    }
  })

  // Si algún identificador no parece celular, buscar en la colección 'clients' por doc ID
  const nonPhoneIds = Array.from(idSet).filter(id => !/^(\+?593|0)9\d{8}$/.test(id))
  for (const clientId of nonPhoneIds) {
    try {
      const clientSnap = await getDoc(doc(db, 'clients', clientId))
      if (clientSnap.exists()) {
        const cData = clientSnap.data()
        const allClientPhones: unknown[] = [
          cData.celular || cData.phone,
          ...(Array.isArray(cData.additionalPhones) ? cData.additionalPhones : []),
        ]
        allClientPhones.forEach((rawPhone) => {
          if (!rawPhone) return
          const norm = normalizeEcuadorianPhone(String(rawPhone))
          if (norm && /^09\d{8}$/.test(norm)) {
            idSet.add(norm)
            phoneSet.add(norm)
            idSet.add(`593${norm.slice(1)}`)
            idSet.add(`+593${norm.slice(1)}`)
          }
        })
      }
    } catch {
      // Ignorar si no es doc de clients
    }
  }

  // Buscar otros documentos de cliente con el mismo celular (principal o adicional) para unificar posibles IDs
  if (phoneSet.size > 0) {
    try {
      const phones = Array.from(phoneSet)
      const phoneQueries = phones.flatMap(phone => [
        getDocs(query(collection(db, 'clients'), where('celular', '==', phone))),
        getDocs(query(collection(db, 'clients'), where('additionalPhones', 'array-contains', phone)))
      ])
      const clientSnaps = await Promise.all(phoneQueries)
      clientSnaps.forEach(snap => {
        snap.docs.forEach(d => {
          if (d.id) idSet.add(d.id)
          const dData = d.data() || {}
          const relatedPhones: unknown[] = [
            dData.celular,
            ...(Array.isArray(dData.additionalPhones) ? dData.additionalPhones : []),
          ]
          relatedPhones.forEach((rp) => {
            if (!rp) return
            const norm = normalizeEcuadorianPhone(String(rp))
            if (norm && /^09\d{8}$/.test(norm)) {
              idSet.add(norm)
              idSet.add(`593${norm.slice(1)}`)
              idSet.add(`+593${norm.slice(1)}`)
            }
          })
        })
      })
    } catch (e) {
      console.warn('Error expanding client IDs by phone:', e)
    }
  }

  return Array.from(idSet)
}

/**
 * Genera un código único de referido para un producto
 * Si el usuario ya tiene un link para este producto (por ID o por celular), retorna el existente sin generar uno nuevo.
 */
// Caché en memoria para links de referidos en la sesión (clave: cleanUserId_productId)
const referralMemoryCache = new Map<string, { code: string; isNew: boolean }>()

/**
 * Generador determinístico ultra-rápido de código de referido (0 ms)
 * Garantiza que el mismo usuario + producto siempre tenga el mismo código
 */
export function generateDeterministicReferralCode(cleanUserId: string, productId: string): string {
  const raw = `${cleanUserId}_${productId}`.toLowerCase()
  let hash1 = 5381
  let hash2 = 52711
  for (let i = 0; i < raw.length; i++) {
    const char = raw.charCodeAt(i)
    hash1 = ((hash1 << 5) + hash1) ^ char
    hash2 = ((hash2 << 5) + hash2) ^ char
  }
  const part1 = Math.abs(hash1).toString(36).toUpperCase().padStart(4, '0').slice(-4)
  const part2 = Math.abs(hash2).toString(36).toUpperCase().padStart(4, '0').slice(-4)
  return `REF-${part1}${part2}`
}

/**
 * Genera un código único de referido para un producto de manera ultra rápida (<50 ms)
 * 1. Usa caché en memoria / localStorage si ya fue generado en la sesión (0 ms).
 * 2. Si ya existía en Firestore, reutiliza el código anterior sin crear uno nuevo.
 * 3. Si es nuevo, genera código determinístico O(1) y persiste en segundo plano.
 */
export async function generateReferralLink(
  productId: string,
  businessId: string,
  userId?: string,
  productName?: string,
  productImage?: string,
  businessName?: string,
  businessUsername?: string,
  productSlug?: string
): Promise<{ code: string; isNew: boolean }> {
  try {
    const rawUserId = String(userId || '').trim()
    const normPhone = normalizeEcuadorianPhone(rawUserId)
    const cleanUserId = normPhone || rawUserId || 'anon'
    const cacheKey = `${cleanUserId}_${productId}`

    // 1. RESPUESTA INSTANTÁNEA DESDE MEMORIA (0 ms)
    if (referralMemoryCache.has(cacheKey)) {
      return referralMemoryCache.get(cacheKey)!
    }

    // 2. RESPUESTA INSTANTÁNEA DESDE LOCALSTORAGE (0 ms)
    if (typeof window !== 'undefined') {
      try {
        const localCode = localStorage.getItem(`fuddi_ref_${cacheKey}`)
        if (localCode) {
          const res = { code: localCode, isNew: false }
          referralMemoryCache.set(cacheKey, res)
          return res
        }
      } catch {}
    }

    // ID de documento predecible y único en Firestore
    const safeDocId = `ref_${productId.replace(/[^a-zA-Z0-9_-]/g, '_')}_${cleanUserId.replace(/[^a-zA-Z0-9_-]/g, '_')}`
    const docRef = doc(db, 'referralLinks', safeDocId)

    // 3. Verificación rápida de link existente
    let resolvedCode: string | null = null
    let isNewLink = true

    if (userId) {
      try {
        // Intento 1: Lectura directa O(1) de documento determinístico
        const existingDirectSnap = await getDoc(docRef)
        if (existingDirectSnap.exists()) {
          const data = existingDirectSnap.data()
          resolvedCode = data.code
          isNewLink = false
        } else {
          // Intento 2: Buscar si existía un link previo con ID aleatorio para este producto
          const possibleIds = [rawUserId, cleanUserId, `+593${cleanUserId.slice(1)}`].filter(Boolean)
          const prodQuery = query(
            collection(db, 'referralLinks'),
            where('productId', '==', productId),
            limit(25)
          )
          const prodSnapshot = await getDocs(prodQuery)
          const legacyDoc = prodSnapshot.docs.find(d => {
            const data = d.data()
            if (!data.createdBy) return false
            const n = normalizeEcuadorianPhone(data.createdBy)
            return possibleIds.includes(data.createdBy) || (n && possibleIds.includes(n))
          })

          if (legacyDoc) {
            resolvedCode = legacyDoc.data().code
            isNewLink = false
          }
        }
      } catch (checkErr) {
        console.warn('Fast check fallback:', checkErr)
      }
    }

    // 4. Si no existía, generar código determinístico instantáneo
    if (!resolvedCode) {
      resolvedCode = generateDeterministicReferralCode(cleanUserId, productId)
      isNewLink = true
    }

    const result = { code: resolvedCode, isNew: isNewLink }

    // Guardar en caché inmediato (RAM + LocalStorage)
    referralMemoryCache.set(cacheKey, result)
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(`fuddi_ref_${cacheKey}`, resolvedCode)
      } catch {}
    }

    // 5. PERSISTENCIA EN SEGUNDO PLANO (Fire and forget, sin bloquear al usuario)
    const referralData = {
      code: resolvedCode,
      productId,
      businessId,
      productName: productName || null,
      productImage: productImage || null,
      businessName: businessName || null,
      businessUsername: businessUsername || null,
      productSlug: productSlug || null,
      createdBy: cleanUserId,
      createdAt: serverTimestamp(),
      clicks: 0,
      conversions: 0
    }

    setDoc(docRef, referralData, { merge: true }).catch(err => {
      console.error('Background setDoc referral link error:', err)
    })

    return result
  } catch (error) {
    console.error('❌ Error generating referral link:', error)
    const fallbackCode = `REF-${Math.random().toString(36).substring(2, 10).toUpperCase()}`
    return { code: fallbackCode, isNew: true }
  }
}

export async function getUserReferrals(userId: string | string[]): Promise<any[]> {
  try {
    const rawIds = Array.isArray(userId) ? userId : [userId]
    const idSet = new Set<string>()

    rawIds.filter(Boolean).forEach(id => {
      const str = String(id).trim()
      if (!str) return
      idSet.add(str)
      const norm = normalizeEcuadorianPhone(str)
      if (norm && /^09\d{8}$/.test(norm)) {
        idSet.add(norm)
        idSet.add(`593${norm.slice(1)}`)
        idSet.add(`+593${norm.slice(1)}`)
      }
    })

    const ids = Array.from(idSet)
    if (ids.length === 0) return []

    // Firestore permite 'in' con hasta 10 elementos
    const chunks: string[][] = []
    for (let i = 0; i < ids.length; i += 10) {
      chunks.push(ids.slice(i, i + 10))
    }

    const docMap = new Map<string, any>()
    for (const chunk of chunks) {
      const q = query(
        collection(db, 'referralLinks'),
        where('createdBy', 'in', chunk)
      )
      const snapshot = await getDocs(q)
      snapshot.docs.forEach(doc => {
        docMap.set(doc.id, {
          id: doc.id,
          ...doc.data()
        })
      })
    }

    const docs = Array.from(docMap.values())
    // Ordenar en memoria por createdAt desc para evitar dependencia de índices compuestos en Firestore
    docs.sort((a: any, b: any) => {
      const dateA = a.createdAt?.toDate ? a.createdAt.toDate() : a.createdAt ? new Date(a.createdAt) : new Date(0)
      const dateB = b.createdAt?.toDate ? b.createdAt.toDate() : b.createdAt ? new Date(b.createdAt) : new Date(0)
      return dateB.getTime() - dateA.getTime()
    })
    return docs
  } catch (error) {
    console.error('❌ Error getting user referrals:', error)
    return []
  }
}

/**
 * Verifica si un usuario ya tiene un link de referido para un producto
 */
export async function userHasReferralForProduct(userId: string, productId: string): Promise<boolean> {
  try {
    if (!userId) return false
    const userIds = await expandUserCreditIdentifiers([userId])
    const userLinks = await getUserReferrals(userIds)
    return userLinks.some(l => l.productId === productId)
  } catch (error) {
    console.error('Error checking user referral for product:', error)
    return false
  }
}

/**
 * Obtiene todos los productIds para los cuales un usuario ya generó un link de referido.
 * Reemplaza el patrón N+1 de llamar userHasReferralForProduct() por cada producto.
 * Una sola query Firestore en vez de N queries individuales.
 */
export async function getUserReferredProductIds(userId: string): Promise<Set<string>> {
  try {
    if (!userId) return new Set()
    const userIds = await expandUserCreditIdentifiers([userId])
    const userLinks = await getUserReferrals(userIds)
    const productIds = new Set<string>()
    userLinks.forEach(l => {
      if (l.productId) productIds.add(l.productId)
    })
    return productIds
  } catch (error) {
    console.error('Error getting user referred product ids:', error)
    return new Set()
  }
}

/**
 * Obtiene el conteo de personas que han recomendado un producto
 */
export async function getProductReferralCount(productId: string): Promise<number> {
  try {
    const q = query(
      collection(db, 'referralLinks'),
      where('productId', '==', productId)
    )
    const snapshot = await getDocs(q)
    return snapshot.size
  } catch (error) {
    console.error('Error getting product referral count:', error)
    return 0
  }
}

/**
 * Obtiene los contadores de recomendaciones para múltiples productos en una sola query
 */
export async function getProductsReferralCounts(productIds: string[]): Promise<Record<string, number>> {
  try {
    if (productIds.length === 0) return {}
    
    // Firestore 'in' query limita a 10 elementos, así que hacemos batches en paralelo
    const counts: Record<string, number> = {}
    const batches: string[][] = []
    
    for (let i = 0; i < productIds.length; i += 10) {
      batches.push(productIds.slice(i, i + 10))
    }

    const results = await Promise.all(
      batches.map(async (batch) => {
        const q = query(
          collection(db, 'referralLinks'),
          where('productId', 'in', batch)
        )
        const snapshot = await getDocs(q)
        
        // Contar por producto
        const productCounts: Record<string, number> = {}
        batch.forEach(id => productCounts[id] = 0)
        
        snapshot.docs.forEach(doc => {
          const data = doc.data()
          if (data.productId && productCounts.hasOwnProperty(data.productId)) {
            productCounts[data.productId]++
          }
        })
        return productCounts
      })
    )

    results.forEach(result => {
      Object.assign(counts, result)
    })
    
    return counts
  } catch (error) {
    console.error('Error getting products referral counts:', error)
    return {}
  }
}

/**
 * Obtiene todos los créditos de un usuario en todas las tiendas
 */
export async function getAllUserCredits(userId: string): Promise<any[]> {
  try {
    const q = query(
      collection(db, 'userCredits'),
      where('userId', '==', userId)
    )
    const snapshot = await getDocs(q)
    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }))
  } catch (error) {
    console.error('Error getting all user credits:', error)
    return []
  }
}

/**
 * Obtiene todos los créditos de todos los usuarios (Administrativo)
 */
export async function getAllUserCreditsGlobal(): Promise<any[]> {
  try {
    const q = query(collection(db, 'userCredits'), orderBy('totalCredits', 'desc'))
    const snapshot = await getDocs(q)
    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }))
  } catch (error) {
    console.error('Error getting global user credits:', error)
    return []
  }
}

/**
 * Obtiene todos los links de referido del sistema (Administrativo)
 */
export async function getAllReferralLinksGlobal(): Promise<any[]> {
  try {
    const q = query(collection(db, 'referralLinks'), orderBy('createdAt', 'desc'))
    const snapshot = await getDocs(q)
    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }))
  } catch (error) {
    console.error('Error getting global referral links:', error)
    return []
  }
}

/**
 * Obtiene todos los clientes registrados (Administrativo)
 */


/**
 * Registra un click en un link de referido
 */
export async function trackReferralClick(referralCode: string): Promise<void> {
  try {
    const q = query(
      collection(db, 'referralLinks'),
      where('code', '==', referralCode),
      limit(1)
    )
    const snapshot = await getDocs(q)

    if (!snapshot.empty) {
      const docRef = snapshot.docs[0].ref
      await updateDoc(docRef, {
        clicks: firestoreIncrement(1),
        lastUsedAt: serverTimestamp()
      })
    }
  } catch (error) {
    console.error('Error tracking referral click:', error)
  }
}

/**
 * Obtiene información de un link de referido por su código
 */
export async function getReferralByCode(code: string): Promise<any | null> {
  try {
    const q = query(
      collection(db, 'referralLinks'),
      where('code', '==', code),
      limit(1)
    )
    const snapshot = await getDocs(q)

    if (!snapshot.empty) {
      const doc = snapshot.docs[0]
      return {
        id: doc.id,
        ...doc.data()
      }
    }
    return null
  } catch (error) {
    console.error('Error getting referral by code:', error)
    return null
  }
}

/**
 * Obtiene las órdenes asociadas a un código de referido
 */
export async function getOrdersByReferralCode(referralCode: string): Promise<any[]> {
  try {
    const q = query(
      collection(db, 'orders'),
      where('referralCode', '==', referralCode)
    )
    const snapshot = await getDocs(q)
    const docs = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }))
    docs.sort((a: any, b: any) => {
      const dateA = a.createdAt?.toDate ? a.createdAt.toDate() : a.createdAt ? new Date(a.createdAt) : new Date(0)
      const dateB = b.createdAt?.toDate ? b.createdAt.toDate() : b.createdAt ? new Date(b.createdAt) : new Date(0)
      return dateB.getTime() - dateA.getTime()
    })
    return docs
  } catch (error) {
    console.error('Error getting orders by referral code:', error)
    return []
  }
}

/**
 * Obtiene el total de créditos acumulados de un usuario buscando por múltiples identificadores
 * (ID de usuario, celular y teléfono normalizado).
 */


export async function getUserCreditsFlexible(
  userIdentifiers: (string | undefined | null)[]
): Promise<{ available: number; referral: number; manual: number; docs: any[] }> {
  try {
    const ids = await expandUserCreditIdentifiers(userIdentifiers)

    if (ids.length === 0) return { available: 0, referral: 0, manual: 0, docs: [] }

    const snapshots = await Promise.all(
      ids.map(id => getDocs(query(collection(db, 'userCredits'), where('userId', '==', id))))
    )

    const docMap = new Map<string, any>()
    snapshots.forEach(snap => {
      snap.docs.forEach(d => {
        if (!docMap.has(d.id)) {
          docMap.set(d.id, { id: d.id, ref: d.ref, ...d.data() })
        }
      })
    })

    const allDocs = Array.from(docMap.values())

    let referral = 0
    let manual = 0

    allDocs.forEach(d => {
      referral += (d.availableCredits || 0)
      manual += (d.balance || 0)
    })

    return {
      available: Math.max(0, referral + manual),
      referral: Math.max(0, referral),
      manual: Math.max(0, manual),
      docs: allDocs
    }
  } catch (error) {
    console.error('Error in getUserCreditsFlexible:', error)
    return { available: 0, referral: 0, manual: 0, docs: [] }
  }
}

/**
 * Deduce créditos de la billetera del usuario buscando en todos los documentos asociados a sus identificadores.
 */
export async function useUserCreditsFlexible(
  userIdentifiers: (string | undefined | null)[],
  businessId: string,
  amount: number,
  orderId: string
): Promise<void> {
  try {
    const ids = await expandUserCreditIdentifiers(userIdentifiers)

    if (ids.length === 0) throw new Error('No se especificaron identificadores de usuario para descontar créditos')

    const snapshots = await Promise.all(
      ids.map(id => getDocs(query(collection(db, 'userCredits'), where('userId', '==', id))))
    )

    const docMap = new Map<string, any>()
    snapshots.forEach(snap => {
      snap.docs.forEach(d => {
        if (!docMap.has(d.id)) {
          docMap.set(d.id, { id: d.id, ref: d.ref, ...d.data() })
        }
      })
    })

    const docsWithBalance = Array.from(docMap.values()).filter(d => (d.availableCredits || 0) > 0 || (d.balance || 0) > 0)

    if (docsWithBalance.length === 0) {
      throw new Error('No se encontraron créditos disponibles para deducir')
    }

    let remainingToDeduct = amount

    for (const docItem of docsWithBalance) {
      if (remainingToDeduct <= 0) break

      const referralAvailable = docItem.availableCredits || 0
      const balanceAvailable = docItem.balance || 0

      let referralDeduction = 0
      let balanceDeduction = 0

      if (referralAvailable > 0) {
        referralDeduction = Math.min(referralAvailable, remainingToDeduct)
        remainingToDeduct -= referralDeduction
      }

      if (remainingToDeduct > 0 && balanceAvailable > 0) {
        balanceDeduction = Math.min(balanceAvailable, remainingToDeduct)
        remainingToDeduct -= balanceDeduction
      }

      if (referralDeduction > 0 || balanceDeduction > 0) {
        await updateDoc(docItem.ref, {
          availableCredits: firestoreIncrement(-referralDeduction),
          balance: firestoreIncrement(-balanceDeduction),
          usedCredits: firestoreIncrement(referralDeduction + balanceDeduction),
          updatedAt: serverTimestamp()
        })
      }
    }

    await addDoc(collection(db, 'walletTransactions'), {
      userId: ids[0],
      businessId,
      type: 'order_payment',
      amount: -amount,
      concept: `Pago de pedido ${orderId}`,
      referenceId: orderId,
      createdAt: serverTimestamp()
    })
  } catch (error) {
    console.error('Error using user credits flexible:', error)
    throw error
  }
}

/**
 * Obtiene o crea el registro de créditos de un usuario
 */
export async function getUserCredits(
  userId: string,
  businessId: string
): Promise<any | null> {
  try {
    const q = query(
      collection(db, 'userCredits'),
      where('userId', '==', userId),
      where('businessId', '==', businessId),
      limit(1)
    )
    const snapshot = await getDocs(q)

    if (!snapshot.empty) {
      const doc = snapshot.docs[0]
      return {
        id: doc.id,
        ...doc.data()
      }
    }

    // Crear nuevo registro si no existe
    const newCredits = {
      userId,
      businessId,
      totalCredits: 0,
      availableCredits: 0,
      usedCredits: 0,
      referrals: [],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }

    const docRef = await addDoc(collection(db, 'userCredits'), newCredits)
    return {
      id: docRef.id,
      ...newCredits,
      createdAt: new Date(),
      updatedAt: new Date()
    }
  } catch (error) {
    console.error('Error getting user credits:', error)
    return null
  }
}

/**
 * Acredita un crédito cuando una orden referida se completa
 */
export async function creditReferral(
  orderId: string,
  referralCode: string
): Promise<void> {
  try {
    // Obtener información del referido
    const referral = await getReferralByCode(referralCode)
    if (!referral || !referral.createdBy) {
      console.log('Referral not found or anonymous, skipping credit')
      return
    }

    // Obtener el negocio de la orden
    const orderDoc = await getDoc(doc(db, 'orders', orderId))
    if (!orderDoc.exists()) return

    const order = orderDoc.data()
    const businessId = order.businessId

    // VERIFICACIÓN ANTI AUTO-COMPRA:
    // No acreditar crédito si el cliente que compra es el mismo que generó el enlace de referido.
    const buyerRawIdentifiers = [
      order.clientId,
      order.userId,
      order.customerId,
      order.customer?.id,
      order.customerPhone,
      order.phone,
      order.customer?.phone,
      order.customer?.celular
    ].filter(Boolean) as string[]

    const [buyerIdentifiers, creatorIdentifiers] = await Promise.all([
      expandUserCreditIdentifiers(buyerRawIdentifiers),
      expandUserCreditIdentifiers([referral.createdBy])
    ])

    const isSelfPurchase = buyerIdentifiers.some(bId => creatorIdentifiers.includes(bId))

    if (isSelfPurchase) {
      console.log(`⚠️ [Referral] Auto-compra detectada. El comprador (${buyerRawIdentifiers.join(', ')}) es el mismo creador del enlace (${referral.createdBy}). No se acreditará recompensa.`)
      return
    }
    const businessName = await getBusinessNameForNotification(businessId)

    // Obtener o crear créditos del usuario
    const q = query(
      collection(db, 'userCredits'),
      where('userId', '==', referral.createdBy),
      where('businessId', '==', businessId),
      limit(1)
    )
    const snapshot = await getDocs(q)

    const referralRecord = {
      orderId,
      referralCode,
      creditAmount: 0.25,
      status: 'completed',
      createdAt: new Date(),
      completedAt: new Date()
    }

    if (!snapshot.empty) {
      // Actualizar créditos existentes
      const docRef = snapshot.docs[0].ref
      const currentData = snapshot.docs[0].data()
      const referrals = currentData.referrals || []

      // Evitar doble acreditación para la misma orden
      if (referrals.some((r: any) => r.orderId === orderId)) {
        return
      }

      await updateDoc(docRef, {
        totalCredits: firestoreIncrement(0.25),
        availableCredits: firestoreIncrement(0.25),
        referrals: [...referrals, referralRecord],
        updatedAt: serverTimestamp()
      })
    } else {
      // Crear nuevo registro de créditos
      await addDoc(collection(db, 'userCredits'), {
        userId: referral.createdBy,
        businessId,
        totalCredits: 0.25,
        availableCredits: 0.25,
        usedCredits: 0,
        referrals: [referralRecord],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      })
    }

    // Registrar la transacción de la billetera para auditoría e historial
    try {
      await addDoc(collection(db, 'walletTransactions'), {
        userId: referral.createdBy,
        businessId,
        type: 'referral_bonus',
        amount: 0.25,
        concept: `Bono por recomendación (Pedido ${orderId.slice(0, 8)})`,
        referenceId: orderId,
        createdBy: 'Sistema (Referidos)',
        createdAt: serverTimestamp()
      })
    } catch (txErr) {
      console.error('Error recording wallet transaction for referral:', txErr)
    }

    // Actualizar contador de conversiones en el link
    const linkQuery = query(
      collection(db, 'referralLinks'),
      where('code', '==', referralCode),
      limit(1)
    )
    const linkSnapshot = await getDocs(linkQuery)
    if (!linkSnapshot.empty) {
      await updateDoc(linkSnapshot.docs[0].ref, {
        conversions: firestoreIncrement(1),
        lastConversionAt: serverTimestamp()
      })
    }

    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://fuddi.shop'
    const bizUsername = referral.businessUsername || ''
    const pSlug = referral.productSlug || referral.productId || ''
    const refLink = bizUsername && pSlug
      ? `${origin}/${bizUsername}/${pSlug}?ref=${referralCode}`
      : (referralCode ? `${origin}/?ref=${referralCode}` : null)

    await createClientNotification({
      userId: referral.createdBy,
      type: 'referral_credit',
      title: 'Ganaste credito por recomendacion',
      message: `Tu link genero una venta en ${businessName}. Sumaste $0.25 para tu proxima compra.`,
      businessId,
      businessName: businessName || referral.businessName,
      orderId,
      referralCode,
      amount: 0.25,
      productName: referral.productName || undefined,
      productImage: referral.productImage || undefined,
      productId: referral.productId || undefined,
      businessUsername: bizUsername || undefined,
      productSlug: pSlug || undefined,
      referralLink: refLink || undefined
    })
  } catch (error) {
    console.error('Error crediting referral:', error)
    throw error
  }
}


// ============================================================================
// BILLETERA DIGITAL (WALLET)
// ============================================================================

/**
 * Acredita saldo manualmente a la billetera de un usuario.
 * Usado para devoluciones por entregas fallidas, bonos, etc.
 */
export async function addWalletBalance(
  userId: string,
  businessId: string,
  amount: number,
  concept: string,
  createdBy?: string,
  referenceId?: string
): Promise<void> {
  try {
    // 1. Registrar la transacción en walletTransactions
    await addDoc(collection(db, 'walletTransactions'), {
      userId,
      businessId,
      type: amount >= 0 ? 'balance_credit' : 'balance_debit',
      amount,
      concept,
      referenceId: referenceId || null,
      createdBy: createdBy || null,
      createdAt: serverTimestamp()
    })

    // 2. Actualizar o crear el doc de userCredits con el nuevo campo `balance`
    const q = query(
      collection(db, 'userCredits'),
      where('userId', '==', userId),
      where('businessId', '==', businessId),
      limit(1)
    )
    const snapshot = await getDocs(q)

    if (!snapshot.empty) {
      await updateDoc(snapshot.docs[0].ref, {
        balance: firestoreIncrement(amount),
        ...(amount > 0 ? { totalCredits: firestoreIncrement(amount) } : {}),
        updatedAt: serverTimestamp()
      })
    } else {
      await addDoc(collection(db, 'userCredits'), {
        userId,
        businessId,
        totalCredits: Math.max(0, amount),
        availableCredits: 0,
        usedCredits: 0,
        balance: amount,
        referrals: [],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      })
    }
  } catch (error) {
    console.error('Error adding wallet balance:', error)
    throw error
  }
}

/**
 * Deduce créditos de la billetera del usuario (prioriza referral credits sobre balance manual)
 */
export async function useUserCredits(
  userId: string,
  businessId: string,
  amount: number,
  orderId: string
): Promise<void> {
  try {
    const q = query(
      collection(db, 'userCredits'),
      where('userId', '==', userId),
      where('businessId', '==', businessId),
      limit(1)
    )
    const snapshot = await getDocs(q)

    if (snapshot.empty) throw new Error('No se encontraron créditos para el usuario')

    const creditRef = snapshot.docs[0].ref
    const creditData = snapshot.docs[0].data()

    const referralAvailable = creditData.availableCredits || 0
    const balanceAvailable = creditData.balance || 0

    let remainingToDeduct = amount
    let referralDeduction = 0
    let balanceDeduction = 0

    // 1. Deducir de créditos de referidos primero
    if (referralAvailable > 0) {
      referralDeduction = Math.min(referralAvailable, remainingToDeduct)
      remainingToDeduct -= referralDeduction
    }

    // 2. Deducir el resto del balance manual
    if (remainingToDeduct > 0) {
      balanceDeduction = Math.min(balanceAvailable, remainingToDeduct)
      remainingToDeduct -= balanceDeduction
    }

    // 3. Actualizar el documento de créditos
    await updateDoc(creditRef, {
      availableCredits: firestoreIncrement(-referralDeduction),
      balance: firestoreIncrement(-balanceDeduction),
      usedCredits: firestoreIncrement(amount),
      updatedAt: serverTimestamp()
    })

    // 4. Registrar la transacción
    await addDoc(collection(db, 'walletTransactions'), {
      userId,
      businessId,
      type: 'order_payment',
      amount: -amount,
      concept: `Pago de pedido ${orderId}`,
      referenceId: orderId,
      createdAt: serverTimestamp()
    })

  } catch (error) {
    console.error('Error using user credits:', error)
    throw error
  }
}

/**
 * Obtiene el historial de transacciones de la billetera de un usuario.
 * Si no se provee businessId, retorna transacciones de todos los negocios.
 */
export async function getWalletTransactions(
  userId: string,
  businessId?: string
): Promise<any[]> {
  try {
    let q
    if (businessId) {
      q = query(
        collection(db, 'walletTransactions'),
        where('userId', '==', userId),
        where('businessId', '==', businessId)
      )
    } else {
      q = query(
        collection(db, 'walletTransactions'),
        where('userId', '==', userId)
      )
    }
    const snapshot = await getDocs(q)
    const txs = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as any))
    return txs.sort((a: any, b: any) => {
      const dateA = a.createdAt?.toDate ? a.createdAt.toDate() : a.createdAt ? new Date(a.createdAt) : new Date(0)
      const dateB = b.createdAt?.toDate ? b.createdAt.toDate() : b.createdAt ? new Date(b.createdAt) : new Date(0)
      return dateB.getTime() - dateA.getTime()
    })
  } catch (error) {
    console.error('Error getting wallet transactions:', error)
    return []
  }
}

/**
 * Obtiene el historial global de transacciones de billeteras en el sistema (Administrativo).
 */
export async function getAllWalletTransactionsGlobal(limitCount: number = 100): Promise<any[]> {
  try {
    const q = query(
      collection(db, 'walletTransactions'),
      orderBy('createdAt', 'desc'),
      limit(limitCount)
    )
    const snapshot = await getDocs(q)
    return snapshot.docs.map(d => ({ id: d.id, ...d.data() } as any))
  } catch (error) {
    console.error('Error getting global wallet transactions:', error)
    return []
  }
}

/**
 * Debita saldo de la billetera cuando se usa en un pedido.
 * Prioriza el saldo acreditado (balance) antes que los créditos de referidos.
 */
export async function useWalletBalance(
  userId: string,
  businessId: string,
  amount: number,
  orderId: string
): Promise<void> {
  try {
    const q = query(
      collection(db, 'userCredits'),
      where('userId', '==', userId),
      where('businessId', '==', businessId),
      limit(1)
    )
    const snapshot = await getDocs(q)
    if (snapshot.empty) throw new Error('No wallet credits found')

    const creditDoc = snapshot.docs[0]
    const data = creditDoc.data()
    const currentBalance = data.balance || 0
    const currentAvailable = data.availableCredits || 0
    const totalAvailable = currentBalance + currentAvailable

    if (totalAvailable < amount) throw new Error('Saldo insuficiente en la billetera')

    // Deducir primero del balance manual, luego de créditos de referidos
    const deductFromBalance = Math.min(amount, currentBalance)
    const deductFromCredits = amount - deductFromBalance

    await updateDoc(creditDoc.ref, {
      balance: firestoreIncrement(-deductFromBalance),
      availableCredits: firestoreIncrement(-deductFromCredits),
      usedCredits: firestoreIncrement(amount),
      updatedAt: serverTimestamp()
    })

    // Registrar transacción de débito
    await addDoc(collection(db, 'walletTransactions'), {
      userId,
      businessId,
      type: 'debit',
      amount,
      concept: `Usado en pedido #${orderId}`,
      referenceId: orderId,
      createdBy: null,
      createdAt: serverTimestamp()
    })
  } catch (error) {
    console.error('Error using wallet balance:', error)
    throw error
  }
}


// ==========================================
// Funciones para Liquidaciones (Settlements)
// ==========================================


/**
 * Actualiza el estado de liquidación y/o el cobrador de una orden
 */
export async function updateOrderSettlementStatus(
  orderId: string,
  data: {
    paymentCollector?: 'fuddi' | 'store',
    paymentReceiver?: 'fuddi' | 'store',
    settlementStatus?: 'pending' | 'settled',
    settlementId?: string
  }
) {
  try {
    const orderRef = doc(db, 'orders', orderId)
    await updateDoc(orderRef, data)
  } catch (error) {
    console.error('Error updating order settlement status:', error)
    throw error
  }
}

/**
 * Crea una nueva liquidación y actualiza todas las órdenes relacionadas en lote
 */
export async function createSettlement(
  settlementData: Omit<Settlement, 'id' | 'createdAt'>,
  orderIds: string[]
): Promise<string> {
  try {
    const batch = writeBatch(db)

    // 1. Crear documento de Settlement
    const settlementRef = doc(collection(db, 'settlements'))
    batch.set(settlementRef, {
      ...settlementData,
      createdAt: serverTimestamp()
    })

    // 2. Actualizar todas las órdenes
    orderIds.forEach(orderId => {
      const orderRef = doc(db, 'orders', orderId)
      batch.update(orderRef, {
        settlementStatus: 'settled',
        settlementId: settlementRef.id
      })
    })

    // 3. Ejecutar batch
    await batch.commit()

    return settlementRef.id
  } catch (error) {
    console.error('Error creating settlement:', error)
    throw error
  }
}

export async function createDeliverySettlement(
  deliverySettlementData: {
    deliveryId: string
    startDate: Date
    endDate: Date
    totalOrders: number
    cashCollected: number
    deliveryEarnings: number
    netAmount: number
    status: 'pending' | 'completed'
    createdBy: string
  },
  orderIds: string[]
): Promise<string> {
  try {
    const batch = writeBatch(db)

    const settlementRef = doc(collection(db, 'deliverySettlements'))
    batch.set(settlementRef, {
      ...deliverySettlementData,
      createdAt: serverTimestamp()
    })

    orderIds.forEach(orderId => {
      const orderRef = doc(db, 'orders', orderId)
      batch.update(orderRef, {
        deliverySettlementStatus: 'settled',
        deliverySettlementId: settlementRef.id
      })
    })

    await batch.commit()
    return settlementRef.id
  } catch (error) {
    console.error('Error creating delivery settlement:', error)
    throw error
  }
}

/**
 * Obtener liquidaciones de un negocio
 */
export async function getSettlementsByBusiness(businessId: string): Promise<Settlement[]> {
  try {
    const q = query(
      collection(db, 'settlements'),
      where('businessId', '==', businessId),
      orderBy('createdAt', 'desc')
    )
    const snapshot = await getDocs(q)
    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      createdAt: toSafeDate(doc.data().createdAt),
      startDate: toSafeDate(doc.data().startDate),
      endDate: toSafeDate(doc.data().endDate)
    })) as Settlement[]
  } catch (error) {
    console.error('Error getting settlements:', error)
    return []
  }
}

/**
 * Obtener TODAS las liquidaciones (para admin)
 */
export async function getAllSettlements(): Promise<Settlement[]> {
  try {
    const q = query(
      collection(db, 'settlements'),
      orderBy('createdAt', 'desc')
    )
    const snapshot = await getDocs(q)
    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      createdAt: toSafeDate(doc.data().createdAt),
      startDate: toSafeDate(doc.data().startDate),
      endDate: toSafeDate(doc.data().endDate)
    })) as Settlement[]
  } catch (error) {
    console.error('Error getting all settlements:', error)
    return []
  }
}

// ============================================================================
// PLANTILLAS DE TELEGRAM
// ============================================================================

/**
 * Guardar o actualizar una plantilla de Telegram
 * Doc ID = `${recipient}_${event}` (ej: "store_new_order")
 */
export async function saveTelegramTemplate(
  recipient: string,
  event: string,
  template: string,
  buttons?: { text: string; type: string; value: string }[][]
): Promise<void> {
  try {
    const docId = `${recipient}_${event}`
    const docRef = doc(db, 'telegramTemplates', docId)
    const data: Record<string, unknown> = {
      recipient,
      event,
      template,
      updatedAt: serverTimestamp()
    }
    if (buttons !== undefined) {
      // Firestore doesn't support nested arrays, so flatten rows with a row index
      const flatButtons = buttons.flatMap((row, rowIndex) =>
        row.map(btn => ({ ...btn, row: rowIndex }))
      )
      data.buttons = flatButtons
    }
    await setDoc(docRef, data, { merge: true })
  } catch (error) {
    console.error('Error saving telegram template:', error)
    throw error
  }
}

/**
 * Obtener todas las plantillas de Telegram
 * Retorna { templates: { key: text }, buttons: { key: ActionButton[][] } }
 */
export async function getTelegramTemplates(): Promise<{
  templates: Record<string, string>
  buttons: Record<string, { text: string; type: string; value: string }[][]>
}> {
  try {
    const snapshot = await getDocs(collection(db, 'telegramTemplates'))
    const templates: Record<string, string> = {}
    const buttons: Record<string, { text: string; type: string; value: string }[][]> = {}
    snapshot.docs.forEach(d => {
      const data = d.data()
      const key = `${data.recipient}_${data.event}`
      templates[key] = data.template || ''
      if (data.buttons) {
        // Reconstruct 2D array from flat structure with row indices
        const flat = data.buttons as Array<{ text: string; type: string; value: string; row: number }>
        const rows: { text: string; type: string; value: string }[][] = []
        flat.forEach(btn => {
          const ri = btn.row ?? 0
          while (rows.length <= ri) rows.push([])
          rows[ri].push({ text: btn.text, type: btn.type, value: btn.value })
        })
        buttons[key] = rows
      }
    })
    return { templates, buttons }
  } catch (error) {
    console.error('Error getting telegram templates:', error)
    return { templates: {}, buttons: {} }
  }
}

/**
 * Obtener usuario autenticado esperando si es necesario
 */
function getCurrentUser(): Promise<any> {
  return new Promise((resolve, reject) => {
    const unsubscribe = auth.onAuthStateChanged(
      (user) => {
        unsubscribe()
        if (user) {
          resolve(user)
        } else {
          reject(new Error('Usuario no autenticado'))
        }
      },
      (error) => {
        unsubscribe()
        reject(error)
      }
    )
  })
}

/**
 * Enviar un mensaje broadcast a todos los clientes por Telegram
 */
export async function sendTelegramBroadcast(
  message: string,
  button?: {
    text: string
    url: string
  },
  scheduledAt?: string
): Promise<{
  success: boolean
  message?: string
  error?: string
  stats?: {
    total: number
    successful: number
    failed: number
  }
  errors?: Array<{ clientId?: string; chatId?: string; clientName?: string; error: string }>
}> {
  try {
    const currentUser = auth.currentUser
    if (!currentUser) {
      throw new Error('No autenticado: no hay un usuario activo.')
    }
    const token = await currentUser.getIdToken()

    const response = await fetch('/api/telegram/broadcast', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ message, button, scheduledAt })
    })

    if (!response.ok) {
      const errorData = await response.json()
      throw new Error(errorData.error || `HTTP ${response.status}`)
    }

    const result = await response.json()
    return result
  } catch (error) {
    console.error('Error sending telegram broadcast:', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Error desconocido'
    }
  }
}

export async function getTelegramBroadcasts(): Promise<any[]> {
  try {
    const q = query(collection(db, 'telegramBroadcasts'), orderBy('createdAt', 'desc'), limit(50))
    const snapshot = await getDocs(q)
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }))
  } catch (error) {
    console.error('Error fetching telegram broadcasts:', error)
    return []
  }
}

export async function deleteTelegramBroadcast(id: string): Promise<{ 
  success: boolean; 
  message?: string; 
  error?: string;
  stats?: { total: number; successful: number; failed: number };
  errors?: any[];
}> {
  try {
    const currentUser = auth.currentUser
    if (!currentUser) {
      throw new Error('No autenticado: no hay un usuario activo.')
    }
    const token = await currentUser.getIdToken()

    const response = await fetch(`/api/telegram/broadcast/${id}`, {
      method: 'DELETE',
      headers: {
        'Authorization': `Bearer ${token}`
      }
    })
    
    if (!response.ok) {
      const errorData = await response.json()
      throw new Error(errorData.error || `HTTP ${response.status}`)
    }
    
    return await response.json()
  } catch (error) {
    console.error('Error deleting telegram broadcast:', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Error desconocido'
    }
  }
}

export async function updateTelegramBroadcast(
  id: string,
  message: string,
  button?: { text: string; url: string },
  scheduledAt?: string
): Promise<{ 
  success: boolean; 
  message?: string; 
  error?: string;
  stats?: { total: number; successful: number; failed: number };
  errors?: any[];
}> {
  try {
    const currentUser = auth.currentUser
    if (!currentUser) {
      throw new Error('No autenticado: no hay un usuario activo.')
    }
    const token = await currentUser.getIdToken()

    const response = await fetch(`/api/telegram/broadcast/${id}`, {
      method: 'PUT',
      headers: { 
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ message, button, scheduledAt })
    })
    
    if (!response.ok) {
      const errorData = await response.json()
      throw new Error(errorData.error || `HTTP ${response.status}`)
    }
    
    return await response.json()
  } catch (error) {
    console.error('Error updating telegram broadcast:', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Error desconocido'
    }
  }
}

// ============================================================================
// PLANTILLAS DE WHATSAPP
// ============================================================================

/**
 * Guardar o actualizar una plantilla de WhatsApp
 * Doc ID = key (ej: "delivery_assignment")
 */
export async function saveWhatsAppTemplate(
  key: string,
  template: string
): Promise<void> {
  try {
    const docRef = doc(db, 'whatsAppTemplates', key)
    await setDoc(docRef, {
      key,
      template,
      updatedAt: serverTimestamp()
    }, { merge: true })
    if (cachedWhatsAppTemplates) {
      cachedWhatsAppTemplates[key] = template
    }
    if (typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem('fuddi_whatsapp_templates_cache')
        const current = raw ? JSON.parse(raw) : {}
        current[key] = template
        localStorage.setItem('fuddi_whatsapp_templates_cache', JSON.stringify(current))
      } catch {
        // ignore
      }
    }
  } catch (error) {
    console.error('Error saving WhatsApp template:', error)
    throw error
  }
}

let cachedWhatsAppTemplates: Record<string, string> | null = null
let cachedWhatsAppTemplatesTime = 0

/**
 * Obtener todas las plantillas de WhatsApp
 * Retorna { [key]: text }
 */
export async function getWhatsAppTemplates(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now()
  if (!forceRefresh && cachedWhatsAppTemplates && (now - cachedWhatsAppTemplatesTime < 10 * 60 * 1000)) {
    return cachedWhatsAppTemplates
  }
  try {
    const snapshot = await getDocs(collection(db, 'whatsAppTemplates'))
    const templates: Record<string, string> = {}
    snapshot.docs.forEach(d => {
      const data = d.data()
      if (data.key) {
        templates[data.key] = data.template || ''
      }
    })
    cachedWhatsAppTemplates = templates
    cachedWhatsAppTemplatesTime = now
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('fuddi_whatsapp_templates_cache', JSON.stringify(templates))
      } catch {
        // ignore
      }
    }
    return templates
  } catch (error) {
    console.error('Error getting WhatsApp templates:', error)
    return cachedWhatsAppTemplates || {}
  }
}

let cachedRecentOrders: any[] | null = null
let cachedRecentOrdersTime = 0

/**
 * Obtener órdenes recientes globales para cálculo de productos más vendidos
 */
export async function getRecentOrders(limitCount: number = 100): Promise<any[]> {
  const now = Date.now()
  if (cachedRecentOrders && (now - cachedRecentOrdersTime < 3 * 60 * 1000)) {
    return cachedRecentOrders.slice(0, limitCount)
  }

  try {
    const q = query(
      collection(db, 'orders'),
      orderBy('createdAt', 'desc'),
      limit(limitCount)
    )
    const snapshot = await getDocs(q)
    const orders = snapshot.docs.map(doc => {
      const data = doc.data()
      return {
        id: doc.id,
        ...data,
        createdAt: data.createdAt ? (typeof data.createdAt.toDate === 'function' ? data.createdAt.toDate() : new Date(data.createdAt)) : new Date()
      }
    })
    cachedRecentOrders = orders
    cachedRecentOrdersTime = now
    return orders
  } catch (error) {
    console.error('Error getting recent orders:', error)
    return []
  }
}


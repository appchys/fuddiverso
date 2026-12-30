import { collection, query, where, getDocs, limit } from 'firebase/firestore'
import { db } from './firebase'
import { normalizeEcuadorianPhone } from './validation'
import type { ClientPhoneHistoryEntry } from './database'

export interface ClientSearchResult {
  id: string
  celular: string
  nombres: string
  additionalPhones?: string[]
  phoneHistory?: ClientPhoneHistoryEntry[]
  fecha_de_registro?: string
  [key: string]: any
}

function normalizeSearchText(value: string): string {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function buildPhoneSearchVariants(rawPhone: string): string[] {
  const normalizedPhone = normalizeEcuadorianPhone(rawPhone)
  const clean = rawPhone.replace(/[\s\-\(\)]/g, '')
  const variants = new Set<string>()
  if (normalizedPhone) variants.add(normalizedPhone)
  if (clean) variants.add(clean)
  if (normalizedPhone.startsWith('0') && normalizedPhone.length === 10) {
    const rest = normalizedPhone.slice(1)
    variants.add(`+593${rest}`)
    variants.add(`593${rest}`)
    variants.add(rest)
    variants.add(`${normalizedPhone.slice(0, 3)} ${normalizedPhone.slice(3, 6)} ${normalizedPhone.slice(6)}`)
  } else if (normalizedPhone.startsWith('9') && normalizedPhone.length === 9) {
    variants.add(`0${normalizedPhone}`)
    variants.add(`+593${normalizedPhone}`)
    variants.add(`593${normalizedPhone}`)
  }
  return Array.from(variants).filter(Boolean).slice(0, 10)
}

/**
 * Buscar clientes por teléfono o nombre
 * @param searchTerm - Teléfono o nombre del cliente
 * @param searchType - 'phone', 'name', o 'auto' (intenta detectar automáticamente)
 * @returns Array de clientes que coincidan con la búsqueda
 */
export async function searchClients(
  searchTerm: string,
  searchType: 'phone' | 'name' | 'auto' = 'auto'
): Promise<ClientSearchResult[]> {
  if (!searchTerm || !searchTerm.trim()) {
    return []
  }

  const trimmedSearch = searchTerm.trim()

  // Detectar automáticamente si es teléfono o nombre
  let type = searchType
  if (type === 'auto') {
    // Si contiene solo dígitos y tiene longitud >= 7, probablemente es un teléfono
    type = /^\d{7,}$/.test(trimmedSearch.replace(/[\s\-\(\)+]/g, '')) ? 'phone' : 'name'
  }

  try {
    if (type === 'phone') {
      return await searchClientsByPhone(trimmedSearch)
    } else {
      return await searchClientsByName(trimmedSearch)
    }
  } catch (error) {
    console.error('Error searching clients:', error)
    return []
  }
}

/**
 * Buscar cliente por teléfono exacto (principal o adicional)
 * @param phone - Número de teléfono
 * @returns Array con el cliente encontrado o vacío
 */
async function searchClientsByPhone(phone: string): Promise<ClientSearchResult[]> {
  try {
    const normalizedPhone = normalizeEcuadorianPhone(phone)

    if (normalizedPhone.length < 9) {
      return []
    }

    const variants = buildPhoneSearchVariants(phone)
    if (variants.length === 0) return []

    const clientsRef = collection(db, 'clients')
    let snapshot = await getDocs(query(clientsRef, where('celular', 'in', variants), limit(1)))

    if (snapshot.empty) {
      snapshot = await getDocs(
        query(clientsRef, where('additionalPhones', 'array-contains-any', variants), limit(1))
      )
    }

    const clients: ClientSearchResult[] = []

    snapshot.forEach((doc) => {
      clients.push({
        id: doc.id,
        ...doc.data()
      } as ClientSearchResult)
    })

    return clients
  } catch (error) {
    console.error('Error searching client by phone:', error)
    return []
  }
}

/**
 * Buscar clientes por nombre (insensible a tildes) o coincidencia parcial en teléfonos (principal o adicionales)
 * @param name - Nombre o parte del nombre / dígitos del teléfono
 * @returns Array de clientes que coincidan
 */
async function searchClientsByName(name: string): Promise<ClientSearchResult[]> {
  try {
    const searchTerm = normalizeSearchText(name)
    const searchDigits = name.replace(/\D/g, '')

    if (searchTerm.length < 2 && searchDigits.length < 3) {
      return []
    }

    const clientsRef = collection(db, 'clients')
    const snapshot = await getDocs(clientsRef)

    const matchingClients: ClientSearchResult[] = []

    snapshot.forEach((doc) => {
      const data = doc.data() || {}
      const clientName = normalizeSearchText(data.nombres || '')
      const matchesName = searchTerm.length >= 2 && clientName.includes(searchTerm)

      let matchesPhone = false
      if (!matchesName && searchDigits.length >= 3) {
        const phones: string[] = [
          String(data.celular || ''),
          ...(Array.isArray(data.additionalPhones) ? data.additionalPhones.map((p: unknown) => String(p || '')) : []),
        ]
        matchesPhone = phones.some((p) => p.replace(/\D/g, '').includes(searchDigits))
      }

      if (matchesName || matchesPhone) {
        matchingClients.push({
          id: doc.id,
          ...data
        } as ClientSearchResult)
      }
    })

    // Ordenar resultados: primero los que comienzan con el término de búsqueda
    matchingClients.sort((a, b) => {
      const aNorm = normalizeSearchText(a.nombres || '')
      const bNorm = normalizeSearchText(b.nombres || '')
      const aStarts = searchTerm.length >= 2 && aNorm.startsWith(searchTerm)
      const bStarts = searchTerm.length >= 2 && bNorm.startsWith(searchTerm)

      if (aStarts && !bStarts) return -1
      if (!aStarts && bStarts) return 1

      // Si ambos empiezan igual, ordenar alfabéticamente
      return aNorm.localeCompare(bNorm)
    })

    // Limitar a 10 resultados máximo
    return matchingClients.slice(0, 10)
  } catch (error) {
    console.error('Error searching clients by name:', error)
    return []
  }
}

/**
 * Obtener un cliente por su ID
 * @param clientId - ID del cliente
 * @returns Cliente o null si no existe
 */
export async function getClientById(clientId: string): Promise<ClientSearchResult | null> {
  try {
    const clientsRef = collection(db, 'clients')
    const q = query(clientsRef, where('id', '==', clientId), limit(1))

    const snapshot = await getDocs(q)

    if (snapshot.empty) {
      return null
    }

    const doc = snapshot.docs[0]
    return {
      id: doc.id,
      ...doc.data()
    } as ClientSearchResult
  } catch (error) {
    console.error('Error getting client by ID:', error)
    return null
  }
}

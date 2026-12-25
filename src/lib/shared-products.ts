import { Business, Product } from '@/types'
import { getProductsByBusiness, getProductsByIds } from '@/lib/database'

/**
 * Indica si un negocio tiene configuradas tiendas aliadas mutuas o productos compartidos puntuales.
 */
export function hasSharedProductsConfig(business: Pick<Business, 'sharedPartnerBusinessIds' | 'sharedProductIds'> | null | undefined): boolean {
  if (!business) return false
  return Boolean(
    (business.sharedPartnerBusinessIds && business.sharedPartnerBusinessIds.length > 0) ||
    (business.sharedProductIds && business.sharedProductIds.length > 0)
  )
}

/**
 * Clave estable para dependencias de useEffect según la configuración de productos compartidos.
 */
export function getSharedProductsConfigKey(business: Pick<Business, 'id' | 'sharedPartnerBusinessIds' | 'sharedProductIds' | 'excludedSharedProductIds'> | null | undefined): string {
  if (!business) return ''
  const partners = [...(business.sharedPartnerBusinessIds || [])].sort().join(',')
  const legacy = [...(business.sharedProductIds || [])].sort().join(',')
  const excluded = [...(business.excludedSharedProductIds || [])].sort().join(',')
  return `${partners}|${legacy}|${excluded}`
}

/**
 * Resuelve todos los productos compartidos que debe mostrar una tienda:
 * - Todos los productos de sus tiendas aliadas (`sharedPartnerBusinessIds`)
 * - Más cualquier producto puntual legado (`sharedProductIds`)
 * - Menos los productos excluidos manualmente (`excludedSharedProductIds`)
 * Deduplicados por `product.id` y sin incluir productos propios.
 */
export async function getResolvedSharedProductsForBusiness(
  business: Pick<Business, 'id' | 'sharedPartnerBusinessIds' | 'sharedProductIds' | 'excludedSharedProductIds'>
): Promise<Product[]> {
  const partnerIds = Array.from(
    new Set((business.sharedPartnerBusinessIds || []).filter(id => id && id !== business.id))
  )
  const legacyIds = Array.from(
    new Set((business.sharedProductIds || []).filter(Boolean))
  )

  if (partnerIds.length === 0 && legacyIds.length === 0) {
    return []
  }

  const excludedSet = new Set(business.excludedSharedProductIds || [])

  const [partnerProductsArrays, legacyProducts] = await Promise.all([
    partnerIds.length > 0
      ? Promise.all(
          partnerIds.map(partnerId =>
            getProductsByBusiness(partnerId).catch(err => {
              console.error(`Error loading partner products for ${partnerId}:`, err)
              return [] as Product[]
            })
          )
        )
      : Promise.resolve([] as Product[][]),
    legacyIds.length > 0
      ? getProductsByIds(legacyIds).catch(err => {
          console.error('Error loading legacy shared products:', err)
          return [] as Product[]
        })
      : Promise.resolve([] as Product[])
  ])

  const seen = new Set<string>()
  const resolved: Product[] = []

  const addIfAllowed = (prod: Product) => {
    if (!prod || !prod.id) return
    if (prod.businessId === business.id) return
    if (excludedSet.has(prod.id)) return
    if (seen.has(prod.id)) return
    seen.add(prod.id)
    resolved.push(prod)
  }

  for (const list of partnerProductsArrays) {
    for (const prod of list) {
      addIfAllowed(prod)
    }
  }
  for (const prod of legacyProducts) {
    addIfAllowed(prod)
  }

  return resolved
}

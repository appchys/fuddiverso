import { Business, Product } from '@/types'
import { getPackagingFee, getProductPublicPrice } from '@/lib/price-utils'
import { filterAvailableStoreProducts } from '@/lib/stock-utils'
import type { IngredientStockSummary } from '@/lib/database'

export interface SuggestedStoreItem {
  id: string
  name: string
  username: string
  image?: string
  description?: string
}

/**
 * Prepara los productos visibles de una tienda combinando productos propios
 * y productos compartidos de tiendas aliadas (si existen).
 * Módulo isomórfico puro sin dependencias de Firebase.
 */
export function prepareStoreProducts(
  targetBiz: Business,
  productsData: Product[],
  sharedProducts: Product[] = [],
  ownerBizs: Business[] = [],
  stockMap?: Map<string, IngredientStockSummary>
): Product[] {
  const storePackagingFee = getPackagingFee(targetBiz)

  const initialAvailable = filterAvailableStoreProducts(productsData, stockMap).map((product) => ({
    ...product,
    packagingFee: storePackagingFee,
  }))

  if (!sharedProducts || sharedProducts.length === 0) {
    return initialAvailable
  }

  const ownerMap = new Map<string, Business>()
  for (const biz of ownerBizs) {
    if (biz?.id) ownerMap.set(biz.id, biz)
  }

  const availableShared = filterAvailableStoreProducts(sharedProducts)
    .filter((p) => {
      const ownerBiz = ownerMap.get(p.businessId)
      if (!ownerBiz || ownerBiz.isHidden || ownerBiz.isActive === false) return false
      return true
    })
    .map((p) => {
      const ownerBiz = ownerMap.get(p.businessId)
      return {
        ...p,
        category: 'Compartidos',
        isShared: true,
        packagingFee: ownerBiz ? getPackagingFee(ownerBiz) : storePackagingFee,
        variants: p.variants,
        originalBusinessId: p.businessId,
        originalBusinessName: ownerBiz?.name || 'Otra tienda',
        originalBusinessImage: ownerBiz?.image || undefined,
      } as Product
    })

  return [...initialAvailable, ...availableShared]
}

/**
 * Calcula el precio público mínimo entre las variantes disponibles de un producto.
 */
export function getMinVariantPrice(variants: any[] | undefined, packagingFee: number): number {
  if (!variants || !Array.isArray(variants) || variants.length === 0) return 0
  const available = variants.filter((v: any) => v.isAvailable !== false)
  const list = available.length > 0 ? available : variants
  const prices = list
    .map((v: any) => getProductPublicPrice(v, packagingFee))
    .filter((p) => !Number.isNaN(p) && p > 0)
  return prices.length > 0 ? Math.min(...prices) : 0
}

/**
 * Agrupa productos disponibles por categoría respetando el orden maestro del negocio.
 */
export function groupStoreProductsByCategory(
  products: Product[],
  businessCategories?: string[]
): Record<string, Product[]> {
  const result: Record<string, Product[]> = {}
  const availableProducts = products.filter((product) => product.isAvailable !== false)
  if (availableProducts.length === 0) return result

  const master = businessCategories || []
  const fromProducts = Array.from(
    new Set(availableProducts.map((p) => p.category).filter(Boolean))
  ) as string[]
  const extras = fromProducts.filter((c) => !master.includes(c))
  const categoryOrder = [...master, ...extras]

  if (
    availableProducts.some((p) => !p.category || p.category === 'Sin categoría') &&
    !categoryOrder.includes('Sin categoría')
  ) {
    categoryOrder.push('Sin categoría')
  }

  for (const category of categoryOrder) {
    const categoryProducts = availableProducts
      .filter((p) => {
        if (category === 'Sin categoría') return !p.category || p.category === 'Sin categoría'
        return p.category === category
      })
      .sort((a, b) => {
        const orderA = a.order ?? 0
        const orderB = b.order ?? 0
        if (orderA !== orderB) return orderA - orderB

        const dateA =
          a.createdAt instanceof Date
            ? a.createdAt.getTime()
            : a.createdAt
              ? new Date(a.createdAt as any).getTime()
              : 0
        const dateB =
          b.createdAt instanceof Date
            ? b.createdAt.getTime()
            : b.createdAt
              ? new Date(b.createdAt as any).getTime()
              : 0
        return dateB - dateA
      })

    if (categoryProducts.length > 0) {
      result[category] = categoryProducts
    }
  }

  return result
}

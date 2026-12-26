import { Product, ProductVariant, Ingredient } from '@/types'
import type { IngredientStockSummary } from '@/lib/database'
import { parseVariantUnitCount } from '@/lib/combo-utils'

/**
 * Normaliza nombres de ingredientes para matching consistente
 */
export function normalizeIngredientName(name: string): string {
  return (name || '').toLowerCase().trim()
}

/**
 * Obtiene la lista de ingredientes que corresponden a una variante o producto base
 */
export function getIngredientsForVariant(
  product: Product,
  variant?: ProductVariant
): Ingredient[] {
  if (variant && variant.ingredients && variant.ingredients.length > 0) {
    return variant.ingredients
  }

  // Fallback: si la variante no tiene ingredientes propios, pero el producto tiene ingredientes base,
  // verificar si el nombre de la variante define una cantidad multiplicadora (ej: "12 wantancitos", "20 wantancitos", "3 unid")
  if (variant && product.ingredients && product.ingredients.length > 0) {
    const { multiplier } = parseVariantUnitCount(variant.name || '')
    if (multiplier > 1) {
      return product.ingredients.map(ing => ({
        ...ing,
        quantity: (Number(ing.quantity) || 1) * multiplier
      }))
    }
  }

  return product.ingredients || []
}

/**
 * Evalúa si una variante específica (o el producto base) tiene disponibilidad según sus ingredientes limitados
 */
export function checkVariantStockAvailability(
  product: Product,
  variant: ProductVariant | undefined,
  stockMap: Map<string, IngredientStockSummary>
): {
  isAvailableByStock: boolean
  hasLimitedIngredients: boolean
  outOfStockIngredients: string[]
  limitedIngredients: Array<{
    name: string
    requiredQty: number
    currentStock: number
    minStock: number
  }>
} {
  const ingredients = getIngredientsForVariant(product, variant)
  const limitedIngredients: Array<{
    name: string
    requiredQty: number
    currentStock: number
    minStock: number
  }> = []
  const outOfStockIngredients: string[] = []

  for (const ing of ingredients) {
    const rawName = ing.name || (ing as any).ingredientName || ''
    if (!rawName) continue

    const normName = normalizeIngredientName(rawName)
    let itemStock = stockMap.get(normName)

    // Búsqueda flexible si no coincide exacto por minúsculas (ej. plurales o pequeñas variaciones)
    if (!itemStock && stockMap.size > 0) {
      for (const [key, value] of stockMap.entries()) {
        if (key === normName || key.startsWith(normName) || normName.startsWith(key)) {
          itemStock = value
          break
        }
      }
    }

    if (itemStock && itemStock.isStockLimited) {
      const min = itemStock.minStock ?? 0
      const current = itemStock.currentStock ?? 0
      const required = Number(ing.quantity || (ing as any).qty || (ing as any).amount) || 1
      limitedIngredients.push({
        name: rawName,
        requiredQty: required,
        currentStock: current,
        minStock: min
      })

      // Evaluación de disponibilidad por stock:
      // 1. Si el stock actual ya está en o por debajo del mínimo seguro: agotado
      // 2. Si el stock físico es menor al requerido para esta variante: agotado
      // 3. Si min > 0 y tras preparar la variante el stock restante quedaría por debajo del mínimo seguro (current - required < min): agotado
      // 4. Si min === 0 y la variante requiere más de 1 unidad y agota la totalidad del stock (remaining <= 0 && required > 1): agotado
      const remaining = current - required
      const isOutOfStock = current <= min || current < required || (min > 0 ? remaining < min : (remaining <= 0 && required > 1))

      if (isOutOfStock) {
        outOfStockIngredients.push(rawName)
      }
    }
  }

  const hasLimitedIngredients = limitedIngredients.length > 0
  const isAvailableByStock = !hasLimitedIngredients || outOfStockIngredients.length === 0

  return {
    isAvailableByStock,
    hasLimitedIngredients,
    outOfStockIngredients,
    limitedIngredients
  }
}

function readDirectNumericStock(entity: Record<string, any> | undefined | null): number | null {
  if (!entity || typeof entity !== 'object') return null
  const candidateKeys = ['stock', 'stockUnits', 'availableStock', 'currentStock', 'stockQuantity']
  for (const key of candidateKeys) {
    const raw = entity[key]
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return Math.max(0, Math.floor(raw))
    }
    if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) {
      return Math.max(0, Math.floor(Number(raw)))
    }
  }
  return null
}

/**
 * Calcula cuántas unidades vendibles quedan disponibles de un producto o variante.
 * Combina cualquier campo numérico directo de stock en el producto/variante con los
 * ingredientes de stock limitado de `stockMap`.
 * Devuelve `availableUnits: null` cuando el producto/variante no tiene límite de stock.
 */
export function getAvailableStockUnits(
  product: Product,
  variant: ProductVariant | undefined,
  stockMap: Map<string, IngredientStockSummary>
): {
  availableUnits: number | null
  limitingIngredients: Array<{
    name: string
    requiredQty: number
    currentStock: number
    minStock: number
    maxUnits: number
  }>
} {
  let availableUnits: number | null = null

  const directStock = variant
    ? readDirectNumericStock(variant as Record<string, any>)
    : readDirectNumericStock(product as Record<string, any>)

  if (directStock !== null) {
    availableUnits = directStock
  }

  const limitingIngredients: Array<{
    name: string
    requiredQty: number
    currentStock: number
    minStock: number
    maxUnits: number
  }> = []

  if (stockMap.size > 0) {
    const vCheck = checkVariantStockAvailability(product, variant, stockMap)
    for (const ing of vCheck.limitedIngredients) {
      const current = Number(ing.currentStock) || 0
      const min = Number(ing.minStock) || 0
      const required = Math.max(0.0001, Number(ing.requiredQty) || 1)

      let maxUnits = 0
      if (current > min && current >= required) {
        if (min > 0) {
          maxUnits = Math.max(0, Math.floor((current - min) / required))
        } else if (required > 1) {
          // Consistente con checkVariantStockAvailability: con min === 0 y required > 1
          // se exige dejar remaining > 0.
          maxUnits = Math.max(0, Math.floor((current - 1) / required))
        } else {
          maxUnits = Math.max(0, Math.floor(current / required))
        }
      }

      limitingIngredients.push({
        name: ing.name,
        requiredQty: required,
        currentStock: current,
        minStock: min,
        maxUnits,
      })

      availableUnits = availableUnits === null ? maxUnits : Math.min(availableUnits, maxUnits)
    }
  }

  return {
    availableUnits,
    limitingIngredients,
  }
}

export interface ProductStockEvaluation {
  isAvailableByStock: boolean
  hasLimitedIngredients: boolean
  outOfStockIngredients: string[]
  availableVariants: ProductVariant[]
  outOfStockVariants: Array<{
    variant: ProductVariant
    outOfStockIngredients: string[]
  }>
}

/**
 * Evalúa el stock completo de un producto y todas sus variantes/combos
 */
export function evaluateProductStock(
  product: Product,
  stockMap: Map<string, IngredientStockSummary>
): ProductStockEvaluation {
  const hasVariants = Boolean(product.variants && product.variants.length > 0)

  if (hasVariants && product.variants) {
    const availableVariants: ProductVariant[] = []
    const outOfStockVariants: Array<{
      variant: ProductVariant
      outOfStockIngredients: string[]
    }> = []
    const allOutOfStockIngs: string[] = []
    let hasAnyLimited = false

    for (const variant of product.variants) {
      const result = checkVariantStockAvailability(product, variant, stockMap)
      if (result.hasLimitedIngredients) {
        hasAnyLimited = true
      }

      // La variante debe ocultarse/bloquearse si sus ingredientes limitados están agotados
      // O si tiene autoHideByStock / hereda del producto
      const isVariantAutoHide = result.hasLimitedIngredients
        || variant.autoHideByStock === true
        || product.autoHideByStock === true

      const isVariantInStock = isVariantAutoHide ? result.isAvailableByStock : true
      const isVariantEffectivelyAvailable = isVariantInStock && variant.isAvailable !== false

      if (isVariantEffectivelyAvailable) {
        availableVariants.push(variant)
      } else {
        outOfStockVariants.push({
          variant,
          outOfStockIngredients: result.outOfStockIngredients
        })
        if (!result.isAvailableByStock) {
          allOutOfStockIngs.push(...result.outOfStockIngredients)
        }
      }
    }

    // Para combos: si es combo y se requiere un mínimo de opciones (minComboItems),
    // el combo solo está disponible si hay al menos minComboItems variantes disponibles
    const minRequired = product.isCombo ? (product.minComboItems || 1) : 1
    const isAvailableByStock = availableVariants.length >= (product.isCombo ? minRequired : 1)

    return {
      isAvailableByStock,
      hasLimitedIngredients: hasAnyLimited,
      outOfStockIngredients: Array.from(new Set(allOutOfStockIngs)),
      availableVariants,
      outOfStockVariants
    }
  }

  // Producto sin variantes
  const result = checkVariantStockAvailability(product, undefined, stockMap)
  return {
    isAvailableByStock: result.isAvailableByStock,
    hasLimitedIngredients: result.hasLimitedIngredients,
    outOfStockIngredients: result.outOfStockIngredients,
    availableVariants: [],
    outOfStockVariants: []
  }
}

/**
 * Determina si una variante está controlada por stock automático
 * (ya sea por configuración propia o heredada del producto padre).
 */
export function isVariantAutoHideByStock(
  product: Pick<Product, 'autoHideByStock'>,
  variant: Pick<ProductVariant, 'autoHideByStock'>
): boolean {
  return Boolean(product.autoHideByStock || variant.autoHideByStock)
}

/**
 * Determina si una variante está disponible usando los campos persistidos en Firestore.
 */
export function isVariantPersistedAvailable(
  product: Pick<Product, 'autoHideByStock'>,
  variant: ProductVariant
): boolean {
  if (!variant) return false
  if (variant.isAvailable === false || (variant as any).isAvailable === 'false') return false
  if (isVariantAutoHideByStock(product, variant) && variant.isStockAvailable === false) {
    return false
  }
  return true
}

/**
 * Determina si un producto debe estar visible en la tienda del cliente.
 * Si se provee `stockMap`, evalúa en tiempo real; si no, usa los campos `isStockAvailable` persistidos.
 */
export function isProductVisibleInStore(
  product: Product,
  stockMap?: Map<string, IngredientStockSummary>
): boolean {
  if (!product) return false
  if (product.isAvailable === false || (product as any).isAvailable === 'false') return false

  if (stockMap && stockMap.size > 0) {
    if (product.autoHideByStock) {
      return evaluateProductStock(product, stockMap).isAvailableByStock
    }
    if (product.variants && product.variants.length > 0) {
      const evaluation = evaluateProductStock(product, stockMap)
      const hasAnyAvailable = product.variants.some(v => {
        if (v.isAvailable === false || (v as any).isAvailable === 'false') return false
        if (!v.autoHideByStock) return true
        return evaluation.availableVariants.some(av => av.id === v.id || av.name === v.name)
      })
      if (!hasAnyAvailable) return false
    }
    return true
  }

  // Modo rápido usando estado persistido en Firestore
  if (product.autoHideByStock && product.isStockAvailable === false) {
    return false
  }

  if (product.variants && product.variants.length > 0) {
    const availableVariants = product.variants.filter(v => isVariantPersistedAvailable(product, v))
    const minRequired = product.isCombo ? (product.minComboItems || 1) : 1
    if (availableVariants.length < minRequired) {
      return false
    }
  }

  return true
}

/**
 * Filtra una lista de productos y sus variantes disponibles para mostrar al cliente.
 * Fuente única de verdad para StorePageClient, páginas de producto y listas públicas.
 */
export function filterAvailableStoreProducts(
  products: Product[],
  stockMap?: Map<string, IngredientStockSummary>
): Product[] {
  const hasStockMap = Boolean(stockMap && stockMap.size > 0)

  return products
    .filter(product => isProductVisibleInStore(product, stockMap))
    .map(product => {
      if (!product.variants || product.variants.length === 0) {
        return product
      }

      let availableVariants: ProductVariant[]
      if (hasStockMap) {
        const evaluation = evaluateProductStock(product, stockMap!)
        availableVariants = product.variants.filter(v => {
          if (v.isAvailable === false || (v as any).isAvailable === 'false') return false
          if (!isVariantAutoHideByStock(product, v)) return true
          return evaluation.availableVariants.some(av => av.id === v.id || av.name === v.name)
        })
      } else {
        availableVariants = product.variants.filter(v => isVariantPersistedAvailable(product, v))
      }

      return {
        ...product,
        variants: availableVariants
      }
    })
    .filter(product => {
      const original = products.find(p => p.id === product.id)
      if (original?.variants && original.variants.length > 0) {
        const minRequired = product.isCombo ? (product.minComboItems || 1) : 1
        return Boolean(product.variants && product.variants.length >= minRequired)
      }
      return true
    })
}

/**
 * Determina si un producto debe estar visible considerando su configuración autoHideByStock
 */
export function isProductEffectivelyAvailable(
  product: Product,
  stockMap?: Map<string, IngredientStockSummary>
): boolean {
  return isProductVisibleInStore(product, stockMap)
}

/**
 * Determina si un ítem en el carrito está efectivamente disponible (combinando disponibilidad manual y control por stock)
 */
export function isCartItemEffectivelyAvailable(
  item: any,
  allProducts: Product[],
  stockMap?: Map<string, IngredientStockSummary>
): boolean {
  if (!item) return false
  if (item.esPremio || item.qrCodeId || item.id === 'premio-especial-auto' || item.productId === 'premio-especial-auto') return true
  if (!allProducts || allProducts.length === 0) return true // Si aún no han cargado productos de la BD, no bloquear preventivamente

  const rawId = item.productId || item.id || ''
  const baseId = typeof rawId === 'string' && rawId.includes('-') ? rawId.split('-')[0] : rawId

  const dbProduct = allProducts.find(p => p.id === (item.productId || item.id))
    ?? allProducts.find(p => typeof item.id === 'string' && item.id.startsWith(p.id + '-'))
    ?? allProducts.find(p => p.id === baseId)

  if (!dbProduct) {
    // Si el ítem pertenece a otra tienda (producto compartido) y allProducts solo tiene
    // los productos de la tienda actual, no marcarlo falsamente como no disponible.
    if (
      (item.originalBusinessId && !allProducts.some(p => p.businessId === item.originalBusinessId)) ||
      item.isShared === true ||
      item.category === 'Compartidos'
    ) {
      return true
    }
    return false
  }
  if (dbProduct.isAvailable === false) return false

  // 1. Verificar si alguna opción seleccionada fue desactivada manualmente
  if (dbProduct.optionGroups && dbProduct.optionGroups.length > 0 && typeof item.variantName === 'string') {
    for (const group of dbProduct.optionGroups) {
      if (!group.options) continue
      for (const opt of group.options) {
        if (opt.isAvailable === false && item.variantName.includes(opt.name)) {
          return false
        }
      }
    }
  }

  const hasDbVariants = Boolean(dbProduct.variants && Array.isArray(dbProduct.variants) && dbProduct.variants.length > 0)
  const isComboItem = Boolean(
    item.isCombo ||
    dbProduct.isCombo ||
    (typeof item.variantName === 'string' && item.variantName.trim().toLowerCase().startsWith('combo:'))
  )

  // 2. Evaluar variantes (solo cuando no es combo)
  if (item.variantName && !isComboItem) {
    if (hasDbVariants) {
      const baseVariantName = extractBaseVariantName(item.variantName)
      const rawVariantName = item.variantName.trim()
      const rawLower = rawVariantName.toLowerCase()
      const baseLower = baseVariantName.toLowerCase()
      const variantId = item.variantId || (typeof item.variant === 'object' ? item.variant?.id : undefined)

      const variant = dbProduct.variants!.find(v => {
        const vName = (v.name || '').trim()
        const vLower = vName.toLowerCase()
        const vBaseLower = extractBaseVariantName(vName).toLowerCase()
        return (
          (variantId && v.id === variantId) ||
          vLower === rawLower ||
          (baseLower && (vLower === baseLower || vBaseLower === baseLower)) ||
          rawLower.startsWith(`${vLower} (`)
        )
      })

      if (variant) {
        if (variant.isAvailable === false) return false

        const isVariantAutoHide = isVariantAutoHideByStock(dbProduct, variant)
        if (isVariantAutoHide) {
          if (stockMap && stockMap.size > 0) {
            const variantStock = checkVariantStockAvailability(dbProduct, variant, stockMap)
            if (!variantStock.isAvailableByStock) return false
          } else if (variant.isStockAvailable === false || dbProduct.isStockAvailable === false) {
            return false
          }
        }
        return true
      } else {
        // No se encontró variante coincidente en la BD:
        // Verificar si variantName corresponde únicamente a opciones/modificadores seleccionados
        const isOptionsOnly = dbProduct.optionGroups?.some(g => {
          const gName = (g?.name || '').toLowerCase()
          return (
            (gName && (rawLower.startsWith(gName + ':') || rawLower.includes(gName + ':'))) ||
            rawLower.startsWith('opción:') ||
            rawLower.startsWith('opcion:')
          )
        })

        // Si NO son opciones, era una variante real que fue eliminada de la BD
        if (!isOptionsOnly) {
          return false
        }
      }
    }
    // Si el producto no tiene variantes (o variantName son únicamente opciones), evaluar el producto base
  }

  // 3. Evaluar producto base o combo
  if (dbProduct.autoHideByStock) {
    if (stockMap && stockMap.size > 0) {
      const evaluation = evaluateProductStock(dbProduct, stockMap)
      if (!evaluation.isAvailableByStock) return false
    } else if (dbProduct.isStockAvailable === false) {
      return false
    }
  }

  return true
}

/**
 * Extrae el nombre base de la variante limpiando opciones o modificadores entre paréntesis.
 * Ej: "Grande (Salsas: Ajo, Picante)" -> "Grande"
 */
export function extractBaseVariantName(variantStr?: string | null): string {
  if (!variantStr || typeof variantStr !== 'string') return ''
  const trimmed = variantStr.trim()
  if (trimmed.startsWith('Combo:')) return ''
  const match = trimmed.match(/^([^(]+)\s*\(/)
  if (match && match[1]) {
    return match[1].trim()
  }
  return trimmed
}

/**
 * Agrupa y consolida una lista de ingredientes sumando cantidades de ingredientes con el mismo nombre normalizado.
 */
export function consolidateIngredients(ingredients: Ingredient[]): Ingredient[] {
  const map = new Map<string, Ingredient>()
  for (const ing of ingredients) {
    if (!ing || !ing.name) continue
    const key = normalizeIngredientName(ing.name)
    const existing = map.get(key)
    const qty = Number(ing.quantity) || 1
    if (existing) {
      existing.quantity = (Number(existing.quantity) || 0) + qty
    } else {
      map.set(key, { ...ing, quantity: qty })
    }
  }
  return Array.from(map.values())
}

/**
 * Resuelve la lista de ingredientes correspondientes a un ítem de orden o carrito.
 * Prioridad:
 * 1. Si el ítem ya trae ingredientes resueltos en su snapshot (item.ingredients > 0), los usa.
 * 2. Si es combo y tiene comboSelection, desglosa los ingredientes de cada variante multiplicados por su respectiva cantidad en la selección.
 * 2.1 Fallback si es combo pero solo se tiene el desglose en el texto de la variante (ej: "Combo: 15 Wantancitos, 9 Tequeños").
 * 3. Si tiene variante (o variantName / variantId), busca en product.variants (por nombre exacto, ID o nombre base) y extrae sus ingredientes.
 * 4. Fallback a ingredientes del producto base (product.ingredients).
 */
export function resolveItemIngredients(
  item: any,
  product?: Product,
  rewardSettings?: { ingredients?: Ingredient[] }
): Ingredient[] {
  if (!item) return []

  // 1. Snapshot directo en el ítem (si ya fue resuelto previamente)
  if (Array.isArray(item.ingredients) && item.ingredients.length > 0) {
    return consolidateIngredients(item.ingredients)
  }

  // 1.1 Si es el premio automático especial o un premio y se provee rewardSettings
  const isPremioAuto = item.id === 'premio-especial-auto' || item.productId === 'premio-especial-auto' || item.esPremio
  if (isPremioAuto) {
    if (rewardSettings?.ingredients && Array.isArray(rewardSettings.ingredients) && rewardSettings.ingredients.length > 0) {
      return rewardSettings.ingredients
    }
    if (item.rewardSettings?.ingredients && Array.isArray(item.rewardSettings.ingredients) && item.rewardSettings.ingredients.length > 0) {
      return item.rewardSettings.ingredients
    }
  }

  if (!product) return []

  // 2. Combo con desglose en comboSelection
  const comboSelection = item.comboSelection || (item.product && (item.product as any).comboSelection)
  if (comboSelection && typeof comboSelection === 'object' && product.variants && Array.isArray(product.variants)) {
    const comboIngs: Ingredient[] = []
    Object.entries(comboSelection).forEach(([variantKey, selQty]) => {
      const count = Number(selQty) || 0
      if (count > 0) {
        const variantObj = product.variants?.find((v: any) =>
          v.name === variantKey || v.id === variantKey || extractBaseVariantName(v.name) === variantKey
        )
        if (variantObj?.ingredients && Array.isArray(variantObj.ingredients) && variantObj.ingredients.length > 0) {
          variantObj.ingredients.forEach(ing => {
            if (!ing || !ing.name) return
            comboIngs.push({
              ...ing,
              quantity: (Number(ing.quantity) || 1) * count
            })
          })
        } else {
          // Fallback: si la variante no tiene ingredientes explícitos configurados,
          // extraer del nombre (ej: "5 wantancitos", "3 Tequeños")
          const { multiplier, cleanName } = parseVariantUnitCount(variantObj?.name || variantKey)
          comboIngs.push({
            name: cleanName,
            quantity: multiplier * count,
            unitCost: 0
          })
        }
      }
    })
    if (comboIngs.length > 0) {
      return consolidateIngredients(comboIngs)
    }
  }

  // 2.1 Fallback para combo sin comboSelection pero con desglose en el texto de la variante
  // Ejemplo: "Combo: 15 Wantancitos, 9 Tequeños, 9 Aros de cebolla" o "Combo: 3x 5 wantancitos, 2x 3 Tequeños"
  const rawVariantStr = typeof item.variant === 'string'
    ? item.variant
    : (item.variantName || item.variant?.name || '')

  const isComboItem = Boolean(
    item.isCombo ||
    product.isCombo ||
    (rawVariantStr && rawVariantStr.trim().startsWith('Combo:'))
  )

  if (isComboItem && rawVariantStr && rawVariantStr.includes('Combo:')) {
    const comboIngs: Ingredient[] = []
    const content = rawVariantStr.replace(/^Combo:\s*/i, '').trim()
    const parts: string[] = content.split(',').map((p: string) => p.trim()).filter(Boolean)

    for (const part of parts) {
      // Formato A: "3x 5 wantancitos" o "2x Tequeños"
      const matchX = part.match(/^(\d+)\s*(?:x|\*)\s*(.+)$/i)
      if (matchX) {
        const selQty = parseInt(matchX[1], 10)
        const targetName = matchX[2].trim()
        const variantObj = product.variants?.find((v: any) =>
          v.name.toLowerCase() === targetName.toLowerCase() ||
          extractBaseVariantName(v.name).toLowerCase() === targetName.toLowerCase()
        )
        if (variantObj?.ingredients && Array.isArray(variantObj.ingredients) && variantObj.ingredients.length > 0) {
          variantObj.ingredients.forEach(ing => {
            if (!ing || !ing.name) return
            comboIngs.push({
              ...ing,
              quantity: (Number(ing.quantity) || 1) * selQty
            })
          })
        } else {
          const { multiplier, cleanName } = parseVariantUnitCount(targetName)
          comboIngs.push({
            name: cleanName,
            quantity: multiplier * selQty,
            unitCost: 0
          })
        }
        continue
      }

      // Formato B: "15 Wantancitos" o "9 Tequeños" (cuando countComboUnits es true)
      const matchLeadingNum = part.match(/^(\d+)\s+(.+)$/i)
      if (matchLeadingNum) {
        const totalUnits = parseInt(matchLeadingNum[1], 10)
        const namePart = matchLeadingNum[2].trim()

        let matchedVariantIng: Ingredient | undefined
        if (product.variants) {
          for (const v of product.variants) {
            const ingFound = v.ingredients?.find(ing =>
              normalizeIngredientName(ing.name) === normalizeIngredientName(namePart)
            )
            if (ingFound) {
              matchedVariantIng = ingFound
              break
            }
          }
        }

        comboIngs.push({
          ...(matchedVariantIng || {}),
          name: matchedVariantIng?.name || namePart,
          quantity: totalUnits,
          unitCost: matchedVariantIng?.unitCost || 0
        })
        continue
      }

      // Fallback genérico
      const { multiplier, cleanName } = parseVariantUnitCount(part)
      comboIngs.push({
        name: cleanName,
        quantity: multiplier,
        unitCost: 0
      })
    }

    if (comboIngs.length > 0) {
      return consolidateIngredients(comboIngs)
    }
  }

  // 3. Variante individual
  const rawVariant = typeof item.variant === 'string'
    ? item.variant
    : (item.variant?.name || item.variantName || '')

  const variantId = item.variantId || (typeof item.variant === 'object' ? item.variant?.id : undefined)

  if ((rawVariant || variantId) && product.variants && Array.isArray(product.variants)) {
    const baseVariantName = extractBaseVariantName(rawVariant)
    const variantObj = product.variants.find((v: any) =>
      (variantId && v.id === variantId) ||
      (rawVariant && v.name === rawVariant) ||
      (baseVariantName && v.name === baseVariantName) ||
      (baseVariantName && extractBaseVariantName(v.name) === baseVariantName)
    )

    if (variantObj?.ingredients && Array.isArray(variantObj.ingredients) && variantObj.ingredients.length > 0) {
      return variantObj.ingredients
    }

    // Fallback: si la variante no tiene ingredientes propios pero el producto sí, y el nombre contiene un multiplicador
    if (variantObj && product.ingredients && Array.isArray(product.ingredients) && product.ingredients.length > 0) {
      const { multiplier } = parseVariantUnitCount(rawVariant || variantObj.name || '')
      if (multiplier > 1) {
        return product.ingredients.map(ing => ({
          ...ing,
          quantity: (Number(ing.quantity) || 1) * multiplier
        }))
      }
    }
  }

  // 4. Ingredientes del producto base
  if (product.ingredients && Array.isArray(product.ingredients) && product.ingredients.length > 0) {
    return product.ingredients
  }

  return []
}

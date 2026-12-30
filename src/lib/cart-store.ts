import { Business, Product, ProductVariant } from '@/types'
import {
  ensureCartItemMetadata,
  getPriceMetadata,
  getProductPublicPrice
} from '@/lib/price-utils'
import { formatComboVariantSelection } from '@/lib/combo-utils'
import { normalizeEcuadorianPhone } from '@/lib/validation'

const CARTS_STORAGE_KEY = 'carts'
const CARTS_META_STORAGE_KEY = 'carts_meta'

// Expiración automática de carritos inactivos (2 horas) para evitar que el cliente
// arrastre productos viejos de otro turno o día, conservando el carrito mientras
// navega entre la tienda y las páginas de producto en la misma sesión.
export const CART_TTL_MS = 2 * 60 * 60 * 1000

export interface CartItem {
  id: string
  productId?: string
  name: string
  productName?: string
  variant?: string | null
  variantName: string | null
  variantId?: string | null
  baseVariantName?: string | null
  price: number
  publicPrice?: number
  basePrice?: number
  commission?: number
  commissionType?: string
  storeReceives?: number
  packagingFee?: number
  quantity: number
  isCartItem?: boolean
  feeAlreadyApplied?: boolean
  image?: string | null
  imagePosition?: string
  description?: string
  isAvailable?: boolean
  scheduleAvailability?: any
  businessId?: string
  businessName?: string
  businessImage?: string | null
  category?: string
  isShared?: boolean
  originalBusinessId?: string
  originalBusinessName?: string
  originalBusinessImage?: string | null
  isCombo?: boolean
  comboSelection?: Record<string, number>
  esPremio?: boolean
  qrCodeId?: string
  ingredients?: any[]
  [key: string]: any
}

interface CartMetaMap {
  [businessId: string]: { updatedAt: number }
}

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof localStorage !== 'undefined'
}

function readCartMeta(): CartMetaMap {
  if (!isBrowser()) return {}
  try {
    const raw = localStorage.getItem(CARTS_META_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeCartMeta(meta: CartMetaMap): void {
  if (!isBrowser()) return
  try {
    localStorage.setItem(CARTS_META_STORAGE_KEY, JSON.stringify(meta))
  } catch {
    // Ignorar errores de cuota/privacidad
  }
}

function notifyCartUpdated(businessId?: string): void {
  if (!isBrowser()) return
  queueMicrotask(() => {
    window.dispatchEvent(
      new CustomEvent('cart-updated', { detail: { businessId: businessId ?? null } })
    )
  })
}

export function normalizeVariantName(variantName?: string | null): string | null {
  if (variantName === undefined || variantName === null || variantName === '') {
    return null
  }
  return String(variantName)
}

export function getCartItemKey(id: string, variantName?: string | null): string {
  return `${id}::${normalizeVariantName(variantName) ?? ''}`
}

export function readCarts(): Record<string, CartItem[]> {
  if (!isBrowser()) return {}
  try {
    const raw = localStorage.getItem(CARTS_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}

    const meta = readCartMeta()
    const now = Date.now()
    let mutated = false
    const result: Record<string, CartItem[]> = {}

    for (const [bizId, list] of Object.entries(parsed)) {
      if (!Array.isArray(list)) {
        mutated = true
        continue
      }
      const updatedAt = meta[bizId]?.updatedAt
      if (typeof updatedAt === 'number' && now - updatedAt > CART_TTL_MS) {
        delete meta[bizId]
        mutated = true
        continue
      }
      const validItems = list.filter(
        (item: any) => item && typeof item === 'object' && typeof item.id === 'string'
      )
      if (validItems.length > 0) {
        result[bizId] = validItems
      } else if (list.length > 0) {
        mutated = true
      }
    }

    if (mutated) {
      localStorage.setItem(CARTS_STORAGE_KEY, JSON.stringify(result))
      writeCartMeta(meta)
    }

    return result
  } catch (e) {
    console.error('Error reading carts from localStorage:', e)
    return {}
  }
}

export function readBusinessCart(businessId?: string | null): CartItem[] {
  if (!businessId) return []
  const all = readCarts()
  return Array.isArray(all[businessId]) ? all[businessId] : []
}

export function writeBusinessCart(
  businessId: string,
  items: CartItem[],
  options?: { silent?: boolean }
): CartItem[] {
  if (!isBrowser() || !businessId) return items

  try {
    const all = readCarts()
    const meta = readCartMeta()

    if (!items || items.length === 0) {
      delete all[businessId]
      delete meta[businessId]
    } else {
      all[businessId] = items
      meta[businessId] = { updatedAt: Date.now() }
    }

    localStorage.setItem(CARTS_STORAGE_KEY, JSON.stringify(all))
    writeCartMeta(meta)

    if (!options?.silent) {
      notifyCartUpdated(businessId)
    }
  } catch (e) {
    console.error('Error writing cart to localStorage:', e)
  }

  return items
}

export function clearBusinessCart(
  businessId?: string | null,
  options?: { silent?: boolean }
): void {
  if (!businessId) return
  writeBusinessCart(businessId, [], options)
}

export interface BuildCartItemParams {
  business: Omit<Partial<Business>, 'image'> & { id: string; image?: string | null }
  variant?: ProductVariant | null
  selectedOptions?: Record<string, { name: string; price: number }[]>
  comboSelection?: Record<string, number>
  quantity?: number
}

function hashOptionsKey(input: string): string {
  // Hash FNV-1a corto y determinista para evitar colisiones de nombres con símbolos/espacios
  let hash = 2166136261
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

/**
 * Única fuente de verdad para construir un ítem del carrito (simple, con variante,
 * con opciones, combo o compartido de tienda aliada).
 */
export function buildCartItem(product: Product, params: BuildCartItemParams): CartItem {
  const { business, variant, selectedOptions, comboSelection } = params
  const quantity = Math.max(1, Math.round(Number(params.quantity) || 1))

  // Si el producto es compartido (tienda aliada), el fee de empaque viene en el propio
  // producto (de su tienda dueña), nunca de la tienda anfitriona.
  const feeContext = product.isShared ? undefined : (business as Partial<Business>)
  const sharedFields = product.isShared
    ? {
        isShared: true,
        originalBusinessId: product.originalBusinessId || product.businessId,
        originalBusinessName: product.originalBusinessName,
        originalBusinessImage: product.originalBusinessImage || null
      }
    : {}

  // Caso 1: Combo armado por selección de variantes
  if (product.isCombo && comboSelection && Object.keys(comboSelection).length > 0) {
    const availableVariants = (product.variants || []).filter((v) => v.isAvailable !== false)
    const selectedVariantsStr = formatComboVariantSelection(
      comboSelection,
      availableVariants,
      product.countComboUnits
    )

    let totalPublicPrice = 0
    let totalBasePrice = 0
    let totalCommission = 0
    let totalStoreReceives = 0
    let totalPackagingFee = 0
    let commissionType: string = (product as any).commissionType || 'no_commission'

    Object.entries(comboSelection).forEach(([variantName, count]) => {
      if (!count || count <= 0) return
      const vObj = (product.variants || []).find((v) => v.name === variantName)
      if (!vObj) return
      const variantWithFee = {
        ...vObj,
        packagingFee: (vObj as any).packagingFee ?? (product as any).packagingFee
      }
      const meta = getPriceMetadata(variantWithFee as any, feeContext)
      totalPublicPrice += meta.publicPrice * count
      totalBasePrice += meta.basePrice * count
      totalCommission += meta.commission * count
      totalStoreReceives += meta.storeReceives * count
      totalPackagingFee += meta.packagingFee * count
      if (meta.commissionType) commissionType = meta.commissionType
    })

    // Clave determinista basada en la selección ordenada para que combos idénticos se combinen
    const canonicalCombo = Object.entries(comboSelection)
      .filter(([, count]) => count > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, count]) => `${name}:${count}`)
      .join('|')

    const comboId = `${product.id}-combo-${hashOptionsKey(canonicalCombo)}`

    return {
      id: comboId,
      productId: product.id,
      name: product.name,
      productName: product.name,
      variant: `Combo: ${selectedVariantsStr}`,
      variantName: `Combo: ${selectedVariantsStr}`,
      variantId: null,
      baseVariantName: null,
      price: totalPublicPrice,
      publicPrice: totalPublicPrice,
      basePrice: totalBasePrice,
      commission: totalCommission,
      commissionType,
      storeReceives: totalStoreReceives,
      packagingFee: totalPackagingFee,
      quantity,
      isCartItem: true,
      feeAlreadyApplied: true,
      isCombo: true,
      comboSelection: { ...comboSelection },
      image: product.image || null,
      imagePosition: product.imagePosition || 'center 50%',
      description: selectedVariantsStr || product.description || '',
      isAvailable: product.isAvailable ?? true,
      scheduleAvailability: product.scheduleAvailability || null,
      businessId: business.id,
      businessName: business.name || '',
      businessImage: business.image || null,
      category: product.category || '',
      ...sharedFields
    }
  }

  // Caso 2: Producto simple o con variante, con o sin optionGroups
  const targetSource = variant
    ? {
        ...variant,
        packagingFee: (variant as any).packagingFee ?? (product as any).packagingFee
      }
    : product

  const baseMeta = getPriceMetadata(targetSource as any, feeContext)
  const basePublicPrice = getProductPublicPrice(targetSource as any, feeContext)

  const optionsList: string[] = []
  let optionsPrice = 0
  if (selectedOptions && Object.keys(selectedOptions).length > 0) {
    Object.entries(selectedOptions).forEach(([groupId, selections]) => {
      if (!selections || selections.length === 0) return
      const group = product.optionGroups?.find((g) => g.id === groupId)
      const groupSelections = selections
        .map((s) => {
          const optPrice = Number(s.price) || 0
          optionsPrice += optPrice
          const priceStr = optPrice > 0 ? ` (+$${optPrice.toFixed(2)})` : ''
          return `${s.name}${priceStr}`
        })
        .join(', ')
      optionsList.push(`${group?.name || 'Opción'}: ${groupSelections}`)
    })
  }
  const optionsStr = optionsList.join(' | ')

  let finalVariantName: string | null = null
  if (variant?.name) {
    finalVariantName = optionsStr ? `${variant.name} (${optionsStr})` : variant.name
  } else if (optionsStr) {
    finalVariantName = optionsStr
  }

  // Cuando hay opciones seleccionadas usamos id compuesto `${product.id}-${hash}`
  // para mantener compatibilidad con stock-utils (`startsWith(product.id + '-')`).
  const cartItemId = optionsStr
    ? `${product.id}-${hashOptionsKey(finalVariantName || optionsStr)}`
    : product.id

  const finalPrice = basePublicPrice + optionsPrice

  return {
    id: cartItemId,
    productId: product.id,
    name: product.name,
    productName: product.name,
    variant: finalVariantName,
    variantName: finalVariantName,
    variantId: variant?.id || null,
    baseVariantName: variant?.name || null,
    price: finalPrice,
    publicPrice: finalPrice,
    basePrice: (baseMeta.basePrice ?? basePublicPrice) + optionsPrice,
    commission: baseMeta.commission,
    commissionType: baseMeta.commissionType,
    storeReceives: (baseMeta.storeReceives ?? basePublicPrice) + optionsPrice,
    packagingFee: baseMeta.packagingFee,
    quantity,
    isCartItem: true,
    feeAlreadyApplied: true,
    image: variant?.image || product.image || null,
    imagePosition: product.imagePosition || 'center 50%',
    description: variant?.description || product.description || '',
    isAvailable: product.isAvailable ?? true,
    scheduleAvailability: product.scheduleAvailability || null,
    businessId: business.id,
    businessName: business.name || '',
    businessImage: business.image || null,
    category: product.category || '',
    ...sharedFields
  }
}

export function buildAutoPrizeItem(
  business: Partial<Business> & { id: string },
  reward: { name?: string; description?: string; ingredients?: any[] }
): CartItem {
  return {
    id: 'premio-especial-auto',
    productId: 'premio-especial-auto',
    name: reward.name || 'Premio Especial',
    productName: reward.name || 'Premio Especial',
    variantName: null,
    price: 0,
    publicPrice: 0,
    basePrice: 0,
    commission: 0,
    storeReceives: 0,
    packagingFee: 0,
    quantity: 1,
    isCartItem: true,
    feeAlreadyApplied: true,
    esPremio: true,
    image: business.image || null,
    description: reward.description || '',
    businessId: business.id,
    businessName: business.name || '',
    businessImage: business.image || null,
    ingredients: reward.ingredients || []
  }
}

export function buildQrPrizeItem(params: {
  qrCodeId: string
  name: string
  description?: string
  image?: string | null
  business: Partial<Business> & { id: string }
}): CartItem {
  const { qrCodeId, name, description, image, business } = params
  return {
    id: `premio-qr-${qrCodeId}`,
    productId: `premio-qr-${qrCodeId}`,
    name,
    productName: name,
    variantName: null,
    price: 0,
    publicPrice: 0,
    basePrice: 0,
    commission: 0,
    storeReceives: 0,
    packagingFee: 0,
    quantity: 1,
    isCartItem: true,
    feeAlreadyApplied: true,
    esPremio: true,
    qrCodeId,
    image: image || business.image || null,
    description: description || 'Premio canjeado por tarjeta QR',
    businessId: business.id,
    businessName: business.name || '',
    businessImage: business.image || null
  }
}

/**
 * Combina un ítem de forma inmutable (nunca muta los objetos existentes).
 */
export function mergeCartItem(items: CartItem[], rawItem: CartItem): CartItem[] {
  const normalizedVariant = normalizeVariantName(rawItem.variantName)
  const qtyToAdd = Math.max(1, Math.round(Number(rawItem.quantity) || 1))
  const enriched: CartItem = {
    ...ensureCartItemMetadata(rawItem),
    variantName: normalizedVariant,
    quantity: qtyToAdd
  }

  const key = getCartItemKey(enriched.id, enriched.variantName)
  const existingIdx = items.findIndex(
    (item) => getCartItemKey(item.id, item.variantName) === key
  )

  if (existingIdx === -1) {
    return [...items, enriched]
  }

  // Los premios no se acumulan: se reemplazan manteniendo cantidad 1
  if (enriched.esPremio) {
    return items.map((item, idx) =>
      idx === existingIdx ? { ...enriched, quantity: 1 } : item
    )
  }

  return items.map((item, idx) =>
    idx === existingIdx
      ? { ...item, quantity: (Number(item.quantity) || 0) + qtyToAdd }
      : item
  )
}

export function setCartItemQuantity(
  items: CartItem[],
  productId: string,
  quantity: number,
  variantName?: string | null
): CartItem[] {
  const key = getCartItemKey(productId, variantName)
  const parsed = Math.round(Number(quantity))

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return items.filter((item) => getCartItemKey(item.id, item.variantName) !== key)
  }

  return items.map((item) => {
    if (getCartItemKey(item.id, item.variantName) !== key) return item
    if (item.esPremio) return { ...item, quantity: 1 }
    return { ...item, quantity: parsed }
  })
}

export function removeCartItem(
  items: CartItem[],
  productId: string,
  variantName?: string | null
): { items: CartItem[]; removedItem: CartItem | null; removedQrCodeId: string | null } {
  const key = getCartItemKey(productId, variantName)
  const removedItem =
    items.find((item) => getCartItemKey(item.id, item.variantName) === key) || null
  const nextItems = items.filter(
    (item) => getCartItemKey(item.id, item.variantName) !== key
  )

  let removedQrCodeId: string | null = null
  if (removedItem?.esPremio) {
    if (removedItem.qrCodeId) {
      removedQrCodeId = String(removedItem.qrCodeId)
    } else if (
      typeof removedItem.id === 'string' &&
      removedItem.id.startsWith('premio-qr-')
    ) {
      removedQrCodeId = removedItem.id.replace('premio-qr-', '')
    }
  }

  return { items: nextItems, removedItem, removedQrCodeId }
}

// Operaciones transaccionales: leen storage fresco, aplican el cambio y escriben
export function addItemToBusinessCart(
  businessId: string,
  item: CartItem
): CartItem[] {
  const current = readBusinessCart(businessId)
  const next = mergeCartItem(current, item)
  return writeBusinessCart(businessId, next)
}

export function updateBusinessCartItemQuantity(
  businessId: string,
  productId: string,
  quantity: number,
  variantName?: string | null
): CartItem[] {
  const current = readBusinessCart(businessId)
  const next = setCartItemQuantity(current, productId, quantity, variantName)
  return writeBusinessCart(businessId, next)
}

export function removeBusinessCartItem(
  businessId: string,
  productId: string,
  variantName?: string | null
): { items: CartItem[]; removedItem: CartItem | null; removedQrCodeId: string | null } {
  const current = readBusinessCart(businessId)
  const result = removeCartItem(current, productId, variantName)
  writeBusinessCart(businessId, result.items)
  return result
}

export function resolveClientPhoneFromStorage(phoneOverride?: string | null): string | null {
  if (phoneOverride && phoneOverride.trim()) {
    return normalizeEcuadorianPhone(phoneOverride.trim())
  }
  if (!isBrowser()) return null
  try {
    const loginPhone = localStorage.getItem('loginPhone')
    if (loginPhone) return normalizeEcuadorianPhone(loginPhone)

    const authUserRaw = localStorage.getItem('fuddi_shop_user')
    if (authUserRaw) {
      const parsed = JSON.parse(authUserRaw)
      if (parsed?.celular) return normalizeEcuadorianPhone(parsed.celular)
    }

    const clientDataRaw = localStorage.getItem('clientData')
    if (clientDataRaw) {
      const parsed = JSON.parse(clientDataRaw)
      if (parsed?.celular) return normalizeEcuadorianPhone(parsed.celular)
    }
  } catch {
    // Ignorar errores de lectura
  }
  return null
}

export function unredeemRemovedQrPrize(
  qrCodeId: string | null,
  businessId?: string | null,
  phoneOverride?: string | null
): void {
  if (!qrCodeId || !businessId) return
  const clientPhone = resolveClientPhoneFromStorage(phoneOverride)
  if (!clientPhone) return
  void import('@/lib/database')
    .then(({ unredeemQRCodePrize }) => unredeemQRCodePrize(clientPhone, businessId, qrCodeId))
    .catch((err) => {
      console.error('Error unredeeming QR prize:', err)
    })
}

export function getCartTotal(items: CartItem[]): number {
  return items.reduce(
    (sum, item) => sum + (Number(item.price) || 0) * (Number(item.quantity) || 0),
    0
  )
}

export function getCartItemsCount(items: CartItem[], excludePrizes = true): number {
  return items.reduce((sum, item) => {
    if (excludePrizes && item.esPremio) return sum
    return sum + (Number(item.quantity) || 0)
  }, 0)
}

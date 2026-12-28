'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CartItem,
  addItemToBusinessCart,
  clearBusinessCart,
  getCartItemKey,
  getCartItemsCount,
  getCartTotal,
  readBusinessCart,
  removeBusinessCartItem,
  unredeemRemovedQrPrize,
  updateBusinessCartItemQuantity
} from '@/lib/cart-store'

interface UseBusinessCartOptions {
  clientPhone?: string | null
  onPrizeRemoved?: (removedItem: CartItem) => void
}

export function useBusinessCart(
  businessId?: string | null,
  options?: UseBusinessCartOptions
) {
  const [cart, setCart] = useState<CartItem[]>([])

  const syncFromStorage = useCallback(() => {
    if (!businessId) {
      setCart([])
      return
    }
    setCart(readBusinessCart(businessId))
  }, [businessId])

  useEffect(() => {
    syncFromStorage()
    if (!businessId) return

    const handleCartUpdated = (event: Event) => {
      const detail = (event as CustomEvent)?.detail
      if (detail?.businessId && detail.businessId !== businessId) return
      syncFromStorage()
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key && event.key !== 'carts' && event.key !== 'carts_meta') return
      syncFromStorage()
    }

    window.addEventListener('cart-updated', handleCartUpdated)
    window.addEventListener('storage', handleStorage)
    window.addEventListener('pageshow', syncFromStorage)

    return () => {
      window.removeEventListener('cart-updated', handleCartUpdated)
      window.removeEventListener('storage', handleStorage)
      window.removeEventListener('pageshow', syncFromStorage)
    }
  }, [businessId, syncFromStorage])

  const addItem = useCallback(
    (item: CartItem) => {
      if (!businessId) return []
      const next = addItemToBusinessCart(businessId, item)
      setCart(next)
      return next
    },
    [businessId]
  )

  const removeItem = useCallback(
    (productId: string, variantName?: string | null) => {
      if (!businessId) return []
      const { items, removedItem, removedQrCodeId } = removeBusinessCartItem(
        businessId,
        productId,
        variantName
      )
      setCart(items)
      if (removedQrCodeId) {
        unredeemRemovedQrPrize(removedQrCodeId, businessId, options?.clientPhone)
      }
      if (removedItem?.esPremio) {
        options?.onPrizeRemoved?.(removedItem)
      }
      return items
    },
    [businessId, options?.clientPhone, options?.onPrizeRemoved]
  )

  const updateQuantity = useCallback(
    (productId: string, quantity: number, variantName?: string | null) => {
      if (!businessId) return []
      if (!Number.isFinite(quantity) || quantity <= 0) {
        return removeItem(productId, variantName)
      }
      const next = updateBusinessCartItemQuantity(
        businessId,
        productId,
        quantity,
        variantName
      )
      setCart(next)
      return next
    },
    [businessId, removeItem]
  )

  const clearCart = useCallback(() => {
    if (!businessId) {
      setCart([])
      return
    }
    clearBusinessCart(businessId)
    setCart([])
  }, [businessId])

  const getItemQuantity = useCallback(
    (productId: string, variantName?: string | null) => {
      const key = getCartItemKey(productId, variantName)
      const found = cart.find(
        (item) => getCartItemKey(item.id, item.variantName) === key
      )
      return found ? found.quantity : 0
    },
    [cart]
  )

  const cartTotal = useMemo(() => getCartTotal(cart), [cart])
  const cartItemsCount = useMemo(() => getCartItemsCount(cart, true), [cart])

  return {
    cart,
    setCart,
    addItem,
    updateQuantity,
    removeItem,
    clearCart,
    getItemQuantity,
    cartTotal,
    cartItemsCount
  }
}

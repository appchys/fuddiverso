'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, ChevronDown, Plus, Store } from 'lucide-react'
import { getAllBusinesses, getProductsByBusinessesBatch } from '@/lib/database'
import { isStoreOpen } from '@/lib/store-utils'
import { formatPrice, getProductPublicPrice } from '@/lib/price-utils'
import type { Business, Product } from '@/types'

interface ActiveProductItem {
  product: Product
  business: Business
}

interface BuyMoreActiveProductsSectionProps {
  currentBusinessId?: string | null
}

const PRODUCTS_PAGE_SIZE = 6

function interleaveProductsByBusiness(
  activeBusinesses: Business[],
  products: Product[]
): ActiveProductItem[] {
  const bizMap = new Map(activeBusinesses.map((b) => [b.id, b]))
  const grouped = new Map<string, Product[]>()

  activeBusinesses.forEach((b) => grouped.set(b.id, []))

  for (const product of products) {
    if (product.isAvailable === false) continue
    if (product.autoHideByStock && product.isStockAvailable === false) continue
    const list = grouped.get(product.businessId)
    if (list) {
      list.push(product)
    }
  }

  // Dentro de cada tienda, priorizar productos con imagen y mayor cantidad de ventas
  grouped.forEach((list, bizId) => {
    list.sort((a, b) => {
      const aHasImg = a.image ? 1 : 0
      const bHasImg = b.image ? 1 : 0
      if (aHasImg !== bHasImg) return bHasImg - aHasImg
      const salesDiff = (b.salesCount || 0) - (a.salesCount || 0)
      if (salesDiff !== 0) return salesDiff
      return (a.order ?? 0) - (b.order ?? 0)
    })
    grouped.set(bizId, list)
  })

  // Intercalar productos entre tiendas activas (round-robin) para mostrar variedad
  const result: ActiveProductItem[] = []
  const bizIds = activeBusinesses.map((b) => b.id)
  let index = 0
  let addedInRound = true

  while (addedInRound) {
    addedInRound = false
    for (const bizId of bizIds) {
      const list = grouped.get(bizId)
      const biz = bizMap.get(bizId)
      if (list && biz && index < list.length) {
        result.push({ product: list[index], business: biz })
        addedInRound = true
      }
    }
    index++
  }

  return result
}

export default function BuyMoreActiveProductsSection({
  currentBusinessId
}: BuyMoreActiveProductsSectionProps) {
  const [activeBusinesses, setActiveBusinesses] = useState<Business[]>([])
  const [items, setItems] = useState<ActiveProductItem[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedBizId, setSelectedBizId] = useState<string>('all')
  const [visibleCount, setVisibleCount] = useState<number>(PRODUCTS_PAGE_SIZE)

  useEffect(() => {
    let isMounted = true

    const applyCatalog = (allBiz: Business[], allProducts: Product[]) => {
      const openBiz = allBiz.filter(
        (b) =>
          !b.isHidden &&
          b.isActive !== false &&
          b.businessType !== 'distributor' &&
          isStoreOpen(b)
      )

      const orderedOpenBiz = [...openBiz].sort((a, b) => {
        if (currentBusinessId) {
          const aIsCurrent = a.id === currentBusinessId ? 1 : 0
          const bIsCurrent = b.id === currentBusinessId ? 1 : 0
          if (aIsCurrent !== bIsCurrent) return aIsCurrent - bIsCurrent
        }
        return (b.ratingAverage || 0) - (a.ratingAverage || 0)
      })

      const interleaved = interleaveProductsByBusiness(orderedOpenBiz, allProducts)
      const bizIdsWithProducts = new Set(interleaved.map((i) => i.business.id))
      const openBizWithProducts = orderedOpenBiz.filter((b) => bizIdsWithProducts.has(b.id))

      if (!isMounted) return
      setActiveBusinesses(openBizWithProducts)
      setItems(interleaved)
    }

    // 1. Pintar desde caché de sesión si existe
    try {
      const savedBizRaw = sessionStorage.getItem('home_businesses_v2')
      const savedProductsRaw = sessionStorage.getItem('home_products_by_biz_v2')
      if (savedBizRaw && savedProductsRaw) {
        const parsedBiz = JSON.parse(savedBizRaw) as Business[]
        const parsedMap = JSON.parse(savedProductsRaw) as Record<string, Product[]>
        if (Array.isArray(parsedBiz) && parsedMap && typeof parsedMap === 'object') {
          const flatProducts = Object.values(parsedMap).flat()
          if (flatProducts.length > 0) {
            applyCatalog(parsedBiz, flatProducts)
            setLoading(false)
          }
        }
      }
    } catch {
      // Ignorar errores de sessionStorage
    }

    // 2. Cargar datos frescos de Firestore
    const loadActiveCatalog = async () => {
      try {
        const allBiz = await getAllBusinesses()
        if (!isMounted) return

        const openBiz = allBiz.filter(
          (b) =>
            !b.isHidden &&
            b.isActive !== false &&
            b.businessType !== 'distributor' &&
            isStoreOpen(b)
        )

        if (openBiz.length === 0) {
          setActiveBusinesses([])
          setItems([])
          setLoading(false)
          return
        }

        const products = await getProductsByBusinessesBatch(openBiz.map((b) => b.id))
        if (!isMounted) return

        applyCatalog(allBiz, products)
      } catch (err) {
        console.error('Error cargando productos de tiendas activas:', err)
      } finally {
        if (isMounted) setLoading(false)
      }
    }

    loadActiveCatalog()

    return () => {
      isMounted = false
    }
  }, [currentBusinessId])

  const filteredItems = useMemo(() => {
    if (selectedBizId === 'all') return items
    return items.filter((item) => item.business.id === selectedBizId)
  }, [items, selectedBizId])

  const visibleItems = useMemo(
    () => filteredItems.slice(0, visibleCount),
    [filteredItems, visibleCount]
  )

  const handleSelectBiz = (bizId: string) => {
    setSelectedBizId(bizId)
    setVisibleCount(PRODUCTS_PAGE_SIZE)
  }

  return (
    <section className="pt-4 mt-2 border-t border-gray-100 space-y-3">
      {/* Cabecera estilo OrderSidebar */}
      <div className="space-y-1 px-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-black uppercase tracking-wider text-gray-400">
            Seguir comprando
          </span>
          {activeBusinesses.length > 0 && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-100 text-emerald-700 text-[10px] font-black">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
              {activeBusinesses.length}{' '}
              {activeBusinesses.length === 1 ? 'tienda abierta' : 'tiendas abiertas'}
            </span>
          )}
        </div>
        <p className="text-xs font-medium text-gray-500 leading-relaxed">
          ¿Te quedaste con antojo? Pide algo más en las tiendas activas en este momento.
        </p>
      </div>

      {/* Chips de filtro por tienda activa (estilo StorePageClient) */}
      {activeBusinesses.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 -mx-1 px-1 scrollbar-hide">
          <button
            type="button"
            onClick={() => handleSelectBiz('all')}
            className={`flex-shrink-0 px-3 py-1.5 !min-h-0 rounded-xl text-xs font-bold transition-all ${
              selectedBizId === 'all'
                ? 'bg-gray-900 text-white shadow-sm'
                : 'bg-white border border-gray-100 text-gray-600 hover:bg-gray-100'
            }`}
          >
            Todas
          </button>
          {activeBusinesses.map((biz) => {
            const isSelected = selectedBizId === biz.id
            return (
              <button
                key={biz.id}
                type="button"
                onClick={() => handleSelectBiz(biz.id)}
                className={`flex-shrink-0 flex items-center gap-1.5 px-3 py-1.5 !min-h-0 rounded-xl text-xs font-bold transition-all ${
                  isSelected
                    ? 'bg-gray-900 text-white shadow-sm'
                    : 'bg-white border border-gray-100 text-gray-600 hover:bg-gray-100'
                }`}
              >
                {biz.image && (
                  <img
                    src={biz.image}
                    alt={biz.name}
                    className="w-4 h-4 rounded-full object-cover flex-shrink-0"
                  />
                )}
                <span className="max-w-[120px] truncate">{biz.name}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Estado de carga */}
      {loading && items.length === 0 ? (
        <div className="grid grid-cols-2 gap-3">
          {[1, 2, 3, 4].map((skeleton) => (
            <div
              key={skeleton}
              className="bg-white rounded-2xl border border-gray-100 p-2.5 shadow-sm animate-pulse"
            >
              <div className="aspect-square rounded-xl bg-gray-100 mb-2" />
              <div className="h-3 bg-gray-100 rounded w-3/4 mb-1.5" />
              <div className="h-3 bg-gray-100 rounded w-1/2" />
            </div>
          ))}
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="bg-white rounded-2xl border border-dashed border-gray-200 p-6 text-center space-y-2">
          <div className="w-11 h-11 rounded-2xl bg-gray-50 border border-gray-100 text-gray-400 flex items-center justify-center mx-auto">
            <Store size={18} />
          </div>
          <p className="text-xs font-black text-gray-900 uppercase tracking-wider">
            No hay tiendas abiertas ahora
          </p>
          <p className="text-xs font-medium text-gray-500 leading-relaxed">
            Explora los menús disponibles en Fuddi para tu próximo pedido.
          </p>
        </div>
      ) : (
        <>
          {/* Grid de productos estilo CartSidebar / StorePageClient */}
          <div className="grid grid-cols-2 gap-3">
            {visibleItems.map(({ product, business }) => {
              const storeSlug = business.username || business.id
              const productSlug = product.slug || product.id
              const href = `/${storeSlug}?open=${encodeURIComponent(productSlug)}`
              const publicPrice = getProductPublicPrice(product, business)

              return (
                <Link
                  key={`${business.id}_${product.id}`}
                  href={href}
                  className="group bg-white border border-gray-100 rounded-2xl p-2.5 shadow-sm hover:shadow-md transition-all active:scale-[0.98] flex flex-col justify-between"
                >
                  <div>
                    <div className="relative w-full aspect-square bg-gray-50 rounded-xl overflow-hidden mb-2 border border-gray-100/70">
                      {product.image ? (
                        <img
                          src={product.image}
                          alt={product.name}
                          loading="lazy"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center bg-gray-50 text-gray-400 font-bold text-lg">
                          {product.name.charAt(0)}
                        </div>
                      )}

                      {/* Badge discreto de tienda */}
                      <div className="absolute top-1.5 left-1.5 right-1.5 flex items-center">
                        <span className="inline-flex items-center gap-1 max-w-full bg-white/95 backdrop-blur-sm border border-gray-100 px-2 py-0.5 rounded-full text-[10px] font-bold text-gray-800 shadow-sm">
                          {business.image ? (
                            <img
                              src={business.image}
                              alt={business.name}
                              className="w-3.5 h-3.5 rounded-full object-cover flex-shrink-0"
                            />
                          ) : (
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 flex-shrink-0" />
                          )}
                          <span className="truncate">{business.name}</span>
                        </span>
                      </div>
                    </div>

                    <h5 className="font-bold text-xs text-gray-950 line-clamp-2 leading-tight group-hover:text-red-600 transition-colors">
                      {product.name}
                    </h5>
                  </div>

                  <div className="mt-2.5 flex items-center justify-between gap-2">
                    <span className="font-black text-sm text-red-600 tabular-nums">
                      {formatPrice(publicPrice)}
                    </span>
                    <span
                      className="w-7 h-7 rounded-full bg-gray-900 group-hover:bg-black text-white flex items-center justify-center transition-all shadow-sm group-hover:scale-105"
                      aria-hidden="true"
                    >
                      <Plus size={14} strokeWidth={2.5} />
                    </span>
                  </div>
                </Link>
              )
            })}
          </div>

          {/* Botón Ver más productos */}
          {filteredItems.length > visibleCount && (
            <button
              type="button"
              onClick={() => setVisibleCount((prev) => prev + PRODUCTS_PAGE_SIZE)}
              className="w-full py-3 px-4 rounded-2xl bg-white hover:bg-gray-50 border border-gray-200 text-gray-800 text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm transition-all active:scale-[0.98]"
            >
              <span>Ver más productos</span>
              <ChevronDown size={14} />
            </button>
          )}
        </>
      )}

      {/* CTA principal estilo CartSidebar / StorePageClient */}
      <Link
        href="/"
        className="w-full py-3.5 px-5 rounded-2xl bg-gray-900 hover:bg-black text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-gray-200 transition-all active:scale-[0.98]"
      >
        <span>Explorar más en Fuddi</span>
        <ArrowRight size={15} strokeWidth={2.5} />
      </Link>
    </section>
  )
}

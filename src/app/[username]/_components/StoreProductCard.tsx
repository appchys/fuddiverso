'use client'

import { memo } from 'react'
import { formatPrice, getProductPublicPrice } from '@/lib/price-utils'
import { getMinVariantPrice } from '@/lib/store-products'
import type { Product } from '@/types'

interface StoreProductCardProps {
  product: Product
  quantity: number
  storePackagingFee: number
  businessImage?: string
  hasRecommended: boolean
  referralCount?: number
  priority?: boolean
  onAddToCart: (product: Product) => void
  onShowDetails: (product: Product) => void
  onUpdateQuantity: (productId: string, nextQuantity: number) => void
  onGenerateReferral: (product: Product) => void
}

const StoreProductCard = memo(function StoreProductCard({
  product,
  quantity,
  storePackagingFee,
  businessImage,
  hasRecommended,
  referralCount,
  priority = false,
  onAddToCart,
  onShowDetails,
  onUpdateQuantity,
  onGenerateReferral,
}: StoreProductCardProps) {
  const hasVariants = Boolean(
    product.variants && Array.isArray(product.variants) && product.variants.length > 0
  )
  const isCombo = product.isCombo === true
  const hasOptions = Boolean(
    product.optionGroups && Array.isArray(product.optionGroups) && product.optionGroups.length > 0
  )
  const displayQty = hasVariants || isCombo || hasOptions ? 0 : quantity
  const publicPrice = getProductPublicPrice(product, storePackagingFee)
  const displayPrice = hasVariants
    ? getMinVariantPrice(product.variants, storePackagingFee)
    : publicPrice

  return (
    <div
      onClick={() => onShowDetails(product)}
      className={`group relative flex items-center bg-white p-4 rounded-2xl border transition-all duration-300 cursor-pointer active:scale-[0.98] ${
        displayQty > 0
          ? 'border-red-200 shadow-md ring-1 ring-red-50'
          : 'border-gray-100 shadow-sm hover:shadow-md hover:border-red-100'
      }`}
    >
      {/* Botón de recomendar */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onGenerateReferral(product)
        }}
        className={`absolute top-3 right-3 flex items-center gap-1 z-10 transition-all ${
          hasRecommended
            ? 'text-amber-500'
            : 'text-gray-400 hover:text-amber-500 hover:bg-gray-50 rounded-lg p-1'
        }`}
        title="Recomendar"
        aria-label={`Recomendar ${product.name}`}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke={hasRecommended ? '#F59E0B' : 'currentColor'}
          strokeWidth={hasRecommended ? 3 : 1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
        </svg>
        {referralCount !== undefined && referralCount > 0 && (
          <span className="text-[10px] font-bold text-gray-500">{referralCount}</span>
        )}
      </button>

      {/* Imagen del producto */}
      <div className="w-20 h-20 sm:w-24 sm:h-24 md:w-28 md:h-28 flex-shrink-0 rounded-xl overflow-hidden bg-gray-100 relative border border-gray-100">
        <img
          src={product.image || businessImage}
          alt={product.name}
          width={112}
          height={112}
          className="w-full h-full object-cover transition-transform duration-500 md:group-hover:scale-110"
          style={{
            objectPosition: product.imagePosition || 'center',
            transformOrigin: product.imagePosition || 'center',
            transform:
              product.imageScale && product.imageScale > 1
                ? `scale(${product.imageScale})`
                : undefined,
          }}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : 'auto'}
          decoding="async"
          onError={(e) => {
            const target = e.target as HTMLImageElement
            if (target.src !== (businessImage || '')) {
              target.src = businessImage || ''
            }
          }}
        />
      </div>

      {/* Info Content */}
      <div className="flex-1 min-w-0 ml-4 pr-4">
        <div className="flex flex-col h-full justify-between">
          <div>
            {product.isShared && product.originalBusinessName && (
              <div className="flex items-center gap-1.5 text-[10px] font-black text-amber-600 bg-amber-50 rounded-full px-2.5 py-1 w-max mb-1.5 border border-amber-100 shadow-sm leading-none">
                {product.originalBusinessImage ? (
                  <img
                    src={product.originalBusinessImage}
                    alt={product.originalBusinessName}
                    className="w-3.5 h-3.5 rounded-full object-cover border border-amber-200/60 shadow-inner flex-shrink-0"
                  />
                ) : (
                  <i className="bi bi-share-fill text-[8px] animate-pulse"></i>
                )}
                <span>DE: {product.originalBusinessName.toUpperCase()}</span>
              </div>
            )}
            <h4 className="font-black text-base sm:text-lg text-gray-900 group-hover:text-red-600 transition-colors leading-tight line-clamp-2 tracking-tight">
              {product.name}
              {isCombo && (
                <span className="inline-flex items-center ml-2 px-1.5 py-0.5 bg-orange-100 text-orange-600 text-[8px] font-black uppercase tracking-widest rounded-md align-middle">
                  Combo
                </span>
              )}
            </h4>
            <p className="text-gray-500 font-medium text-xs sm:text-sm mt-1 line-clamp-2 leading-relaxed">
              {product.description}
            </p>
          </div>

          <div className="mt-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              {hasVariants && (
                <span className="text-[10px] font-bold text-gray-400 uppercase tracking-tighter">
                  Desde
                </span>
              )}
              <span className="text-base sm:text-xl font-black text-red-500 tracking-tight">
                {formatPrice(displayPrice)}
              </span>
            </div>

            {displayQty > 0 ? (
              <div
                className="flex items-center bg-gray-100 rounded-lg p-1 gap-1"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() => onUpdateQuantity(product.id, displayQty - 1)}
                  className="w-7 h-7 flex items-center justify-center bg-white rounded-md text-gray-600 shadow-sm hover:text-red-500 transition-colors"
                  aria-label={`Quitar una unidad de ${product.name}`}
                >
                  <i className="bi bi-dash"></i>
                </button>
                <span className="w-6 text-center font-bold text-sm text-gray-900">
                  {displayQty}
                </span>
                <button
                  type="button"
                  onClick={() => onUpdateQuantity(product.id, displayQty + 1)}
                  className="w-7 h-7 flex items-center justify-center bg-white rounded-md text-gray-600 shadow-sm hover:text-emerald-600 transition-colors"
                  aria-label={`Agregar una unidad más de ${product.name}`}
                >
                  <i className="bi bi-plus"></i>
                </button>
              </div>
            ) : (
              <div
                className="w-8 h-8 md:w-9 md:h-9 rounded-full bg-gray-900 text-white flex items-center justify-center shadow-lg transform md:group-hover:scale-110 md:group-hover:bg-red-600 transition-all duration-300"
                onClick={(e) => {
                  e.stopPropagation()
                  if (!hasVariants && !isCombo && !hasOptions) {
                    onAddToCart(product)
                  } else {
                    onShowDetails(product)
                  }
                }}
              >
                <i className="bi bi-plus-lg text-sm"></i>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
})

export default StoreProductCard

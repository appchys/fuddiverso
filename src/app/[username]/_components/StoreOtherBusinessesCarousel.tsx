'use client'

import { useRef } from 'react'
import Link from 'next/link'
import type { SuggestedStoreItem } from '@/lib/store-products'

interface StoreOtherBusinessesCarouselProps {
  stores: SuggestedStoreItem[]
}

export default function StoreOtherBusinessesCarousel({
  stores,
}: StoreOtherBusinessesCarouselProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)

  if (!stores || stores.length === 0) return null

  return (
    <div
      className="max-w-7xl mx-auto px-4 py-8 sm:py-12 border-t border-gray-100 mt-4"
      style={{ contentVisibility: 'auto', containIntrinsicSize: '1px 380px' }}
    >
      <div className="flex items-center gap-4 mb-10">
        <h2 className="text-2xl sm:text-3xl font-black text-gray-900 tracking-tight">
          Explora otras tiendas
        </h2>
        <div className="flex-1 h-px bg-gradient-to-r from-gray-200 to-transparent"></div>
      </div>

      <div className="relative group/carousel px-0 md:px-8">
        <div
          ref={scrollRef}
          className="flex gap-5 overflow-x-auto pb-8 snap-x scroll-smooth [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {stores.map((store) => (
            <Link
              key={store.id}
              href={`/${store.username}`}
              className="group flex-shrink-0 w-60 sm:w-64 bg-white rounded-3xl p-5 shadow-sm hover:shadow-xl transition-all duration-300 border border-gray-100 flex flex-col items-center text-center hover:-translate-y-1"
            >
              <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full overflow-hidden bg-gray-100 border-2 border-gray-100 shadow-inner mb-4 relative flex items-center justify-center shrink-0">
                {store.image ? (
                  <img
                    src={store.image}
                    alt={store.name}
                    className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-110"
                    loading="lazy"
                    decoding="async"
                    width={96}
                    height={96}
                  />
                ) : (
                  <i className="bi bi-shop text-3xl text-gray-400"></i>
                )}
              </div>

              <h3 className="w-full font-black text-base sm:text-lg text-gray-900 tracking-tight leading-tight line-clamp-1 group-hover:text-red-600 transition-colors">
                {store.name}
              </h3>

              <p className="w-full text-xs font-medium text-gray-500 truncate leading-relaxed mt-1 mb-5">
                {store.description || 'Tienda disponible en Fuddi'}
              </p>

              <div className="mt-auto w-full py-2.5 px-4 bg-gray-900 group-hover:bg-red-600 text-white rounded-2xl text-xs font-black uppercase tracking-wider transition-all shadow-sm flex items-center justify-center gap-2 active:scale-95">
                <span>Visitar</span>
                <i className="bi bi-arrow-right text-xs transition-transform group-hover:translate-x-1"></i>
              </div>
            </Link>
          ))}
        </div>

        <div className="md:hidden absolute -bottom-2 left-1/2 -translate-x-1/2 flex gap-1 opacity-20">
          <div className="w-8 h-1 bg-gray-300 rounded-full"></div>
          <div className="w-2 h-1 bg-gray-200 rounded-full"></div>
          <div className="w-1 h-1 bg-gray-200 rounded-full"></div>
        </div>

        <button
          type="button"
          onClick={() => {
            if (scrollRef.current) scrollRef.current.scrollLeft -= 300
          }}
          className="absolute left-0 top-1/2 -translate-y-1/2 -translate-x-4 w-12 h-12 bg-white rounded-full shadow-xl hidden md:flex items-center justify-center text-gray-700 hover:bg-black hover:text-white transition-all z-10 border border-gray-100 opacity-0 group-hover/carousel:opacity-100"
          aria-label="Anterior"
        >
          <i className="bi bi-chevron-left text-xl"></i>
        </button>
        <button
          type="button"
          onClick={() => {
            if (scrollRef.current) scrollRef.current.scrollLeft += 300
          }}
          className="absolute right-0 top-1/2 -translate-y-1/2 translate-x-4 w-12 h-12 bg-white rounded-full shadow-xl hidden md:flex items-center justify-center text-gray-700 hover:bg-black hover:text-white transition-all z-10 border border-gray-100 opacity-0 group-hover/carousel:opacity-100"
          aria-label="Siguiente"
        >
          <i className="bi bi-chevron-right text-xl"></i>
        </button>
      </div>
    </div>
  )
}

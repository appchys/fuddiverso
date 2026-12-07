'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import Header from './Header'
import dynamic from 'next/dynamic'

const BottomNavigation = dynamic(() => import('./BottomNavigation'), { ssr: false })

export default function LayoutWrapper({
  children,
}: {
  children: React.ReactNode
}) {
  const pathname = usePathname() ?? ''

  // Rutas reservadas que NO son perfiles de tienda
  const reservedRoutes = [
    'checkout', 'profile', 'my-orders', 'my-locations',
    'collection', 'restaurants', 'restaurant', 'scan', 'delivery', 'admin', 'o', 'business', 'tiendas', 'pedidos', 'tma', 'fuddies', 'fuddiverso', 'download'
  ]

  const pathSegments = pathname.split('/').filter(Boolean)

  // Es la página principal de una tienda (ej: /munchys) si tiene exactamente 1 segmento y no es una ruta reservada
  const isStoreHomePage = pathSegments.length === 1 && !reservedRoutes.includes(pathSegments[0])

  // No mostrar header en rutas de business, delivery, checkout, admin, pedidos, tma ni en la página principal de la tienda
  const isBusinessRoute = pathname.startsWith('/business')
  const isDeliveryRoute = pathname.startsWith('/delivery')
  const isCheckoutRoute = pathname === '/checkout'
  const isDownloadRoute = pathname === '/download'
  const isAdminRoute = pathname.startsWith('/admin')
  const isPedidosRoute = pathname.startsWith('/pedidos')
  const isTmaRoute = pathname.startsWith('/tma')

  const showHeader = !isBusinessRoute && !isDeliveryRoute && !isCheckoutRoute && !isDownloadRoute && !isAdminRoute && !isPedidosRoute && !isTmaRoute

  const isFullViewportRoute = isBusinessRoute || isAdminRoute || isDeliveryRoute || isPedidosRoute || isTmaRoute || isDownloadRoute

  useEffect(() => {
    // Prevent pinch-to-zoom gestures on mobile devices
    const preventZoom = (e: TouchEvent) => {
      if (e.touches.length > 1) {
        e.preventDefault()
      }
    }

    const preventGesture = (e: Event) => {
      e.preventDefault()
    }

    document.addEventListener('touchstart', preventZoom, { passive: false })
    document.addEventListener('gesturestart', preventGesture)

    // Attempt to hide mobile browser address bar on load (solo en rutas públicas con scroll normal)
    const timer = !isFullViewportRoute
      ? setTimeout(() => {
          window.scrollTo(0, 1)
        }, 800)
      : null

    return () => {
      document.removeEventListener('touchstart', preventZoom)
      document.removeEventListener('gesturestart', preventGesture)
      if (timer) clearTimeout(timer)
    }
  }, [isFullViewportRoute])

  return (
    <>
      {showHeader && <Header />}
      <main
        className={`${
          isFullViewportRoute ? 'min-h-0' : 'min-h-[calc(100vh+1px)]'
        } ${showHeader && !isStoreHomePage ? 'pt-16' : ''} ${
          isStoreHomePage ? 'md:pl-20 lg:pl-64 transition-[padding] duration-300' : ''
        }`}
      >
        {children}
      </main>
      <BottomNavigation />
    </>
  )
}

'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useAuth } from '@/contexts/AuthContext'
import { Product } from '@/types'
import {
    unredeemQRCodePrize,
    getProductsByBusiness,
    getIngredientStockSummary,
    IngredientStockSummary
} from '@/lib/database'
import { normalizeEcuadorianPhone } from '@/lib/validation'
import { formatPrice, getProductPublicPrice, getPriceMetadata, ensureCartItemMetadata } from '@/lib/price-utils'
import { isCartItemEffectivelyAvailable } from '@/lib/stock-utils'
import { CheckoutContent } from '@/components/CheckoutContent'
import { CheckoutErrorBoundary } from '@/components/CheckoutErrorBoundary'
import OrderSidebar from '@/components/OrderSidebar'

interface CartSidebarProps {
    isOpen: boolean
    onClose: () => void
    cart: any[]
    business: any
    removeFromCart: (productId: string, variantName?: string | null) => void
    updateQuantity: (productId: string, quantity: number, variantName?: string | null) => void
    clearCart: () => void
    addItemToCart: (item: any) => void
    onOpenUserSidebar?: () => void
    onShowProductDetails?: (product: any) => void
    products?: Product[]
}

export default function CartSidebar({
    isOpen,
    onClose,
    cart,
    business,
    removeFromCart,
    updateQuantity,
    clearCart,
    addItemToCart,
    onOpenUserSidebar,
    onShowProductDetails,
    products
}: CartSidebarProps) {
    const { user } = useAuth()
    const pathname = usePathname() ?? ''
    const router = useRouter()

    const [view, setView] = useState<'cart' | 'checkout'>('cart')

    const [orderSidebarOpen, setOrderSidebarOpen] = useState(false)
    const [createdOrderId, setCreatedOrderId] = useState<string | null>(null)

    const [localClientId, setLocalClientId] = useState<string | null>(null)
    const [localClientProfile, setLocalClientProfile] = useState<any | null>(null)

    // Estados y lógica para Añadidos Rápidos y Stock
    const [allProducts, setAllProducts] = useState<Product[]>([])
    const [stockMap, setStockMap] = useState<Map<string, IngredientStockSummary>>(new Map())
    const [stockLoaded, setStockLoaded] = useState(false)

    useEffect(() => {
        if (products && products.length > 0) {
            setAllProducts(products)
            return
        }

        if (isOpen && business?.id) {
            const fetchProducts = async () => {
                try {
                    const fetched = await getProductsByBusiness(business.id, true)
                    setAllProducts(fetched)
                } catch (e) {
                    console.error('Error fetching products in CartSidebar:', e)
                }
            }
            void fetchProducts()
        }
    }, [isOpen, business?.id, products])

    // Cargar mapa de stock cuando el carrito esté abierto
    useEffect(() => {
        if (isOpen && business?.id) {
            const fetchStock = async () => {
                try {
                    const summary = await getIngredientStockSummary(business.id)
                    const map = new Map<string, IngredientStockSummary>()
                    summary.forEach(item => {
                        if (item.ingredientName) {
                            map.set(item.ingredientName.toLowerCase().trim(), item)
                        }
                    })
                    setStockMap(map)
                    setStockLoaded(true)
                } catch (e) {
                    console.error('Error fetching stock summary in CartSidebar:', e)
                }
            }
            void fetchStock()
        }
    }, [isOpen, business?.id])

    const quickAddonsToShow = useMemo(() => {
        if (!allProducts || allProducts.length === 0 || !cart || cart.length === 0) return []

        // Get the list of product IDs currently in the cart
        const cartProductIds = new Set(cart.map((item) => item.id))

        // Find all quick addon IDs configured for the products currently in the cart
        const addonIdsSet = new Set<string>()
        cart.forEach((cartItem) => {
            const originalProduct = allProducts.find((p) => p.id === (cartItem.productId || cartItem.id))
                ?? allProducts.find((p) => cartItem.id.startsWith(p.id + '-'))
            if (originalProduct && originalProduct.quickAddons && Array.isArray(originalProduct.quickAddons)) {
                originalProduct.quickAddons.forEach((id) => addonIdsSet.add(id))
            }
        })

        if (addonIdsSet.size === 0) return []

        // Filter allProducts to only return the ones matching the addon IDs,
        // are available, and are not already in the cart
        return allProducts.filter((product) => 
            addonIdsSet.has(product.id) &&
            product.isAvailable &&
            !cartProductIds.has(product.id)
        )
    }, [allProducts, cart])

    const hasUnavailableItems = useMemo(() => {
        if (allProducts.length === 0 || !cart || cart.length === 0) return false;
        return cart.some((item: any) => !isCartItemEffectivelyAvailable(item, allProducts, stockMap));
    }, [cart, allProducts, stockMap]);

    const handleProductClick = (productToAdd: Product) => {
        if (productToAdd.variants && productToAdd.variants.length > 0) {
            if (onShowProductDetails) {
                onShowProductDetails(productToAdd)
            } else {
                const productUrl = business?.username
                    ? `/${business.username}/${productToAdd.slug || productToAdd.id}`
                    : `/${business?.id || 'restaurant'}/${productToAdd.slug || productToAdd.id}`
                router.push(productUrl)
                onClose()
            }
        } else {
            const itemToAdd = {
                id: productToAdd.id,
                name: productToAdd.name,
                variantName: null,
                productName: productToAdd.name,
                price: getProductPublicPrice(productToAdd, business),
                ...getPriceMetadata(productToAdd, business),
                isCartItem: true,
                feeAlreadyApplied: true,
                image: productToAdd.image || null,
                description: productToAdd.description || '',
                businessId: business.id,
                businessName: business.name,
                businessImage: business.image || null,
                category: productToAdd.category || ''
            };
            const enriched = ensureCartItemMetadata(itemToAdd)
            addItemToCart(enriched);
        }
    }
    const prevQrPrizeIdsRef = useRef<string[]>([])
    const cartTotal = cart.reduce((sum, item) => sum + (item.price * item.quantity), 0)

    useEffect(() => {
        if (isOpen) {
            document.body.style.overflow = 'hidden'
        } else {
            document.body.style.overflow = ''
        }
        return () => {
            document.body.style.overflow = ''
        }
    }, [isOpen])

    useEffect(() => {
        if (!isOpen) return
        setView('cart')
        setOrderSidebarOpen(false)
        setCreatedOrderId(null)
        if (typeof window === 'undefined') return

        try {
            const fromLoginPhone = localStorage.getItem('loginPhone')
            const fromClientData = localStorage.getItem('clientData')
            const fromAuthUser = localStorage.getItem('fuddi_shop_user')

            if (fromLoginPhone) {
                setLocalClientId(fromLoginPhone)
            }

            if (fromClientData) {
                const parsed = JSON.parse(fromClientData)
                if (parsed) {
                    setLocalClientProfile(parsed)
                    if (parsed?.celular) {
                        setLocalClientId(parsed.celular)
                    }
                }
            }

            if (fromAuthUser) {
                const parsed = JSON.parse(fromAuthUser)
                if (parsed) {
                    setLocalClientProfile(parsed)
                    if (parsed?.celular) {
                        setLocalClientId(parsed.celular)
                    }
                }
            }

            if (!fromLoginPhone && !fromClientData && !fromAuthUser) {
                setLocalClientId(null)
                setLocalClientProfile(null)
            }
        } catch (e) {
            console.error('Error reading local client data for cart sidebar:', e)
            setLocalClientId(null)
            setLocalClientProfile(null)
        }
    }, [isOpen])

    useEffect(() => {
        if (user) return

        setLocalClientId(null)
        setLocalClientProfile(null)
    }, [user])

    const rawClientId = ((user as any)?.celular as string | undefined) || (localClientId || undefined)
    const clientId = rawClientId ? normalizeEcuadorianPhone(rawClientId) : undefined
    const businessId = business?.id as string | undefined

    const qrPrizeIdsInCart = useMemo(() => {
        return cart
            .filter((i: any) => i?.esPremio === true && (i?.qrCodeId || String(i?.id || '').startsWith('premio-qr-')))
            .map((item: any) => {
                if (item.qrCodeId) return String(item.qrCodeId)
                if (typeof item.id === 'string' && item.id.startsWith('premio-qr-')) return item.id.replace('premio-qr-', '')
                return null
            })
            .filter(Boolean) as string[]
    }, [cart])

    // Liberar premio QR si el cliente lo elimina del carrito (sin lecturas redundantes a Firestore)
    useEffect(() => {
        if (!isOpen) {
            prevQrPrizeIdsRef.current = qrPrizeIdsInCart
            return
        }
        const prevIds = prevQrPrizeIdsRef.current
        prevQrPrizeIdsRef.current = qrPrizeIdsInCart

        if (!businessId || !clientId || prevIds.length === 0) return
        const removedIds = prevIds.filter((id: string) => !qrPrizeIdsInCart.includes(id))
        if (removedIds.length === 0) return

        void Promise.all(removedIds.map((id: string) => unredeemQRCodePrize(clientId, businessId, id)))
            .catch((e) => console.error('Error auto-unredeeming QR prizes from cart sidebar:', e))
    }, [isOpen, businessId, clientId, qrPrizeIdsInCart])

    const clientProfile = (user as any) || localClientProfile
    const clientDisplayName = (clientProfile?.nombres || '').trim() || 'Cliente'
    const clientInitials = clientDisplayName
        .split(' ')
        .filter(Boolean)
        .slice(0, 2)
        .map((p: string) => p[0]?.toUpperCase())
        .join('')

    if (!isOpen) return null

    return (
        <div className="fixed inset-0 z-[130] overflow-hidden">
            <div className="absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity duration-300" onClick={onClose} />
            <div className="absolute right-0 top-0 h-full w-full sm:w-[450px] bg-gray-50 shadow-2xl transform transition-transform duration-300">
                <div className="h-full overflow-y-auto scrollbar-hide">
                    <div className="min-h-full flex flex-col">

                        {/* Header */}
                        <div className="px-6 pt-6 pb-4 bg-white sticky top-0 z-10 border-b border-gray-100 shadow-sm">
                            <div className="flex items-center justify-between">
                                {/* Left: Back Button + Store Name */}
                                <div className="flex items-center gap-3">
                                    <button
                                        onClick={() => {
                                            if (view === 'checkout') {
                                                setView('cart')
                                            } else {
                                                onClose()
                                            }
                                        }}
                                        className="p-2 -ml-2 text-gray-800 hover:bg-gray-100 rounded-full transition-colors"
                                    >
                                        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7" />
                                        </svg>
                                    </button>
                                    <h3 className="text-lg font-bold text-gray-900 leading-none">
                                        {view === 'checkout' ? 'Checkout' : business?.name}
                                    </h3>
                                </div>

                                {/* Right: User Profile */}
                                {(clientProfile || clientId) && (
                                    onOpenUserSidebar ? (
                                        <div
                                            onClick={() => {
                                                onClose();
                                                onOpenUserSidebar();
                                            }}
                                            className="w-10 h-10 rounded-full overflow-hidden border border-gray-200 bg-gray-100 flex items-center justify-center cursor-pointer hover:opacity-80 transition-opacity"
                                        >
                                            {clientProfile?.photoURL ? (
                                                <img
                                                    src={clientProfile.photoURL}
                                                    alt={clientDisplayName}
                                                    className="w-full h-full object-cover"
                                                    onError={(e) => {
                                                        const target = e.target as HTMLImageElement
                                                        target.style.display = 'none'
                                                    }}
                                                />
                                            ) : clientInitials ? (
                                                <span className="text-xs font-black text-gray-700">{clientInitials}</span>
                                            ) : (
                                                <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 text-gray-400" viewBox="0 0 20 20" fill="currentColor">
                                                    <path fillRule="evenodd" d="M10 9a3 3 0 100-6 3 3 0 000 6zm-7 9a7 7 0 1114 0H3z" clipRule="evenodd" />
                                                </svg>
                                            )}
                                        </div>
                                    ) : (
                                        <Link href="/profile" onClick={onClose}>
                                            <div className="w-10 h-10 rounded-full overflow-hidden border border-gray-200 bg-gray-100 flex items-center justify-center cursor-pointer hover:opacity-80 transition-opacity">
                                                {clientProfile?.photoURL ? (
                                                    <img
                                                        src={clientProfile.photoURL}
                                                        alt={clientDisplayName}
                                                        className="w-full h-full object-cover"
                                                        onError={(e) => {
                                                            const target = e.target as HTMLImageElement
                                                            target.style.display = 'none'
                                                        }}
                                                    />
                                                ) : clientInitials ? (
                                                    <span className="text-xs font-black text-gray-700">{clientInitials}</span>
                                                ) : (
                                                    <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 text-gray-400" viewBox="0 0 20 20" fill="currentColor">
                                                        <path fillRule="evenodd" d="M10 9a3 3 0 100-6 3 3 0 000 6zm-7 9a7 7 0 1114 0H3z" clipRule="evenodd" />
                                                    </svg>
                                                )}
                                            </div>
                                        </Link>
                                    )
                                )}
                            </div>


                        </div>

                        {/* Cart Content */}
                        <div className="flex-1 px-6 py-6">
                            {view === 'checkout' ? (
                                <CheckoutErrorBoundary onReset={() => setView('cart')}>
                                    <CheckoutContent
                                        embeddedBusinessId={business?.id}
                                        embeddedBusiness={business}
                                        embeddedCartItems={cart}
                                        onEmbeddedBack={() => setView('cart')}
                                        onClearCart={() => {
                                            clearCart()
                                            setView('cart')
                                        }}
                                        onOrderCreated={(orderId) => {
                                            clearCart()
                                            setView('cart')
                                            setCreatedOrderId(orderId)
                                            setOrderSidebarOpen(true)
                                        }}
                                        onAddItem={addItemToCart}
                                        products={allProducts}
                                        initialStockMap={stockLoaded ? stockMap : undefined}
                                    />
                                </CheckoutErrorBoundary>
                            ) : cart.length === 0 ? (
                                <div className="flex flex-col items-center justify-center py-20 text-center">
                                    <div className="w-32 h-32 bg-white rounded-full shadow-sm flex items-center justify-center mb-6">
                                        <i className="bi bi-cart text-5xl text-gray-300"></i>
                                    </div>
                                    <h4 className="text-xl font-bold text-gray-900 mb-2">Tu carrito está vacío</h4>
                                    <p className="text-gray-500 max-w-[200px]">¡Descubre nuestros productos y empieza a llenar tu pedido!</p>
                                    <button
                                        onClick={onClose}
                                        className="mt-8 px-8 py-3 bg-gray-900 text-white rounded-xl font-medium hover:bg-gray-800 transition-colors shadow-lg shadow-gray-200"
                                    >
                                        Explorar Menú
                                    </button>
                                </div>
                            ) : (
                                <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
                                    <div className="divide-y divide-gray-50">
                                        {[...cart]
                                            .sort((a, b) => {
                                                if (a.esPremio && !b.esPremio) return 1;
                                                if (!a.esPremio && b.esPremio) return -1;
                                                return 0;
                                            })
                                            .map((item, index) => {
                                                const isTarjeta = !!item.qrCodeId;
                                                const isRegalo = item.esPremio && !isTarjeta;

                                                const rawId = item.productId || item.id || '';
                                                const baseId = typeof rawId === 'string' && rawId.includes('-') ? rawId.split('-')[0] : rawId;
                                                const dbProduct = allProducts.find((p: any) => p.id === (item.productId || item.id))
                                                    ?? allProducts.find((p: any) => typeof item.id === 'string' && item.id.startsWith(p.id + '-'))
                                                    ?? allProducts.find((p: any) => p.id === baseId);

                                                const hasDbVariants = Boolean(dbProduct?.variants && dbProduct.variants.length > 0);
                                                const isOptionsOnly = !hasDbVariants && !!item.variantName;

                                                // Se muestra el nombre del producto si son solo opciones, o la variante si existe
                                                const displayName = isRegalo || isTarjeta
                                                    ? item.name
                                                    : isOptionsOnly
                                                        ? (item.productName || item.name)
                                                        : (item.variantName ? item.variantName : (item.productName || item.name));

                                                const isAvailable = isCartItemEffectivelyAvailable(item, allProducts, stockMap);

                                                return (
                                                    <div
                                                        key={`${item.id}-${item.variantName || index}`}
                                                        className={`p-4 flex items-center gap-3 transition-all ${!isAvailable ? 'opacity-60 grayscale bg-gray-100/55 text-gray-400' : isTarjeta ? 'bg-blue-50/30' : isRegalo ? 'bg-amber-50/30' : ''}`}
                                                    >
                                                        {/* Imagen del producto */}
                                                        <div className="w-12 h-12 rounded-xl overflow-hidden bg-gray-50 flex-shrink-0 border border-gray-100">
                                                            <img
                                                                src={item.image || business?.image}
                                                                alt={displayName}
                                                                className="w-full h-full object-cover"
                                                                style={{ objectPosition: item.imagePosition || 'center' }}
                                                                onError={(e) => {
                                                                    const target = e.target as HTMLImageElement
                                                                    if (target.src !== business?.image) target.src = business?.image || ''
                                                                }}
                                                            />
                                                        </div>

                                                        {/* Información del item */}
                                                        <div className="flex-1 min-w-0">
                                                            <div className="flex items-center flex-wrap gap-x-2 gap-y-1">
                                                                <p className={`font-bold text-sm leading-tight ${!isAvailable ? 'text-gray-400' : isTarjeta ? 'text-blue-900' : isRegalo ? 'text-amber-900' : 'text-gray-900'}`}>
                                                                    {displayName}
                                                                </p>
                                                                {isTarjeta ? (
                                                                    <span className="text-[9px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded font-black uppercase tracking-wider border border-blue-200">
                                                                        Tarjeta
                                                                    </span>
                                                                ) : isRegalo ? (
                                                                    <span className="text-[9px] bg-amber-200 text-amber-800 px-1.5 py-0.5 rounded font-black uppercase tracking-wider">
                                                                        Regalo
                                                                    </span>
                                                                ) : null}
                                                            </div>
                                                            {isOptionsOnly && item.variantName && (
                                                                <p className="text-xs text-gray-500 font-medium mt-0.5 leading-snug">
                                                                    {item.variantName}
                                                                </p>
                                                            )}
                                                            {item.originalBusinessName && (
                                                                <div className="flex items-center gap-1.5 text-[10px] font-bold text-amber-600 bg-amber-50 rounded-full px-2 py-1 w-max mt-1 border border-amber-100 shadow-sm leading-none">
                                                                    {item.originalBusinessImage ? (
                                                                        <img
                                                                            src={item.originalBusinessImage}
                                                                            alt={item.originalBusinessName}
                                                                            className="w-3.5 h-3.5 rounded-full object-cover border border-amber-200/60 shadow-inner flex-shrink-0"
                                                                        />
                                                                    ) : (
                                                                        <i className="bi bi-share-fill text-[8px] animate-pulse"></i>
                                                                    )}
                                                                    <span>DE: {item.originalBusinessName.toUpperCase()}</span>
                                                                </div>
                                                            )}
                                                            {!isAvailable && (
                                                                <p className="text-[11px] font-semibold text-rose-600 flex items-center gap-1 mt-0.5 animate-pulse">
                                                                    <i className="bi bi-exclamation-triangle-fill"></i> No disponible (quítalo para continuar)
                                                                </p>
                                                            )}
                                                            <div className="flex items-center justify-between mt-1">
                                                                <span className="font-medium text-gray-600 text-sm">
                                                                    {item.price === 0 ? 'Gratis' : formatPrice(item.price * item.quantity)}
                                                                </span>
                                                            </div>
                                                        </div>

                                                        {/* Controles de cantidad y eliminar */}
                                                        <div className="flex items-center gap-2">
                                                            {!item.esPremio ? (
                                                                <div className="flex items-center bg-gray-100 rounded-lg p-0.5 scale-90">
                                                                    <button
                                                                        onClick={() => updateQuantity(item.id, item.quantity - 1, item.variantName)}
                                                                        className="w-7 h-7 flex items-center justify-center bg-white rounded-md text-gray-600 shadow-sm hover:text-red-500 disabled:opacity-50"
                                                                        disabled={item.quantity <= 1}
                                                                    >
                                                                        −
                                                                    </button>
                                                                    <span className="w-7 text-center font-bold text-sm text-gray-900">
                                                                        {item.quantity}
                                                                    </span>
                                                                    <button
                                                                        onClick={() => updateQuantity(item.id, item.quantity + 1, item.variantName)}
                                                                        className="w-7 h-7 flex items-center justify-center bg-white rounded-md text-gray-600 shadow-sm hover:text-green-600"
                                                                    >
                                                                        +
                                                                    </button>
                                                                </div>
                                                            ) : (
                                                                <span className={`font-bold text-xs px-2 ${isTarjeta ? 'text-blue-900' : 'text-amber-900'}`}>x1</span>
                                                            )}

                                                            <button
                                                                onClick={() => removeFromCart(item.id, item.variantName)}
                                                                className="w-8 h-8 flex items-center justify-center text-gray-300 hover:text-red-500 hover:bg-red-50 rounded-lg transition-all"
                                                            >
                                                                <i className="bi bi-trash"></i>
                                                            </button>
                                                        </div>
                                                    </div>
                                                )
                                            })}
                                        </div>

                                        {/* Quick Addons Carousel Section */}
                                        {quickAddonsToShow.length > 0 && (
                                            <div className="mt-8 space-y-4 p-4 border-t border-gray-100">
                                                <div className="flex items-center justify-between">
                                                    <h4 className="text-sm font-black text-gray-900 tracking-tight">
                                                        Acompaña tu pedido
                                                    </h4>
                                                    <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest bg-gray-100 px-2 py-0.5 rounded-full">
                                                        Añadidos rápidos
                                                    </span>
                                                </div>
                                                {/* Horizontal Scroll Carousel container */}
                                                <div className="flex gap-4 overflow-x-auto pb-4 scrollbar-hide -mx-6 px-6 snap-x snap-mandatory">
                                                    {quickAddonsToShow.map((product) => {
                                                        const displayPrice = getProductPublicPrice(product, business);

                                                        return (
                                                            <div
                                                                key={product.id}
                                                                onClick={() => handleProductClick(product)}
                                                                className="flex-shrink-0 w-[130px] bg-white border border-gray-100/80 rounded-2xl p-3 shadow-sm hover:shadow-md transition-all active:scale-[0.98] cursor-pointer snap-start relative group flex flex-col justify-between"
                                                            >
                                                                <div>
                                                                    {/* Product image */}
                                                                    <div className="w-full aspect-square bg-gray-50 rounded-xl overflow-hidden mb-2 relative border border-gray-50/50">
                                                                        {product.image ? (
                                                                            <img
                                                                                src={product.image}
                                                                                alt={product.name}
                                                                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                                                                            />
                                                                        ) : (
                                                                            <div className="w-full h-full flex items-center justify-center bg-gray-50 text-gray-400 font-bold text-lg">
                                                                                {product.name.charAt(0)}
                                                                            </div>
                                                                        )}
                                                                    </div>
                                                                    {/* Product name & price */}
                                                                    <p className="font-bold text-xs text-gray-950 line-clamp-2 leading-tight">
                                                                        {product.name}
                                                                    </p>
                                                                </div>
                                                                <div className="mt-2 flex items-center justify-between">
                                                                    <span className="font-black text-xs text-red-600">
                                                                        {formatPrice(displayPrice)}
                                                                    </span>
                                                                    {/* Floating button with + symbol */}
                                                                    <button
                                                                        type="button"
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            handleProductClick(product);
                                                                        }}
                                                                        className="w-7 h-7 rounded-full bg-gray-900 text-white flex items-center justify-center hover:bg-black hover:scale-110 transition-all shadow-sm active:scale-90"
                                                                    >
                                                                        <i className="bi bi-plus text-xs"></i>
                                                                    </button>
                                                                </div>
                                                            </div>
                                                        )
                                                    })}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>


                        {/* Footer */}
                        {cart.length > 0 && view === 'cart' && (
                            <div className="mt-auto bg-white border-t border-gray-100 p-6 pb-8 space-y-6">
                                {/* Resumen */}
                                <div className="space-y-3">
                                    <div className="flex justify-between text-gray-600">
                                        <span>Subtotal</span>
                                        <span className="font-medium text-gray-900">{formatPrice(cartTotal)}</span>
                                    </div>
                                    <div className="flex justify-between text-gray-600">
                                        <span>Envío</span>
                                        <span className="text-gray-400 text-sm">Calculado al finalizar</span>
                                    </div>
                                    <div className="pt-4 border-t border-gray-100 flex justify-between items-end">
                                        <div>
                                            <span className="block text-sm text-gray-500 mb-1">Total a pagar</span>
                                            <span className="text-3xl font-bold text-gray-900 tracking-tight">{formatPrice(cartTotal)}</span>
                                        </div>
                                    </div>
                                </div>

                                {/* Actions */}
                                {cartTotal > 0 ? (
                                    <div className="space-y-3">
                                        <button
                                            type="button"
                                            disabled={hasUnavailableItems}
                                            className={`block w-full py-4 rounded-2xl text-center font-bold text-lg transition-all duration-200 transform ${
                                                hasUnavailableItems
                                                    ? 'bg-gray-200 text-gray-400 cursor-not-allowed shadow-none active:scale-100'
                                                    : 'bg-gray-900 text-white hover:bg-gray-800 shadow-xl shadow-gray-200 active:scale-[0.98]'
                                            }`}
                                            onClick={() => setView('checkout')}
                                        >
                                            Continuar con el pedido
                                        </button>
                                        <button
                                            type="button"
                                            onClick={onClose}
                                            className="block w-full bg-gray-100 text-gray-800 hover:bg-gray-250 py-4 rounded-2xl transition-all duration-200 font-bold text-lg text-center"
                                        >
                                            Agregar más
                                        </button>
                                    </div>
                                ) : (
                                    <button
                                        onClick={() => {
                                            const storePath = `/${business?.username}`
                                            if (pathname === storePath || pathname.startsWith(`${storePath}/`)) {
                                                onClose()
                                            } else {
                                                router.push(storePath)
                                                onClose()
                                            }
                                        }}
                                        className="block w-full bg-gray-100 text-gray-500 py-4 rounded-2xl hover:bg-gray-200 transition-all duration-200 font-medium text-lg"
                                    >
                                        Agrega productos para continuar
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            </div>

            <OrderSidebar
                isOpen={orderSidebarOpen}
                onClose={() => {
                    setOrderSidebarOpen(false)
                    onClose()
                }}
                orderId={createdOrderId}
            />
        </div>
    )
}

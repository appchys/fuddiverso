'use client'

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Business, Order, Product } from '@/types'
import {
  getIngredientStockSummary,
  getCachedIngredientStockSummary,
  getStockMovements,
  addFavoriteIngredient,
  removeFavoriteIngredient,
  IngredientStockMovement,
  IngredientStockSummary,
  recordStockMovement
} from '@/lib/database'
import { db } from '@/lib/firebase'
import { collection, onSnapshot } from 'firebase/firestore'
import StockConfigModal from '@/components/StockConfigModal'
import { resolveItemIngredients } from '@/lib/stock-utils'

interface FavoriteIngredientsStockBarProps {
  business: Business
  orders?: Order[]
  products?: Product[]
}

export default function FavoriteIngredientsStockBar({
  business,
  orders,
  products
}: FavoriteIngredientsStockBarProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [isMounted, setIsMounted] = useState(false)
  const [activeView, setActiveView] = useState<'favorites' | 'inventory'>('favorites')
  const [inventorySearch, setInventorySearch] = useState('')

  useEffect(() => {
    setIsMounted(true)
  }, [])

  const initialCachedSummary = business?.id ? getCachedIngredientStockSummary(business.id) : null
  const [stockSummary, setStockSummary] = useState<IngredientStockSummary[]>(() => initialCachedSummary || [])
  const [favoriteIds, setFavoriteIds] = useState<string[]>(business.favoriteIngredients || [])
  const [loading, setLoading] = useState(() => !initialCachedSummary || initialCachedSummary.length === 0)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [stockConfigIngredient, setStockConfigIngredient] = useState<IngredientStockSummary | null>(null)
  const [quickAddIngredient, setQuickAddIngredient] = useState<IngredientStockSummary | null>(null)
  const [quickAddQty, setQuickAddQty] = useState<string>('10')

  // Estado para modal de Registrar Movimiento (desde Inventario o + Nuevo)
  const [showMovementModal, setShowMovementModal] = useState(false)
  const [movementTargetIngredient, setMovementTargetIngredient] = useState<IngredientStockSummary | null>(null)
  const [newMovement, setNewMovement] = useState({
    ingredientName: '',
    type: 'entry' as 'entry' | 'sale' | 'adjustment',
    quantity: '',
    date: new Date().toISOString().split('T')[0],
    notes: '',
    unitCost: ''
  })

  // Estado para modal de Historial de Movimientos
  const [showHistoryModal, setShowHistoryModal] = useState(false)
  const [historyIngredient, setHistoryIngredient] = useState<IngredientStockSummary | null>(null)
  const [historyMovements, setHistoryMovements] = useState<IngredientStockMovement[]>([])
  const [loadingHistory, setLoadingHistory] = useState(false)

  const containerRef = useRef<HTMLDivElement>(null)

  // Calcular consumos de ingredientes de hoy agrupados por pendientes y entregados
  const { pendingUsageByIngredient, deliveredUsageByIngredient } = useMemo(() => {
    const pendingMap = new Map<string, number>()
    const deliveredMap = new Map<string, number>()
    if (!orders || orders.length === 0) {
      return { pendingUsageByIngredient: pendingMap, deliveredUsageByIngredient: deliveredMap }
    }

    orders.forEach(order => {
      if (order.status === 'cancelled') return
      if (!order.items || !Array.isArray(order.items)) return

      const isDelivered = order.status === 'delivered'
      const isPending = ['borrador', 'pending', 'confirmed', 'preparing', 'ready', 'on_way'].includes(order.status)
      if (!isDelivered && !isPending) return

      const targetMap = isDelivered ? deliveredMap : pendingMap

      order.items.forEach(item => {
        const itemQty = Number(item.quantity) || 1
        const rawId = item.productId || item.product?.id || item.id || ''
        const prodId = (typeof rawId === 'string' && rawId.includes('-combo-'))
          ? rawId.split('-combo-')[0]
          : rawId

        const productName = item.name || item.product?.name
        const product = products?.find(p => p.id === prodId) || (productName && products ? products.find(p => p.name === productName) : undefined) || item.product

        const resolved = resolveItemIngredients(item, product, business?.rewardSettings)
        if (resolved && resolved.length > 0) {
          resolved.forEach(ing => {
            const normName = (ing.name || '').trim().toLowerCase()
            const qty = (Number(ing.quantity) || 1) * itemQty
            targetMap.set(normName, (targetMap.get(normName) || 0) + qty)
          })
        } else {
          const prodName = (item.name || item.product?.name || '').trim().toLowerCase()
          targetMap.set(prodName, (targetMap.get(prodName) || 0) + itemQty)
        }
      })
    })

    return { pendingUsageByIngredient: pendingMap, deliveredUsageByIngredient: deliveredMap }
  }, [orders, products, business?.rewardSettings])

  // Cargar datos de stock (los favoritos vienen del negocio, que el dashboard mantiene en tiempo real)
  const loadStockData = useCallback(async (showIndicator = false) => {
    if (!business?.id) return
    if (showIndicator) setIsRefreshing(true)
    try {
      const summary = await getIngredientStockSummary(business.id, { forceRefresh: true })
      setStockSummary(summary)
    } catch (error) {
      console.error('Error al cargar stock de ingredientes favoritos:', error)
    } finally {
      setLoading(false)
      if (showIndicator) setIsRefreshing(false)
    }
  }, [business?.id])

  // Sincronizar favoritos desde el documento del negocio (sin lecturas extra a Firestore)
  const favoriteIngredientsKey = (business.favoriteIngredients || []).join('|')
  useEffect(() => {
    if (Array.isArray(business.favoriteIngredients)) {
      setFavoriteIds(business.favoriteIngredients)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [favoriteIngredientsKey])

  // Carga inicial y listener en tiempo real
  useEffect(() => {
    if (!business?.id) return

    let debounceTimer: ReturnType<typeof setTimeout> | null = null

    // Listener sobre la biblioteca de ingredientes: cada movimiento de stock actualiza
    // currentStock del ingrediente, así que no hace falta escuchar todo el historial
    // de ingredientStockMovements (que crece sin límite). El primer snapshot hace la carga inicial.
    const libraryRef = collection(db, 'businesses', business.id, 'ingredientLibrary')
    const unsubscribeLibrary = onSnapshot(
      libraryRef,
      () => {
        if (debounceTimer) clearTimeout(debounceTimer)
        debounceTimer = setTimeout(() => {
          loadStockData()
        }, 300)
      },
      (error) => {
        console.error('Error en listener de biblioteca de ingredientes:', error)
        loadStockData()
      }
    )

    // Limpieza de suscripciones
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer)
      unsubscribeLibrary()
    }
  }, [business?.id, loadStockData])

  // Bloquear el scroll del documento cuando el sidebar esté abierto
  useEffect(() => {
    if (isOpen) {
      const originalOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
      return () => {
        document.body.style.overflow = originalOverflow
      }
    }
  }, [isOpen])

  // Cerrar con Escape (priorizando modales internos)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showHistoryModal) {
          setShowHistoryModal(false)
        } else if (showMovementModal) {
          setShowMovementModal(false)
        } else if (quickAddIngredient) {
          setQuickAddIngredient(null)
        } else if (!stockConfigIngredient) {
          setIsOpen(false)
        }
      }
    }
    if (isOpen) {
      document.addEventListener('keydown', handleKeyDown)
    }
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isOpen, showHistoryModal, showMovementModal, quickAddIngredient, stockConfigIngredient])

  const normalizeIngName = (name: string) => name.trim().toLowerCase()

  const getMatchedFavoriteId = useCallback((ing: IngredientStockSummary): string | null => {
    const normName = normalizeIngName(ing.ingredientName)
    const genId = `ing_${normName.replace(/\s+/g, '_')}`
    if (favoriteIds.includes(ing.ingredientId)) return ing.ingredientId
    if (favoriteIds.includes(genId)) return genId
    if (ing.libraryId && favoriteIds.includes(ing.libraryId)) return ing.libraryId
    if (favoriteIds.includes(normName)) return normName
    return null
  }, [favoriteIds])

  const isFavorite = useCallback((ing: IngredientStockSummary): boolean => {
    return getMatchedFavoriteId(ing) !== null
  }, [getMatchedFavoriteId])

  // Filtrar y ordenar los ingredientes marcados como favoritos
  const favoriteIngredients = useMemo(() => {
    if (!favoriteIds || favoriteIds.length === 0 || stockSummary.length === 0) {
      return []
    }
    return stockSummary.filter(ing => isFavorite(ing))
  }, [stockSummary, favoriteIds, isFavorite])

  // Lista completa de Inventario: favoritos primero, luego alfabéticamente, filtrada por búsqueda
  const inventoryIngredients = useMemo(() => {
    const q = inventorySearch.trim().toLowerCase()
    const filtered = q
      ? stockSummary.filter(ing => ing.ingredientName.toLowerCase().includes(q))
      : stockSummary
    return [...filtered].sort((a, b) => {
      const aFav = isFavorite(a)
      const bFav = isFavorite(b)
      if (aFav && !bFav) return -1
      if (!aFav && bFav) return 1
      return a.ingredientName.localeCompare(b.ingredientName)
    })
  }, [stockSummary, inventorySearch, isFavorite])

  const groupedHistoryMovements = useMemo(() => {
    const groups: Record<string, IngredientStockMovement[]> = {}
    historyMovements.forEach(m => {
      if (!groups[m.date]) groups[m.date] = []
      groups[m.date].push(m)
    })
    return Object.entries(groups).sort((a, b) => b[0].localeCompare(a[0]))
  }, [historyMovements])

  const toggleFavorite = (ing: IngredientStockSummary, e: React.MouseEvent) => {
    e.stopPropagation()
    if (!business?.id) return
    const matchedId = getMatchedFavoriteId(ing)
    const targetId = matchedId || ing.ingredientId

    if (matchedId) {
      setFavoriteIds(prev => prev.filter(id => id !== matchedId))
      removeFavoriteIngredient(business.id, matchedId).catch(error => {
        console.error('Error quitando ingrediente favorito:', error)
        setFavoriteIds(prev => (prev.includes(matchedId) ? prev : [...prev, matchedId]))
      })
    } else {
      setFavoriteIds(prev => (prev.includes(targetId) ? prev : [...prev, targetId]))
      addFavoriteIngredient(business.id, targetId).catch(error => {
        console.error('Error agregando ingrediente favorito:', error)
        setFavoriteIds(prev => prev.filter(id => id !== targetId))
      })
    }
  }

  const openMovementModal = (ing: IngredientStockSummary | null, e?: React.MouseEvent) => {
    e?.stopPropagation()
    setMovementTargetIngredient(ing)
    setNewMovement({
      ingredientName: ing?.ingredientName || '',
      type: 'entry',
      quantity: '',
      date: new Date().toISOString().split('T')[0],
      notes: '',
      unitCost: ing?.unitCost !== undefined && ing.unitCost !== null ? ing.unitCost.toString() : ''
    })
    setShowMovementModal(true)
  }

  const handleCreateMovement = (e: React.FormEvent) => {
    e.preventDefault()
    if (!business?.id) return

    const ingName = (movementTargetIngredient?.ingredientName || newMovement.ingredientName).trim()
    if (!ingName) return
    const ingId =
      movementTargetIngredient?.ingredientId ||
      `ing_${normalizeIngName(ingName).replace(/\s+/g, '_')}`
    const qty = parseFloat(newMovement.quantity)
    if (isNaN(qty) || qty === 0) return

    const movType = newMovement.type
    const movDate = newMovement.date || new Date().toISOString().split('T')[0]
    const movNotes = newMovement.notes
    const movUnitCost = movType === 'entry' ? parseFloat(newMovement.unitCost) || 0 : 0

    let delta = 0
    if (movType === 'entry' || movType === 'adjustment') {
      delta = qty
    } else if (movType === 'sale') {
      delta = -qty
    }

    // 1. Actualización optimista inmediata
    setStockSummary(prev => {
      const exists = prev.some(item => item.ingredientId === ingId)
      if (exists) {
        return prev.map(item =>
          item.ingredientId === ingId
            ? {
                ...item,
                currentStock: Math.max(0, item.currentStock + delta),
                unitCost: movType === 'entry' && movUnitCost > 0 ? movUnitCost : item.unitCost
              }
            : item
        )
      }
      return [
        ...prev,
        {
          ingredientId: ingId,
          ingredientName: ingName,
          currentStock: Math.max(0, delta),
          unit: 'unidad',
          unitCost: movUnitCost,
          isStockLimited: false,
          minStock: 0,
          movements: []
        }
      ]
    })

    setShowMovementModal(false)
    setMovementTargetIngredient(null)
    setNewMovement({
      ingredientName: '',
      type: 'entry',
      quantity: '',
      date: new Date().toISOString().split('T')[0],
      notes: '',
      unitCost: ''
    })

    // 2. Guardar en segundo plano en Firebase
    recordStockMovement({
      ingredientId: ingId,
      ingredientName: ingName,
      type: movType,
      quantity: qty,
      date: movDate,
      notes: movNotes,
      businessId: business.id,
      unitCost: movUnitCost
    }).catch(error => {
      console.error('Error al registrar el movimiento:', error)
      alert('Error al registrar el movimiento en el servidor')
      loadStockData(false)
    })
  }

  const openHistoryModal = async (ing: IngredientStockSummary, e: React.MouseEvent) => {
    e.stopPropagation()
    setHistoryIngredient(ing)
    setHistoryMovements([])
    setShowHistoryModal(true)
    setLoadingHistory(true)
    try {
      if (business?.id) {
        const history = await getStockMovements(business.id, ing.ingredientId, undefined, undefined, 100)
        setHistoryMovements(history)
      }
    } catch (error) {
      console.error('Error al cargar historial de movimientos:', error)
    } finally {
      setLoadingHistory(false)
    }
  }

  // Estadísticas globales de favoritos
  const stats = useMemo(() => {
    let outOfStockCount = 0
    let lowStockCount = 0
    let optimalCount = 0

    favoriteIngredients.forEach(ing => {
      if (ing.isStockLimited) {
        if (ing.currentStock <= 0) {
          outOfStockCount++
        } else if (ing.currentStock <= (ing.minStock ?? 0)) {
          lowStockCount++
        } else {
          optimalCount++
        }
      } else {
        optimalCount++
      }
    })

    return {
      outOfStockCount,
      lowStockCount,
      optimalCount,
      total: favoriteIngredients.length,
      hasOutOfStock: outOfStockCount > 0,
      hasLowStock: lowStockCount > 0
    }
  }, [favoriteIngredients])

  // Manejar adición rápida de existencias
  const handleQuickAdd = (e: React.FormEvent) => {
    e.preventDefault()
    if (!quickAddIngredient || !business?.id) return
    const qty = parseFloat(quickAddQty)
    if (isNaN(qty) || qty <= 0) return

    const targetIngId = quickAddIngredient.ingredientId
    const targetName = quickAddIngredient.ingredientName
    const targetUnit = quickAddIngredient.unit || 'uds'

    // 1. Actualización optimista inmediata en memoria (0ms de espera)
    setStockSummary(prev => prev.map(item => {
      if (item.ingredientId === targetIngId) {
        return {
          ...item,
          currentStock: item.currentStock + qty
        }
      }
      return item
    }))

    // Cerrar modal al instante
    setQuickAddIngredient(null)
    setQuickAddQty('10')

    // 2. Guardar en segundo plano en Firebase
    const today = new Date().toISOString().split('T')[0]
    recordStockMovement({
      businessId: business.id,
      ingredientId: targetIngId,
      ingredientName: targetName,
      type: 'entry',
      quantity: qty,
      date: today,
      notes: `Entrada rápida (+${qty} ${targetUnit})`
    }).catch(error => {
      console.error('Error al registrar entrada rápida de stock en segundo plano:', error)
      alert(`Error al guardar entrada de stock para "${targetName}"`)
      loadStockData(false)
    })
  }

  return (
    <div className="relative" ref={containerRef}>
      {/* Botón Disparador (Ícono en el header) */}
      <button
        onClick={(e) => {
          e.stopPropagation()
          setIsOpen(!isOpen)
        }}
        className={`relative p-2 rounded-lg transition-colors ${
          isOpen
            ? 'text-amber-700 bg-amber-50 hover:bg-amber-100'
            : stats.hasOutOfStock
            ? 'text-rose-600 bg-rose-50 hover:bg-rose-100'
            : 'text-gray-500 hover:bg-gray-100'
        }`}
        title={
          stats.hasOutOfStock
            ? `¡Atención! Hay ${stats.outOfStockCount} ingrediente(s) sin stock`
            : stats.hasLowStock
            ? `Alerta: Hay ${stats.lowStockCount} ingrediente(s) con stock bajo`
            : 'Ver stock de ingredientes favoritos'
        }
        aria-label="Stock de ingredientes favoritos"
        aria-expanded={isOpen}
      >
        <i className="bi bi-boxes text-xl"></i>

        {/* Punto de Notificación: Si hay al menos un producto sin stock */}
        {stats.hasOutOfStock ? (
          <span className="absolute -top-0.5 -right-0.5 flex h-3 w-3">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-3 w-3 bg-rose-600 ring-2 ring-white"></span>
          </span>
        ) : stats.hasLowStock ? (
          /* Punto de notificación ámbar si no hay en 0 pero sí con stock bajo */
          <span className="absolute -top-0.5 -right-0.5 flex h-2.5 w-2.5">
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-amber-500 ring-2 ring-white"></span>
          </span>
        ) : null}
      </button>

      {/* Renderizado mediante Portal en document.body para evitar recortes de overflow/transition del contenedor */}
      {isMounted && createPortal(
        <>
          {/* Backdrop oscuro translúcido con desenfoque de fondo para el Sidebar */}
          <div
            className={`fixed inset-0 bg-slate-950/40 backdrop-blur-sm z-[9998] transition-opacity duration-300 ${
              isOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
            }`}
            onClick={(e) => {
              e.stopPropagation()
              setIsOpen(false)
            }}
            aria-hidden="true"
          />

          {/* Sidebar Lateral (Drawer) de Stock de Ingredientes */}
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Stock de Ingredientes Favoritos"
            onClick={(e) => e.stopPropagation()}
            className={`fixed inset-y-0 right-0 z-[9999] w-full sm:w-[480px] md:w-[520px] max-w-full bg-white shadow-2xl border-l border-gray-200/80 flex flex-col h-full transform transition-transform duration-300 ease-in-out ${
              isOpen ? 'translate-x-0' : 'translate-x-full pointer-events-none'
            }`}
          >
            {/* Cabecera del Sidebar */}
            <div className="px-5 py-4 bg-gradient-to-r from-[#F9F5E9]/70 via-white to-white border-b border-[#E8E1D3] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-amber-500/10 flex items-center justify-center text-amber-500 shrink-0">
                  <i className={`bi ${activeView === 'favorites' ? 'bi-star-fill' : 'bi-boxes'} text-base`}></i>
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-base font-black text-[#1F1A17] tracking-tight leading-tight truncate">
                      {activeView === 'favorites' ? 'Stock de Favoritos' : 'Inventario'}
                    </h3>
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#F9F5E9] border border-[#E8E1D3] text-[#1F1A17]">
                      {activeView === 'favorites'
                        ? `${favoriteIngredients.length} fijado${favoriteIngredients.length === 1 ? '' : 's'}`
                        : `${stockSummary.length} insumo${stockSummary.length === 1 ? '' : 's'}`}
                    </span>
                  </div>
                  <p className="text-xs font-medium text-gray-500 truncate mt-0.5">
                    {activeView === 'favorites'
                      ? 'Monitoreo de ingredientes en tiempo real'
                      : 'Administra existencias, movimientos y favoritos'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {/* Badges de alertas */}
                {stats.outOfStockCount > 0 && (
                  <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-50 text-rose-700 text-xs font-black border border-rose-200">
                    <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse"></span>
                    {stats.outOfStockCount} sin stock
                  </span>
                )}

                {/* Botón Refrescar */}
                <button
                  type="button"
                  onClick={() => loadStockData(true)}
                  disabled={isRefreshing}
                  className={`p-2 text-gray-400 hover:text-[#1F1A17] hover:bg-[#F9F5E9] rounded-xl transition-all ${
                    isRefreshing ? 'animate-spin text-amber-500' : ''
                  }`}
                  title="Actualizar stock"
                  aria-label="Actualizar stock"
                >
                  <i className="bi bi-arrow-repeat text-base"></i>
                </button>

                {/* Botón Cerrar Sidebar */}
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="w-9 h-9 rounded-full bg-gray-100 hover:bg-rose-50 text-gray-600 hover:text-[#C11640] flex items-center justify-center transition-all shrink-0 active:scale-95 border border-gray-200"
                  title="Cerrar panel lateral"
                  aria-label="Cerrar panel lateral"
                >
                  <i className="bi bi-x-lg text-sm font-bold"></i>
                </button>
              </div>
            </div>

            {/* Pestañas internas: Favoritos / Inventario */}
            <div className="px-4 py-2.5 bg-white border-b border-[#E8E1D3] shrink-0">
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-full bg-[#F9F5E9] border border-[#E8E1D3]">
                <button
                  type="button"
                  onClick={() => setActiveView('favorites')}
                  className={`py-1.5 px-3 rounded-full text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                    activeView === 'favorites'
                      ? 'bg-[#465945] text-white shadow-sm'
                      : 'text-[#1F1A17]/70 hover:text-[#1F1A17]'
                  }`}
                >
                  <i className="bi bi-star-fill text-[11px]"></i>
                  <span>Favoritos ({favoriteIngredients.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveView('inventory')}
                  className={`py-1.5 px-3 rounded-full text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                    activeView === 'inventory'
                      ? 'bg-[#465945] text-white shadow-sm'
                      : 'text-[#1F1A17]/70 hover:text-[#1F1A17]'
                  }`}
                >
                  <i className="bi bi-boxes text-[11px]"></i>
                  <span>Inventario ({stockSummary.length})</span>
                </button>
              </div>
            </div>

            {/* Leyenda de barra (solo en Favoritos) o buscador + nuevo (en Inventario) */}
            {activeView === 'favorites' ? (
              <div className="px-5 py-2.5 bg-gray-50/70 border-b border-gray-100 flex items-center justify-between gap-2 text-xs text-gray-500 overflow-x-auto shrink-0 select-none">
                <span className="font-bold text-gray-700 uppercase tracking-wider text-[10px] shrink-0">Barra:</span>
                <div className="flex items-center gap-4 shrink-0">
                  <span className="flex items-center gap-1.5 font-semibold text-amber-700">
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-400 border border-amber-300"></span> Mínimo
                  </span>
                  <span className="flex items-center gap-1.5 font-semibold text-emerald-700">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 border border-emerald-400"></span> Disponibles
                  </span>
                  <span className="flex items-center gap-1.5 font-semibold text-gray-600">
                    <span className="w-2.5 h-2.5 rounded-full bg-gray-400 border border-gray-300"></span> Comprometidos
                  </span>
                </div>
              </div>
            ) : (
              <div className="px-4 py-2.5 bg-white border-b border-gray-100 flex items-center gap-2 shrink-0">
                <div className="relative flex-1">
                  <i className="bi bi-search absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-xs"></i>
                  <input
                    type="text"
                    value={inventorySearch}
                    onChange={(e) => setInventorySearch(e.target.value)}
                    placeholder="Buscar ingrediente..."
                    className="w-full pl-8 pr-7 py-2 bg-[#F9F5E9]/60 border border-[#E8E1D3] rounded-full text-xs font-medium text-[#1F1A17] placeholder:text-gray-400 focus:outline-none focus:bg-white focus:border-[#465945] transition-colors"
                  />
                  {inventorySearch && (
                    <button
                      type="button"
                      onClick={() => setInventorySearch('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                      aria-label="Limpiar búsqueda"
                    >
                      <i className="bi bi-x-circle-fill text-xs"></i>
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => openMovementModal(null)}
                  className="px-3.5 py-2 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-bold flex items-center gap-1.5 shrink-0 transition-all active:scale-95 shadow-sm"
                  title="Registrar nuevo insumo o movimiento"
                >
                  <i className="bi bi-plus-lg text-xs"></i>
                  <span>Nuevo</span>
                </button>
              </div>
            )}

          {/* Contenido / Listado */}
          <div className="p-3.5 space-y-2.5 overflow-y-auto flex-1 custom-scrollbar">
            {loading && stockSummary.length === 0 ? (
              <div className="space-y-3 py-2">
                {[1, 2, 3, 4].map(idx => (
                  <div key={idx} className="bg-gray-50/70 rounded-xl p-3 border border-gray-100 animate-pulse space-y-2">
                    <div className="h-3.5 bg-gray-200 rounded w-1/2"></div>
                    <div className="h-2 bg-gray-200 rounded-full w-full"></div>
                  </div>
                ))}
              </div>
            ) : activeView === 'inventory' ? (
              inventoryIngredients.length === 0 ? (
                <div className="py-10 px-4 text-center">
                  <div className="w-12 h-12 rounded-2xl bg-[#F9F5E9] border border-[#E8E1D3] flex items-center justify-center text-[#465945] mx-auto mb-3">
                    <i className="bi bi-boxes text-xl"></i>
                  </div>
                  <h4 className="text-sm font-black text-[#1F1A17] tracking-tight mb-1">
                    {inventorySearch ? 'Sin coincidencias' : 'Sin ingredientes registrados'}
                  </h4>
                  <p className="text-xs font-medium text-gray-500 leading-relaxed mb-4 max-w-xs mx-auto">
                    {inventorySearch
                      ? `No encontramos insumos que coincidan con "${inventorySearch}".`
                      : 'Agrega un movimiento para comenzar a controlar las existencias de tus insumos.'}
                  </p>
                  {inventorySearch ? (
                    <button
                      type="button"
                      onClick={() => setInventorySearch('')}
                      className="px-4 py-2 rounded-full border border-[#E8E1D3] text-xs font-bold text-[#1F1A17] hover:bg-[#F9F5E9] transition-colors"
                    >
                      Limpiar filtro
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openMovementModal(null)}
                      className="px-5 py-2.5 bg-[#C11640] hover:bg-[#A31135] text-white rounded-full text-xs font-bold transition-all shadow-sm inline-flex items-center gap-2 active:scale-95"
                    >
                      <i className="bi bi-plus-lg"></i>
                      <span>Registrar insumo</span>
                    </button>
                  )}
                </div>
              ) : (
                inventoryIngredients.map(ing => {
                  const isFav = isFavorite(ing)
                  const isLimited = ing.isStockLimited ?? false
                  const stockVal = Math.round(ing.currentStock)
                  const minVal = ing.minStock ?? 0
                  const isOutOfStock = isLimited && stockVal <= 0
                  const isLowStock = isLimited && !isOutOfStock && stockVal <= minVal

                  return (
                    <div
                      key={ing.ingredientId}
                      className={`rounded-2xl border p-3 transition-all bg-white flex items-center justify-between gap-2.5 ${
                        isOutOfStock
                          ? 'border-rose-200 bg-rose-50/20'
                          : isLowStock
                          ? 'border-amber-200 bg-amber-50/15'
                          : 'border-[#E8E1D3]/80 hover:border-[#E8E1D3]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-black text-sm text-[#1F1A17] tracking-tight leading-tight truncate" title={ing.ingredientName}>
                            {ing.ingredientName}
                          </span>
                          {(isOutOfStock || isLowStock) && (
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                isOutOfStock ? 'bg-rose-500 animate-pulse' : 'bg-amber-500'
                              }`}
                              title={isOutOfStock ? 'Sin stock' : 'Stock bajo'}
                            ></span>
                          )}
                        </div>
                        <div className="flex items-center flex-wrap gap-2 mt-1">
                          <span className="text-[11px] font-medium text-gray-500">
                            ${(ing.unitCost ?? 0).toFixed(2)} / {ing.unit || 'uds'}
                          </span>
                          {isLimited ? (
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                isOutOfStock
                                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                                  : isLowStock
                                  ? 'bg-amber-50 text-amber-700 border-amber-200'
                                  : 'bg-[#F9F5E9] text-[#1F1A17] border-[#E8E1D3]'
                              }`}
                            >
                              {stockVal} {ing.unit || 'uds'}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-100 text-[10px] font-bold">
                              <i className="bi bi-infinity text-xs"></i>
                              Ilimitado
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => toggleFavorite(ing, e)}
                          className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors text-xs ${
                            isFav
                              ? 'bg-amber-50 text-amber-500 hover:bg-amber-100'
                              : 'bg-gray-50 text-gray-400 hover:bg-amber-50 hover:text-amber-500'
                          }`}
                          title={isFav ? 'Quitar de Favoritos' : 'Fijar en Favoritos'}
                          aria-label={isFav ? 'Quitar de Favoritos' : 'Fijar en Favoritos'}
                        >
                          <i className={`bi ${isFav ? 'bi-star-fill' : 'bi-star'}`}></i>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => openMovementModal(ing, e)}
                          className="w-8 h-8 rounded-full bg-[#465945] hover:bg-[#3a4a39] text-white flex items-center justify-center transition-colors text-xs active:scale-95"
                          title={`Registrar movimiento para ${ing.ingredientName}`}
                          aria-label={`Registrar movimiento para ${ing.ingredientName}`}
                        >
                          <i className="bi bi-plus-lg"></i>
                        </button>
                        <button
                          type="button"
                          onClick={() => setStockConfigIngredient(ing)}
                          className="w-8 h-8 rounded-full bg-gray-50 hover:bg-gray-100 text-gray-500 hover:text-[#1F1A17] flex items-center justify-center transition-colors text-xs"
                          title="Configurar stock"
                          aria-label="Configurar stock"
                        >
                          <i className="bi bi-sliders"></i>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => openHistoryModal(ing, e)}
                          className="w-8 h-8 rounded-full bg-gray-50 hover:bg-blue-50 text-gray-500 hover:text-blue-600 flex items-center justify-center transition-colors text-xs"
                          title="Ver historial de movimientos"
                          aria-label="Ver historial de movimientos"
                        >
                          <i className="bi bi-clock-history"></i>
                        </button>
                      </div>
                    </div>
                  )
                })
              )
            ) : favoriteIngredients.length === 0 ? (
              <div className="py-8 px-4 text-center">
                <div className="w-12 h-12 rounded-2xl bg-amber-50 flex items-center justify-center text-amber-500 mx-auto mb-3">
                  <i className="bi bi-star text-2xl"></i>
                </div>
                <h4 className="text-sm font-black text-[#1F1A17] tracking-tight mb-1">
                  Sin ingredientes favoritos
                </h4>
                <p className="text-xs font-medium text-gray-500 leading-relaxed mb-4 max-w-xs mx-auto">
                  Marca tus ingredientes con la estrella en la pestaña Inventario para monitorear su stock en barra aquí en cualquier momento.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveView('inventory')}
                  className="px-5 py-2.5 bg-[#C11640] hover:bg-[#A31135] text-white rounded-full text-xs font-bold transition-all shadow-sm inline-flex items-center gap-2 active:scale-95"
                >
                  <i className="bi bi-boxes"></i>
                  Explorar Inventario
                </button>
              </div>
            ) : (
              favoriteIngredients.map((ing) => {
                const isLimited = ing.isStockLimited ?? false
                const stockVal = Math.round(ing.currentStock)
                const minVal = ing.minStock ?? 0
                const isOutOfStock = isLimited && stockVal <= 0
                const isLowStock = isLimited && !isOutOfStock && stockVal <= minVal
                const normName = ing.ingredientName.trim().toLowerCase()
                const committedUnits = Math.round((pendingUsageByIngredient.get(normName) || 0) * 10) / 10

                // Cálculo de proporciones: Mínimo (rojo), Comprometidos (amarillo) y Disponibles (azul)
                const rawAvailable = Math.max(0, stockVal - minVal)
                const effectiveMin = minVal > 0 ? (stockVal >= minVal ? minVal : stockVal) : 0
                const totalUnits = effectiveMin + committedUnits + rawAvailable

                const pctMin = totalUnits > 0 ? (effectiveMin / totalUnits) * 100 : 0
                const pctCommitted = totalUnits > 0 ? (committedUnits / totalUnits) * 100 : 0
                const pctAvailable = totalUnits > 0 ? (rawAvailable / totalUnits) * 100 : 0

                // Clases de color para badge y bordes de la tarjeta
                let badgeBg = 'bg-emerald-50 text-emerald-700 border-emerald-100'
                let borderCard = 'border-gray-100 hover:border-gray-200'

                if (isOutOfStock) {
                  badgeBg = 'bg-rose-50 text-rose-700 border-rose-200'
                  borderCard = 'border-rose-200 bg-rose-50/20'
                } else if (isLowStock) {
                  badgeBg = 'bg-amber-50 text-amber-700 border-amber-200'
                  borderCard = 'border-amber-200 bg-amber-50/15'
                }

                return (
                  <div
                    key={ing.ingredientId}
                    className={`rounded-xl border p-3 transition-all duration-200 bg-white flex flex-col gap-2 ${borderCard}`}
                  >
                    {/* Fila 1: Nombre, Mínimo y Botones de Acción */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              isOutOfStock
                                ? 'bg-rose-500 animate-pulse'
                                : isLowStock
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                            }`}
                          ></span>
                          <h4
                            className="font-black text-gray-900 tracking-tight leading-tight text-xs sm:text-sm truncate"
                            title={ing.ingredientName}
                          >
                            {ing.ingredientName}
                          </h4>
                        </div>
                        {!isLimited && (
                          <p className="text-[10px] font-medium mt-0.5 truncate pl-3">
                            <span className="text-emerald-600 font-semibold">Stock ilimitado</span>
                          </p>
                        )}
                      </div>

                      {/* Botones de acción rápida: Entrada, Configurar, Historial y Estrella */}
                      <div className="flex items-center gap-1 shrink-0">
                        {isLimited && (
                          <button
                            type="button"
                            onClick={() => {
                              setQuickAddIngredient(ing)
                              setQuickAddQty('10')
                            }}
                            className="w-6 h-6 rounded-lg bg-[#465945] hover:bg-[#3a4a39] text-white flex items-center justify-center transition-colors text-xs"
                            title={`Sumar stock a ${ing.ingredientName}`}
                          >
                            <i className="bi bi-plus-lg"></i>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setStockConfigIngredient(ing)}
                          className="w-6 h-6 rounded-lg bg-gray-50 hover:bg-gray-100 text-gray-400 hover:text-[#1F1A17] flex items-center justify-center transition-colors text-xs"
                          title="Ajustar configuración de stock"
                        >
                          <i className="bi bi-sliders"></i>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => openHistoryModal(ing, e)}
                          className="w-6 h-6 rounded-lg bg-gray-50 hover:bg-blue-50 text-gray-400 hover:text-blue-600 flex items-center justify-center transition-colors text-xs"
                          title="Ver historial de movimientos"
                        >
                          <i className="bi bi-clock-history"></i>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => toggleFavorite(ing, e)}
                          className="w-6 h-6 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-500 flex items-center justify-center transition-colors text-xs"
                          title="Quitar de Favoritos"
                          aria-label="Quitar de Favoritos"
                        >
                          <i className="bi bi-star-fill"></i>
                        </button>
                      </div>
                    </div>

                    {/* Fila 2: Valor Numérico y Badge de Estado */}
                    <div className="flex items-baseline justify-between gap-2 pt-0.5">
                      <div className="flex items-baseline gap-1">
                        {isLimited ? (
                          <>
                            <span
                              className={`text-base font-black tracking-tight leading-none ${
                                isOutOfStock
                                  ? 'text-rose-600'
                                  : isLowStock
                                  ? 'text-amber-600'
                                  : 'text-gray-900'
                              }`}
                            >
                              {stockVal}
                            </span>
                            <span className="text-[10px] font-bold uppercase text-gray-400">
                              {ing.unit || 'uds'}
                            </span>
                            <span className="text-[10px] font-medium text-gray-400 ml-1">
                              disponibles
                            </span>
                          </>
                        ) : (
                          <span className="text-sm font-black text-emerald-600 flex items-center gap-1 leading-none">
                            <i className="bi bi-infinity text-base"></i>
                            <span className="text-[10px] uppercase font-bold tracking-tight">Ilimitado</span>
                          </span>
                        )}
                      </div>

                      <span
                        className={`text-[9px] font-bold px-2 py-0.5 rounded-full border flex items-center gap-1 ${badgeBg}`}
                      >
                        {isOutOfStock ? (
                          <>
                            <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse"></span>
                            Sin Stock
                          </>
                        ) : isLowStock ? (
                          <>
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
                            Stock Bajo
                          </>
                        ) : (
                          <>
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                            {isLimited ? `${Math.round(totalUnits > 0 ? (stockVal / totalUnits) * 100 : 0)}% disp.` : 'Óptimo'}
                          </>
                        )}
                      </span>
                    </div>

                    {/* Fila 3: Barra Visual de Stock (Amarillo: Mínimo, Verde: Disponibles, Gris: Comprometidos al final) con cantidades internas */}
                    <div className="w-full pt-0.5">
                      {isLimited ? (
                        <div
                          className="w-full h-5 bg-gray-100 rounded-full overflow-hidden flex border border-gray-200/80 shadow-inner select-none"
                          title={`Mínimo: ${minVal} | Disponibles: ${rawAvailable} | Comprometidos: ${committedUnits} ${ing.unit || 'uds'}`}
                        >
                          {pctMin > 0 && (
                            <div
                              className="h-full bg-amber-400 transition-all duration-300 flex items-center justify-center px-1 overflow-hidden border-r border-white/20 last:border-r-0"
                              style={{ width: `${pctMin}%` }}
                              title={`Mínimo: ${minVal} ${ing.unit || 'uds'}`}
                            >
                              <span className="text-[10px] font-black text-amber-950 leading-none truncate">
                                {minVal}
                              </span>
                            </div>
                          )}
                          {pctAvailable > 0 && (
                            <div
                              className="h-full bg-emerald-500 transition-all duration-300 flex items-center justify-center px-1 overflow-hidden border-r border-white/20 last:border-r-0"
                              style={{ width: `${pctAvailable}%` }}
                              title={`Disponibles libres: ${rawAvailable} ${ing.unit || 'uds'}`}
                            >
                              <span className="text-[10px] font-black text-white leading-none truncate drop-shadow-sm">
                                {rawAvailable}
                              </span>
                            </div>
                          )}
                          {pctCommitted > 0 && (
                            <div
                              className="h-full bg-gray-400 transition-all duration-300 flex items-center justify-center px-1 overflow-hidden border-r border-white/20 last:border-r-0"
                              style={{ width: `${pctCommitted}%` }}
                              title={`Comprometidos: ${committedUnits} ${ing.unit || 'uds'}`}
                            >
                              <span className="text-[10px] font-black text-white leading-none truncate drop-shadow-sm">
                                {committedUnits}
                              </span>
                            </div>
                          )}
                          {totalUnits <= 0 && (
                            <div className="h-full w-full bg-gray-200 flex items-center justify-center text-[10px] font-black text-gray-500 leading-none">
                              0
                            </div>
                          )}
                        </div>
                      ) : (
                        <div
                          className="w-full h-5 bg-emerald-100 rounded-full overflow-hidden flex border border-emerald-200/80 shadow-inner select-none"
                          title="Stock ilimitado"
                        >
                          <div className="h-full w-full bg-emerald-500 rounded-full flex items-center justify-center gap-1.5 px-2">
                            <i className="bi bi-infinity text-xs text-white"></i>
                            <span className="text-[9px] font-black uppercase tracking-wider text-white leading-none">
                              Ilimitado
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )
              })
            )}
          </div>

        {/* Pie del Sidebar */}
        <div className="px-5 py-3.5 bg-[#F9F5E9]/60 border-t border-[#E8E1D3] flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setIsOpen(false)}
            className="py-2 px-4 rounded-full border border-[#E8E1D3] bg-white hover:bg-gray-50 text-[#1F1A17] font-bold text-xs transition-all flex items-center gap-1.5 active:scale-95"
            title="Cerrar panel lateral"
          >
            <i className="bi bi-x-lg text-xs"></i>
            <span>Cerrar</span>
          </button>

          {activeView === 'favorites' ? (
            <button
              type="button"
              onClick={() => setActiveView('inventory')}
              className="text-xs font-bold text-[#C11640] hover:text-[#A31135] flex items-center gap-1.5 transition-colors py-2 px-3 rounded-full hover:bg-rose-50"
            >
              <span>Ver todo el inventario ({stockSummary.length})</span>
              <i className="bi bi-arrow-right text-xs"></i>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setActiveView('favorites')}
              className="text-xs font-bold text-[#465945] hover:text-[#3a4a39] flex items-center gap-1.5 transition-colors py-2 px-3 rounded-full hover:bg-emerald-50"
            >
              <i className="bi bi-arrow-left text-xs"></i>
              <span>Volver a Favoritos</span>
            </button>
          )}
        </div>
      </aside>

      {/* Modal para Ajustar Stock de un Ingrediente */}
      {stockConfigIngredient && business?.id && (
        <StockConfigModal
          businessId={business.id}
          ingredient={stockConfigIngredient}
          onClose={() => setStockConfigIngredient(null)}
          onSaved={(optimisticUpdate) => {
            if (optimisticUpdate) {
              setStockSummary(prev => prev.map(item => {
                if (item.ingredientId === stockConfigIngredient.ingredientId) {
                  return { ...item, ...optimisticUpdate }
                }
                return item
              }))
            }
          }}
        />
      )}

      {/* Modal / Diálogo para Entrada Rápida de Stock */}
      {quickAddIngredient && (
        <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm z-[10050] flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-sm overflow-hidden border border-gray-100">
            <div className="p-6 border-b border-gray-100 bg-gray-50/50 flex items-center justify-between">
              <div>
                <span className="text-[10px] font-black uppercase tracking-widest text-emerald-600">Entrada Rápida</span>
                <h3 className="text-lg font-black text-gray-900 tracking-tight leading-tight mt-0.5">
                  {quickAddIngredient.ingredientName}
                </h3>
              </div>
              <button
                onClick={() => setQuickAddIngredient(null)}
                className="w-8 h-8 rounded-full hover:bg-gray-200 text-gray-400 hover:text-gray-700 flex items-center justify-center transition-colors"
              >
                <i className="bi bi-x-lg text-sm"></i>
              </button>
            </div>

            <form onSubmit={handleQuickAdd} className="p-6 space-y-4">
              <div className="bg-gray-50 p-3 rounded-2xl border border-gray-100 flex items-center justify-between">
                <span className="text-xs font-bold text-gray-500">Stock Actual:</span>
                <span className="text-sm font-black text-gray-900">
                  {Math.round(quickAddIngredient.currentStock)} {quickAddIngredient.unit || 'uds'}
                </span>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                  Cantidad a Ingresar ({quickAddIngredient.unit || 'uds'})
                </label>
                <div className="relative">
                  <input
                    type="number"
                    step="any"
                    min="0.1"
                    required
                    value={quickAddQty}
                    onChange={(e) => setQuickAddQty(e.target.value)}
                    placeholder="Ej. 10"
                    className="w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl font-bold text-gray-900 text-base focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                    autoFocus
                  />
                  <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1">
                    {[5, 10, 20].map(quickNum => (
                      <button
                        key={quickNum}
                        type="button"
                        onClick={() => setQuickAddQty(quickNum.toString())}
                        className="px-2 py-1 bg-white border border-gray-200 hover:bg-emerald-50 hover:text-emerald-700 rounded-lg text-[10px] font-bold text-gray-600 transition-colors shadow-2xs"
                      >
                        +{quickNum}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setQuickAddIngredient(null)}
                  className="flex-1 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-600 hover:bg-gray-50 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-sm shadow-emerald-600/30 flex items-center justify-center gap-1.5 active:scale-95"
                >
                  <i className="bi bi-check-lg text-sm"></i>
                  <span>Agregar Stock</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Modal: Registrar Movimiento (Entrada / Ajuste / Gasto) */}
      {showMovementModal && (
        <div
          className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm z-[10050] flex items-center justify-center p-4 animate-in fade-in duration-200"
          onClick={() => setShowMovementModal(false)}
        >
          <div
            className="bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden border border-[#E8E1D3]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 pt-6 pb-4 flex items-center justify-between">
              <div>
                <h3 className="text-lg font-black text-[#1F1A17] tracking-tight leading-tight">
                  Registrar Movimiento
                </h3>
                <p className="text-xs font-medium text-gray-500 mt-0.5">
                  {movementTargetIngredient ? movementTargetIngredient.ingredientName : 'Nuevo insumo'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowMovementModal(false)}
                className="w-9 h-9 rounded-full hover:bg-gray-100 text-gray-400 hover:text-[#1F1A17] flex items-center justify-center transition-colors"
                aria-label="Cerrar"
              >
                <i className="bi bi-x-lg text-sm"></i>
              </button>
            </div>

            <form onSubmit={handleCreateMovement} className="px-6 pb-6 space-y-4">
              {!movementTargetIngredient && (
                <div>
                  <label className="block text-[11px] font-bold text-gray-600 uppercase tracking-wider mb-1.5">
                    Nombre del insumo
                  </label>
                  <input
                    type="text"
                    required
                    value={newMovement.ingredientName}
                    onChange={(e) => setNewMovement({ ...newMovement, ingredientName: e.target.value })}
                    placeholder="Ej. Queso mozzarella"
                    className="w-full px-4 py-3 border border-[#E8E1D3] rounded-2xl text-sm font-medium text-[#1F1A17] placeholder:text-gray-400 focus:outline-none focus:border-[#465945]"
                    autoFocus
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-gray-600 uppercase tracking-wider mb-1.5">
                    Tipo
                  </label>
                  <select
                    value={newMovement.type}
                    onChange={(e) => setNewMovement({ ...newMovement, type: e.target.value as 'entry' | 'sale' | 'adjustment' })}
                    className="w-full px-3.5 py-3 border border-[#E8E1D3] rounded-2xl text-sm font-bold text-[#1F1A17] focus:outline-none focus:border-[#465945] bg-white"
                  >
                    <option value="entry">Entrada (+)</option>
                    <option value="adjustment">Carga (+/-)</option>
                    <option value="sale">Gasto (-)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-gray-600 uppercase tracking-wider mb-1.5">
                    Cantidad
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={newMovement.quantity}
                    onChange={(e) => setNewMovement({ ...newMovement, quantity: e.target.value })}
                    placeholder="0.00"
                    className="w-full px-3.5 py-3 border border-[#E8E1D3] rounded-2xl text-sm font-bold text-[#1F1A17] placeholder:text-gray-400 focus:outline-none focus:border-[#465945]"
                    autoFocus={Boolean(movementTargetIngredient)}
                  />
                </div>
              </div>

              {newMovement.type === 'entry' && (
                <div>
                  <label className="block text-[11px] font-bold text-[#465945] uppercase tracking-wider mb-1.5">
                    Costo unitario (opcional)
                  </label>
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 font-bold text-sm">$</span>
                    <input
                      type="number"
                      step="0.01"
                      value={newMovement.unitCost}
                      onChange={(e) => setNewMovement({ ...newMovement, unitCost: e.target.value })}
                      placeholder="0.00"
                      className="w-full pl-8 pr-4 py-3 border border-[#E8E1D3] rounded-2xl text-sm font-bold text-[#1F1A17] placeholder:text-gray-400 focus:outline-none focus:border-[#465945]"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-[11px] font-bold text-gray-600 uppercase tracking-wider mb-1.5">
                  Notas
                </label>
                <textarea
                  rows={2}
                  value={newMovement.notes}
                  onChange={(e) => setNewMovement({ ...newMovement, notes: e.target.value })}
                  placeholder="Detalles adicionales..."
                  className="w-full px-4 py-2.5 border border-[#E8E1D3] rounded-2xl text-sm font-medium text-[#1F1A17] placeholder:text-gray-400 resize-none focus:outline-none focus:border-[#465945]"
                />
              </div>

              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setShowMovementModal(false)}
                  className="flex-1 py-3 rounded-full border border-[#E8E1D3] text-xs font-bold text-[#1F1A17] hover:bg-gray-50 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="flex-1 py-3 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-bold transition-all active:scale-95 shadow-sm"
                >
                  Guardar movimiento
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Historial de Movimientos */}
      {showHistoryModal && (
        <div
          className="fixed inset-0 z-[10050] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-in fade-in duration-200"
          onClick={() => setShowHistoryModal(false)}
        >
          <div
            className="bg-white rounded-3xl w-full max-w-md overflow-hidden shadow-2xl border border-[#E8E1D3]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-[#F9F5E9]/70 border-b border-[#E8E1D3] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-black text-[#1F1A17] tracking-tight truncate">
                  Historial de Movimientos
                </h3>
                <p className="text-xs font-medium text-gray-500 truncate">
                  {historyIngredient?.ingredientName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowHistoryModal(false)}
                className="w-9 h-9 rounded-full hover:bg-white text-gray-500 hover:text-[#1F1A17] flex items-center justify-center transition-colors"
                aria-label="Cerrar"
              >
                <i className="bi bi-x-lg text-sm"></i>
              </button>
            </div>

            <div className="p-5 max-h-[60vh] overflow-y-auto custom-scrollbar">
              {loadingHistory ? (
                <div className="flex flex-col items-center justify-center py-10 text-gray-400 gap-3">
                  <div className="animate-spin rounded-full h-7 w-7 border-b-2 border-[#C11640]"></div>
                  <p className="text-xs font-bold uppercase tracking-wider">Cargando historial...</p>
                </div>
              ) : groupedHistoryMovements.length > 0 ? (
                <div className="space-y-5">
                  {groupedHistoryMovements.map(([date, items]) => (
                    <div key={date} className="space-y-2">
                      <div className="flex items-center gap-2">
                        <div className="h-px flex-1 bg-[#E8E1D3]"></div>
                        <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">
                          {new Date(date + 'T12:00:00').toLocaleDateString('es-EC', {
                            weekday: 'short',
                            day: 'numeric',
                            month: 'short'
                          })}
                        </span>
                        <div className="h-px flex-1 bg-[#E8E1D3]"></div>
                      </div>
                      <div className="divide-y divide-gray-100 border border-[#E8E1D3]/80 rounded-2xl overflow-hidden">
                        {items.map((m, i) => (
                          <div key={m.id || i} className="px-3.5 py-2.5 flex items-center justify-between gap-3 bg-white">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-xs ${
                                m.type === 'entry'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : m.type === 'sale'
                                  ? 'bg-rose-50 text-rose-700'
                                  : 'bg-amber-50 text-amber-700'
                              }`}>
                                <i className={`bi ${
                                  m.type === 'entry' ? 'bi-plus-lg' : m.type === 'sale' ? 'bi-cart' : 'bi-gear'
                                }`}></i>
                              </div>
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-[#1F1A17]">
                                  {m.type === 'entry' ? 'Entrada' : m.type === 'sale' ? 'Gasto' : 'Ajuste'}
                                </p>
                                {m.notes && (
                                  <p className="text-[11px] font-medium text-gray-500 truncate">{m.notes}</p>
                                )}
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <p className={`text-xs font-black ${
                                m.type === 'entry'
                                  ? 'text-emerald-700'
                                  : m.type === 'sale'
                                  ? 'text-rose-700'
                                  : 'text-[#1F1A17]'
                              }`}>
                                {m.type === 'entry' || (m.type === 'adjustment' && m.quantity > 0) ? '+' : ''}{m.quantity}
                              </p>
                              <p className="text-[10px] font-bold text-gray-400 uppercase">
                                {historyIngredient?.unit || 'uds'}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="py-10 text-center text-gray-400">
                  <i className="bi bi-clock-history text-3xl block mb-2 opacity-40"></i>
                  <p className="text-xs font-bold uppercase tracking-wider">Sin movimientos registrados</p>
                </div>
              )}
            </div>

            <div className="px-6 py-3.5 border-t border-[#E8E1D3] flex justify-end">
              <button
                type="button"
                onClick={() => setShowHistoryModal(false)}
                className="px-5 py-2 rounded-full border border-[#E8E1D3] hover:bg-[#F9F5E9] text-xs font-bold text-[#1F1A17] transition-colors"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      </>,
      document.body
    )}
    </div>
  )
}

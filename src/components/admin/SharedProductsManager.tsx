'use client'

import React, { useState, useEffect, useMemo } from 'react'
import Link from 'next/link'
import { Business, Product } from '@/types'
import {
  getAllBusinesses,
  getProductsByBusiness,
  updateBusiness
} from '@/lib/database'
import { isProductVisibleInStore } from '@/lib/stock-utils'

export interface SharedConfigUpdate {
  sharedPartnerBusinessIds?: string[]
  excludedSharedProductIds?: string[]
}

interface SharedProductsManagerProps {
  /** Si se provee, gestiona las alianzas mutuas específicamente para esta tienda */
  targetBusiness?: Business
  /** Callback para sincronizar cambios de configuración en el padre */
  onTargetBusinessUpdated?: (updates: SharedConfigUpdate) => void
}

interface MutualPair {
  key: string
  bizA: Business
  bizB: Business
}

export default function SharedProductsManager({
  targetBusiness,
  onTargetBusinessUpdated
}: SharedProductsManagerProps) {
  const isFixedTarget = Boolean(targetBusiness)

  const [allBusinesses, setAllBusinesses] = useState<Business[]>([])
  const [loadingBusinesses, setLoadingBusinesses] = useState(true)

  // Selectores para crear nueva alianza mutua
  const [newPairBizAId, setNewPairBizAId] = useState<string>(targetBusiness?.id || '')
  const [newPairBizBId, setNewPairBizBId] = useState<string>('')
  const [linkingPair, setLinkingPair] = useState(false)
  const [unlinkingKey, setUnlinkingKey] = useState<string | null>(null)

  // Pareja activa seleccionada para gestionar exclusiones de productos
  const [selectedPairIds, setSelectedPairIds] = useState<[string, string] | null>(null)
  // Dirección activa: 'A_shows_B' (productos de B en A) o 'B_shows_A' (productos de A en B)
  const [activeDirection, setActiveDirection] = useState<'A_shows_B' | 'B_shows_A'>('A_shows_B')

  // Catálogos cargados de la pareja seleccionada
  const [productsByBizId, setProductsByBizId] = useState<Record<string, Product[]>>({})
  const [loadingProductsFor, setLoadingProductsFor] = useState<Set<string>>(new Set())

  // Filtros del panel de exclusiones
  const [productSearch, setProductSearch] = useState('')
  const [showOnlyExcluded, setShowOnlyExcluded] = useState(false)
  const [unavailableExpanded, setUnavailableExpanded] = useState(false)
  const [togglingProductId, setTogglingProductId] = useState<string | null>(null)
  const [resettingExclusions, setResettingExclusions] = useState(false)

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null)

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type })
    setTimeout(() => {
      setToast(prev => (prev?.message === message ? null : prev))
    }, 3200)
  }

  useEffect(() => {
    if (targetBusiness?.id) {
      setNewPairBizAId(targetBusiness.id)
    }
  }, [targetBusiness?.id])

  // Cargar todas las tiendas
  useEffect(() => {
    let cancelled = false
    setLoadingBusinesses(true)
    getAllBusinesses()
      .then(bizs => {
        if (cancelled) return
        const sorted = bizs
          .filter(b => b && b.id && b.name)
          .sort((a, b) => a.name.localeCompare(b.name))
        setAllBusinesses(sorted)
      })
      .catch(err => {
        console.error('Error loading businesses in SharedProductsManager:', err)
        if (!cancelled) showToast('No se pudieron cargar las tiendas.', 'error')
      })
      .finally(() => {
        if (!cancelled) setLoadingBusinesses(false)
      })

    return () => {
      cancelled = true
    }
  }, [])

  const businessesMap = useMemo(() => {
    const map = new Map<string, Business>()
    allBusinesses.forEach(b => map.set(b.id, b))
    if (targetBusiness && !map.has(targetBusiness.id)) {
      map.set(targetBusiness.id, targetBusiness)
    }
    return map
  }, [allBusinesses, targetBusiness])

  const getBiz = (id: string): Business | undefined => businessesMap.get(id)

  // Construir lista de parejas mutuas únicas
  const mutualPairs = useMemo<MutualPair[]>(() => {
    const seen = new Set<string>()
    const pairs: MutualPair[] = []

    if (isFixedTarget && targetBusiness) {
      const currentBiz = getBiz(targetBusiness.id) || targetBusiness
      const partnerIds = currentBiz.sharedPartnerBusinessIds || []
      partnerIds.forEach(partnerId => {
        if (!partnerId || partnerId === currentBiz.id) return
        const partner = getBiz(partnerId)
        if (!partner) return
        const key = [currentBiz.id, partner.id].sort().join('::')
        if (seen.has(key)) return
        seen.add(key)
        pairs.push({ key, bizA: currentBiz, bizB: partner })
      })
      return pairs
    }

    allBusinesses.forEach(biz => {
      const partnerIds = biz.sharedPartnerBusinessIds || []
      partnerIds.forEach(partnerId => {
        if (!partnerId || partnerId === biz.id) return
        const partner = getBiz(partnerId)
        if (!partner) return
        const sortedIds = [biz.id, partner.id].sort()
        const key = sortedIds.join('::')
        if (seen.has(key)) return
        seen.add(key)
        const first = getBiz(sortedIds[0])!
        const second = getBiz(sortedIds[1])!
        pairs.push({ key, bizA: first, bizB: second })
      })
    })

    return pairs
  }, [allBusinesses, isFixedTarget, targetBusiness, businessesMap])

  // Si hay una pareja seleccionada que ya no existe (fue desvinculada), limpiarla
  useEffect(() => {
    if (!selectedPairIds) return
    const key = [...selectedPairIds].sort().join('::')
    const stillExists = mutualPairs.some(p => p.key === key)
    if (!stillExists) {
      setSelectedPairIds(null)
    }
  }, [mutualPairs, selectedPairIds])

  // Cargar productos de una tienda bajo demanda
  const ensureProductsLoaded = async (bizId: string) => {
    if (!bizId || productsByBizId[bizId]) return
    setLoadingProductsFor(prev => new Set(prev).add(bizId))
    try {
      const prods = await getProductsByBusiness(bizId)
      setProductsByBizId(prev => ({ ...prev, [bizId]: prods }))
    } catch (err) {
      console.error(`Error loading products for ${bizId}:`, err)
      showToast('Error al cargar el catálogo de la tienda.', 'error')
    } finally {
      setLoadingProductsFor(prev => {
        const next = new Set(prev)
        next.delete(bizId)
        return next
      })
    }
  }

  // Cargar catálogos de ambas tiendas al seleccionar una pareja
  useEffect(() => {
    if (!selectedPairIds) return
    const [idA, idB] = selectedPairIds
    void ensureProductsLoaded(idA)
    void ensureProductsLoaded(idB)
  }, [selectedPairIds])

  const updateLocalBusiness = (bizId: string, updates: SharedConfigUpdate) => {
    setAllBusinesses(prev =>
      prev.map(b => (b.id === bizId ? { ...b, ...updates } : b))
    )
    if (onTargetBusinessUpdated && targetBusiness?.id === bizId) {
      onTargetBusinessUpdated(updates)
    }
  }

  // Vincular mutuamente Tienda A ↔ Tienda B
  const handleLinkMutualPair = async () => {
    const idA = isFixedTarget && targetBusiness ? targetBusiness.id : newPairBizAId
    const idB = newPairBizBId

    if (!idA || !idB) {
      showToast('Selecciona ambas tiendas para vincularlas.', 'error')
      return
    }
    if (idA === idB) {
      showToast('Debes elegir dos tiendas diferentes.', 'error')
      return
    }

    const bizA = getBiz(idA)
    const bizB = getBiz(idB)
    if (!bizA || !bizB) return

    const nextPartnersA = Array.from(new Set([...(bizA.sharedPartnerBusinessIds || []), idB]))
    const nextPartnersB = Array.from(new Set([...(bizB.sharedPartnerBusinessIds || []), idA]))

    setLinkingPair(true)
    try {
      await Promise.all([
        updateBusiness(idA, { sharedPartnerBusinessIds: nextPartnersA }),
        updateBusiness(idB, { sharedPartnerBusinessIds: nextPartnersB })
      ])

      updateLocalBusiness(idA, { sharedPartnerBusinessIds: nextPartnersA })
      updateLocalBusiness(idB, { sharedPartnerBusinessIds: nextPartnersB })

      setNewPairBizBId('')
      if (!isFixedTarget) setNewPairBizAId('')
      setSelectedPairIds([idA, idB])
      setActiveDirection('A_shows_B')
      setProductSearch('')
      setShowOnlyExcluded(false)

      showToast(`Alianza mutua activada entre ${bizA.name} y ${bizB.name}.`)
    } catch (error) {
      console.error('Error linking mutual businesses:', error)
      showToast('No se pudo crear la alianza mutua.', 'error')
    } finally {
      setLinkingPair(false)
    }
  }

  // Desvincular mutuamente Tienda A ↔ Tienda B
  const handleUnlinkMutualPair = async (pair: MutualPair) => {
    if (unlinkingKey) return
    if (
      !confirm(
        `¿Desvincular la alianza mutua entre "${pair.bizA.name}" y "${pair.bizB.name}"? Ambas dejarán de mostrar los productos de la otra.`
      )
    ) {
      return
    }

    const nextPartnersA = (pair.bizA.sharedPartnerBusinessIds || []).filter(id => id !== pair.bizB.id)
    const nextPartnersB = (pair.bizB.sharedPartnerBusinessIds || []).filter(id => id !== pair.bizA.id)

    setUnlinkingKey(pair.key)
    try {
      await Promise.all([
        updateBusiness(pair.bizA.id, { sharedPartnerBusinessIds: nextPartnersA }),
        updateBusiness(pair.bizB.id, { sharedPartnerBusinessIds: nextPartnersB })
      ])

      updateLocalBusiness(pair.bizA.id, { sharedPartnerBusinessIds: nextPartnersA })
      updateLocalBusiness(pair.bizB.id, { sharedPartnerBusinessIds: nextPartnersB })

      showToast(`Alianza desvinculada entre ${pair.bizA.name} y ${pair.bizB.name}.`)
    } catch (error) {
      console.error('Error unlinking mutual businesses:', error)
      showToast('No se pudo desvincular la alianza.', 'error')
    } finally {
      setUnlinkingKey(null)
    }
  }

  // Pareja actualmente abierta para editar exclusiones
  const activePair = useMemo(() => {
    if (!selectedPairIds) return null
    const bizA = getBiz(selectedPairIds[0])
    const bizB = getBiz(selectedPairIds[1])
    if (!bizA || !bizB) return null
    return { bizA, bizB }
  }, [selectedPairIds, businessesMap])

  // Según la dirección activa:
  // A_shows_B => hostBiz = bizA (donde se muestran), sourceBiz = bizB (de donde vienen los productos)
  // B_shows_A => hostBiz = bizB (donde se muestran), sourceBiz = bizA (de donde vienen los productos)
  const hostBiz = activePair ? (activeDirection === 'A_shows_B' ? activePair.bizA : activePair.bizB) : null
  const sourceBiz = activePair ? (activeDirection === 'A_shows_B' ? activePair.bizB : activePair.bizA) : null

  const sourceProducts = sourceBiz ? productsByBizId[sourceBiz.id] || [] : []
  const isLoadingSourceCatalog = sourceBiz ? loadingProductsFor.has(sourceBiz.id) : false
  const hostExcludedSet = useMemo(
    () => new Set(hostBiz?.excludedSharedProductIds || []),
    [hostBiz?.excludedSharedProductIds]
  )

  const excludedCountInDirection = useMemo(() => {
    return sourceProducts.filter(p => hostExcludedSet.has(p.id)).length
  }, [sourceProducts, hostExcludedSet])

  const filteredProducts = useMemo(() => {
    const term = productSearch.trim().toLowerCase()
    return sourceProducts.filter(prod => {
      if (showOnlyExcluded && !hostExcludedSet.has(prod.id)) return false
      if (!term) return true
      return (
        prod.name.toLowerCase().includes(term) ||
        (prod.category || '').toLowerCase().includes(term) ||
        (prod.description || '').toLowerCase().includes(term)
      )
    })
  }, [sourceProducts, productSearch, showOnlyExcluded, hostExcludedSet])

  const { activeFilteredProducts, unavailableFilteredProducts } = useMemo(() => {
    const active: Product[] = []
    const unavailable: Product[] = []
    for (const prod of filteredProducts) {
      if (isProductVisibleInStore(prod)) {
        active.push(prod)
      } else {
        unavailable.push(prod)
      }
    }
    return { activeFilteredProducts: active, unavailableFilteredProducts: unavailable }
  }, [filteredProducts])

  // Colapsar nuevamente la sección de ocultos/agotados al cambiar de pareja o dirección
  useEffect(() => {
    setUnavailableExpanded(false)
  }, [selectedPairIds, activeDirection])

  // Alternar visibilidad (ocultar / mostrar) de un producto específico en hostBiz
  const handleToggleProductExclusion = async (product: Product) => {
    if (!hostBiz || togglingProductId) return

    const currentExcluded = hostBiz.excludedSharedProductIds || []
    const isCurrentlyExcluded = currentExcluded.includes(product.id)
    const nextExcluded = isCurrentlyExcluded
      ? currentExcluded.filter(id => id !== product.id)
      : [...currentExcluded, product.id]

    setTogglingProductId(product.id)
    try {
      await updateBusiness(hostBiz.id, { excludedSharedProductIds: nextExcluded })
      updateLocalBusiness(hostBiz.id, { excludedSharedProductIds: nextExcluded })
      showToast(
        isCurrentlyExcluded
          ? `"${product.name}" ahora se muestra en ${hostBiz.name}.`
          : `"${product.name}" ocultado en ${hostBiz.name}.`
      )
    } catch (error) {
      console.error('Error toggling excluded shared product:', error)
      showToast('No se pudo actualizar la visibilidad del producto.', 'error')
    } finally {
      setTogglingProductId(null)
    }
  }

  // Restaurar todos los productos de sourceBiz para que sean visibles en hostBiz
  const handleShowAllInDirection = async () => {
    if (!hostBiz || !sourceBiz || resettingExclusions) return
    const sourceProductIds = new Set(sourceProducts.map(p => p.id))
    const nextExcluded = (hostBiz.excludedSharedProductIds || []).filter(id => !sourceProductIds.has(id))

    setResettingExclusions(true)
    try {
      await updateBusiness(hostBiz.id, { excludedSharedProductIds: nextExcluded })
      updateLocalBusiness(hostBiz.id, { excludedSharedProductIds: nextExcluded })
      showToast(`Todos los productos de ${sourceBiz.name} vuelven a mostrarse en ${hostBiz.name}.`)
    } catch (error) {
      console.error('Error resetting exclusions:', error)
      showToast('No se pudieron restaurar los productos.', 'error')
    } finally {
      setResettingExclusions(false)
    }
  }

  // Tiendas candidatas para el selector B (excluyendo la A y las que ya son aliadas de A)
  const effectiveAId = isFixedTarget && targetBusiness ? targetBusiness.id : newPairBizAId
  const existingPartnersOfA = new Set(getBiz(effectiveAId)?.sharedPartnerBusinessIds || [])
  const availableBizBOptions = useMemo(() => {
    return allBusinesses.filter(
      b => b.id !== effectiveAId && !existingPartnersOfA.has(b.id) && b.isActive !== false
    )
  }, [allBusinesses, effectiveAId, businessesMap])

  return (
    <div className="space-y-5">
      {/* Toast flotante */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-2xl shadow-xl border text-xs font-bold flex items-center gap-2.5 animate-in fade-in slide-in-from-bottom-2 duration-200 ${
            toast.type === 'success'
              ? 'bg-[#1F1A17] text-white border-white/10'
              : 'bg-[#C11640] text-white border-[#C11640]'
          }`}
        >
          <i
            className={`bi ${
              toast.type === 'success' ? 'bi-check-circle-fill text-emerald-400' : 'bi-exclamation-triangle-fill'
            }`}
          />
          <span>{toast.message}</span>
        </div>
      )}

      {/* Encabezado (solo en modo global) */}
      {!isFixedTarget && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-black text-[#1F1A17] tracking-tight leading-tight flex items-center gap-2.5">
              <i className="bi bi-arrow-left-right text-[#C11640]" />
              Productos Compartidos (Mutuo)
            </h1>
            <p className="text-xs sm:text-sm text-[#6E655D] font-medium mt-1">
              Vincula dos tiendas para que ambas muestren todos los productos de la otra automáticamente, con opción de ocultar productos puntuales.
            </p>
          </div>
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#465945]/10 text-[#465945] border border-[#465945]/20 text-xs font-bold self-start sm:self-auto">
            <i className="bi bi-link-45deg text-sm" />
            <span>
              {mutualPairs.length} {mutualPairs.length === 1 ? 'alianza activa' : 'alianzas activas'}
            </span>
          </div>
        </div>
      )}

      {/* Tarjeta: Crear nueva alianza mutua */}
      <div className="bg-white p-4 sm:p-6 rounded-2xl border border-[#E8E1D3] shadow-[0_2px_12px_rgba(38,30,22,0.03)] space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-black text-[#1F1A17] tracking-tight">
              {isFixedTarget
                ? `Vincular una tienda aliada con ${targetBusiness?.name}`
                : 'Crear nueva alianza mutua entre tiendas'}
            </h2>
            <p className="text-xs text-[#6E655D] font-medium mt-0.5">
              Al vincular dos tiendas, todos los productos de una aparecen en la otra (incluso los nuevos que creen después).
            </p>
          </div>
        </div>

        <div className={`grid grid-cols-1 ${isFixedTarget ? 'sm:grid-cols-[1fr_auto]' : 'md:grid-cols-[1fr_auto_1fr_auto]'} gap-3 items-end`}>
          {!isFixedTarget && (
            <div className="space-y-1.5">
              <label className="block text-[11px] font-black text-[#6E655D] uppercase tracking-wider">
                Tienda A
              </label>
              <select
                value={newPairBizAId}
                onChange={e => {
                  setNewPairBizAId(e.target.value)
                  if (e.target.value === newPairBizBId) setNewPairBizBId('')
                }}
                disabled={loadingBusinesses}
                className="w-full h-11 px-3.5 bg-white border border-[#E8E1D3] rounded-xl text-sm font-semibold text-[#1F1A17] focus:outline-none focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/15 transition-all"
              >
                <option value="">
                  {loadingBusinesses ? 'Cargando tiendas...' : 'Selecciona la primera tienda...'}
                </option>
                {allBusinesses
                  .filter(b => b.isActive !== false)
                  .map(biz => (
                    <option key={biz.id} value={biz.id}>
                      {biz.name} (@{biz.username})
                    </option>
                  ))}
              </select>
            </div>
          )}

          {!isFixedTarget && (
            <div className="hidden md:flex items-center justify-center h-11 px-1 text-[#C11640]">
              <i className="bi bi-arrow-left-right text-lg" />
            </div>
          )}

          <div className="space-y-1.5">
            <label className="block text-[11px] font-black text-[#6E655D] uppercase tracking-wider">
              {isFixedTarget ? 'Tienda aliada' : 'Tienda B'}
            </label>
            <select
              value={newPairBizBId}
              onChange={e => setNewPairBizBId(e.target.value)}
              disabled={loadingBusinesses || !effectiveAId}
              className="w-full h-11 px-3.5 bg-white border border-[#E8E1D3] rounded-xl text-sm font-semibold text-[#1F1A17] disabled:bg-gray-50 disabled:text-gray-400 focus:outline-none focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/15 transition-all"
            >
              <option value="">
                {!effectiveAId
                  ? 'Primero elige Tienda A...'
                  : availableBizBOptions.length === 0
                    ? 'No hay más tiendas disponibles para vincular'
                    : 'Selecciona la tienda para compartir mutuamente...'}
              </option>
              {availableBizBOptions.map(biz => (
                <option key={biz.id} value={biz.id}>
                  {biz.name} (@{biz.username})
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            disabled={!effectiveAId || !newPairBizBId || linkingPair}
            onClick={handleLinkMutualPair}
            className="h-11 px-5 rounded-full bg-[#C11640] hover:bg-[#A31135] disabled:opacity-50 text-white text-xs font-bold shadow-xs transition-all active:scale-95 flex items-center justify-center gap-2 whitespace-nowrap"
          >
            {linkingPair ? (
              <>
                <span className="w-3.5 h-3.5 border-2 border-white/70 border-t-transparent rounded-full animate-spin" />
                Vinculando...
              </>
            ) : (
              <>
                <i className="bi bi-arrow-left-right" />
                Vincular mutuamente
              </>
            )}
          </button>
        </div>
      </div>

      {/* Lista de alianzas mutuas activas */}
      <div className="bg-white p-4 sm:p-6 rounded-2xl border border-[#E8E1D3] shadow-[0_2px_12px_rgba(38,30,22,0.03)] space-y-4">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#E8E1D3]/70">
          <div className="flex items-center gap-2">
            <i className="bi bi-diagram-2-fill text-[#465945] text-base" />
            <h2 className="text-sm font-black text-[#1F1A17] tracking-tight">
              {isFixedTarget
                ? `Tiendas aliadas de ${targetBusiness?.name}`
                : 'Alianzas mutuas activas'}
            </h2>
            <span className="px-2.5 py-0.5 bg-[#465945]/10 text-[#465945] border border-[#465945]/20 rounded-full text-[11px] font-black">
              {mutualPairs.length}
            </span>
          </div>
        </div>

        {loadingBusinesses ? (
          <div className="text-center py-8">
            <div className="animate-spin rounded-full h-7 w-7 border-2 border-[#C11640] border-t-transparent mx-auto" />
            <p className="text-xs text-[#6E655D] mt-2 font-medium">Cargando alianzas...</p>
          </div>
        ) : mutualPairs.length === 0 ? (
          <div className="text-center py-10 bg-[#F9F5E9]/60 rounded-2xl border border-dashed border-[#E8E1D3]">
            <i className="bi bi-arrow-left-right text-3xl text-[#6E655D]/40 mb-2 block" />
            <p className="text-xs font-bold text-[#1F1A17]">
              {isFixedTarget
                ? `${targetBusiness?.name} aún no tiene alianzas mutuas con otras tiendas`
                : 'Todavía no hay alianzas mutuas configuradas'}
            </p>
            <p className="text-[11px] text-[#6E655D] mt-1 max-w-sm mx-auto">
              Usa el selector superior para vincular dos tiendas y compartir sus catálogos automáticamente.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {mutualPairs.map(pair => {
              const isSelected =
                selectedPairIds !== null &&
                [...selectedPairIds].sort().join('::') === pair.key
              const isUnlinking = unlinkingKey === pair.key
              const totalExclusions =
                (pair.bizA.excludedSharedProductIds?.length || 0) +
                (pair.bizB.excludedSharedProductIds?.length || 0)

              return (
                <div
                  key={pair.key}
                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl border transition-all ${
                    isSelected
                      ? 'border-[#465945] bg-[#465945]/[0.04] shadow-xs'
                      : 'border-[#E8E1D3] bg-[#F9F5E9]/35 hover:border-[#D6CCB9]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-black text-sm text-[#1F1A17] tracking-tight truncate">
                        {pair.bizA.name}
                      </span>
                      {!isFixedTarget && (
                        <Link
                          href={`/admin/stores/${pair.bizA.id}`}
                          className="text-[11px] text-[#6E655D] hover:text-[#C11640]"
                          title={`Abrir ${pair.bizA.name}`}
                        >
                          <i className="bi bi-box-arrow-up-right" />
                        </Link>
                      )}
                    </div>

                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#465945]/10 text-[#465945] text-[10px] font-black uppercase tracking-wider shrink-0">
                      <i className="bi bi-arrow-left-right" />
                      Mutuo
                    </span>

                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-black text-sm text-[#1F1A17] tracking-tight truncate">
                        {pair.bizB.name}
                      </span>
                      <Link
                        href={`/admin/stores/${pair.bizB.id}`}
                        className="text-[11px] text-[#6E655D] hover:text-[#C11640]"
                        title={`Abrir ${pair.bizB.name}`}
                      >
                        <i className="bi bi-box-arrow-up-right" />
                      </Link>
                    </div>

                    {totalExclusions > 0 && (
                      <span className="text-[10px] font-bold text-amber-800 bg-amber-100/80 px-2 py-0.5 rounded-full">
                        Con exclusiones manuales
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (isSelected) {
                          setSelectedPairIds(null)
                        } else {
                          setSelectedPairIds([pair.bizA.id, pair.bizB.id])
                          setActiveDirection('A_shows_B')
                          setProductSearch('')
                          setShowOnlyExcluded(false)
                        }
                      }}
                      className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-all active:scale-95 flex items-center gap-1.5 ${
                        isSelected
                          ? 'bg-[#465945] text-white'
                          : 'bg-white border border-[#E8E1D3] text-[#1F1A17] hover:border-[#465945]/50'
                      }`}
                    >
                      <i className="bi bi-sliders" />
                      {isSelected ? 'Ocultar productos' : 'Gestionar productos'}
                    </button>

                    <button
                      type="button"
                      disabled={isUnlinking}
                      onClick={() => handleUnlinkMutualPair(pair)}
                      className="px-3 py-1.5 rounded-full text-xs font-bold text-[#C11640] hover:bg-[#C11640]/10 transition-all active:scale-95 flex items-center gap-1 disabled:opacity-50"
                    >
                      {isUnlinking ? (
                        <span className="w-3.5 h-3.5 border-2 border-[#C11640] border-t-transparent rounded-full animate-spin" />
                      ) : (
                        <>
                          <i className="bi bi-x-circle" />
                          Desvincular
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Panel de exclusiones manuales para la pareja seleccionada */}
      {activePair && hostBiz && sourceBiz && (
        <div className="bg-white p-4 sm:p-6 rounded-2xl border border-[#E8E1D3] shadow-[0_2px_12px_rgba(38,30,22,0.03)] space-y-4 animate-in fade-in duration-200">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#E8E1D3]/70">
            <div>
              <h3 className="text-base font-black text-[#1F1A17] tracking-tight">
                Control de productos: {activePair.bizA.name} ↔ {activePair.bizB.name}
              </h3>
              <p className="text-xs text-[#6E655D] font-medium mt-0.5">
                Todos los productos se muestran por defecto. Haz clic en cualquier producto si deseas ocultarlo manualmente en esa tienda.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedPairIds(null)}
              className="self-start sm:self-auto text-xs font-bold text-[#6E655D] hover:text-[#1F1A17] px-3 py-1.5 rounded-full hover:bg-[#F9F5E9] transition-colors"
            >
              Cerrar panel
            </button>
          </div>

          {/* Selector de dirección (qué tienda está mostrando qué catálogo) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 bg-[#F9F5E9] p-1.5 rounded-2xl border border-[#E8E1D3]">
            <button
              type="button"
              onClick={() => {
                setActiveDirection('A_shows_B')
                setProductSearch('')
              }}
              className={`px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all text-left flex items-center justify-between gap-2 ${
                activeDirection === 'A_shows_B'
                  ? 'bg-white text-[#1F1A17] shadow-xs border border-[#E8E1D3]'
                  : 'text-[#6E655D] hover:text-[#1F1A17]'
              }`}
            >
              <span className="truncate">
                En <strong>{activePair.bizA.name}</strong> (catálogo de {activePair.bizB.name})
              </span>
              <i
                className={`bi bi-eye${activeDirection === 'A_shows_B' ? '-fill text-[#465945]' : ' text-[#6E655D]/60'} shrink-0`}
              />
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveDirection('B_shows_A')
                setProductSearch('')
              }}
              className={`px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all text-left flex items-center justify-between gap-2 ${
                activeDirection === 'B_shows_A'
                  ? 'bg-white text-[#1F1A17] shadow-xs border border-[#E8E1D3]'
                  : 'text-[#6E655D] hover:text-[#1F1A17]'
              }`}
            >
              <span className="truncate">
                En <strong>{activePair.bizB.name}</strong> (catálogo de {activePair.bizA.name})
              </span>
              <i
                className={`bi bi-eye${activeDirection === 'B_shows_A' ? '-fill text-[#465945]' : ' text-[#6E655D]/60'} shrink-0`}
              />
            </button>
          </div>

          {/* Barra de búsqueda, resumen y filtros */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-bold text-[#1F1A17]">
                Mostrando {Math.max(0, sourceProducts.length - excludedCountInDirection)} de {sourceProducts.length} productos
              </span>
              {excludedCountInDirection > 0 && (
                <>
                  <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-black">
                    {excludedCountInDirection} {excludedCountInDirection === 1 ? 'oculto' : 'ocultos'}
                  </span>
                  <button
                    type="button"
                    disabled={resettingExclusions}
                    onClick={handleShowAllInDirection}
                    className="text-xs font-bold text-[#465945] hover:underline disabled:opacity-50"
                  >
                    {resettingExclusions ? 'Restaurando...' : 'Mostrar todos'}
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-2.5 flex-wrap">
              <div className="relative flex-1 sm:flex-initial">
                <i className="bi bi-search absolute left-3 top-1/2 -translate-y-1/2 text-[#6E655D] text-xs" />
                <input
                  type="text"
                  value={productSearch}
                  onChange={e => setProductSearch(e.target.value)}
                  placeholder="Buscar producto..."
                  className="w-full sm:w-56 h-9 pl-8 pr-3 bg-white border border-[#E8E1D3] rounded-full text-xs font-medium text-[#1F1A17] placeholder-[#6E655D]/60 focus:outline-none focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/15"
                />
              </div>

              <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#6E655D] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showOnlyExcluded}
                  onChange={e => setShowOnlyExcluded(e.target.checked)}
                  className="rounded border-[#E8E1D3] text-[#C11640] focus:ring-[#C11640]"
                />
                <span>Solo ocultos</span>
              </label>
            </div>
          </div>

          {/* Grid de productos con toggle Visible / Oculto */}
          {isLoadingSourceCatalog ? (
            <div className="text-center py-10">
              <div className="animate-spin rounded-full h-7 w-7 border-2 border-[#C11640] border-t-transparent mx-auto" />
              <p className="text-xs text-[#6E655D] mt-2 font-medium">
                Cargando catálogo de {sourceBiz.name}...
              </p>
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="text-center py-8 text-xs text-[#6E655D] font-medium bg-[#F9F5E9]/50 rounded-2xl border border-dashed border-[#E8E1D3]">
              {showOnlyExcluded
                ? `No hay productos ocultos de ${sourceBiz.name} en ${hostBiz.name}.`
                : productSearch
                  ? 'Ningún producto coincide con tu búsqueda.'
                  : `${sourceBiz.name} todavía no tiene productos creados.`}
            </div>
          ) : (
            <div className="space-y-4">
              {activeFilteredProducts.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {activeFilteredProducts.map(prod => {
                    const isExcluded = hostExcludedSet.has(prod.id)
                    const isBusy = togglingProductId === prod.id
                    return (
                      <div
                        key={prod.id}
                        className={`flex items-center justify-between gap-3 p-3.5 rounded-2xl border transition-all ${
                          isExcluded
                            ? 'border-amber-200/80 bg-amber-50/40 opacity-80'
                            : 'border-[#E8E1D3] bg-white hover:border-[#D6CCB9]'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-12 h-12 rounded-xl bg-[#F9F5E9] overflow-hidden shrink-0 border border-[#E8E1D3]/70">
                            {prod.image ? (
                              <img
                                src={prod.image}
                                alt={prod.name}
                                className={`w-full h-full object-cover ${isExcluded ? 'grayscale' : ''}`}
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-[#6E655D]/40">
                                <i className="bi bi-box-seam" />
                              </div>
                            )}
                          </div>
                          <div className="min-w-0">
                            <p
                              className={`font-black text-sm tracking-tight leading-tight truncate ${
                                isExcluded ? 'text-[#6E655D] line-through' : 'text-[#1F1A17]'
                              }`}
                            >
                              {prod.name}
                            </p>
                            {prod.category && (
                              <p className="text-[10px] font-bold text-[#6E655D] uppercase tracking-wider mt-0.5 truncate">
                                {prod.category}
                              </p>
                            )}
                            <p className="text-xs font-black text-[#465945] mt-0.5">
                              ${Number(prod.price || 0).toFixed(2)}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleToggleProductExclusion(prod)}
                          className={`px-3.5 py-2 rounded-full text-xs font-bold transition-all active:scale-95 flex items-center gap-1.5 shrink-0 disabled:opacity-60 ${
                            isExcluded
                              ? 'bg-white text-[#C11640] border border-[#C11640]/30 hover:bg-[#C11640]/5'
                              : 'bg-[#465945] text-white hover:bg-[#3A4A39]'
                          }`}
                          title={
                            isExcluded
                              ? `Mostrar en ${hostBiz.name}`
                              : `Ocultar en ${hostBiz.name}`
                          }
                        >
                          {isBusy ? (
                            <span className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                          ) : isExcluded ? (
                            <>
                              <i className="bi bi-eye-slash-fill text-xs" />
                              Oculto
                            </>
                          ) : (
                            <>
                              <i className="bi bi-eye-fill text-xs" />
                              Visible
                            </>
                          )}
                        </button>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="text-center py-6 text-xs text-[#6E655D] font-medium bg-[#F9F5E9]/40 rounded-2xl border border-dashed border-[#E8E1D3]">
                  No hay productos activos que coincidan con este filtro.
                </div>
              )}

              {/* Sección colapsable (inicialmente colapsada) para productos ocultos o agotados en la tienda origen */}
              {unavailableFilteredProducts.length > 0 && (
                <div className="rounded-2xl border border-[#E8E1D3] bg-[#F9F5E9]/45 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setUnavailableExpanded(prev => !prev)}
                    aria-expanded={unavailableExpanded}
                    className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-[#F9F5E9] transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <i
                        className={`bi ${
                          unavailableExpanded ? 'bi-chevron-down' : 'bi-chevron-right'
                        } text-[#6E655D] text-xs transition-transform`}
                      />
                      <span className="text-xs font-black text-[#1F1A17] tracking-tight truncate">
                        Ocultos o agotados en {sourceBiz.name}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-[#E8E1D3]/80 text-[#6E655D] text-[10px] font-black shrink-0">
                        {unavailableFilteredProducts.length}
                      </span>
                    </div>
                    <span className="text-[11px] font-bold text-[#6E655D] shrink-0">
                      {unavailableExpanded ? 'Ocultar' : 'Mostrar'}
                    </span>
                  </button>

                  {unavailableExpanded && (
                    <div className="p-3.5 pt-1 border-t border-[#E8E1D3]/70">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2.5">
                        {unavailableFilteredProducts.map(prod => {
                          const isExcluded = hostExcludedSet.has(prod.id)
                          const isBusy = togglingProductId === prod.id
                          const isManuallyHiddenByStore =
                            prod.isAvailable === false || (prod as any).isAvailable === 'false'

                          return (
                            <div
                              key={prod.id}
                              className={`flex items-center justify-between gap-3 p-3.5 rounded-2xl border transition-all ${
                                isExcluded
                                  ? 'border-amber-200/80 bg-amber-50/50 opacity-80'
                                  : 'border-[#E8E1D3] bg-white/85 opacity-90 hover:opacity-100'
                              }`}
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <div className="w-12 h-12 rounded-xl bg-[#F9F5E9] overflow-hidden shrink-0 border border-[#E8E1D3]/70">
                                  {prod.image ? (
                                    <img
                                      src={prod.image}
                                      alt={prod.name}
                                      className="w-full h-full object-cover grayscale opacity-75"
                                    />
                                  ) : (
                                    <div className="w-full h-full flex items-center justify-center text-[#6E655D]/40">
                                      <i className="bi bi-box-seam" />
                                    </div>
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <p
                                      className={`font-black text-sm tracking-tight leading-tight truncate ${
                                        isExcluded ? 'text-[#6E655D] line-through' : 'text-[#1F1A17]'
                                      }`}
                                    >
                                      {prod.name}
                                    </p>
                                    <span
                                      className={`px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0 ${
                                        isManuallyHiddenByStore
                                          ? 'bg-gray-200/80 text-gray-700'
                                          : 'bg-amber-100 text-amber-800'
                                      }`}
                                    >
                                      {isManuallyHiddenByStore ? 'Oculto' : 'Agotado'}
                                    </span>
                                  </div>
                                  {prod.category && (
                                    <p className="text-[10px] font-bold text-[#6E655D] uppercase tracking-wider mt-0.5 truncate">
                                      {prod.category}
                                    </p>
                                  )}
                                  <p className="text-xs font-black text-[#465945] mt-0.5">
                                    ${Number(prod.price || 0).toFixed(2)}
                                  </p>
                                </div>
                              </div>

                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleToggleProductExclusion(prod)}
                                className={`px-3.5 py-2 rounded-full text-xs font-bold transition-all active:scale-95 flex items-center gap-1.5 shrink-0 disabled:opacity-60 ${
                                  isExcluded
                                    ? 'bg-white text-[#C11640] border border-[#C11640]/30 hover:bg-[#C11640]/5'
                                    : 'bg-[#465945] text-white hover:bg-[#3A4A39]'
                                }`}
                                title={
                                  isExcluded
                                    ? `Permitir mostrar en ${hostBiz.name} cuando esté disponible`
                                    : `Ocultar en ${hostBiz.name}`
                                }
                              >
                                {isBusy ? (
                                  <span className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                                ) : isExcluded ? (
                                  <>
                                    <i className="bi bi-eye-slash-fill text-xs" />
                                    Oculto
                                  </>
                                ) : (
                                  <>
                                    <i className="bi bi-eye-fill text-xs" />
                                    Visible
                                  </>
                                )}
                              </button>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

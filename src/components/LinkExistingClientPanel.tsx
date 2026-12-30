'use client'

import React, { useEffect, useState } from 'react'
import { searchClients, type ClientSearchResult } from '@/lib/client-search'
import {
  getClientLocations,
  linkPhoneToExistingClient,
  type ClientLocation,
  type LinkPhoneToClientResult,
} from '@/lib/database'

export interface LinkExistingClientPanelProps {
  newPhone: string
  businessId?: string
  conversationDocId?: string
  activeOrderId?: string
  excludeClientId?: string
  mode?: 'link_new' | 'merge_duplicate'
  onLinked: (result: LinkPhoneToClientResult) => void
  onCancel: () => void
}

function formatShortPhone(raw?: string): string {
  const digits = String(raw || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('593') && digits.length >= 11) return `0${digits.slice(3)}`
  if (digits.startsWith('9') && digits.length === 9) return `0${digits}`
  return digits
}

export function LinkExistingClientPanel({
  newPhone,
  businessId,
  conversationDocId,
  activeOrderId,
  excludeClientId,
  mode = 'link_new',
  onLinked,
  onCancel,
}: LinkExistingClientPanelProps) {
  const [searchTerm, setSearchTerm] = useState('')
  const [searching, setSearching] = useState(false)
  const [results, setResults] = useState<ClientSearchResult[]>([])
  const [locationsByClient, setLocationsByClient] = useState<Record<string, ClientLocation[]>>({})
  const [loadingLocationsFor, setLoadingLocationsFor] = useState<Record<string, boolean>>({})
  const [selectedClient, setSelectedClient] = useState<ClientSearchResult | null>(null)
  const [makePrimary, setMakePrimary] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const displayNewPhone = formatShortPhone(newPhone) || newPhone

  useEffect(() => {
    const trimmed = searchTerm.trim()
    setError(null)
    if (trimmed.length < 2) {
      setResults([])
      setSearching(false)
      return
    }

    let cancelled = false
    const timer = setTimeout(async () => {
      setSearching(true)
      try {
        const found = await searchClients(trimmed, 'auto')
        if (cancelled) return
        const filtered = found
          .filter((c) => !excludeClientId || c.id !== excludeClientId)
          .slice(0, 6)
        setResults(filtered)

        // Precargar ubicaciones de forma perezosa para confirmar visualmente la persona
        filtered.forEach((client) => {
          if (locationsByClient[client.id] !== undefined) return
          setLoadingLocationsFor((prev) => ({ ...prev, [client.id]: true }))
          getClientLocations(client.id)
            .then((locs) => {
              if (!cancelled) {
                setLocationsByClient((prev) => ({ ...prev, [client.id]: locs }))
              }
            })
            .catch(() => {
              if (!cancelled) {
                setLocationsByClient((prev) => ({ ...prev, [client.id]: [] }))
              }
            })
            .finally(() => {
              if (!cancelled) {
                setLoadingLocationsFor((prev) => ({ ...prev, [client.id]: false }))
              }
            })
        })
      } catch (err) {
        if (!cancelled) {
          console.error('[LinkExistingClientPanel] Error buscando clientes:', err)
          setError('No se pudo buscar clientes. Intenta de nuevo.')
        }
      } finally {
        if (!cancelled) setSearching(false)
      }
    }, 250)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchTerm, excludeClientId])

  const handleConfirmLink = async () => {
    if (!selectedClient || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      const result = await linkPhoneToExistingClient({
        targetClientId: selectedClient.id,
        newPhone: displayNewPhone,
        makePrimary,
        businessId,
        conversationDocId,
        activeOrderId,
      })
      onLinked(result)
    } catch (err: any) {
      setError(err?.message || 'No se pudo vincular el número al cliente.')
    } finally {
      setSubmitting(false)
    }
  }

  const selectedLocations = selectedClient ? locationsByClient[selectedClient.id] || [] : []
  const selectedLoadingLocs = selectedClient ? Boolean(loadingLocationsFor[selectedClient.id]) : false

  return (
    <div className="bg-white border border-[#E8E1D3] rounded-2xl p-3.5 space-y-3 shadow-[0_4px_20px_rgba(38,30,22,0.05)]">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-black tracking-tight text-[#1F1A17] leading-tight">
            {mode === 'merge_duplicate'
              ? 'Vincular o fusionar con otro registro'
              : 'Vincular número a cliente existente'}
          </p>
          <p className="text-[11px] font-medium text-[#6E655D] mt-0.5 leading-relaxed">
            Número a vincular: <span className="font-bold text-[#1F1A17] tabular-nums">{displayNewPhone}</span>
          </p>
        </div>
        <button
          type="button"
          style={{ minHeight: 0, minWidth: 0 }}
          onClick={onCancel}
          className="w-7 h-7 p-0 rounded-full text-[#6E655D] hover:text-[#1F1A17] hover:bg-[#F2ECE0] inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
          aria-label="Cancelar vinculación"
        >
          <i className="bi bi-x-lg text-xs"></i>
        </button>
      </div>

      {!selectedClient ? (
        <div className="space-y-2.5">
          <div className="relative">
            <i className="bi bi-search absolute left-3 top-1/2 -translate-y-1/2 text-[#6E655D] text-xs"></i>
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar por nombre o número anterior..."
              autoFocus
              className="w-full h-9 pl-8 pr-8 text-xs font-medium text-[#1F1A17] bg-[#F9F5E9] border border-[#E8E1D3] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640] transition-colors"
            />
            {searching && (
              <span className="w-3.5 h-3.5 border-2 border-[#E8E1D3] border-t-[#C11640] rounded-full animate-spin absolute right-3 top-1/2 -translate-y-1/2"></span>
            )}
          </div>

          {error && (
            <p className="text-[11px] font-semibold text-[#C11640] leading-snug">{error}</p>
          )}

          {searchTerm.trim().length >= 2 && !searching && results.length === 0 && (
            <p className="text-[11px] font-medium text-[#6E655D] py-2 text-center">
              No encontramos clientes con &ldquo;{searchTerm.trim()}&rdquo;.
            </p>
          )}

          {results.length > 0 && (
            <div className="divide-y divide-[#E8E1D3] max-h-56 overflow-y-auto border-t border-b border-[#E8E1D3]">
              {results.map((client) => {
                const locs = locationsByClient[client.id]
                const isLoadingLocs = Boolean(loadingLocationsFor[client.id])
                const firstLoc = locs && locs.length > 0 ? locs[0] : null
                const extraPhonesCount = Array.isArray(client.additionalPhones)
                  ? client.additionalPhones.filter(Boolean).length
                  : 0

                return (
                  <button
                    key={client.id}
                    type="button"
                    onClick={() => {
                      setSelectedClient(client)
                      setMakePrimary(false)
                      setError(null)
                    }}
                    className="w-full text-left py-2.5 px-1.5 hover:bg-[#F9F5E9] transition-colors cursor-pointer space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-black tracking-tight text-[#1F1A17] truncate">
                        {client.nombres || 'Cliente sin nombre'}
                      </span>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#465945] text-white shrink-0">
                        <i className="bi bi-geo-alt-fill text-[9px]"></i>
                        {isLoadingLocs ? '...' : `${locs?.length ?? 0} ubic.`}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap text-[11px] font-medium text-[#6E655D]">
                      <span className="tabular-nums">{formatShortPhone(client.celular) || client.celular}</span>
                      {extraPhonesCount > 0 && (
                        <span className="text-[10px] font-semibold text-[#465945]">
                          +{extraPhonesCount} adic.
                        </span>
                      )}
                    </div>
                    {firstLoc && (firstLoc.sector || firstLoc.referencia) && (
                      <p className="text-[11px] font-medium text-[#6E655D] truncate leading-snug">
                        {[firstLoc.sector, firstLoc.referencia].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="pb-2.5 border-b border-[#E8E1D3] space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-black tracking-tight text-[#1F1A17] leading-tight truncate">
                  {selectedClient.nombres}
                </p>
                <p className="text-[11px] font-medium text-[#6E655D] mt-0.5 tabular-nums">
                  Principal actual: <span className="font-bold text-[#1F1A17]">{formatShortPhone(selectedClient.celular)}</span>
                </p>
              </div>
              <button
                type="button"
                style={{ minHeight: 0 }}
                onClick={() => {
                  setSelectedClient(null)
                  setError(null)
                }}
                className="text-[11px] font-bold text-[#465945] hover:text-[#374736] shrink-0 cursor-pointer"
              >
                Cambiar
              </button>
            </div>

            {Array.isArray(selectedClient.additionalPhones) && selectedClient.additionalPhones.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {selectedClient.additionalPhones.map((p) => (
                  <span
                    key={p}
                    className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border border-[#E8E1D3] text-[#6E655D] tabular-nums"
                  >
                    {formatShortPhone(p)}
                  </span>
                ))}
              </div>
            )}

            <div className="pt-1 space-y-1">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                Ubicaciones guardadas ({selectedLoadingLocs ? '...' : selectedLocations.length})
              </p>
              {selectedLoadingLocs ? (
                <p className="text-[11px] font-medium text-[#6E655D]">Cargando ubicaciones...</p>
              ) : selectedLocations.length === 0 ? (
                <p className="text-[11px] font-medium text-[#6E655D]">Este cliente aún no tiene ubicaciones guardadas.</p>
              ) : (
                <div className="space-y-1">
                  {selectedLocations.slice(0, 3).map((loc) => (
                    <div key={loc.id} className="flex items-start gap-1.5 text-[11px] font-medium text-[#6E655D]">
                      <i className="bi bi-geo-alt-fill text-[#C11640] text-[10px] mt-0.5 shrink-0"></i>
                      <span className="leading-snug line-clamp-2">
                        <strong className="font-bold text-[#1F1A17]">{loc.sector || 'Ubicación'}</strong>
                        {loc.referencia ? ` · ${loc.referencia}` : ''}
                      </span>
                    </div>
                  ))}
                  {selectedLocations.length > 3 && (
                    <p className="text-[10px] font-semibold text-[#6E655D]">
                      +{selectedLocations.length - 3} ubicación(es) más
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          <p className="text-[11px] font-medium text-[#6E655D] leading-relaxed">
            Se agregará <span className="font-bold text-[#1F1A17] tabular-nums">{displayNewPhone}</span> como{' '}
            <span className="font-bold text-[#465945]">número adicional</span> y se guardará el historial de cambios.
            {mode === 'merge_duplicate' && (
              <> Si el número ya tenía un registro separado, sus ubicaciones y pedidos se fusionarán en esta ficha.</>
            )}
          </p>

          <label className="flex items-start gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={makePrimary}
              onChange={(e) => setMakePrimary(e.target.checked)}
              className="mt-0.5 rounded border-[#E8E1D3] accent-[#465945]"
            />
            <span className="text-[11px] font-medium text-[#1F1A17] leading-snug">
              Marcar <span className="font-bold tabular-nums">{displayNewPhone}</span> como número principal{' '}
              <span className="text-[#6E655D]">
                ({formatShortPhone(selectedClient.celular)} se conservará como adicional).
              </span>
            </span>
          </label>

          {error && (
            <p className="text-[11px] font-semibold text-[#C11640] leading-snug">{error}</p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              style={{ minHeight: 0 }}
              disabled={submitting}
              onClick={onCancel}
              className="h-9 px-3.5 rounded-full border border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0] text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              style={{ minHeight: 0 }}
              disabled={submitting}
              onClick={() => void handleConfirmLink()}
              className="h-9 px-4 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-[0_8px_20px_rgba(193,22,64,0.22)] transition-colors cursor-pointer disabled:opacity-60"
            >
              {submitting ? (
                <>
                  <span className="w-3 h-3 border-2 border-white/40 border-t-white rounded-full animate-spin"></span>
                  <span>Vinculando...</span>
                </>
              ) : (
                <>
                  <i className="bi bi-link-45deg text-sm"></i>
                  <span>Vincular y cargar ubicaciones</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

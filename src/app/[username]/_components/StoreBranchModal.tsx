'use client'

import Link from 'next/link'
import type { Business } from '@/types'

interface StoreBranchModalProps {
  currentBusiness: Business
  branches: Business[]
  onClose: () => void
}

export default function StoreBranchModal({
  currentBusiness,
  branches,
  onClose,
}: StoreBranchModalProps) {
  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-3xl max-w-md w-full shadow-2xl overflow-hidden animate-scale-up">
        <div className="p-5 border-b border-gray-100 flex items-center justify-between bg-gradient-to-r from-rose-50 to-white">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center font-bold">
              <i className="bi bi-shop text-lg"></i>
            </div>
            <div>
              <h3 className="text-base font-black text-gray-900 tracking-tight leading-tight">
                Selecciona una Sucursal
              </h3>
              <p className="text-xs font-medium text-gray-500">
                Locales disponibles de {currentBusiness.name}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-full transition-colors"
            aria-label="Cerrar selector de sucursales"
          >
            <i className="bi bi-x-lg"></i>
          </button>
        </div>

        <div className="p-4 max-h-80 overflow-y-auto space-y-2.5">
          {branches.map((branchItem) => {
            const isCurrent = branchItem.id === currentBusiness.id
            return (
              <Link
                key={branchItem.id}
                href={`/${branchItem.username}`}
                onClick={onClose}
                className={`w-full flex items-center justify-between p-3.5 rounded-2xl border transition-all duration-150 ${
                  isCurrent
                    ? 'bg-rose-50 border-rose-200 ring-2 ring-rose-500/20'
                    : 'bg-white hover:bg-gray-50 border-gray-100 hover:border-gray-200'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-gray-100 overflow-hidden flex-shrink-0 border border-gray-200/60">
                    {branchItem.image ? (
                      <img
                        src={branchItem.image}
                        alt={branchItem.name}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-gray-400">
                        <i className="bi bi-shop"></i>
                      </div>
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="font-black text-sm text-gray-900 truncate">
                      {branchItem.branchName || branchItem.name}
                    </p>
                    {branchItem.pickupSettings?.references && (
                      <p className="text-xs text-gray-500 font-medium truncate mt-0.5">
                        {branchItem.pickupSettings.references}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-shrink-0 ml-2">
                  {isCurrent ? (
                    <span className="text-[10px] font-black uppercase tracking-wider bg-rose-600 text-white px-2 py-0.5 rounded-full">
                      Actual
                    </span>
                  ) : (
                    <i className="bi bi-chevron-right text-gray-400 text-sm"></i>
                  )}
                </div>
              </Link>
            )
          })}
        </div>
      </div>
    </div>
  )
}

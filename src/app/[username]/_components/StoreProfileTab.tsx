'use client'

import dynamic from 'next/dynamic'
import { getEcuadorDate } from '@/lib/store-utils'
import type { Business } from '@/types'

const LocationMap = dynamic(() => import('@/components/LocationMap'), { ssr: false })

interface StoreProfileTabProps {
  business: Business
  storeIsOpen: boolean
}

const DAYS_MAP: Record<number, string> = {
  0: 'sunday',
  1: 'monday',
  2: 'tuesday',
  3: 'wednesday',
  4: 'thursday',
  5: 'friday',
  6: 'saturday',
}

const DAY_LABELS: Array<[string, string]> = [
  ['monday', 'Lunes'],
  ['tuesday', 'Martes'],
  ['wednesday', 'Miércoles'],
  ['thursday', 'Jueves'],
  ['friday', 'Viernes'],
  ['saturday', 'Sábado'],
  ['sunday', 'Domingo'],
]

export default function StoreProfileTab({ business, storeIsOpen }: StoreProfileTabProps) {
  const todayKey = DAYS_MAP[getEcuadorDate().dayOfWeekIndex]

  return (
    <div className="max-w-2xl md:max-w-3xl lg:max-w-4xl mx-auto px-4 pt-4 sm:pt-6 pb-8 sm:pb-12 space-y-4 md:space-y-6 animate-in fade-in duration-200">
      {business.description && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between px-1">
            <span className="text-xs font-black uppercase tracking-wider text-gray-400">
              Sobre nosotros
            </span>
          </div>
          <div className="bg-white rounded-2xl p-4 sm:p-5 md:p-6 border border-gray-100 shadow-xs">
            <p className="text-xs sm:text-sm md:text-base font-medium text-gray-600 leading-relaxed">
              {business.description}
            </p>
          </div>
        </div>
      )}

      <div className="space-y-1.5">
        <div className="flex items-center justify-between px-1">
          <span className="text-xs font-black uppercase tracking-wider text-gray-400">
            Horario de atención
          </span>
          <div className="flex items-center gap-1.5 text-xs font-bold">
            <span
              className={`w-2 h-2 rounded-full ${
                storeIsOpen ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'
              }`}
            />
            <span className={storeIsOpen ? 'text-emerald-700' : 'text-rose-600'}>
              {storeIsOpen ? 'Abierto ahora' : 'Cerrado ahora'}
            </span>
          </div>
        </div>

        <div className="bg-white rounded-2xl p-4 sm:p-5 md:p-6 border border-gray-100 shadow-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5">
            {DAY_LABELS.map(([key, label]) => {
              const daySchedule = business.schedule?.[key as keyof typeof business.schedule] as any
              const isToday = key === todayKey

              return (
                <div
                  key={key}
                  className={`flex justify-between items-center text-xs md:text-sm py-2 px-2.5 rounded-xl transition-colors ${
                    isToday
                      ? 'bg-amber-50/70 text-gray-900 font-bold border border-amber-200/50'
                      : 'text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  <span className="flex items-center gap-1.5 font-bold">
                    {label}
                    {isToday && (
                      <span className="text-[10px] md:text-xs text-amber-700 font-extrabold uppercase tracking-tight">
                        (Hoy)
                      </span>
                    )}
                  </span>
                  <span
                    className={`font-semibold ${
                      daySchedule?.isOpen
                        ? isToday
                          ? 'text-gray-900'
                          : 'text-gray-600'
                        : 'text-rose-400 font-medium'
                    }`}
                  >
                    {daySchedule?.isOpen ? `${daySchedule.open} - ${daySchedule.close}` : 'Cerrado'}
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      </div>

      {business.pickupSettings?.enabled && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between px-1">
            <span className="text-xs font-black uppercase tracking-wider text-gray-400">
              Ubicación y retiro
            </span>
          </div>

          <div className="bg-white rounded-2xl p-4 sm:p-5 md:p-6 border border-gray-100 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row gap-4 items-start">
              {(business.pickupSettings.storePhotoUrl || business.locationImage) && (
                <div className="w-full sm:w-28 sm:h-28 md:w-36 md:h-36 aspect-video sm:aspect-square rounded-xl overflow-hidden bg-gray-100 border border-gray-100 flex-shrink-0">
                  <img
                    src={business.pickupSettings.storePhotoUrl || business.locationImage}
                    alt={business.name}
                    className="w-full h-full object-cover"
                    loading="lazy"
                    decoding="async"
                  />
                </div>
              )}

              <div className="flex-1 space-y-2 min-w-0">
                {business.pickupSettings.references && (
                  <div>
                    <span className="text-[11px] font-bold text-gray-400 uppercase tracking-wider block mb-1">
                      Dirección / Referencias
                    </span>
                    <p className="text-xs sm:text-sm md:text-base text-gray-700 font-medium leading-relaxed flex items-start gap-1.5">
                      <i className="bi bi-geo-alt-fill text-red-500 mt-0.5 flex-shrink-0 text-sm"></i>
                      <span>{business.pickupSettings.references}</span>
                    </p>
                  </div>
                )}
              </div>
            </div>

            {business.pickupSettings.latlong && (
              <a
                href={`https://www.google.com/maps/search/?api=1&query=${business.pickupSettings.latlong}`}
                target="_blank"
                rel="noopener noreferrer"
                className="block relative group rounded-xl overflow-hidden border border-gray-100 shadow-inner h-44 sm:h-48 md:h-64 cursor-pointer"
                title="Abrir ubicación en Google Maps"
              >
                <LocationMap latlong={business.pickupSettings.latlong} height="100%" />
                <div className="absolute bottom-2.5 right-2.5 z-10 inline-flex items-center gap-1.5 px-3 py-1.5 bg-white/90 group-hover:bg-white text-gray-800 text-xs md:text-sm font-bold rounded-xl shadow-md backdrop-blur-xs transition-all group-hover:scale-105">
                  <i className="bi bi-geo-alt-fill text-red-500"></i>
                  <span>Ver en Google Maps</span>
                  <i className="bi bi-arrow-up-right text-[10px] text-gray-400"></i>
                </div>
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

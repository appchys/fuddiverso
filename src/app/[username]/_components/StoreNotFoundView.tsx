import Link from 'next/link'
import { Store } from 'lucide-react'

interface StoreNotFoundViewProps {
  message?: string | null
}

export default function StoreNotFoundView({ message }: StoreNotFoundViewProps) {
  return (
    <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center p-4">
      <div className="max-w-md w-full bg-white rounded-3xl p-8 text-center shadow-sm border border-gray-100">
        <div className="w-16 h-16 bg-red-50 text-[#aa1918] rounded-2xl flex items-center justify-center mx-auto mb-4 text-2xl font-bold">
          <Store size={32} className="text-[#aa1918] mx-auto" />
        </div>
        <h2 className="text-xl font-black text-gray-900 tracking-tight mb-2">
          Tienda no disponible
        </h2>
        <p className="text-gray-500 text-sm font-medium mb-6 leading-relaxed">
          {message || 'No pudimos encontrar la tienda solicitada.'}
        </p>
        <Link
          href="/"
          className="inline-flex items-center justify-center gap-2 w-full py-3.5 px-6 bg-gray-900 hover:bg-black text-white font-bold rounded-2xl transition-all shadow-md active:scale-95 text-sm"
        >
          <span>Ir al inicio</span>
        </Link>
      </div>
    </div>
  )
}

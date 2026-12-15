'use client'

import { useState, useEffect } from 'react'

export interface PreProfileFormData {
  id?: string
  name: string
  category: string
  sector: string
  address: string
  phone: string
  email: string
  image: string
  location: { lat: number; lng: number } | null
  source: 'manual' | 'openstreetmap'
  osmId?: string
  googlePlaceId?: string
  published: boolean
}

interface PreProfileFormModalProps {
  isOpen: boolean
  initialData: PreProfileFormData | null
  saving: boolean
  onClose: () => void
  onSave: (data: PreProfileFormData) => Promise<void>
}

const CATEGORIES = [
  'Restaurante',
  'Comida rápida',
  'Cafetería',
  'Panadería',
  'Pizzería',
  'Hamburguesas',
  'Mariscos',
  'Asadero',
  'Heladería',
  'Bar',
]

export default function PreProfileFormModal({
  isOpen,
  initialData,
  saving,
  onClose,
  onSave,
}: PreProfileFormModalProps) {
  const [name, setName] = useState('')
  const [category, setCategory] = useState('Restaurante')
  const [sector, setSector] = useState('')
  const [address, setAddress] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [image, setImage] = useState('')
  const [published, setPublished] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!isOpen || !initialData) return
    setName(initialData.name || '')
    setCategory(initialData.category || 'Restaurante')
    setSector(initialData.sector || '')
    setAddress(initialData.address || '')
    setPhone(initialData.phone || '')
    setEmail(initialData.email || '')
    setImage(initialData.image || '')
    setPublished(initialData.published !== false)
    setError('')
  }, [isOpen, initialData])

  if (!isOpen || !initialData) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) {
      setError('El nombre del restaurante es obligatorio.')
      return
    }
    setError('')
    await onSave({
      ...initialData,
      name: name.trim(),
      category: category.trim() || 'Restaurante',
      sector: sector.trim(),
      address: address.trim(),
      phone: phone.trim(),
      email: email.trim(),
      image: image.trim(),
      published,
    })
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
      <div
        className="w-full max-w-lg bg-white rounded-3xl border border-[#E8E1D3] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-5 border-b border-[#E8E1D3] flex items-center justify-between">
          <div>
            <h2 className="text-lg font-black tracking-tight text-[#1F1A17]">
              {initialData.id ? 'Editar pre-perfil local' : 'Nuevo pre-perfil local'}
            </h2>
            <p className="text-xs font-medium text-[#6E655D] mt-0.5">
              Se guarda en Firestore para mostrarlo en la Guía Local de la página principal.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full hover:bg-[#F2ECE0] text-[#6E655D] flex items-center justify-center"
          >
            <i className="bi bi-x-lg text-xs"></i>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
          {error && (
            <div className="rounded-xl bg-[#C11640]/10 border border-[#C11640]/25 px-3.5 py-2.5 text-xs font-bold text-[#A31135]">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-[#1F1A17] mb-1">
              Nombre del restaurante *
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ej. Cevichería Don Pepe"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Categoría
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Sector / Ciudad
              </label>
              <input
                type="text"
                value={sector}
                onChange={(e) => setSector(e.target.value)}
                placeholder="Ej. La Aurora, Daule"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-[#1F1A17] mb-1">
              Dirección o referencia
            </label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Ej. Av. León Febres Cordero, frente a..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Celular / WhatsApp
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="0991234567"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#1F1A17] mb-1">
                Correo electrónico
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="contacto@local.com"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-[#1F1A17] mb-1">
              URL de imagen propia (opcional)
            </label>
            <input
              type="url"
              value={image}
              onChange={(e) => setImage(e.target.value)}
              placeholder="https://..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#F9F5E9] border border-[#E8E1D3] text-sm text-[#1F1A17] focus:outline-none focus:ring-2 focus:ring-[#C11640]/25 focus:border-[#C11640]"
            />
          </div>

          <label className="flex items-center justify-between pt-2 border-t border-[#E8E1D3] cursor-pointer">
            <div>
              <p className="text-xs font-extrabold text-[#1F1A17]">
                Publicar en la Guía Local de inicio
              </p>
              <p className="text-[11px] font-medium text-[#6E655D]">
                Los clientes verán este pre-perfil en la sección inferior de la página principal.
              </p>
            </div>
            <input
              type="checkbox"
              checked={published}
              onChange={(e) => setPublished(e.target.checked)}
              className="w-5 h-5 accent-[#465945] rounded"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#E8E1D3]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-full bg-white border border-[#E8E1D3] hover:bg-[#F2ECE0] text-xs font-bold text-[#1F1A17]"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-6 py-2.5 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white text-xs font-bold shadow-[0_6px_16px_rgba(193,22,64,0.22)] disabled:opacity-60"
            >
              {saving ? 'Guardando...' : 'Guardar pre-perfil'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

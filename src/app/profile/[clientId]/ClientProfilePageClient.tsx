'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ArrowLeft,
  ArrowRight,
  Award,
  Camera,
  Check,
  Compass,
  Crown,
  Flame,
  Lock,
  Mail,
  Phone,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Star,
  Store,
  User
} from 'lucide-react'
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage'
import { storage } from '@/lib/firebase'
import { optimizeImage } from '@/lib/image-utils'
import {
  FirestoreClient,
  getClientById,
  getOrdersByClient,
  updateClient
} from '@/lib/database'
import { useAuth } from '@/contexts/AuthContext'
import { getClientInitials, getGoogleAvatarColor } from '@/lib/avatar-utils'
import { BadgeIconKey, computeClientBadgesAndStats } from '@/lib/badges-utils'
import { normalizeEcuadorianPhone } from '@/lib/validation'
import { formatPrice } from '@/lib/price-utils'

interface ClientProfilePageClientProps {
  clientId: string
}

function renderBadgeIcon(icon: BadgeIconKey, unlocked: boolean) {
  const props = { size: 22, strokeWidth: 2.2, className: unlocked ? 'text-white' : 'text-gray-400' }
  switch (icon) {
    case 'shield':
      return <ShieldCheck {...props} />
    case 'camera':
      return <Camera {...props} />
    case 'sparkles':
      return <Sparkles {...props} />
    case 'flame':
      return <Flame {...props} />
    case 'crown':
      return <Crown {...props} />
    case 'compass':
      return <Compass {...props} />
    case 'star':
      return <Star {...props} />
    case 'bag':
      return <ShoppingBag {...props} />
    default:
      return <Award {...props} />
  }
}

function formatMemberSince(client: FirestoreClient | null): string {
  const raw = client?.createdAt || client?.fecha_de_registro
  if (!raw) return ''
  try {
    let d: Date
    if (typeof raw === 'object' && 'seconds' in raw) {
      d = new Date(raw.seconds * 1000)
    } else if (typeof raw?.toDate === 'function') {
      d = raw.toDate()
    } else {
      d = new Date(raw)
    }
    if (isNaN(d.getTime())) return ''
    return d.toLocaleDateString('es-EC', { month: 'long', year: 'numeric' })
  } catch {
    return ''
  }
}

export default function ClientProfilePageClient({ clientId }: ClientProfilePageClientProps) {
  const router = useRouter()
  const { user: authUser, login } = useAuth()

  const [client, setClient] = useState<FirestoreClient | null>(null)
  const [orders, setOrders] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)

  const [badgeFilter, setBadgeFilter] = useState<'all' | 'unlocked' | 'locked'>('all')

  const [editName, setEditName] = useState('')
  const [editEmail, setEditEmail] = useState('')
  const [saving, setSaving] = useState(false)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [saveMessage, setSaveMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let active = true

    const loadProfile = async () => {
      setLoading(true)
      setNotFound(false)
      try {
        const fetched = await getClientById(clientId)
        if (!active) return

        if (!fetched) {
          setNotFound(true)
          setLoading(false)
          return
        }

        setClient(fetched)
        setEditName(fetched.nombres || '')
        setEditEmail(fetched.email || '')

        if (fetched.celular) {
          try {
            const clientOrders = await getOrdersByClient(fetched.celular)
            if (active) setOrders(clientOrders || [])
          } catch (ordErr) {
            console.warn('No se pudieron cargar los pedidos del cliente:', ordErr)
          }
        }
      } catch (err) {
        console.error('Error cargando página de perfil:', err)
        if (active) setNotFound(true)
      } finally {
        if (active) setLoading(false)
      }
    }

    if (clientId) {
      loadProfile()
    }

    return () => {
      active = false
    }
  }, [clientId])

  const isOwnProfile = Boolean(
    authUser &&
      client &&
      (authUser.id === client.id ||
        (authUser.celular &&
          client.celular &&
          normalizeEcuadorianPhone(authUser.celular) === normalizeEcuadorianPhone(client.celular)))
  )

  const { badges, stats } = useMemo(
    () => computeClientBadgesAndStats(client, orders),
    [client, orders]
  )

  const visibleBadges = useMemo(() => {
    if (badgeFilter === 'unlocked') return badges.filter((b) => b.unlocked)
    if (badgeFilter === 'locked') return badges.filter((b) => !b.unlocked)
    return badges
  }, [badges, badgeFilter])

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !client?.id || !isOwnProfile) return
    if (!file.type.startsWith('image/')) return

    setUploadingPhoto(true)
    setSaveMessage(null)
    try {
      const optimized = await optimizeImage(file, 400, 0.85, 'image/webp')
      const storageRef = ref(storage, `clients/${client.id}/profile_${Date.now()}.webp`)
      await uploadBytes(storageRef, optimized)
      const url = await getDownloadURL(storageRef)

      await updateClient(client.id, { photoURL: url })
      const updated: FirestoreClient = { ...client, photoURL: url }
      setClient(updated)
      login(updated)
      setSaveMessage({ type: 'success', text: 'Foto de perfil actualizada.' })
    } catch (err) {
      console.error('Error subiendo foto de perfil:', err)
      setSaveMessage({ type: 'error', text: 'No se pudo actualizar tu foto. Intenta nuevamente.' })
    } finally {
      setUploadingPhoto(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleSaveData = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!client?.id || !isOwnProfile) return
    const trimmedName = editName.trim()
    if (!trimmedName) {
      setSaveMessage({ type: 'error', text: 'Tu nombre no puede estar vacío.' })
      return
    }

    setSaving(true)
    setSaveMessage(null)
    try {
      await updateClient(client.id, {
        nombres: trimmedName,
        email: editEmail.trim()
      })
      const updated: FirestoreClient = {
        ...client,
        nombres: trimmedName,
        email: editEmail.trim()
      }
      setClient(updated)
      login(updated)
      setSaveMessage({ type: 'success', text: 'Datos actualizados correctamente.' })
    } catch (err) {
      console.error('Error actualizando perfil:', err)
      setSaveMessage({ type: 'error', text: 'No se pudieron guardar los cambios.' })
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <main className="min-h-screen bg-gray-50 flex items-center justify-center p-6">
        <div className="text-center space-y-3">
          <div className="w-10 h-10 rounded-full border-2 border-gray-200 border-t-gray-900 animate-spin mx-auto" />
          <p className="text-xs font-bold text-gray-500">Cargando perfil...</p>
        </div>
      </main>
    )
  }

  if (notFound || !client) {
    return (
      <main className="min-h-screen bg-gray-50 flex items-center justify-center p-6">
        <div className="max-w-sm w-full bg-white border border-gray-100 rounded-2xl p-6 text-center space-y-4 shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-gray-50 border border-gray-100 text-gray-400 flex items-center justify-center mx-auto">
            <User size={24} />
          </div>
          <div>
            <h1 className="text-lg font-black text-gray-900">Perfil no encontrado</h1>
            <p className="text-xs font-medium text-gray-500 mt-1 leading-relaxed">
              No pudimos encontrar este perfil en Fuddi.
            </p>
          </div>
          <Link
            href="/"
            className="inline-flex items-center justify-center gap-2 w-full py-3.5 px-6 rounded-2xl bg-gray-900 hover:bg-black text-white text-xs font-black uppercase tracking-wider transition-colors shadow-lg shadow-gray-200"
          >
            <span>Explorar Fuddi</span>
            <ArrowRight size={15} />
          </Link>
        </div>
      </main>
    )
  }

  const displayName = client.nombres || 'Cliente Fuddi'
  const initials = getClientInitials(displayName)
  const avatarBg = getGoogleAvatarColor(client.celular || displayName)
  const memberSince = formatMemberSince(client)
  const badgeCompletionPct = Math.round(
    (stats.unlockedBadgesCount / Math.max(1, stats.totalBadgesCount)) * 100
  )

  return (
    <main className="min-h-screen bg-gray-50 pb-24">
      {/* Barra superior glassmorphism estilo OrderSidebar */}
      <div className="sticky top-0 z-30 bg-white/80 backdrop-blur-md border-b border-gray-100">
        <div className="max-w-3xl mx-auto px-4 h-14 flex items-center justify-between">
          <button
            type="button"
            onClick={() => router.back()}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-gray-700 hover:text-gray-900 transition-colors !min-h-0"
          >
            <ArrowLeft size={16} />
            <span>Volver</span>
          </button>

          <Link
            href="/"
            className="text-xs font-black text-red-600 hover:text-red-700 transition-colors !min-h-0 inline-flex items-center gap-1"
          >
            <span>Explorar Fuddi</span>
            <ArrowRight size={14} />
          </Link>
        </div>
      </div>

      <div className="max-w-3xl mx-auto px-4 pt-6 space-y-6">
        {/* Cabecera del Perfil */}
        <section className="bg-white rounded-2xl border border-gray-100 p-5 sm:p-6 shadow-sm space-y-5">
          <div className="flex items-center gap-4">
            <div className="relative shrink-0">
              <div
                className="w-20 h-20 min-w-[80px] min-h-[80px] aspect-square shrink-0 rounded-full overflow-hidden border-4 border-gray-50 ring-1 ring-gray-200 shadow-sm flex items-center justify-center text-white font-bold text-2xl tracking-tight select-none"
                style={!client.photoURL ? { backgroundColor: avatarBg } : undefined}
              >
                {client.photoURL ? (
                  <img
                    src={client.photoURL}
                    alt={displayName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span>{initials}</span>
                )}
              </div>

              {isOwnProfile && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handlePhotoUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploadingPhoto}
                    title="Cambiar foto de perfil"
                    className="absolute bottom-0 right-0 w-7 h-7 !min-h-0 !min-w-0 p-0 aspect-square rounded-full bg-gray-900 hover:bg-black text-white flex items-center justify-center shadow border-2 border-white transition-colors"
                  >
                    <Camera size={13} />
                  </button>
                </>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <h1 className="text-xl sm:text-2xl font-black tracking-tight leading-tight text-gray-900 truncate">
                {displayName}
              </h1>

              <div className="flex flex-wrap items-center gap-2 mt-1.5">
                {client.pinHash && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-100 text-emerald-700 text-[11px] font-black">
                    <ShieldCheck size={12} />
                    Cuenta verificada
                  </span>
                )}
                {memberSince && (
                  <span className="text-xs font-medium text-gray-500">
                    En Fuddi desde {memberSince}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Métricas rápidas */}
          <div className="grid grid-cols-3 gap-2.5 pt-4 border-t border-gray-100 text-center">
            <div>
              <p className="text-xl font-black tabular-nums text-gray-900">
                {stats.unlockedBadgesCount}/{stats.totalBadgesCount}
              </p>
              <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mt-0.5">
                Insignias
              </p>
            </div>
            <div className="border-x border-gray-100">
              <p className="text-xl font-black tabular-nums text-gray-900">
                {stats.totalOrders}
              </p>
              <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mt-0.5">
                Pedidos
              </p>
            </div>
            <div>
              <p className="text-xl font-black tabular-nums text-gray-900">
                {stats.uniqueStores}
              </p>
              <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mt-0.5">
                Tiendas
              </p>
            </div>
          </div>
        </section>

        {/* Sección de Insignias */}
        <section className="space-y-3.5">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 px-1">
            <div>
              <h2 className="text-xs font-black uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
                <Award size={15} className="text-amber-500" />
                Insignias Fuddi
              </h2>
              <p className="text-xs font-medium text-gray-500 mt-1">
                Completa retos pidiendo y opinando en Fuddi para desbloquear todas tus insignias.
              </p>
            </div>

            <span className="text-xs font-black tabular-nums text-gray-900">
              {badgeCompletionPct}% completado
            </span>
          </div>

          {/* Barra de progreso global */}
          <div className="w-full h-2 rounded-full bg-gray-200 overflow-hidden">
            <div
              className="h-full rounded-full bg-gray-900 transition-all duration-500"
              style={{ width: `${badgeCompletionPct}%` }}
            />
          </div>

          {/* Chips de filtro estilo StorePageClient */}
          <div className="flex items-center gap-2">
            {[
              { key: 'all' as const, label: `Todas (${badges.length})` },
              { key: 'unlocked' as const, label: `Conseguidas (${stats.unlockedBadgesCount})` },
              {
                key: 'locked' as const,
                label: `Por conseguir (${stats.totalBadgesCount - stats.unlockedBadgesCount})`
              }
            ].map((tab) => {
              const active = badgeFilter === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setBadgeFilter(tab.key)}
                  className={`px-3.5 py-1.5 !min-h-0 rounded-xl text-xs font-bold transition-all ${
                    active
                      ? 'bg-gray-900 text-white shadow-sm'
                      : 'bg-white border border-gray-100 text-gray-600 hover:bg-gray-100'
                  }`}
                >
                  {tab.label}
                </button>
              )
            })}
          </div>

          {/* Grid de Insignias */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {visibleBadges.map((badge) => (
              <div
                key={badge.id}
                className={`rounded-2xl p-4 border flex flex-col justify-between gap-3 transition-all ${
                  badge.unlocked
                    ? 'bg-white border-gray-100 shadow-sm'
                    : 'bg-white/70 border-gray-100 opacity-80'
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div
                      className="w-11 h-11 aspect-square shrink-0 rounded-2xl flex items-center justify-center shadow-sm"
                      style={{
                        backgroundColor: badge.unlocked ? badge.accentBg : '#F3F4F6'
                      }}
                    >
                      {renderBadgeIcon(badge.icon, badge.unlocked)}
                    </div>

                    {badge.unlocked ? (
                      <span
                        className="w-5 h-5 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0"
                        title="Insignia conseguida"
                      >
                        <Check size={12} strokeWidth={3} />
                      </span>
                    ) : (
                      <span
                        className="w-5 h-5 rounded-full bg-gray-100 text-gray-400 flex items-center justify-center shrink-0"
                        title="Por conseguir"
                      >
                        <Lock size={11} />
                      </span>
                    )}
                  </div>

                  <div>
                    <h3 className="text-xs font-black tracking-tight text-gray-900 leading-snug">
                      {badge.title}
                    </h3>
                    <p className="text-[11px] font-medium text-gray-500 leading-relaxed mt-1">
                      {badge.unlocked ? badge.description : badge.hint}
                    </p>
                  </div>
                </div>

                <div className="space-y-1 pt-1">
                  <div className="w-full h-1.5 rounded-full bg-gray-100 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{
                        width: `${badge.progress}%`,
                        backgroundColor: badge.unlocked ? '#10B981' : '#F59E0B'
                      }}
                    />
                  </div>
                  <p className="text-[10px] font-bold text-gray-400 tabular-nums">
                    {badge.progressLabel}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Formulario minimalista de datos (una sola superficie blanca, sin fondo sobre fondo) */}
        {isOwnProfile && (
          <section className="bg-white rounded-2xl border border-gray-100 p-5 sm:p-6 shadow-sm space-y-4">
            <div>
              <h2 className="text-xs font-black uppercase tracking-wider text-gray-400">
                Tus datos personales
              </h2>
              <p className="text-xs font-medium text-gray-500 mt-1">
                Mantén tu nombre y correo actualizados en Fuddi.
              </p>
            </div>

            <form onSubmit={handleSaveData} className="space-y-3.5">
              <div>
                <label className="block text-[10px] font-black text-gray-400 uppercase tracking-wider mb-1.5">
                  Nombre completo
                </label>
                <div className="relative">
                  <User size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="Tu nombre"
                    className="w-full bg-white border border-gray-200 rounded-2xl pl-10 pr-3.5 py-2.5 text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-gray-900/10 focus:border-gray-900"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-black text-gray-400 uppercase tracking-wider mb-1.5">
                  Número vinculado
                </label>
                <div className="relative">
                  <Phone size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    value={client.celular || ''}
                    disabled
                    className="w-full bg-gray-50 border border-gray-200 rounded-2xl pl-10 pr-3.5 py-2.5 text-sm font-semibold text-gray-500 cursor-not-allowed"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-black text-gray-400 uppercase tracking-wider mb-1.5">
                  Correo electrónico
                </label>
                <div className="relative">
                  <Mail size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="email"
                    value={editEmail}
                    onChange={(e) => setEditEmail(e.target.value)}
                    placeholder="tucorreo@ejemplo.com"
                    className="w-full bg-white border border-gray-200 rounded-2xl pl-10 pr-3.5 py-2.5 text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-gray-900/10 focus:border-gray-900"
                  />
                </div>
              </div>

              {saveMessage && (
                <p
                  className={`text-xs font-bold px-3.5 py-2 rounded-2xl ${
                    saveMessage.type === 'success'
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-red-50 text-red-600'
                  }`}
                >
                  {saveMessage.text}
                </p>
              )}

              <button
                type="submit"
                disabled={saving}
                className="w-full sm:w-auto py-3.5 px-7 rounded-2xl bg-gray-900 hover:bg-black text-white text-xs font-black uppercase tracking-wider shadow-lg shadow-gray-200 transition-all active:scale-[0.98] disabled:opacity-50"
              >
                {saving ? 'Guardando...' : 'Guardar cambios'}
              </button>
            </form>
          </section>
        )}

        {/* Pedidos recientes del usuario */}
        {isOwnProfile && orders.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-xs font-black uppercase tracking-wider text-gray-400 px-1">
              Pedidos recientes
            </h2>
            <div className="space-y-2.5">
              {orders.slice(0, 5).map((ord) => {
                const bizName = ord.businessSnapshot?.name || ord.businessName || 'Tienda Fuddi'
                const bizLogo = ord.businessSnapshot?.logo || ord.businessSnapshot?.image || ''
                const total = ord.total ?? ord.totals?.total ?? 0
                return (
                  <Link
                    key={ord.id}
                    href={`/o/${ord.id}`}
                    className="bg-white rounded-2xl border border-gray-100 px-4 py-3 flex items-center justify-between gap-3 hover:shadow-md transition-all shadow-sm"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-gray-50 border border-gray-100 overflow-hidden shrink-0 flex items-center justify-center text-gray-400">
                        {bizLogo ? (
                          <img src={bizLogo} alt={bizName} className="w-full h-full object-cover" />
                        ) : (
                          <Store size={16} />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-black text-gray-900 truncate">{bizName}</p>
                        <p className="text-[11px] font-medium text-gray-500">
                          {Array.isArray(ord.items)
                            ? `${ord.items.length} producto${ord.items.length === 1 ? '' : 's'}`
                            : 'Ver pedido'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {total > 0 && (
                        <span className="text-xs font-black tabular-nums text-red-600">
                          {formatPrice(total)}
                        </span>
                      )}
                      <ArrowRight size={14} className="text-gray-400" />
                    </div>
                  </Link>
                )
              })}
            </div>
          </section>
        )}
      </div>
    </main>
  )
}

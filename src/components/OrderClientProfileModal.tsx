'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { ArrowRight, Award, Camera, CheckCircle2, Eye, EyeOff, Lock, Mail, MapPin, Phone, ShieldCheck, User, X } from 'lucide-react'
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage'
import { storage } from '@/lib/firebase'
import { optimizeImage } from '@/lib/image-utils'
import {
  FirestoreClient,
  createClient,
  searchClientByPhone,
  setClientPin,
  updateClient
} from '@/lib/database'
import { normalizeEcuadorianPhone, isValidEcuadorianPhone } from '@/lib/validation'
import { useAuth } from '@/contexts/AuthContext'
import { getClientInitials, getGoogleAvatarColor } from '@/lib/avatar-utils'

interface OrderClientProfileModalProps {
  isOpen: boolean
  onClose: () => void
  order: any
  clientData: FirestoreClient | null
  onClientUpdated: (client: FirestoreClient) => void
}

function hashClientPin(pin: string): string {
  let hash = 0
  for (let i = 0; i < pin.length; i++) {
    const char = pin.charCodeAt(i)
    hash = ((hash << 5) - hash) + char
    hash = hash & hash
  }
  return Math.abs(hash).toString(16).padStart(8, '0')
}

export default function OrderClientProfileModal({
  isOpen,
  onClose,
  order,
  clientData,
  onClientUpdated
}: OrderClientProfileModalProps) {
  const { user: authUser, login } = useAuth()

  const resolvedClient = clientData || authUser || null
  const orderName = order?.customer?.name || order?.client?.name || ''
  const orderPhone = order?.customer?.phone || order?.client?.phone || ''
  const orderEmail = order?.customer?.email || order?.client?.email || ''
  const orderAddress = order?.delivery?.references || ''

  const initialName = resolvedClient?.nombres || orderName || 'Cliente'
  const initialPhone = resolvedClient?.celular || orderPhone || ''
  const initialEmail = resolvedClient?.email || orderEmail || ''
  const initialPhoto = resolvedClient?.photoURL || ''

  const hasPassword = Boolean(resolvedClient?.pinHash)
  const isLoggedAsThisClient = Boolean(
    authUser &&
      resolvedClient &&
      (authUser.id === resolvedClient.id ||
        (authUser.celular &&
          resolvedClient.celular &&
          normalizeEcuadorianPhone(authUser.celular) === normalizeEcuadorianPhone(resolvedClient.celular)))
  )

  const [phoneInput, setPhoneInput] = useState(initialPhone)
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [linkingLoading, setLinkingLoading] = useState(false)
  const [linkError, setLinkError] = useState('')
  const [welcomeBanner, setWelcomeBanner] = useState<string | null>(null)

  const [verifyPin, setVerifyPin] = useState('')
  const [verifyError, setVerifyError] = useState('')
  const [unlockedLocally, setUnlockedLocally] = useState(false)

  const [editName, setEditName] = useState(initialName)
  const [editEmail, setEditEmail] = useState(initialEmail)
  const [editPhoto, setEditPhoto] = useState(initialPhoto)
  const [savingProfile, setSavingProfile] = useState(false)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [profileMessage, setProfileMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!isOpen) return
    setPhoneInput(resolvedClient?.celular || orderPhone || '')
    setEditName(resolvedClient?.nombres || orderName || '')
    setEditEmail(resolvedClient?.email || orderEmail || '')
    setEditPhoto(resolvedClient?.photoURL || '')
    setPassword('')
    setConfirmPassword('')
    setLinkError('')
    setVerifyPin('')
    setVerifyError('')
    setProfileMessage(null)
  }, [isOpen, resolvedClient?.id, resolvedClient?.nombres, resolvedClient?.celular, resolvedClient?.email, resolvedClient?.photoURL, orderName, orderPhone, orderEmail])

  if (!isOpen) return null

  const canEditProfile = hasPassword && (isLoggedAsThisClient || unlockedLocally)

  const handleCreatePasswordAndLink = async (e: React.FormEvent) => {
    e.preventDefault()
    setLinkError('')

    const cleanedPhone = phoneInput.trim()
    if (!cleanedPhone || !isValidEcuadorianPhone(cleanedPhone)) {
      setLinkError('Ingresa un número de celular ecuatoriano válido (ej. 0991234567).')
      return
    }
    if (!/^[0-9]{4,6}$/.test(password)) {
      setLinkError('Tu contraseña debe tener entre 4 y 6 dígitos numéricos.')
      return
    }
    if (password !== confirmPassword) {
      setLinkError('Las contraseñas no coinciden.')
      return
    }

    setLinkingLoading(true)
    try {
      const normalizedPhone = normalizeEcuadorianPhone(cleanedPhone)
      const pinHash = hashClientPin(password)

      let targetClient: FirestoreClient | null = resolvedClient

      if (!targetClient?.id) {
        targetClient = await searchClientByPhone(normalizedPhone)
      }

      let savedClient: FirestoreClient
      if (targetClient && targetClient.id) {
        await setClientPin(targetClient.id, pinHash)
        const updatedFields: any = {}
        if (!targetClient.nombres && orderName) updatedFields.nombres = orderName
        if (!targetClient.celular) updatedFields.celular = normalizedPhone
        if (Object.keys(updatedFields).length > 0) {
          await updateClient(targetClient.id, updatedFields)
        }
        savedClient = {
          ...targetClient,
          ...updatedFields,
          celular: targetClient.celular || normalizedPhone,
          pinHash
        }
      } else {
        const created = await createClient({
          celular: normalizedPhone,
          nombres: (orderName || 'Cliente').trim(),
          email: orderEmail || undefined,
          pinHash
        })
        savedClient = created as FirestoreClient
      }

      try {
        localStorage.setItem('loginPhone', normalizedPhone)
        localStorage.setItem('clientData', JSON.stringify(savedClient))
      } catch {}

      login(savedClient)
      onClientUpdated(savedClient)
      setUnlockedLocally(true)
      setPassword('')
      setConfirmPassword('')

      let waSent = false
      try {
        const res = await fetch('/api/client-auth/welcome-whatsapp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phone: normalizedPhone,
            name: savedClient.nombres || orderName || '',
            clientId: savedClient.id
          })
        })
        const json = await res.json().catch(() => ({}))
        waSent = Boolean(json?.sent || json?.alreadySent)
      } catch (waErr) {
        console.warn('No se pudo enviar mensaje de bienvenida WA:', waErr)
      }

      setWelcomeBanner(
        waSent
          ? '¡Contraseña creada y cuenta vinculada! Te enviamos un mensaje de bienvenida por WhatsApp.'
          : '¡Contraseña creada y cuenta vinculada a tu número! Ya puedes modificar tus datos.'
      )
    } catch (err: any) {
      console.error('Error vinculando contraseña de cliente:', err)
      setLinkError('No se pudo crear tu contraseña. Intenta nuevamente.')
    } finally {
      setLinkingLoading(false)
    }
  }

  const handleVerifyExistingPin = async (e: React.FormEvent) => {
    e.preventDefault()
    setVerifyError('')
    if (!resolvedClient?.pinHash) return
    if (!/^[0-9]{4,6}$/.test(verifyPin)) {
      setVerifyError('Ingresa tu contraseña de 4 a 6 dígitos.')
      return
    }

    let candidateHash = hashClientPin(verifyPin)
    if (resolvedClient.pinHash.length === 64 && typeof window !== 'undefined' && window.crypto?.subtle?.digest) {
      try {
        const data = new TextEncoder().encode(verifyPin)
        const buf = await window.crypto.subtle.digest('SHA-256', data)
        candidateHash = Array.from(new Uint8Array(buf))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('')
      } catch {}
    }

    if (candidateHash !== resolvedClient.pinHash) {
      setVerifyError('Contraseña incorrecta.')
      return
    }

    try {
      localStorage.setItem('loginPhone', normalizeEcuadorianPhone(resolvedClient.celular || ''))
      localStorage.setItem('clientData', JSON.stringify(resolvedClient))
    } catch {}
    login(resolvedClient)
    setUnlockedLocally(true)
    setVerifyPin('')
  }

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !resolvedClient?.id) return
    if (!file.type.startsWith('image/')) return

    setUploadingPhoto(true)
    setProfileMessage(null)
    try {
      const optimized = await optimizeImage(file, 400, 0.85, 'image/webp')
      const storageRef = ref(storage, `clients/${resolvedClient.id}/profile_${Date.now()}.webp`)
      await uploadBytes(storageRef, optimized)
      const url = await getDownloadURL(storageRef)

      await updateClient(resolvedClient.id, { photoURL: url })
      const updated: FirestoreClient = { ...resolvedClient, photoURL: url }
      setEditPhoto(url)
      login(updated)
      onClientUpdated(updated)
      setProfileMessage({ type: 'success', text: 'Foto de perfil actualizada.' })
    } catch (err) {
      console.error('Error actualizando foto de perfil:', err)
      setProfileMessage({ type: 'error', text: 'No se pudo subir la foto. Intenta nuevamente.' })
    } finally {
      setUploadingPhoto(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!resolvedClient?.id) return
    const trimmedName = editName.trim()
    if (!trimmedName) {
      setProfileMessage({ type: 'error', text: 'Tu nombre no puede estar vacío.' })
      return
    }

    setSavingProfile(true)
    setProfileMessage(null)
    try {
      await updateClient(resolvedClient.id, {
        nombres: trimmedName,
        email: editEmail.trim()
      })
      const updated: FirestoreClient = {
        ...resolvedClient,
        nombres: trimmedName,
        email: editEmail.trim()
      }
      login(updated)
      onClientUpdated(updated)
      setProfileMessage({ type: 'success', text: 'Tus datos fueron actualizados correctamente.' })
    } catch (err) {
      console.error('Error guardando datos del cliente:', err)
      setProfileMessage({ type: 'error', text: 'Ocurrió un error al guardar tus datos.' })
    } finally {
      setSavingProfile(false)
    }
  }

  const displayInitials = getClientInitials(editName || initialName)
  const avatarBgColor = getGoogleAvatarColor(resolvedClient?.celular || editName || initialName)

  if (typeof document === 'undefined') return null

  return createPortal(
    <div className="fixed inset-0 z-[220] flex items-center justify-center p-4">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
        onClick={onClose}
      />

      {/* Modal minimalista sobre una sola superficie blanca (estilo OrderSidebar / CartSidebar) */}
      <div className="relative z-10 w-full max-w-md max-h-[90vh] bg-white border border-gray-100 rounded-[28px] shadow-2xl overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-200">
        {/* Encabezado */}
        <div className="border-b border-gray-100 px-5 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="relative shrink-0">
              <div
                className="w-12 h-12 min-w-[48px] min-h-[48px] aspect-square shrink-0 rounded-full overflow-hidden border-2 border-white ring-1 ring-gray-200 shadow-sm flex items-center justify-center text-white font-bold text-base tracking-tight select-none"
                style={!editPhoto ? { backgroundColor: avatarBgColor } : undefined}
              >
                {editPhoto ? (
                  <img
                    src={editPhoto}
                    alt={editName || initialName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span>{displayInitials}</span>
                )}
              </div>
              {canEditProfile && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handlePhotoChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploadingPhoto}
                    title="Cambiar foto"
                    className="absolute -bottom-0.5 -right-0.5 w-6 h-6 !min-h-0 !min-w-0 p-0 aspect-square rounded-full bg-gray-900 hover:bg-black text-white flex items-center justify-center shadow border-2 border-white transition-colors"
                  >
                    <Camera size={11} />
                  </button>
                </>
              )}
            </div>

            <div className="min-w-0">
              <h3 className="text-base font-black tracking-tight text-gray-900 truncate leading-tight">
                {editName || initialName}
              </h3>
              <div className="mt-1">
                {hasPassword ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-100 text-emerald-700 text-[10px] font-black">
                    <ShieldCheck size={11} />
                    Cuenta vinculada
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-gray-100 text-gray-500 text-[10px] font-bold">
                    <Lock size={10} />
                    Solo lectura
                  </span>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar perfil"
            className="w-9 h-9 !min-h-0 !min-w-0 p-0 aspect-square rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500 hover:text-gray-900 flex items-center justify-center transition-colors shrink-0"
          >
            <X size={16} />
          </button>
        </div>

        {/* Contenido minimalista sin fondo sobre fondo */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
          {welcomeBanner && (
            <div className="bg-emerald-50 border border-emerald-100 text-gray-900 rounded-2xl p-3.5 space-y-2 text-xs font-semibold leading-relaxed">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 size={16} className="text-emerald-600 flex-shrink-0 mt-0.5" />
                <span>{welcomeBanner}</span>
              </div>
              {resolvedClient?.id && (
                <Link
                  href={`/profile/${resolvedClient.id}`}
                  onClick={onClose}
                  className="inline-flex items-center gap-1.5 text-xs font-black text-emerald-700 hover:text-emerald-800 !min-h-0"
                >
                  <Award size={14} />
                  <span>Ver mi perfil e insignias</span>
                  <ArrowRight size={13} />
                </Link>
              )}
            </div>
          )}

          {canEditProfile ? (
            <form onSubmit={handleSaveProfile} className="space-y-4">
              <div className="space-y-3.5">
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
                      className="w-full bg-white border border-gray-200 rounded-2xl pl-10 pr-3.5 py-2.5 text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-gray-900/10 focus:border-gray-900 transition-all"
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
                      value={resolvedClient?.celular || initialPhone}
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
                      className="w-full bg-white border border-gray-200 rounded-2xl pl-10 pr-3.5 py-2.5 text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-gray-900/10 focus:border-gray-900 transition-all"
                    />
                  </div>
                </div>

                {orderAddress && (
                  <div>
                    <label className="block text-[10px] font-black text-gray-400 uppercase tracking-wider mb-1.5">
                      Dirección de este pedido
                    </label>
                    <div className="flex items-start gap-2.5 border border-gray-200 rounded-2xl px-3.5 py-2.5 text-xs font-medium text-gray-600">
                      <MapPin size={14} className="text-red-500 flex-shrink-0 mt-0.5" />
                      <span>{orderAddress}</span>
                    </div>
                  </div>
                )}
              </div>

              {profileMessage && (
                <p
                  className={`text-xs font-bold px-3.5 py-2 rounded-2xl ${
                    profileMessage.type === 'success'
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-red-50 text-red-600'
                  }`}
                >
                  {profileMessage.text}
                </p>
              )}

              <button
                type="submit"
                disabled={savingProfile}
                className="w-full py-3.5 px-6 rounded-2xl bg-gray-900 hover:bg-black text-white text-xs font-black uppercase tracking-wider shadow-lg shadow-gray-200 transition-all active:scale-[0.98] disabled:opacity-50"
              >
                {savingProfile ? 'Guardando cambios...' : 'Guardar cambios'}
              </button>
            </form>
          ) : (
            <>
              {/* Datos actuales en solo lectura */}
              <div className="space-y-3">
                <p className="text-[10px] font-black uppercase tracking-wider text-gray-400">
                  Tus datos
                </p>

                <div className="space-y-2.5">
                  <div className="flex items-center gap-3">
                    <User size={15} className="text-gray-400 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold uppercase text-gray-400">Nombre</p>
                      <p className="text-sm font-black text-gray-900 truncate">{initialName}</p>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <Phone size={15} className="text-gray-400 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold uppercase text-gray-400">Teléfono</p>
                      <p className="text-sm font-black text-gray-900 tabular-nums">
                        {initialPhone || 'No registrado'}
                      </p>
                    </div>
                  </div>

                  {initialEmail && (
                    <div className="flex items-center gap-3">
                      <Mail size={15} className="text-gray-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-[10px] font-bold uppercase text-gray-400">Correo</p>
                        <p className="text-sm font-black text-gray-900 truncate">{initialEmail}</p>
                      </div>
                    </div>
                  )}

                  {orderAddress && (
                    <div className="flex items-start gap-3">
                      <MapPin size={15} className="text-red-500 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <p className="text-[10px] font-bold uppercase text-gray-400">Dirección de entrega</p>
                        <p className="text-xs font-semibold text-gray-700 leading-snug">{orderAddress}</p>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {hasPassword ? (
                <form
                  onSubmit={handleVerifyExistingPin}
                  className="pt-4 border-t border-gray-100 space-y-3"
                >
                  <div>
                    <h4 className="text-sm font-black text-gray-900">
                      Ingresa tu contraseña para editar
                    </h4>
                    <p className="text-xs font-medium text-gray-500 mt-0.5 leading-relaxed">
                      Tu número ya está vinculado a una contraseña. Ingrésala para modificar tus datos.
                    </p>
                  </div>

                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={verifyPin}
                    onChange={(e) => setVerifyPin(e.target.value.replace(/\D/g, ''))}
                    placeholder="Contraseña (4 a 6 dígitos)"
                    className="w-full bg-white border border-gray-200 rounded-2xl px-3.5 py-2.5 text-sm font-bold text-gray-900 tracking-widest focus:outline-none focus:ring-2 focus:ring-gray-900/10 focus:border-gray-900"
                  />

                  {verifyError && (
                    <p className="text-xs font-bold text-red-600">{verifyError}</p>
                  )}

                  <button
                    type="submit"
                    className="w-full py-3.5 px-6 rounded-2xl bg-gray-900 hover:bg-black text-white text-xs font-black uppercase tracking-wider shadow-lg shadow-gray-200 transition-all active:scale-[0.98]"
                  >
                    Desbloquear edición
                  </button>
                </form>
              ) : (
                <form
                  onSubmit={handleCreatePasswordAndLink}
                  className="pt-4 border-t border-gray-100 space-y-3"
                >
                  <div>
                    <h4 className="text-sm font-black text-gray-900">
                      Crea tu contraseña para modificar tus datos
                    </h4>
                    <p className="text-xs font-medium text-gray-500 mt-0.5 leading-relaxed">
                      Vincula una contraseña de 4 a 6 dígitos a tu número para editar tu perfil y desbloquear insignias en Fuddi.
                    </p>
                  </div>

                  {!initialPhone && (
                    <div>
                      <label className="block text-[10px] font-black text-gray-400 uppercase tracking-wider mb-1">
                        Tu número de celular
                      </label>
                      <input
                        type="tel"
                        inputMode="numeric"
                        value={phoneInput}
                        onChange={(e) => setPhoneInput(e.target.value)}
                        placeholder="0991234567"
                        className="w-full bg-white border border-gray-200 rounded-2xl px-3.5 py-2.5 text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-gray-900/10 focus:border-gray-900"
                      />
                    </div>
                  )}

                  <div className="space-y-2.5">
                    <div className="relative">
                      <Lock size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        inputMode="numeric"
                        maxLength={6}
                        value={password}
                        onChange={(e) => setPassword(e.target.value.replace(/\D/g, ''))}
                        placeholder="Crear contraseña (4 a 6 dígitos)"
                        className="w-full bg-white border border-gray-200 rounded-2xl pl-10 pr-10 py-2.5 text-sm font-bold text-gray-900 focus:outline-none focus:ring-2 focus:ring-gray-900/10 focus:border-gray-900"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 !min-h-0 !min-w-0 p-1 text-gray-400 hover:text-gray-900"
                        tabIndex={-1}
                      >
                        {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>

                    <div className="relative">
                      <Lock size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        inputMode="numeric"
                        maxLength={6}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value.replace(/\D/g, ''))}
                        placeholder="Confirmar contraseña"
                        className="w-full bg-white border border-gray-200 rounded-2xl pl-10 pr-3.5 py-2.5 text-sm font-bold text-gray-900 focus:outline-none focus:ring-2 focus:ring-gray-900/10 focus:border-gray-900"
                      />
                    </div>
                  </div>

                  {linkError && (
                    <p className="text-xs font-bold text-red-600">{linkError}</p>
                  )}

                  <button
                    type="submit"
                    disabled={linkingLoading}
                    className="w-full py-3.5 px-6 rounded-2xl bg-gray-900 hover:bg-black text-white text-xs font-black uppercase tracking-wider shadow-lg shadow-gray-200 transition-all active:scale-[0.98] disabled:opacity-50"
                  >
                    {linkingLoading ? 'Vinculando cuenta...' : 'Crear contraseña y vincular'}
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}

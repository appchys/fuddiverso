'use client'

import React, { useEffect, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft, Loader2, Sparkles, Store, X } from 'lucide-react'
import type { Business } from '@/types'
import type { FirestoreClient } from '@/lib/database'
import { useAuth } from '@/contexts/AuthContext'
import {
  formatEcuadorianPhone,
  getPhoneValidationMessage,
  normalizeEcuadorianPhone,
  validateEcuadorianPhone,
} from '@/lib/validation'
import { getClientInitials, getGoogleAvatarColor } from '@/lib/avatar-utils'

interface WrappedInlineAuthStepProps {
  business: Business
  year: number
  onAuthSuccess: (client: FirestoreClient) => void
  onContinueAsGuest: () => void
  guestActionLabel?: string
  onSubStepChange?: (isSubStep: boolean) => void
}

type AuthStep = 'phone' | 'confirm' | 'register'

export default function WrappedInlineAuthStep({
  business,
  year,
  onAuthSuccess,
  onContinueAsGuest,
  guestActionLabel = 'Continuar sin iniciar sesión',
  onSubStepChange,
}: WrappedInlineAuthStepProps) {
  const { login } = useAuth()

  const [step, setStep] = useState<AuthStep>('phone')
  const [phone, setPhone] = useState('')
  const [phoneConfirmation, setPhoneConfirmation] = useState('')
  const [name, setName] = useState('')
  const [phoneError, setPhoneError] = useState('')
  const [nameError, setNameError] = useState('')
  const [searching, setSearching] = useState(false)
  const [registerLoading, setRegisterLoading] = useState(false)
  const [confirmingLogin, setConfirmingLogin] = useState(false)
  const [pendingClient, setPendingClient] = useState<FirestoreClient | null>(null)
  const [whatsappNotFound, setWhatsappNotFound] = useState(false)

  const phoneInputRef = useRef<HTMLInputElement>(null)
  const phoneConfirmInputRef = useRef<HTMLInputElement>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    onSubStepChange?.(step !== 'phone')
  }, [step, onSubStepChange])

  // Autofocus suave al entrar a cada paso
  useEffect(() => {
    const delay = step === 'phone' ? 180 : 160
    const timer = setTimeout(() => {
      if (step === 'phone') {
        phoneInputRef.current?.focus()
      } else if (step === 'register') {
        if (whatsappNotFound) {
          phoneConfirmInputRef.current?.focus()
        } else {
          nameInputRef.current?.focus()
        }
      }
    }, delay)
    return () => clearTimeout(timer)
  }, [step, whatsappNotFound])

  // Escape dentro de confirmación o registro vuelve al paso de teléfono sin cerrar el modal
  useEffect(() => {
    if (step === 'phone') return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (step === 'confirm' && confirmingLogin) return
      if (step === 'register' && registerLoading) return
      e.stopPropagation()
      if (step === 'confirm') {
        setPendingClient(null)
      }
      setPhoneError('')
      setNameError('')
      setWhatsappNotFound(false)
      setPhoneConfirmation('')
      setStep('phone')
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [step, confirmingLogin, registerLoading])

  const handlePhoneChange = (value: string) => {
    setPhone(value)
    setPhoneError('')
    setNameError('')
    if (pendingClient || whatsappNotFound || phoneConfirmation) {
      setPendingClient(null)
      setWhatsappNotFound(false)
      setPhoneConfirmation('')
    }
  }

  const handleBackToPhone = () => {
    if (confirmingLogin || registerLoading) return
    setPendingClient(null)
    setWhatsappNotFound(false)
    setPhoneConfirmation('')
    setPhoneError('')
    setNameError('')
    setStep('phone')
  }

  const handleContinuePhone = async (e?: React.FormEvent) => {
    if (e) e.preventDefault()
    if (searching) return

    if (!phone.trim()) {
      setPhoneError('Ingresa tu número de WhatsApp')
      setPendingClient(null)
      setWhatsappNotFound(false)
      setPhoneConfirmation('')
      return
    }

    const normalizedPhone = normalizeEcuadorianPhone(phone)
    if (!validateEcuadorianPhone(normalizedPhone)) {
      setPhoneError(getPhoneValidationMessage(phone) || 'Celular ecuatoriano inválido')
      setPendingClient(null)
      setWhatsappNotFound(false)
      setPhoneConfirmation('')
      return
    }

    setSearching(true)
    setPhoneError('')
    setNameError('')

    try {
      const { searchClientByPhone } = await import('@/lib/database')
      const existingClient = await searchClientByPhone(normalizedPhone)

      if (existingClient) {
        setPhone(normalizedPhone)
        setName(existingClient.nombres || '')
        setPendingClient(existingClient)
        setWhatsappNotFound(false)
        setPhoneConfirmation('')
        setStep('confirm')
        return
      }

      setPhone(normalizedPhone)
      setName('')
      setPendingClient(null)
      setPhoneConfirmation('')

      // Validación silenciosa en WhatsApp (fail-open con timeout 3s)
      let notOnWhatsApp = false
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 3000)
      try {
        const res = await fetch('/api/client-auth/check-whatsapp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: normalizedPhone }),
          signal: controller.signal,
        })
        if (res.ok) {
          const data = await res.json().catch(() => null)
          if (data?.checked === true && data?.exists === false) {
            notOnWhatsApp = true
          }
        }
      } catch {
        // Fail-open
      } finally {
        clearTimeout(timeoutId)
      }

      setWhatsappNotFound(notOnWhatsApp)
      setStep('register')
    } catch (err) {
      console.error('Error verificando cliente en Wrapped:', err)
      setPhone(normalizedPhone)
      setPendingClient(null)
      setWhatsappNotFound(false)
      setPhoneConfirmation('')
      setPhoneError('No pudimos verificar tus datos por la conexión. Ingresa tu nombre para continuar.')
      setStep('register')
    } finally {
      setSearching(false)
    }
  }

  const handleConfirmExistingClient = async () => {
    if (!pendingClient || confirmingLogin) return
    setConfirmingLogin(true)
    try {
      const clientToLogin = pendingClient
      const normalizedPhone = normalizeEcuadorianPhone(clientToLogin.celular || phone)
      if (typeof window !== 'undefined') {
        if (normalizedPhone) localStorage.setItem('loginPhone', normalizedPhone)
        localStorage.setItem('clientData', JSON.stringify(clientToLogin))
      }
      login(clientToLogin)

      if (clientToLogin.id) {
        try {
          const { updateClient, serverTimestamp } = await import('@/lib/database')
          await updateClient(clientToLogin.id, {
            lastLoginAt: serverTimestamp(),
            loginSource: 'wrapped',
          })
        } catch (updateErr) {
          console.warn('No se pudo actualizar lastLoginAt en Wrapped:', updateErr)
        }
      }

      onAuthSuccess(clientToLogin)
    } catch (err) {
      console.error('Error confirmando login en Wrapped:', err)
      setConfirmingLogin(false)
    }
  }

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault()
    if (registerLoading) return

    const normalizedPhone = normalizeEcuadorianPhone(phone)
    if (!validateEcuadorianPhone(normalizedPhone)) {
      setPhoneError(getPhoneValidationMessage(phone) || 'Celular ecuatoriano inválido')
      setStep('phone')
      return
    }

    if (whatsappNotFound) {
      if (
        !phoneConfirmation.trim() ||
        normalizeEcuadorianPhone(phoneConfirmation) !== normalizedPhone
      ) {
        setPhoneError('Vuelve a escribir tu número para confirmarlo')
        return
      }
    }

    if (!name.trim()) {
      setNameError('El nombre es requerido')
      return
    }

    setRegisterLoading(true)
    setPhoneError('')
    setNameError('')

    try {
      const { createClient, updateClient, serverTimestamp } = await import('@/lib/database')
      const newClient = await createClient({
        celular: normalizedPhone,
        nombres: name.trim(),
        fecha_de_registro: new Date().toISOString(),
      })

      if (newClient && newClient.id) {
        try {
          await updateClient(newClient.id, {
            lastRegistrationAt: serverTimestamp(),
            lastLoginAt: serverTimestamp(),
            loginSource: 'wrapped',
          })
        } catch (updateErr) {
          console.warn('No se pudo actualizar metadata de registro en Wrapped:', updateErr)
        }
      }

      if (typeof window !== 'undefined') {
        localStorage.setItem('loginPhone', normalizedPhone)
        localStorage.setItem('clientData', JSON.stringify(newClient))
      }

      login(newClient)
      onAuthSuccess(newClient)
    } catch (err) {
      console.error('Error registrando cliente en Wrapped:', err)
      setNameError('Error al procesar registro. Intenta nuevamente.')
      setRegisterLoading(false)
    }
  }

  const normalizedPhone = normalizeEcuadorianPhone(phone)
  const isConfirmMismatch =
    whatsappNotFound &&
    (!phoneConfirmation.trim() || normalizeEcuadorianPhone(phoneConfirmation) !== normalizedPhone)

  return (
    <div className="w-full max-w-sm mx-auto space-y-6 animate-in fade-in duration-200">
      {step === 'phone' && (
        <>
          <div className="text-center space-y-3">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#C11640]/10 text-[#C11640] text-[10px] font-black uppercase tracking-[0.16em]">
              <Sparkles size={12} />
              <span>Wrapped {year}</span>
            </div>

            <div className="w-16 h-16 rounded-full mx-auto overflow-hidden border-2 border-[#E8E1D3] bg-[#F9F5E9] shadow-sm flex items-center justify-center">
              {business.image ? (
                <img
                  src={business.image}
                  alt={business.name}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Store size={26} className="text-[#C11640]" />
              )}
            </div>

            <div className="space-y-1.5">
              <h2 className="text-2xl font-black tracking-tight leading-tight text-[#1F1A17]">
                ¡Descubre tu Wrapped en {business.name}!
              </h2>
              <p className="text-sm font-medium text-[#6E655D] leading-relaxed">
                Ingresa tu número de WhatsApp para ver tus pedidos y récords personales.
              </p>
            </div>
          </div>

          <form onSubmit={handleContinuePhone} noValidate className="space-y-4">
            <div>
              <label
                htmlFor="wrapped-auth-phone"
                className="block text-[11px] font-bold uppercase tracking-wider text-[#6E655D] mb-1.5"
              >
                Número de WhatsApp
              </label>
              <div className="relative">
                <input
                  ref={phoneInputRef}
                  id="wrapped-auth-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  maxLength={16}
                  value={phone}
                  onChange={(e) => handlePhoneChange(e.target.value)}
                  placeholder="0912345678"
                  className="w-full px-4 py-3.5 pr-10 bg-white border border-[#E8E1D3] rounded-2xl text-sm font-bold text-[#1F1A17] placeholder:text-[#6E655D]/60 tabular-nums focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/20 transition-all outline-none"
                />
                {phone && (
                  <button
                    type="button"
                    onClick={() => {
                      handlePhoneChange('')
                      phoneInputRef.current?.focus()
                    }}
                    aria-label="Limpiar número"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-7 h-7 !min-h-[28px] rounded-full bg-[#F2ECE0] text-[#6E655D] hover:text-[#1F1A17] flex items-center justify-center transition-colors"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              {phoneError && (
                <p className="text-[#C11640] text-xs font-semibold mt-2 flex items-start gap-1.5 leading-snug">
                  <AlertCircle size={14} className="flex-shrink-0 mt-0.5" />
                  <span>{phoneError}</span>
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={searching || !phone.trim()}
              className="w-full py-3.5 px-6 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white font-extrabold text-sm shadow-[0_8px_20px_rgba(193,22,64,0.22)] transition-all disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.98] flex items-center justify-center gap-2"
            >
              {searching ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  <span>Verificando...</span>
                </>
              ) : (
                <span>Continuar</span>
              )}
            </button>
          </form>

          <div className="text-center">
            <button
              type="button"
              onClick={onContinueAsGuest}
              className="!min-h-[32px] text-xs font-bold text-[#6E655D] hover:text-[#1F1A17] underline underline-offset-4 transition-colors"
            >
              {guestActionLabel}
            </button>
          </div>
        </>
      )}

      {step === 'confirm' && pendingClient && (
        <div className="space-y-6 text-center animate-in fade-in slide-in-from-bottom-2 duration-200">
          <div className="space-y-3">
            <div
              className={`w-16 h-16 rounded-full mx-auto overflow-hidden flex items-center justify-center text-white text-xl font-black shadow-md ${
                pendingClient.photoURL ? 'bg-[#F2ECE0]' : getGoogleAvatarColor(pendingClient.nombres || 'Cliente')
              }`}
            >
              {pendingClient.photoURL ? (
                <img
                  src={pendingClient.photoURL}
                  alt={pendingClient.nombres || 'Cliente'}
                  className="w-full h-full object-cover"
                />
              ) : (
                getClientInitials(pendingClient.nombres || 'Cliente')
              )}
            </div>

            <div className="space-y-1">
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#465945]">
                Encontramos tu cuenta
              </p>
              <h3 className="text-2xl font-black tracking-tight text-[#1F1A17]">
                ¿Eres tú?
              </h3>
            </div>

            <div className="py-2 space-y-0.5">
              <p className="text-base font-black text-[#1F1A17] leading-tight">
                {pendingClient.nombres || 'Cliente'}
              </p>
              <p className="text-xs font-bold text-[#6E655D] tabular-nums tracking-wide">
                {formatEcuadorianPhone(pendingClient.celular || normalizedPhone)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={confirmingLogin}
              onClick={handleBackToPhone}
              className="w-full py-3.5 px-4 rounded-full bg-[#F2ECE0] hover:bg-[#E8E1D3] text-[#1F1A17] font-bold text-sm transition-all active:scale-[0.98] disabled:opacity-50"
            >
              No, corregir
            </button>
            <button
              type="button"
              disabled={confirmingLogin}
              onClick={() => void handleConfirmExistingClient()}
              className="w-full py-3.5 px-4 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white font-extrabold text-sm shadow-[0_8px_20px_rgba(193,22,64,0.22)] transition-all active:scale-[0.98] flex items-center justify-center gap-1.5 disabled:opacity-60"
            >
              {confirmingLogin ? (
                <>
                  <Loader2 size={15} className="animate-spin" />
                  <span>Entrando...</span>
                </>
              ) : (
                <span>Sí, continuar</span>
              )}
            </button>
          </div>
        </div>
      )}

      {step === 'register' && (
        <form onSubmit={handleRegister} noValidate className="space-y-5 animate-in fade-in slide-in-from-bottom-2 duration-200">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleBackToPhone}
              aria-label="Volver"
              className="w-8 h-8 !min-h-[32px] rounded-full bg-[#F9F5E9] border border-[#E8E1D3] flex items-center justify-center text-[#6E655D] hover:text-[#1F1A17] hover:bg-[#F2ECE0] transition-colors flex-shrink-0"
            >
              <ArrowLeft size={16} strokeWidth={2.2} />
            </button>
            <div className="min-w-0">
              <h3 className="text-xl font-black tracking-tight leading-tight text-[#1F1A17]">
                Completa tu perfil
              </h3>
              <p className="text-xs font-medium text-[#6E655D] tabular-nums mt-0.5">
                {formatEcuadorianPhone(normalizedPhone)}
              </p>
            </div>
          </div>

          {whatsappNotFound && (
            <div className="rounded-2xl bg-[#D57713]/10 border border-[#D57713]/25 px-3.5 py-3 text-xs font-medium text-[#1F1A17] leading-relaxed">
              No encontramos WhatsApp activo en{' '}
              <span className="font-extrabold tabular-nums">
                {formatEcuadorianPhone(normalizedPhone)}
              </span>
              . Revisa si hay un dígito equivocado o escríbelo de nuevo para confirmar.
            </div>
          )}

          <div className="space-y-4">
            {whatsappNotFound && (
              <div>
                <label
                  htmlFor="wrapped-auth-phone-confirm"
                  className="block text-[11px] font-bold uppercase tracking-wider text-[#6E655D] mb-1.5"
                >
                  Confirmar número
                </label>
                <input
                  ref={phoneConfirmInputRef}
                  id="wrapped-auth-phone-confirm"
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  maxLength={16}
                  value={phoneConfirmation}
                  onPaste={(e) => e.preventDefault()}
                  onChange={(e) => {
                    setPhoneConfirmation(e.target.value)
                    setPhoneError('')
                  }}
                  placeholder="0912345678"
                  className="w-full px-4 py-3.5 bg-white border border-[#E8E1D3] rounded-2xl text-sm font-bold text-[#1F1A17] placeholder:text-[#6E655D]/60 tabular-nums focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/20 transition-all outline-none"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="wrapped-auth-name"
                className="block text-[11px] font-bold uppercase tracking-wider text-[#6E655D] mb-1.5"
              >
                Tu nombre
              </label>
              <input
                ref={nameInputRef}
                id="wrapped-auth-name"
                type="text"
                autoComplete="name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  setNameError('')
                }}
                placeholder="Ej. María López"
                className="w-full px-4 py-3.5 bg-white border border-[#E8E1D3] rounded-2xl text-sm font-bold text-[#1F1A17] placeholder:text-[#6E655D]/60 focus:border-[#C11640] focus:ring-2 focus:ring-[#C11640]/20 transition-all outline-none"
              />
            </div>

            {(phoneError || nameError) && (
              <p className="text-[#C11640] text-xs font-semibold flex items-start gap-1.5 leading-snug">
                <AlertCircle size={14} className="flex-shrink-0 mt-0.5" />
                <span>{phoneError || nameError}</span>
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={registerLoading || !name.trim() || isConfirmMismatch}
            className="w-full py-3.5 px-6 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white font-extrabold text-sm shadow-[0_8px_20px_rgba(193,22,64,0.22)] transition-all disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.98] flex items-center justify-center gap-2"
          >
            {registerLoading ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                <span>Creando cuenta...</span>
              </>
            ) : (
              <span>Crear cuenta y ver mi Wrapped</span>
            )}
          </button>

          <div className="text-center">
            <button
              type="button"
              onClick={onContinueAsGuest}
              className="!min-h-[32px] text-xs font-bold text-[#6E655D] hover:text-[#1F1A17] underline underline-offset-4 transition-colors"
            >
              {guestActionLabel}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
